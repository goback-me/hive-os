import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { liveAtSql, milestoneSql, quoteAtSql, wonAtSql } from "./milestones";
import { getMetaAllCampaigns, metaDays } from "./meta-ads";
import { googleCampaignSpend, isGoogleCampaignId } from "./google-ads";
import { archivedCampaignSpend, archivedThrough, clampRange, counted, getReportingScope, type Range, type ScopeCampaign } from "./reporting-scope";
import type { ReportVisibility } from "./report-visibility";
import type { ClientTypeValue } from "./client-terms";

// Ads tab: per-campaign results for a period. Every lead, live transfer,
// booking, quote and sale is credited to the campaign that generated the
// lead, and counted when it happened (lib/milestones.ts) — so "Maximum"
// gives lifetime campaign totals and a month gives that month's activity.
// Revenue = won job values, dated by the won date. Only included campaigns
// get a row (lib/reporting-scope.ts); leads from campaigns that aren't in the
// ad account (or have none) get their own rows, "Unattributed" for blanks;
// leads from excluded campaigns are left out, like those campaigns' spend.

export type CampaignRow = {
  name: string;
  status: string | null; // "Active" / "Paused" from Meta; null for a non-ad source
  // Which ad platform the spend is from — campaigns sharing a name on both
  // platforms are one row (leads are matched by name), marked "Meta + Google".
  platform?: "Meta" | "Google" | "Meta + Google" | null;
  spend: number | null;
  leads: number;
  liveTransfers: number;
  bookings: number;
  quotes: number;
  sales: number;
  revenue: number;
  costPerLead: number | null;
  costPerLiveTransfer: number | null;
  costPerQuote: number | null;
  costPerSale: number | null;
};

export type AdsReport = {
  source: "meta" | "manual";
  // Meta spend from the saved history (lib/meta-archive.ts) — covers up to
  // `archivedThrough` (a "YYYY-MM-DD" ad-account day).
  archived: boolean;
  archivedThrough: string | null;
  spendAllTime: boolean; // manual campaigns: their spend has no dates
  startDate: string | null;
  tabs: string[]; // the client's sheet tabs when there's more than one
  tab: string | null; // the tab this report is narrowed to
  cards: { spend: number | null; leads: number; costPerLead: number | null; quotes: number; sales: number };
  // The cards' spend split by ad platform (counted campaigns only); null =
  // not ad-platform spend, or cost hidden from this viewer.
  spendByPlatform: { meta: number; google: number } | null;
  rows: CampaignRow[];
  totals: CampaignRow;
  campaigns: (ScopeCampaign & { spend: number })[] | null; // coach only — every campaign, for the include/exclude ticks
  costHidden: boolean; // CLIENT without cost metrics — spend/cost left out
  clientSeesCost: boolean;
  clientType: ClientTypeValue; // TRADE → "Onsite quote" / "Job won" wording
};

type Activity = { campaign: string; leads: bigint; live: bigint; booked: bigint; quotes: bigint; sales: bigint; revenue: unknown };

const UNATTRIBUTED = "Unattributed";
const key = (name: string) => name.toLowerCase().trim();
const per = (spend: number | null, n: number) => (spend != null && n > 0 ? spend / n : null);
const statusLabel = (s: string) => (s === "ACTIVE" ? "Active" : /PAUSED/.test(s) ? "Paused" : s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " "));

function row(name: string, status: string | null, spend: number | null, a?: Omit<CampaignRow, "name" | "status" | "spend" | "costPerLead" | "costPerLiveTransfer" | "costPerQuote" | "costPerSale">): CampaignRow {
  const c = a ?? { leads: 0, liveTransfers: 0, bookings: 0, quotes: 0, sales: 0, revenue: 0 };
  return {
    name,
    status,
    spend,
    ...c,
    costPerLead: per(spend, c.leads),
    costPerLiveTransfer: per(spend, c.liveTransfers),
    costPerQuote: per(spend, c.quotes),
    costPerSale: per(spend, c.sales),
  };
}

