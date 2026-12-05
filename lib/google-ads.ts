import { prisma } from "./prisma";
import { getAdminGoogleConnection, getValidAccessToken, googleFetch } from "./google-sheets";
import { sydneyDay } from "./sheet-parse";

// Google Ads gets in two ways (Client.googleAdsMode):
//  - "api": read through the one Hive Google account (GoogleAccountConnection)
// — the same login that reads the lead sheets, with the Google Ads scope added.
// A coach picks each client's ad account from the accounts that login can see
// (directly, or under a manager account). Spend is synced into GoogleAdInsight
// per campaign per day — on connect, then by the cron — and reports read those
// rows; nothing in reporting calls Google live.
//  - "script": a Google Ads Script in the client's own account posts the same
//    rows to /api/google-ads/ingest (lib/google-ads-script.ts) — no developer
//    token needed, so it works before API access is approved.
// Both land in the same tables via saveGoogleAdsData, kept apart from Meta's
// (MetaAdInsight) and with "gads:"-prefixed campaign ids.
//
// Needs GOOGLE_ADS_DEVELOPER_TOKEN (manager account → Admin → API Center).
// GOOGLE_ADS_LOGIN_CUSTOMER_ID (optional) = Hive's manager account id: client
// accounts under it are reached through it.

export const ADWORDS_SCOPE = "https://www.googleapis.com/auth/adwords";
const API_VERSION = process.env.GOOGLE_ADS_API_VERSION || "v26";
const API = `https://googleads.googleapis.com/${API_VERSION}`;

// Campaign ids in the reporting scope are prefixed so they can't clash with
// Meta's — and AdCampaign.metaCampaignId holds them as-is for coach overrides.
export const GADS_PREFIX = "gads:";
export const gadsId = (campaignId: string) => `${GADS_PREFIX}${campaignId}`;
export const isGoogleCampaignId = (id: string) => id.startsWith(GADS_PREFIX);

// Google only re-attributes conversions, but cost can still settle for a day
// or two — each top-up re-pulls the last few days.
const SETTLE_DAYS = 3;
const HISTORY_DAYS = 37 * 30; // first sync: same window as the Meta archive

// The window the next sync should cover: from the newest stored day minus
// SETTLE_DAYS (or ~37 months back the first time) to today, Sydney days.
export async function nextSyncWindow(customerId: string) {
  const last = await prisma.googleAdInsight.aggregate({ where: { customerId }, _max: { date: true } });
  const since = last._max.date
    ? new Date(Date.parse(`${last._max.date}T00:00:00Z`) - SETTLE_DAYS * 86_400_000).toISOString().slice(0, 10)
    : sydneyDay(new Date(Date.now() - HISTORY_DAYS * 86_400_000));
  return { since, until: sydneyDay(new Date()) };
}

export type GoogleAdsDay = { campaignId: string; campaignName: string; date: string; spend: number; impressions: number; clicks: number };
export type GoogleAdsCampaignInfo = { id: string; name: string; status: string; startedAt: string | null };

// Replaces one account's rows for [since, until] (inclusive days) and updates
// its campaign list — the API sync and the script both end here.
export async function saveGoogleAdsData(
  clientId: string,
  customerId: string,
  { since, until, rows, campaigns }: { since: string; until: string; rows: GoogleAdsDay[]; campaigns: GoogleAdsCampaignInfo[] }
) {
  const now = new Date();
  const kept = rows.filter((r) => r.date >= since && r.date <= until && (r.spend || r.impressions || r.clicks));
  await prisma.$transaction([
    prisma.googleAdInsight.deleteMany({ where: { customerId, date: { gte: since, lte: until } } }),
    prisma.googleAdInsight.createMany({ data: kept.map((r) => ({ ...r, clientId, customerId, syncedAt: now })), skipDuplicates: true }),
    // The list only grows — a campaign removed in Google Ads keeps its last row.
    ...campaigns.map((x) =>
      prisma.googleAdCampaign.upsert({
        where: { customerId_campaignId: { customerId, campaignId: x.id } },
        create: { clientId, customerId, campaignId: x.id, name: x.name, status: x.status, startedAt: x.startedAt, syncedAt: now },
        update: { clientId, name: x.name, status: x.status, startedAt: x.startedAt, syncedAt: now },
      })
    ),
    prisma.client.update({ where: { id: clientId }, data: { googleAdsSyncedAt: now, googleAdsSyncError: null } }),
  ]);
  return kept.length;
}

export const digits = (id: string | null | undefined) => (id ?? "").replace(/\D/g, "");
export const formatCustomerId = (id: string) => {
  const d = digits(id);
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : d;
};

