import crypto from "crypto";
import type { LeadStage } from "@prisma/client";
import { prisma } from "./prisma";
import { decryptToken } from "./crypto";

// Lead stages → Meta (Conversions API), so Meta can find people who book and
// buy, not just people who fill in forms. Per client, OFF by default:
//   TEST: events go with the client's test event code and only show in
//         Events Manager → Test events (Meta doesn't optimise on them).
//   ON:   live events Meta can optimise on (custom conversions / "Conversion
//         leads").
// Each event = "this lead reached at least this stage", so a lead that jumps
// straight to Won also sends QualifiedLead, Schedule and QuoteSent. Each lead
// sends each event once (MetaStageSend).
//
// Only stage changes seen as they happened are sent (SYNC, MANUAL, NOTE): a
// history rebuild (IMPORT / INFERRED) must never flood Meta. Meta refuses
// events older than 7 days, so older changes are skipped.

export const STAGE_EVENTS: { name: string; stages: LeadStage[] }[] = [
  {
    name: "QualifiedLead",
    stages: ["CONTACTED", "NURTURE", "HANDOVER_ATTEMPTED", "HANDOVER_LIVE", "HANDOVER_TEXT", "CLIENT_CONTACTED", "CONSULT_BOOKED", "CONSULT_CANCELLED", "CONSULT_NO_SHOW", "CONSULT_ATTENDED", "QUOTE_SENT", "WON"],
  },
  { name: "Schedule", stages: ["CONSULT_BOOKED", "CONSULT_ATTENDED", "QUOTE_SENT", "WON"] },
  { name: "QuoteSent", stages: ["QUOTE_SENT", "WON"] },
  { name: "Purchase", stages: ["WON"] },
];
const LIVE_SOURCES = ["SYNC", "MANUAL", "NOTE"] as const;
const MAX_AGE_MS = 7 * 86_400_000 - 3_600_000; // Meta's 7 days, less an hour of slack
const GRAPH = "https://graph.facebook.com/v21.0";

/** The events a stage counts as (the ladder). */
export const eventsFor = (stage: LeadStage) => STAGE_EVENTS.filter((e) => e.stages.includes(stage)).map((e) => e.name);

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const looksEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/** Australian numbers to Meta's format: country code, digits only ("0412 345 678" → "61412345678"). */
export function normPhone(p: string | null | undefined): string | null {
  let d = String(p ?? "").replace(/\D/g, "");
  if (!d) return null;
  if (d.startsWith("0061")) d = d.slice(2);
  if (d.startsWith("0") && d.length === 10) d = "61" + d.slice(1);
  else if (d.length === 9 && /^[2-478]/.test(d)) d = "61" + d;
  if (d.length < 10 || d.length > 13) return null;
  // Placeholders people type when testing ("0400000000", "0412345678"), same rule as Swarm.
  const tail = d.slice(-9);
  if (/^\d(\d)\1+$/.test(tail) || /123456|234567|345678|456789/.test(tail)) return null;
  return d;
}