export async function getAdsReport(clientId: string, requested: Range, viewer: { role: "COACH" | "CLIENT" }, visibility: ReportVisibility, now = new Date(), tab: string | null = null): Promise<AdsReport> {
  const scope = await getReportingScope(clientId, { tab });
  const range = clampRange(requested, scope.startDate);
  const since = scope.startDate ?? new Date(0);
  const from = range.from ?? since;
  const to = range.to ?? now;
  const empty = from >= to; // the period ends before the start date

  const [activity, client] = await Promise.all([
    prisma.$queryRaw<Activity[]>`
      WITH l AS (
        -- Blank, "-" and an unfilled ad template ("{{campaign.name}}") are all "no campaign".
        SELECT id, "createdAt", stage, value, "hiveStatusRaw", "prospectStatusRaw",
          CASE WHEN TRIM(COALESCE(campaign, '')) IN ('', '-') OR campaign LIKE '{{%' THEN ${UNATTRIBUTED} ELSE TRIM(campaign) END AS campaign
        FROM "Lead" WHERE "clientId" = ${clientId} AND "deletedAt" IS NULL AND "createdAt" >= ${since}
          ${scope.tab ? Prisma.sql`AND "sheetTab" = ${scope.tab}` : Prisma.empty}
      ), m AS (
        SELECT l.campaign, l."createdAt" AS opt_in, l.value,
          ${liveAtSql()} AS live,
          ${milestoneSql("CONSULT_BOOKED")} AS booked,
          ${quoteAtSql()} AS quote,
          CASE WHEN l.stage = 'WON' THEN ${wonAtSql()} END AS won
        FROM l
      )
      SELECT campaign,
        COUNT(*) FILTER (WHERE opt_in >= ${from} AND opt_in < ${to}) AS leads,
        COUNT(*) FILTER (WHERE live >= ${from} AND live < ${to}) AS live,
        COUNT(*) FILTER (WHERE booked >= ${from} AND booked < ${to}) AS booked,
        COUNT(*) FILTER (WHERE quote >= ${from} AND quote < ${to}) AS quotes,
        COUNT(*) FILTER (WHERE won >= ${from} AND won < ${to}) AS sales,
        COALESCE(SUM(value) FILTER (WHERE won >= ${from} AND won < ${to}), 0) AS revenue
      FROM m GROUP BY campaign
    `,
    prisma.client.findUnique({ where: { id: clientId }, select: { metaAdAccountId: true, metaAccessToken: true } }),
  ]);

  // Spend per campaign for the period — Meta's live numbers, else the saved
  // Meta history (disconnected / Meta failing), else the manual rows
  // (all-time, no dates). Google Ads campaigns add their synced spend.
  let source: AdsReport["source"] = "manual";
  let archived = false;
  let campaigns: (ScopeCampaign & { spend: number })[] = scope.manual.map((c) => ({ ...c, spend: scope.manualSpend.get(c.id) ?? 0 }));
  if (scope.source === "meta") {
    const hasMeta = scope.campaigns.some((c) => !isGoogleCampaignId(c.id));
    let spend: Map<string, number> | null = hasMeta ? null : new Map<string, number>();
    if (hasMeta && !scope.archived && client?.metaAdAccountId && client.metaAccessToken) {
      const meta = await getMetaAllCampaigns(client.metaAdAccountId, client.metaAccessToken, empty ? undefined : range).catch(() => null);
      if (meta) spend = new Map(meta.map((c) => [c.id, c.spend]));
    }
    if (!spend && hasMeta) {
      const saved = await archivedCampaignSpend(clientId, range);
      if (saved) {
        spend = new Map<string, number>();
        for (const s of saved) spend.set(s.campaignId, (spend.get(s.campaignId) ?? 0) + s.spend);
        archived = true;
      }
    }
    if (spend && !empty && scope.campaigns.some((c) => isGoogleCampaignId(c.id))) {
      const { since, until } = metaDays(range);
      for (const g of await googleCampaignSpend(clientId, since, until)) spend.set(g.campaignId, (spend.get(g.campaignId) ?? 0) + g.spend);
    }
    if (spend) {
      source = "meta";
      campaigns = scope.campaigns.map((c) => ({ ...c, spend: empty ? 0 : spend!.get(c.id) ?? 0 }));
    }
  }

  const byName = new Map(
    activity.map((a) => [
      key(a.campaign),
      {
        leads: Number(a.leads),
        liveTransfers: Number(a.live),
        bookings: Number(a.booked),
        quotes: Number(a.quotes),
        sales: Number(a.sales),
        revenue: Number(a.revenue ?? 0),
      },
    ])
  );
  // Narrowed to a tab, a campaign of another tab with leads on this one shows
  // as a row without spend (its spend belongs to its own tab).
  const known = new Set(campaigns.filter((c) => !scope.tab || c.tab === scope.tab || !c.included).map((c) => key(c.name)));

  const rows: CampaignRow[] = [];
  // One row per campaign name — leads are matched by name, so two campaigns
  // with the same name (e.g. one on Meta, one on Google) share their leads
  // and add up their spend instead of counting the leads twice.
  const grouped = new Map<string, { name: string; spend: number; statuses: string[]; meta: boolean; google: boolean }>();
  for (const c of campaigns.filter((x) => counted(scope, x))) {
    const g = grouped.get(key(c.name)) ?? { name: c.name, spend: 0, statuses: [], meta: false, google: false };
    g.spend += c.spend;
    g.statuses.push(c.status);
    if (source === "meta") isGoogleCampaignId(c.id) ? (g.google = true) : (g.meta = true);
    grouped.set(key(c.name), g);
  }
  for (const g of Array.from(grouped.values())) {
    const a = byName.get(key(g.name));
    if (!g.spend && !a) continue; // nothing in this period
    const status = source === "meta" ? statusLabel(g.statuses.includes("ACTIVE") ? "ACTIVE" : g.statuses[0]) : null;
    const platform = g.meta && g.google ? "Meta + Google" : g.google ? "Google" : g.meta ? "Meta" : null;
    rows.push({ ...row(g.name, status, g.spend, a), platform });
  }
  // Lead sources with no campaign in the ad account (incl. blanks).
  for (const a of activity) {
    if (known.has(key(a.campaign))) continue;
    rows.push(row(a.campaign, null, null, byName.get(key(a.campaign))));
  }
  rows.sort((x, y) => Number(x.name === UNATTRIBUTED) - Number(y.name === UNATTRIBUTED) || (y.spend ?? -1) - (x.spend ?? -1) || y.leads - x.leads);

  const sum = (k: keyof Pick<CampaignRow, "leads" | "liveTransfers" | "bookings" | "quotes" | "sales" | "revenue">) => rows.reduce((s, r) => s + r[k], 0);
  const spendRows = rows.filter((r) => r.spend != null);
  const totalSpend = spendRows.length || campaigns.some((c) => counted(scope, c)) ? spendRows.reduce((s, r) => s + (r.spend ?? 0), 0) : null;
  const totals = row("All campaigns", null, totalSpend, {
    leads: sum("leads"),
    liveTransfers: sum("liveTransfers"),
    bookings: sum("bookings"),
    quotes: sum("quotes"),
    sales: sum("sales"),
    revenue: sum("revenue"),
  });

  const isCoach = viewer.role === "COACH";
  const costHidden = !isCoach && !visibility.showCostMetrics;
  const strip = (r: CampaignRow): CampaignRow =>
    costHidden ? { ...r, spend: null, costPerLead: null, costPerLiveTransfer: null, costPerQuote: null, costPerSale: null } : r;

  return {
    source,
    archived,
    archivedThrough: archived ? await archivedThrough(clientId) : null,
    spendAllTime: source === "manual",
    startDate: scope.startDate?.toISOString() ?? null,
    tabs: scope.tabs,
    tab: scope.tab,
    cards: {
      spend: costHidden ? null : totals.spend,
      leads: totals.leads,
      costPerLead: costHidden ? null : totals.costPerLead,
      quotes: totals.quotes,
      sales: totals.sales,
    },
    spendByPlatform:
      costHidden || source !== "meta"
        ? null
        : campaigns
            .filter((c) => counted(scope, c))
            .reduce((t, c) => (isGoogleCampaignId(c.id) ? { ...t, google: t.google + c.spend } : { ...t, meta: t.meta + c.spend }), { meta: 0, google: 0 }),
    rows: rows.map(strip),
    totals: strip(totals),
    campaigns: isCoach ? campaigns : null,
    costHidden,
    clientSeesCost: visibility.showCostMetrics,
    clientType: (await prisma.client.findUnique({ where: { id: clientId }, select: { clientType: true } }))?.clientType ?? "OTHER",
  };
}
