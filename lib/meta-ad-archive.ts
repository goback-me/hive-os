import { prisma } from "./prisma";
import { decryptToken } from "./crypto";
import { metaGetAll } from "./meta-ads";
import { sydneyDay } from "./sheet-parse";

// Each connected client's Meta numbers per AD per day (MetaAdDaily) and its
// ads' creative (MetaAd), for the Hive Brain's creative ranking and its
// "Meta says N leads, Hive HQ got M" tracking check. Read-only on Meta.
//
// Window: the last KEEP_DAYS; after the first run, from the newest stored
// day minus SETTLE_DAYS (Meta keeps re-attributing recent days). Fetched in
// CHUNK_DAYS slices so a big account's first pull doesn't time out.
const KEEP_DAYS = 120;
const SETTLE_DAYS = 3;
const CHUNK_DAYS = 30;
const GRAPH = "https://graph.facebook.com/v21.0";

const DAY = 86_400_000;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** Meta's action list → {action_type: count}. */
export function actionMap(actions: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!Array.isArray(actions)) return out;
  for (const a of actions as { action_type?: string; value?: string | number }[]) {
    if (a?.action_type) out[a.action_type] = (out[a.action_type] ?? 0) + Number(a.value ?? 0);
  }
  return out;
}

/**
 * What Meta's "Leads" column shows: `lead` is its total across lead forms and
 * the pixel. Older accounts only send the parts, so add those up instead.
 */
export function metaLeads(a: Record<string, number>): number {
  if (a.lead != null) return Math.round(a.lead);
  return Math.round((a["onsite_conversion.lead_grouped"] ?? 0) + (a["offsite_conversion.fb_pixel_lead"] ?? 0));
}

type AdDay = {
  date: string; campaignId: string; campaignName: string; adsetId: string; adsetName: string; adId: string; adName: string;
  spend: number; impressions: number; reach: number; clicks: number; linkClicks: number; leads: number; actions: Record<string, number>;
};

export async function fetchAdInsights(adAccountId: string, accessToken: string, since: string, until: string): Promise<AdDay[]> {
  const fields = "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,reach,clicks,inline_link_clicks,actions";
  const out: AdDay[] = [];
  for (let from = since; from <= until; from = addDays(from, CHUNK_DAYS)) {
    const to = addDays(from, CHUNK_DAYS - 1) < until ? addDays(from, CHUNK_DAYS - 1) : until;
    const rows = await metaGetAll(
      `${GRAPH}/${adAccountId}/insights?level=ad&fields=${fields}&time_range=${encodeURIComponent(JSON.stringify({ since: from, until: to }))}` +
        `&time_increment=1&limit=500&access_token=${encodeURIComponent(accessToken)}`
    );
    for (const r of rows) {
      const actions = actionMap(r.actions);
      out.push({
        date: r.date_start, campaignId: r.campaign_id, campaignName: r.campaign_name ?? "", adsetId: r.adset_id, adsetName: r.adset_name ?? "",
        adId: r.ad_id, adName: r.ad_name ?? "", spend: Number(r.spend ?? 0), impressions: Number(r.impressions ?? 0), reach: Number(r.reach ?? 0),
        clicks: Number(r.clicks ?? 0), linkClicks: Number(r.inline_link_clicks ?? 0), leads: metaLeads(actions), actions,
      });
    }
  }
  return out;
}

type AdInfo = { adId: string; name: string; status: string; campaignId: string | null; adsetId: string | null; thumbnailUrl: string | null; title: string | null; body: string | null; createdTime: string | null };

export async function fetchAds(adAccountId: string, accessToken: string): Promise<AdInfo[]> {
  const rows = await metaGetAll(
    `${GRAPH}/${adAccountId}/ads?fields=id,name,effective_status,campaign_id,adset_id,created_time,creative%7Bthumbnail_url,title,body%7D&limit=200&access_token=${encodeURIComponent(accessToken)}`
  );
  return rows.map((a: any) => ({
    adId: a.id, name: a.name ?? "", status: a.effective_status ?? "UNKNOWN", campaignId: a.campaign_id ?? null, adsetId: a.adset_id ?? null,
    thumbnailUrl: a.creative?.thumbnail_url ?? null, title: a.creative?.title ?? null, body: a.creative?.body ? String(a.creative.body).slice(0, 2000) : null,
    createdTime: a.created_time ?? null,
  }));
}

// `minHours` skips the run when this account was pulled more recently than that.
export async function archiveMetaAds(clientId: string, { minHours = 0 } = {}) {
  const c = await prisma.client.findUnique({ where: { id: clientId }, select: { metaAdAccountId: true, metaAccessToken: true } });
  if (!c?.metaAdAccountId || !c.metaAccessToken) return null;
  const account = c.metaAdAccountId;
  const last = await prisma.metaAdDaily.aggregate({ where: { adAccountId: account }, _max: { date: true, syncedAt: true } });
  const lastAds = await prisma.metaAd.aggregate({ where: { adAccountId: account }, _max: { syncedAt: true } });
  const lastRun = Math.max(last._max.syncedAt?.getTime() ?? 0, lastAds._max.syncedAt?.getTime() ?? 0);
  if (minHours && lastRun && Date.now() - lastRun < minHours * 3_600_000) return null;

  const today = sydneyDay(new Date());
  const oldest = addDays(today, -KEEP_DAYS);
  const since = last._max.date && addDays(last._max.date, -SETTLE_DAYS) > oldest ? addDays(last._max.date, -SETTLE_DAYS) : oldest;
  const token = decryptToken(c.metaAccessToken);
  const [rows, ads] = await Promise.all([fetchAdInsights(account, token, since, today), fetchAds(account, token)]);
  const now = new Date();

  await prisma.$transaction([
    prisma.metaAdDaily.deleteMany({ where: { adAccountId: account, date: { gte: since } } }),
    prisma.metaAdDaily.deleteMany({ where: { adAccountId: account, date: { lt: oldest } } }),
    prisma.metaAdDaily.createMany({
      data: rows.filter((r) => r.date && r.adId).map((r) => ({ clientId, adAccountId: account, ...r, syncedAt: now })),
      skipDuplicates: true,
    }),
    ...ads.map((a) =>
      prisma.metaAd.upsert({
        where: { adAccountId_adId: { adAccountId: account, adId: a.adId } },
        create: { clientId, adAccountId: account, ...a, syncedAt: now },
        update: { clientId, ...a, syncedAt: now },
      })
    ),
  ]);
  return { account, since, rows: rows.length, ads: ads.length };
}