/** Hashed user data for one lead, as Meta wants it. Null when there's nothing to match on. */
export function userData(lead: { id: string; name: string | null; email: string | null; phone: string | null }) {
  // Some sheets have phone and email swapped (1300 Car Money): put each where it belongs.
  const values = [lead.email, lead.phone].map((v) => v?.trim()).filter((v): v is string => !!v);
  const email = values.find(looksEmail) ?? null;
  const phone = values.find((v) => !looksEmail(v) && normPhone(v)) ?? null;
  const em = email && looksEmail(email) ? sha(email.toLowerCase()) : null;
  const ph = normPhone(phone);
  if (!em && !ph) return null;
  const parts = (lead.name ?? "").toLowerCase().replace(/[^\p{L}\s'-]/gu, " ").trim().split(/\s+/).filter(Boolean);
  return {
    ...(em ? { em: [em] } : {}),
    ...(ph ? { ph: [sha(ph)] } : {}),
    ...(parts[0] ? { fn: [sha(parts[0])] } : {}),
    ...(parts.length > 1 ? { ln: [sha(parts[parts.length - 1])] } : {}),
    country: [sha("au")],
    external_id: [sha(lead.id)],
  };
}

type Send = { leadId: string; eventName: string; stage: LeadStage; at: Date; value: number | null; user: NonNullable<ReturnType<typeof userData>> };

/** Sends any new stage events for one client. Returns what it did (also for the cron's log). */
export async function sendStageEvents(clientId: string) {
  const c = await prisma.client.findUnique({
    where: { id: clientId },
    select: { metaPixelId: true, metaAccessToken: true, metaStageEvents: true, metaTestEventCode: true, metaStageEventsSince: true },
  });
  if (!c || c.metaStageEvents === "OFF" || !c.metaPixelId || !c.metaAccessToken) return null;
  const test = c.metaStageEvents === "TEST";
  if (test && !c.metaTestEventCode) return { error: "TEST mode needs the test event code from Events Manager" };
  // After a failed send, wait 30 minutes before trying again (a wrong pixel
  // or token shouldn't hit Meta every 5 minutes).
  const latest = await prisma.metaStageSend.findFirst({ where: { clientId, test }, orderBy: { createdAt: "desc" }, select: { ok: true, createdAt: true } });
  if (latest && !latest.ok && Date.now() - latest.createdAt.getTime() < 30 * 60_000) return { waiting: "last send failed; retrying after 30 minutes" };

  const oldest = new Date(Date.now() - MAX_AGE_MS);
  const events = await prisma.leadStageEvent.findMany({
    where: {
      source: { in: [...LIVE_SOURCES] },
      at: { gte: oldest },
      ...(c.metaStageEventsSince ? { createdAt: { gte: c.metaStageEventsSince } } : {}),
      lead: { clientId, deletedAt: null },
    },
    select: { stage: true, at: true, lead: { select: { id: true, name: true, email: true, phone: true, value: true } } },
    orderBy: { at: "asc" },
  });
  if (!events.length) return { sent: 0, skipped: 0 };

  const done = await prisma.metaStageSend.findMany({
    where: { clientId, test, ok: true, leadId: { in: Array.from(new Set(events.map((e) => e.lead.id))) } },
    select: { leadId: true, eventName: true },
  });
  const have = new Set(done.map((d) => `${d.leadId}|${d.eventName}`));

  const sends: Send[] = [];
  let noContact = 0;
  for (const e of events) {
    const user = userData(e.lead);
    if (!user) { noContact++; continue; }
    for (const eventName of eventsFor(e.stage)) {
      const k = `${e.lead.id}|${eventName}`;
      if (have.has(k)) continue;
      have.add(k);
      const value = e.lead.value != null ? Number(e.lead.value) : null;
      sends.push({ leadId: e.lead.id, eventName, stage: e.stage, at: e.at < oldest ? oldest : e.at, value: value && value > 0 ? value : null, user });
    }
  }
  if (!sends.length) return { sent: 0, skipped: noContact };

  const token = decryptToken(c.metaAccessToken);
  let sent = 0;
  let lastError: string | null = null;
  for (let i = 0; i < sends.length; i += 500) {
    const batch = sends.slice(i, i + 500);
    const body = {
      data: batch.map((s) => ({
        event_name: s.eventName,
        event_time: Math.floor(s.at.getTime() / 1000),
        event_id: `hq_${s.leadId}_${s.eventName}`, // Meta drops a repeat with the same id
        action_source: "system_generated",
        user_data: s.user,
        custom_data: {
          event_source: "crm",
          lead_event_source: "Hive HQ",
          stage: s.stage,
          ...(s.eventName === "Purchase" && s.value ? { value: s.value, currency: "AUD" } : {}),
        },
      })),
      ...(test ? { test_event_code: c.metaTestEventCode } : {}),
    };
    let ok = false;
    let error: string | null = null;
    try {
      const res = await fetch(`${GRAPH}/${c.metaPixelId}/events?access_token=${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      const json = await res.json().catch(() => ({}));
      ok = res.ok && !json.error;
      if (!ok) error = String(json?.error?.error_user_msg ?? json?.error?.message ?? `Meta returned ${res.status}`).slice(0, 500);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    if (ok) sent += batch.length;
    else lastError = error;
    // Failures are kept too (the client page shows them) and retried next run
    // while the change is still inside Meta's 7 days.
    for (const s of batch) {
      await prisma.metaStageSend.upsert({
        where: { leadId_eventName_test: { leadId: s.leadId, eventName: s.eventName, test } },
        create: { clientId, leadId: s.leadId, eventName: s.eventName, stage: s.stage, eventTime: s.at, test, ok, error },
        update: { stage: s.stage, eventTime: s.at, ok, error, createdAt: new Date() },
      });
    }
  }
  return { sent, failed: sends.length - sent, skipped: noContact, ...(lastError ? { error: lastError } : {}) };
}

/** What the client page shows: the last 7 days of sends, by event. */
export async function stageEventSummary(clientId: string) {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const rows = await prisma.metaStageSend.groupBy({ by: ["eventName", "ok", "test"], where: { clientId, createdAt: { gte: since } }, _count: true });
  const lastError = await prisma.metaStageSend.findFirst({ where: { clientId, ok: false, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, select: { error: true, createdAt: true } });
  return {
    events: STAGE_EVENTS.map((e) => ({
      name: e.name,
      sent: rows.filter((r) => r.eventName === e.name && r.ok).reduce((n, r) => n + r._count, 0),
      failed: rows.filter((r) => r.eventName === e.name && !r.ok).reduce((n, r) => n + r._count, 0),
    })),
    lastError: lastError ? { error: lastError.error, at: lastError.createdAt.toISOString() } : null,
  };
}