export const googleAdsConfigured = () => !!process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
export const hasAdsScope = (conn: { scope: string | null } | null) => !!conn?.scope?.split(" ").includes(ADWORDS_SCOPE);

// Why Google Ads can't be used right now, for the UI — null = ready.
export async function googleAdsBlocker(): Promise<string | null> {
  if (!googleAdsConfigured()) return "GOOGLE_ADS_DEVELOPER_TOKEN isn't set on the server yet.";
  const conn = await getAdminGoogleConnection();
  if (!conn) return "No Google account is connected — an admin connects it on the Leads page.";
  if (!hasAdsScope(conn)) return "The Google account was connected before Google Ads was added — an admin needs to reconnect Google on the Leads page.";
  return null;
}

function errorMessage(data: any, status: number): string {
  const e = Array.isArray(data) ? data[0]?.error : data?.error;
  const detail = e?.details?.find((d: any) => d?.errors?.length)?.errors?.[0]?.message;
  return detail || e?.message || `Google Ads returned ${status}`;
}

async function adsFetch(path: string, { loginCustomerId, body }: { loginCustomerId?: string | null; body?: unknown } = {}) {
  const token = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  if (!token) throw new Error("GOOGLE_ADS_DEVELOPER_TOKEN is not set");
  const headers: Record<string, string> = { "developer-token": token };
  if (loginCustomerId) headers["login-customer-id"] = digits(loginCustomerId);
  if (body) headers["Content-Type"] = "application/json";
  const res = await googleFetch(await getValidAccessToken(), `${API}/${path}`, {
    method: body ? "POST" : "GET",
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(errorMessage(data, res.status));
  return data;
}

// A GAQL query, every row (searchStream sends them all in one response).
export async function gaql(customerId: string, query: string, loginCustomerId?: string | null): Promise<any[]> {
  const batches = await adsFetch(`customers/${digits(customerId)}/googleAds:searchStream`, { loginCustomerId, body: { query } });
  return (Array.isArray(batches) ? batches : [batches]).flatMap((b: any) => b?.results ?? []);
}

export type GoogleAdsAccount = { id: string; name: string; loginCustomerId: string | null; currency: string | null; manager: string | null };

// Every ad account the Hive Google login can read: the ones it has direct
// access to, plus every account under any manager account it can see.
// Manager accounts themselves have no campaigns, so they're left out.
export async function listGoogleAdsAccounts(): Promise<GoogleAdsAccount[]> {
  const { resourceNames = [] } = await adsFetch("customers:listAccessibleCustomers");
  const ids: string[] = resourceNames.map((r: string) => r.split("/")[1]).filter(Boolean);
  const preferred = digits(process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID);
  const out = new Map<string, GoogleAdsAccount>();

  await Promise.all(
    ids.map(async (id) => {
      const [self] = await gaql(id, "SELECT customer.id, customer.descriptive_name, customer.manager, customer.currency_code FROM customer LIMIT 1").catch(() => []);
      if (!self) return; // cancelled / no longer accessible
      if (!self.customer?.manager) {
        if (!out.has(id)) out.set(id, { id, name: self.customer?.descriptiveName || formatCustomerId(id), loginCustomerId: null, currency: self.customer?.currencyCode ?? null, manager: null });
        return;
      }
      const children = await gaql(
        id,
        "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.status FROM customer_client WHERE customer_client.manager = FALSE AND customer_client.status = 'ENABLED'",
        id
      ).catch(() => []);
      for (const c of children) {
        const childId = String(c.customerClient?.id ?? "");
        if (!childId) continue;
        const existing = out.get(childId);
        // Direct access needs no manager; otherwise prefer Hive's own manager account.
        if (existing && (existing.loginCustomerId === null || existing.loginCustomerId === preferred)) continue;
        out.set(childId, { id: childId, name: c.customerClient?.descriptiveName || formatCustomerId(childId), loginCustomerId: id, currency: c.customerClient?.currencyCode ?? null, manager: self.customer?.descriptiveName || formatCustomerId(id) });
      }
    })
  );
  return Array.from(out.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export const STATUS: Record<string, string> = { ENABLED: "ACTIVE", PAUSED: "PAUSED", REMOVED: "REMOVED" };

async function campaignList(customerId: string, login: string | null) {
  // start_date_time is "yyyy-MM-dd HH:mm:ss"; older API versions call it start_date.
  for (const field of ["start_date_time", "start_date"]) {
    try {
      const rows = await gaql(customerId, `SELECT campaign.id, campaign.name, campaign.status, campaign.${field} FROM campaign`, login);
      return rows.map((r: any) => {
        const start = r.campaign?.startDateTime ?? r.campaign?.startDate ?? null;
        return { id: String(r.campaign.id), name: r.campaign.name ?? "", status: STATUS[r.campaign.status] ?? r.campaign.status ?? "UNKNOWN", startedAt: start ? String(start).slice(0, 10) : null };
      });
    } catch (e) {
      if (field === "start_date" || !/start_date/i.test(e instanceof Error ? e.message : "")) throw e;
    }
  }
  return [];
}

// Pulls a client's Google Ads spend into GoogleAdInsight (per campaign per day)
// and the campaign list into GoogleAdCampaign. First run = ~37 months; after
// that, from the newest stored day minus SETTLE_DAYS. `minHours` skips the run
// when it synced more recently than that. Records the outcome on the client.
export async function syncGoogleAds(clientId: string, { minHours = 0 } = {}) {
  const c = await prisma.client.findUnique({ where: { id: clientId }, select: { googleAdsCustomerId: true, googleAdsLoginCustomerId: true, googleAdsSyncedAt: true, googleAdsMode: true } });
  if (!c?.googleAdsCustomerId || c.googleAdsMode !== "api") return null; // script clients send their own data
  if (minHours && c.googleAdsSyncedAt && Date.now() - c.googleAdsSyncedAt.getTime() < minHours * 3_600_000) return null;
  const customerId = c.googleAdsCustomerId;
  const login = c.googleAdsLoginCustomerId;

  try {
    const { since, until } = await nextSyncWindow(customerId);
    const [rows, campaigns] = await Promise.all([
      gaql(
        customerId,
        `SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks FROM campaign WHERE segments.date BETWEEN '${since}' AND '${until}'`,
        login
      ),
      campaignList(customerId, login),
    ]);
    const saved = await saveGoogleAdsData(clientId, customerId, {
      since,
      until,
      campaigns,
      rows: rows.map((r: any) => ({
        campaignId: String(r.campaign.id),
        campaignName: r.campaign.name ?? "",
        date: r.segments.date as string,
        spend: Math.round(Number(r.metrics?.costMicros ?? 0) / 10_000) / 100,
        impressions: Number(r.metrics?.impressions ?? 0),
        clicks: Number(r.metrics?.clicks ?? 0),
      })),
    });
    return { customerId, since, rows: saved, campaigns: campaigns.length };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await prisma.client.update({ where: { id: clientId }, data: { googleAdsSyncError: message.slice(0, 500) } }).catch(() => {});
    throw e;
  }
}

// ── What reports read (lib/reporting-scope.ts, lib/campaign-report.ts) ──────
// The connected account's rows; once disconnected, every account the client
// ever had (its saved history), so past spend survives a disconnect.
async function accountFilter(clientId: string) {
  const c = await prisma.client.findUnique({ where: { id: clientId }, select: { googleAdsCustomerId: true } });
  return c?.googleAdsCustomerId ? { clientId, customerId: c.googleAdsCustomerId } : { clientId };
}

export async function googleCampaignList(clientId: string) {
  const rows = await prisma.googleAdCampaign.findMany({ where: await accountFilter(clientId), select: { campaignId: true, name: true, status: true, startedAt: true } });
  return rows.map((c) => ({ id: gadsId(c.campaignId), name: c.name, status: c.status, startedAt: c.startedAt }));
}

// Inclusive "YYYY-MM-DD" bounds (same Sydney days as metaDays).
export async function googleCampaignSpend(clientId: string, since?: string, until?: string) {
  const rows = await prisma.googleAdInsight.groupBy({
    by: ["campaignId", "campaignName"],
    where: { ...(await accountFilter(clientId)), date: { ...(since ? { gte: since } : {}), ...(until ? { lte: until } : {}) } },
    _sum: { spend: true },
  });
  return rows.map((r) => ({ campaignId: gadsId(r.campaignId), campaignName: r.campaignName, spend: Number(r._sum.spend ?? 0) }));
}

export async function googleDailySpend(clientId: string, since?: string, until?: string) {
  const rows = await prisma.googleAdInsight.findMany({
    where: { ...(await accountFilter(clientId)), date: { ...(since ? { gte: since } : {}), ...(until ? { lte: until } : {}) } },
    select: { campaignId: true, date: true, spend: true },
  });
  return rows.map((r) => ({ campaignId: gadsId(r.campaignId), date: r.date, spend: Number(r.spend) }));
}
