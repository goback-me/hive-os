import { createHash, createHmac } from "node:crypto";
import { prisma } from "./prisma";
import { sydneyDay } from "./sheet-parse";
import { whatBroke, type SwarmFunnel, type Test } from "./swarm-types";

// SWARRM (server-tracker, getswarm.click): website and funnel tracking. Each
// client gets a SWARRM record, made with the client, and their funnels are
// tested once a day. This is SWARRM's private /api/v1: every request is signed
// with HIVE_API_KEY, which is never sent, stored or shown.
const key = () => (process.env.HIVE_API_KEY ?? "").trim();
const base = () => (process.env.SWARM_URL || "https://getswarm.click").replace(/\/$/, "");
export const swarmReady = () => key().length >= 32;

export class SwarmError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

let last = 0;
/** One signed request. `actor` is who is asking — part of the signature, and named in SWARRM's own log. */
export async function swarmCall<T>(actor: string, method: "GET" | "POST" | "PATCH", path: string, body?: object, wait = 25_000): Promise<T> {
  if (!swarmReady()) throw new SwarmError("not_configured", "SWARRM isn't connected yet: HIVE_API_KEY is missing on the Hive HQ server.");
  const full = `/api/v1${path}`;
  const raw = body ? JSON.stringify(body) : "";
  const timestamp = String((last = Math.max(last + 1, Date.now()))); // a signed change works once, so two never share a moment
  const signature = createHmac("sha256", key()).update([timestamp, method, full, actor, createHash("sha256").update(raw).digest("hex")].join("\n")).digest("hex");
  let res: Response;
  let answer: { error?: string; message?: string };
  try {
    res = await fetch(`${base()}${full}`, {
      method,
      headers: { "x-swarm-timestamp": timestamp, "x-swarm-actor": actor, "x-swarm-signature": signature, ...(raw ? { "content-type": "application/json" } : {}) },
      body: raw || undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(wait),
    });
    answer = await res.json();
  } catch {
    throw new SwarmError("unreachable", "SWARRM couldn't be reached.");
  }
  if (res.ok) return answer as T;
  if (res.status === 401) throw new SwarmError("refused", "SWARRM refused Hive HQ's key. HIVE_API_KEY has to be the same on both servers.");
  if (res.status === 503) throw new SwarmError("not_configured", "SWARRM has no HIVE_API_KEY yet.");
  throw new SwarmError(answer.error ?? "error", answer.message ?? `SWARRM answered with error ${res.status}.`);
}

export const swarmProblem = (e: unknown) => (e instanceof SwarmError ? e.message : "SWARRM couldn't be read just now.");

// Waiting for a person: SWARRM already knows this business, so somebody has to
// say it's the same one (or that it's tracked under another client).
export const NEEDS_PERSON = ["name_taken", "already_linked"];

/**
 * Give a client their SWARRM record. Safe to repeat (SWARRM knows them by our
 * id). Never throws for a SWARRM problem: it's kept on the record and the cron
 * tries again. `link` = a person confirmed the business SWARRM already has is this one.
 */
export async function ensureSwarmAccount(clientId: string, actor: string, link = false) {
  const have = await prisma.swarmAccount.upsert({ where: { clientId }, create: { clientId }, update: {} });
  if (have.swarmId) return have;
  const { name } = await prisma.client.findUniqueOrThrow({ where: { id: clientId }, select: { name: true } });
  try {
    const { client } = await swarmCall<{ client: { id: string } }>(actor, "POST", "/clients", { external_id: clientId, name, ...(link ? { link_existing: true } : {}) }, 6_000);
    return await prisma.swarmAccount.update({ where: { clientId }, data: { swarmId: client.id, readyAt: new Date(), triedAt: new Date(), problem: null, message: null } });
  } catch (e) {
    return prisma.swarmAccount.update({ where: { clientId }, data: { problem: e instanceof SwarmError ? e.code : "error", message: swarmProblem(e), triedAt: new Date() } });
  }
}

const WEEK = 7 * 86_400_000;
const RETRY = 30 * 60_000;
/**
 * Cron: retry accounts that aren't ready (every half hour), then test each
 * client's funnels once a day. What stopped working is kept on the account
 * and shown on the client's Tracking tab. Stops at `budgetMs`; the next run
 * carries on.
 */
export async function runSwarmJobs({ now = new Date(), budgetMs = 45_000 } = {}) {
  if (!swarmReady()) return { skipped: "HIVE_API_KEY isn't set" };
  const out = { ready: 0, tested: 0, broken: 0, failed: 0 };
  const stop = Date.now() + budgetMs;
  const live = { archivedAt: null, status: { not: "CHURNED" as const } };
  const waiting = await prisma.swarmAccount.findMany({
    where: { swarmId: null, client: live, AND: [{ OR: [{ problem: null }, { problem: { notIn: NEEDS_PERSON } }] }, { OR: [{ triedAt: null }, { triedAt: { lt: new Date(now.getTime() - RETRY) } }] }] },
    select: { clientId: true },
  });
  for (const a of waiting) {
    if (Date.now() > stop) return out;
    if ((await ensureSwarmAccount(a.clientId, "system:new-client")).swarmId) out.ready++;
  }
  const day = sydneyDay(now);
  const due = await prisma.swarmAccount.findMany({ where: { swarmId: { not: null }, client: live, OR: [{ testedDay: null }, { testedDay: { not: day } }] }, select: { clientId: true, swarmId: true } });
  for (const a of due) {
    if (Date.now() > stop) return out;
    try {
      const funnels = await swarmCall<SwarmFunnel[]>("system:daily-test", "GET", `/clients/${a.swarmId}/funnels`);
      const broken: string[] = [];
      for (const f of funnels) {
        const test = await swarmCall<Test>("system:daily-test", "POST", `/clients/${a.swarmId}/funnels/${f.id}/test`, { since: new Date(now.getTime() - WEEK).toISOString() });
        const what = whatBroke(f.last_test, test);
        if (what.length) broken.push(`${f.name}: ${what.join(", ")}`);
      }
      await prisma.swarmAccount.update({ where: { clientId: a.clientId }, data: { testedDay: day, broken } });
      out.tested++;
      if (broken.length) out.broken++;
    } catch (e) {
      console.error("SWARRM daily test failed:", e instanceof Error ? e.message : e); // tried again on the next run
      out.failed++;
    }
  }
  return out;
}
