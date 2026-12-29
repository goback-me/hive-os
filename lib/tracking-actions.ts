"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser, requireCoach, canAccessClient, type CurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ensureSwarmAccount, swarmCall, SwarmError, swarmProblem } from "@/lib/swarm";
import { PARTS, type Check, type Codes, type FunnelReport, type LogLine, type OnPage, type Part, type Person, type SwarmFunnel, type SwarmLead, type Test } from "@/lib/swarm-types";

// The client page's Tracking tab: this client's funnels in SWARRM. Team (an
// agent: their clients) and the client's own login, which sees totals only and
// can't take a website SWARRM already has visits from. Nothing here deletes.
// Every change is in SWARRM's log under the person's id.
type Result<T> = ({ ok: true } & T) | { ok: false; error: string };
const MAX_OWN = 20; // funnels a client can add on their own
const FUNNEL = /^fn_[0-9a-f]{18}$/;

// What went wrong, for a client's login: never another client's business or a server setting.
function clientProblem(e: unknown) {
  const code = e instanceof SwarmError ? e.code : "";
  if (["website_taken", "website_needs_hive", "shared_host"].includes(code)) return "That website can't be added here. Message your account manager and we'll sort it out.";
  if (code === "name_taken") return "You already have a funnel with that name.";
  if (code === "invalid" || code === "too_many") return (e as SwarmError).message;
  if (code === "funnel_not_found" || code === "not_allowed") return "That funnel isn't on your account.";
  return "That didn't work just now. Try again in a few minutes.";
}

type Desk = { user: CurrentUser; team: boolean; actor: string; at: (path: string) => string };
async function desk<T>(clientId: string, run: (d: Desk) => Promise<T>, teamOnly = false): Promise<Result<T>> {
  const user = await getCurrentUser();
  const team = user?.role === "COACH";
  try {
    if (!user || !canAccessClient(user, String(clientId)) || (teamOnly && !team)) throw new SwarmError("not_allowed", "You don't have access to this client.");
    const account = await prisma.swarmAccount.findUnique({ where: { clientId: String(clientId) }, select: { swarmId: true, client: { select: { hiddenTabs: true } } } });
    if (!team && account?.client.hiddenTabs.includes("tracking")) throw new SwarmError("not_allowed", "You don't have access to this client.");
    if (!account?.swarmId) throw new SwarmError("no_account", "This client has no SWARRM account yet.");
    return { ok: true, ...(await run({ user, team, actor: `user:${user.clerkId}`, at: (path) => `/clients/${account.swarmId}${path}` })) };
  } catch (e) {
    if (!(e instanceof SwarmError)) console.error("Tracking tab:", e);
    return { ok: false, error: team ? swarmProblem(e) : clientProblem(e) };
  }
}
const funnelPath = (id: string) => {
  if (!FUNNEL.test(String(id))) throw new SwarmError("funnel_not_found", "No such funnel.");
  return `/funnels/${id}`;
};

/** Set a client up in SWARRM: an older client, or one that failed. `same` = a coach confirmed the business SWARRM already has is this client. */
export async function setUpTracking(clientId: string, same: boolean): Promise<{ error?: string }> {
  const user = await requireCoach();
  const a = await ensureSwarmAccount(clientId, `user:${user.clerkId}`, same === true);
  revalidatePath("/clients/[slug]", "page");
  return a.swarmId ? {} : { error: a.message ?? "SWARRM couldn't set this client up." };
}

