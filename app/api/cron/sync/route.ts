import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { cronAuthorized } from "@/lib/cron-auth";
import { freezeDueMonths } from "@/lib/kpi";
import { processWriteBacks } from "@/lib/sheet-writeback";
import { raiseReminders } from "@/lib/reminders";
import { runHealthChecks } from "@/lib/data-health";
import { runDailyJobs } from "@/lib/daily-jobs";
import { deliverSlackPosts } from "@/lib/slack";
import { recalcDueCycles } from "@/lib/buying-cycle";
import { ACTIVE_CLIENT, runCallJobs } from "@/lib/am-calls";
import { archiveMetaInsights } from "@/lib/meta-archive";
import { archiveMetaAds, saveAdImages } from "@/lib/meta-ad-archive";
import { sendStageEvents } from "@/lib/meta-capi";
import { googleAdsConfigured, syncGoogleAds } from "@/lib/google-ads";
import { runSwarmJobs } from "@/lib/swarm";

// Called by the VPS crontab every 5 min (see DEPLOYMENT.md). Public in middleware.ts —
// the x-cron-secret header is the only auth. Lead sheets sync on their own
// every-minute cron (app/api/cron/leads) — only the ones that changed; this
// runs everything else.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Month-end freeze: from the 1st, last month's Snapshot KPIs are stored in
  // MonthlyKpi as FROZEN and never recomputed. Only the last couple of
  // months are checked here (cheap every 5 min); older ones = the backfill
  // script. A failure (e.g. Meta down) just retries on the next run.
  const frozen: { client: string; months?: string[]; error?: string }[] = [];
  const clients = await prisma.client.findMany({ where: { archivedAt: null }, select: { id: true, slug: true } });
  for (const c of clients) {
    try {
      const months = await freezeDueMonths(c.id, { lookback: 2 });
      if (months.length) frozen.push({ client: c.slug, months });
    } catch (err) {
      frozen.push({ client: c.slug, error: err instanceof Error ? err.message : String(err) });
    }
  }

  // Case-study archive of every connected Meta account (lib/meta-archive.ts),
  // at most every 6 hours per account. Also catches a backfill that failed on
  // connect.
  const metaArchive: { client: string; rows?: number; error?: string }[] = [];
  const metaClients = await prisma.client.findMany({ where: { metaAccessToken: { not: null }, archivedAt: null }, select: { id: true, slug: true } });
  for (const c of metaClients) {
    try {
      const r = await archiveMetaInsights(c.id, { minHours: 6 });
      if (r) metaArchive.push({ client: c.slug, rows: r.rows });
    } catch (err) {
      metaArchive.push({ client: c.slug, error: err instanceof Error ? err.message : String(err) });
    }
  }

  // Ad-level numbers + creative (lib/meta-ad-archive.ts), every 6 hours per
  // account; and lead stages sent back to Meta for clients that switched it
  // on (lib/meta-capi.ts), every run.
  const metaAds: { client: string; rows?: number; ads?: number; error?: string }[] = [];
  const metaStages: { client: string; result?: unknown; error?: string }[] = [];
  const adImages: { client: string; saved?: number; error?: string }[] = [];
  const adsStart = Date.now();
  for (const c of metaClients) {
    try {
      // At most ~90s of ad pulls a run (a first 120-day pull is slow); the
      // rest catch up on the next runs.
      const r = Date.now() - adsStart < 90_000 ? await archiveMetaAds(c.id, { minHours: 6 }) : null;
      if (r) metaAds.push({ client: c.slug, rows: r.rows, ads: r.ads });
    } catch (err) {
      metaAds.push({ client: c.slug, error: err instanceof Error ? err.message : String(err) });
    }
    try {
      // Saved copies of the ads' pictures (Meta's links expire): a few per
      // client every run, until each spent ad has one.
      const n = Date.now() - adsStart < 110_000 ? await saveAdImages(c.id, { max: 12, budgetMs: 10_000 }) : 0;
      if (n) adImages.push({ client: c.slug, saved: n });
    } catch (err) {
      adImages.push({ client: c.slug, error: err instanceof Error ? err.message : String(err) });
    }
    try {
      const r = await sendStageEvents(c.id);
      if (r) metaStages.push({ client: c.slug, result: r });
    } catch (err) {
      metaStages.push({ client: c.slug, error: err instanceof Error ? err.message : String(err) });
    }
  }

  // Google Ads spend for every connected account (lib/google-ads.ts), at most
  // hourly per client — reports read these synced rows.
  const googleAds: { client: string; rows?: number; error?: string }[] = [];
  if (googleAdsConfigured()) {
    const gClients = await prisma.client.findMany({ where: { googleAdsMode: "api", googleAdsCustomerId: { not: null }, archivedAt: null }, select: { id: true, slug: true } });
    for (const c of gClients) {
      try {
        const r = await syncGoogleAds(c.id, { minHours: 1 });
        if (r) googleAds.push({ client: c.slug, rows: r.rows });
      } catch (err) {
        googleAds.push({ client: c.slug, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  // HQ → sheet status write-back (max 50 cells a minute). Gets what's left
  // of the run's time; anything still queued goes on the next run.
  const writeBack = await processWriteBacks({ maxMs: 120_000 }).catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));

  // Data health for clients with no sheet (a sync already checked the rest).
  const sheetless = await prisma.client.findMany({ where: { ...ACTIVE_CLIENT, clientSheet: null }, select: { id: true } });
  for (const c of sheetless) await runHealthChecks(c.id).catch((err) => console.error("Health checks failed:", err));

  // Each client's buying cycle, relearned on the 1st of the month — before
  // the reminders, which are scheduled from it.
  const cycles = await recalcDueCycles().catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));

  // From 9am Sydney: "needs your update" reminders (deduped per lead and step
  // by LeadReminder, so every run is fine).
  const reminders = await raiseReminders().catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));

  // From 8am Sydney, once a day: Slack digests + weekly ClickUp tasks. Then
  // send whatever Slack posts are queued (events from the syncs above, too).
  // Account-manager calls: book everyone's next call, then the +24h / +72h
  // "how did it go?" reminders (each sent once — lib/am-calls.ts).
  const meetings = await runCallJobs().catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));

  const daily = await runDailyJobs().catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));
  const slack = await deliverSlackPosts().catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));

  // SWARRM accounts still being set up, and each client's daily funnel test.
  // Last, so a slow client page never holds up the posts and reminders above.
  const swarm = await runSwarmJobs().catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));

  return NextResponse.json({ frozen, metaArchive, metaAds, adImages, metaStages, googleAds, writeBack, cycles, reminders, meetings, daily, slack, swarm });
}