export async function loadTracking(clientId: string) {
  return desk(clientId, async ({ actor, at, team }) => {
    const [funnels, leads, log] = await Promise.all([
      swarmCall<SwarmFunnel[]>(actor, "GET", at("/funnels")),
      team ? swarmCall<SwarmLead[]>(actor, "GET", at("/leads")) : [],
      team ? swarmCall<LogLine[]>(actor, "GET", at("/log")) : [],
    ]);
    // Names for the people in the log ("user:<clerk id>").
    const ids = [...new Set(log.map((l) => l.actor.match(/^user:(.+)$/)?.[1]).filter((x): x is string => !!x))];
    const names = new Map((ids.length ? await prisma.user.findMany({ where: { clerkId: { in: ids } }, select: { clerkId: true, name: true } }) : []).map((u) => [`user:${u.clerkId}`, u.name]));
    return { funnels, leads: leads.slice(0, 50), log: log.slice(0, 30).map((l) => ({ at: l.at, action: l.action, who: l.actor.startsWith("system:") ? "Hive HQ" : names.get(l.actor) ?? "Someone on the team", name: typeof l.detail?.name === "string" ? l.detail.name : null })) };
  });
}

export async function loadFunnel(clientId: string, funnelId: string) {
  return desk(clientId, async ({ actor, at, team }) => {
    const f = funnelPath(funnelId);
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const [codes, check, report] = await Promise.all([
      swarmCall<Codes>(actor, "GET", at(`${f}/codes`)),
      swarmCall<Check>(actor, "GET", at(`${f}/check`)),
      swarmCall<FunnelReport>(actor, "GET", at(`${f}/report?since=${since}`)),
    ]);
    // Spend and CRM numbers stay with the team: what a client sees of those is set on their reports.
    return { codes: codes.codes, adLink: codes.meta_ad_link, check, onPage: report.on_page as OnPage, crm: team ? { leads: report.leads, booked: report.booked, attended: report.attended, won: report.won, wonValue: report.won_value, spend: report.spend, cpl: report.cpl, campaigns: report.campaigns.slice(0, 20) } : null };
  });
}

export async function addFunnel(clientId: string, input: { name: string; pageUrl: string; formId?: string; parts: Part[] }) {
  return desk(clientId, async ({ actor, at, team }) => {
    const name = String(input.name ?? "").trim().slice(0, 120);
    const page = String(input.pageUrl ?? "").trim().slice(0, 500);
    if (!name || !page) throw new SwarmError("invalid", "Enter the funnel's name and its first page.");
    if (!team && (await swarmCall<SwarmFunnel[]>(actor, "GET", at("/funnels"))).length >= MAX_OWN) throw new SwarmError("too_many", `You can have up to ${MAX_OWN} funnels. Message your account manager to add more.`);
    const formId = team ? String(input.formId ?? "").trim().slice(0, 100) : "";
    const r = await swarmCall<{ funnel: SwarmFunnel }>(actor, "POST", at("/funnels"), {
      name,
      page_url: /^https?:\/\//i.test(page) ? page : `https://${page}`,
      parts: PARTS.map((p) => p.key).filter((k) => k === "page" || input.parts?.includes(k)),
      ...(formId ? { form_id: formId } : {}),
      ...(team ? {} : { own_site_only: true }),
    });
    return { funnel: r.funnel };
  });
}

export async function renameFunnel(clientId: string, funnelId: string, name: string) {
  return desk(clientId, async ({ actor, at }) => ({ funnel: await swarmCall<SwarmFunnel>(actor, "PATCH", at(funnelPath(funnelId)), { name: String(name ?? "").trim().slice(0, 120) }) }));
}

/** `hours`: count only what arrived in that time. Left out, anything ever received counts. */
export async function testFunnel(clientId: string, funnelId: string, hours?: number) {
  return desk(clientId, async ({ actor, at }) => ({ test: await swarmCall<Test>(actor, "POST", at(`${funnelPath(funnelId)}/test`), hours ? { since: new Date(Date.now() - Number(hours) * 3_600_000).toISOString() } : {}) }));
}

/** One person, ad to sale. A lead id or visitor id; no name, email or phone comes back. */
export async function followPerson(clientId: string, id: string) {
  return desk(clientId, async ({ actor, at }) => ({ person: await swarmCall<Person>(actor, "GET", at(`/people/${encodeURIComponent(String(id).trim().slice(0, 100))}`)) }), true);
}
