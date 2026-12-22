import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { decryptToken } from "./crypto";
import { metaGetAll } from "./meta-ads";
import { sydneyDay } from "./sheet-parse";
import { parseCreative, imageSource, type Creative } from "./meta-creative";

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

// Video watching, kept in `actions` beside Meta's own 3-second `video_view`: ThruPlays (15 seconds, or the
// whole video if shorter) and plays reaching 25/50/75/95%. The Hive Brain's Swarm Agent reads them for an
// ad's hold rate (ThruPlays per 3-second play).
const VIDEO_FIELDS: Record<string, string> = {
  video_thruplay_watched_actions: "video_thruplay",
  video_p25_watched_actions: "video_p25",
  video_p50_watched_actions: "video_p50",
  video_p75_watched_actions: "video_p75",
  video_p95_watched_actions: "video_p95",
};

export async function fetchAdInsights(adAccountId: string, accessToken: string, since: string, until: string): Promise<AdDay[]> {
  const base = "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,reach,clicks,inline_link_clicks,actions";
  const out: AdDay[] = [];
  for (let from = since; from <= until; from = addDays(from, CHUNK_DAYS)) {
    const to = addDays(from, CHUNK_DAYS - 1) < until ? addDays(from, CHUNK_DAYS - 1) : until;
    const get = (fields: string) =>
      metaGetAll(
        `${GRAPH}/${adAccountId}/insights?level=ad&fields=${fields}&time_range=${encodeURIComponent(JSON.stringify({ since: from, until: to }))}` +
          `&time_increment=1&limit=500&access_token=${encodeURIComponent(accessToken)}`
      );
    // The video fields are extras: if Meta ever refuses them, spend and leads still sync without them.
    const rows = await get(`${base},${Object.keys(VIDEO_FIELDS).join(",")}`).catch((e) => {
      console.warn(`[meta-ad-archive] ${adAccountId}: video fields refused (${e instanceof Error ? e.message : e}); pulling without them`);
      return get(base);
    });
    for (const r of rows) {
      const actions = actionMap(r.actions);
      for (const [field, key] of Object.entries(VIDEO_FIELDS)) {
        const n = Object.values(actionMap(r[field])).reduce((a, b) => a + b, 0);
        if (n) actions[key] = n;
      }
      out.push({
        date: r.date_start, campaignId: r.campaign_id, campaignName: r.campaign_name ?? "", adsetId: r.adset_id, adsetName: r.adset_name ?? "",
        adId: r.ad_id, adName: r.ad_name ?? "", spend: Number(r.spend ?? 0), impressions: Number(r.impressions ?? 0), reach: Number(r.reach ?? 0),
        clicks: Number(r.clicks ?? 0), linkClicks: Number(r.inline_link_clicks ?? 0), leads: metaLeads(actions), actions,
      });
    }
  }
  return out;
}

type AdInfo = { adId: string; name: string; status: string; campaignId: string | null; adsetId: string | null; createdTime: string | null; previewUrl: string | null } & Omit<Creative, "variants"> & { variants: Creative["variants"] | undefined };

const BASE_AD_FIELDS = "id,name,effective_status,campaign_id,adset_id,created_time";
// Thumbnails come at 64px unless sized; 600px fills a library card.
const RICH_CREATIVE =
  "creative.thumbnail_width(600).thumbnail_height(600){id,thumbnail_url,image_url,title,body,call_to_action_type,video_id,object_type,object_story_spec,asset_feed_spec,effective_object_story_id}";

export async function fetchAds(adAccountId: string, accessToken: string): Promise<AdInfo[]> {
  const url = (fields: string) => `${GRAPH}/${adAccountId}/ads?fields=${encodeURIComponent(fields)}&limit=200&access_token=${encodeURIComponent(accessToken)}`;
  let rows: any[];
  try {
    rows = await metaGetAll(url(`${BASE_AD_FIELDS},preview_shareable_link,${RICH_CREATIVE}`));
  } catch {
    // If Meta refuses the fuller request, keep what worked before: small thumbnail, title, body.
    rows = await metaGetAll(url(`${BASE_AD_FIELDS},creative{id,thumbnail_url,title,body}`));
  }
  return rows.map((a: any) => {
    const c = parseCreative(a.creative);
    return {
      adId: a.id, name: a.name ?? "", status: a.effective_status ?? "UNKNOWN", campaignId: a.campaign_id ?? null, adsetId: a.adset_id ?? null,
      createdTime: a.created_time ?? null, previewUrl: typeof a.preview_shareable_link === "string" ? a.preview_shareable_link : null,
      ...c, body: c.body ? c.body.slice(0, 2000) : null, variants: c.variants ?? undefined,
    };
  });
}

const IMAGE_MAX_BYTES = 2_000_000;

/**
 * Saves a copy of each spent ad's picture (Meta's links expire). A few per
 * run, newest spend first, within a time budget; re-fetched when an ad's
 * creative changes. Returns how many were saved.
 */
export async function saveAdImages(clientId: string, { max = 12, budgetMs = 15_000 } = {}) {
  const c = await prisma.client.findUnique({ where: { id: clientId }, select: { metaAdAccountId: true } });
  if (!c?.metaAdAccountId) return 0;
  const account = c.metaAdAccountId;
  const [ads, saved, spent] = await Promise.all([
    prisma.metaAd.findMany({ where: { adAccountId: account }, select: { adId: true, creativeId: true, thumbnailUrl: true, imageUrl: true } }),
    prisma.metaAdImage.findMany({ where: { adAccountId: account }, select: { adId: true, creativeId: true } }),
    prisma.metaAdDaily.groupBy({ by: ["adId"], where: { adAccountId: account, spend: { gt: 0 } }, _max: { date: true } }),
  ]);
  const have = new Map(saved.map((x) => [x.adId, x.creativeId]));
  const lastSpend = new Map(spent.map((x) => [x.adId, x._max.date ?? ""]));
  const todo = ads
    .filter((a) => lastSpend.has(a.adId) && imageSource(a) && (!have.has(a.adId) || (a.creativeId && have.get(a.adId) !== a.creativeId)))
    .sort((a, b) => (lastSpend.get(b.adId)! > lastSpend.get(a.adId)! ? 1 : -1))
    .slice(0, max);
  const start = Date.now();
  let n = 0;
  for (const a of todo) {
    if (Date.now() - start > budgetMs) break;
    try {
      const res = await fetch(imageSource(a)!, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !type.startsWith("image/")) continue;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!bytes.length || bytes.length > IMAGE_MAX_BYTES) continue;
      await prisma.metaAdImage.upsert({
        where: { adAccountId_adId: { adAccountId: account, adId: a.adId } },
        create: { clientId, adAccountId: account, adId: a.adId, creativeId: a.creativeId, contentType: type.split(";")[0], bytes, fetchedAt: new Date() },
        update: { clientId, creativeId: a.creativeId, contentType: type.split(";")[0], bytes, fetchedAt: new Date() },
      });
      n++;
    } catch {
      // An expired or slow link: the next ads sync refreshes it, and a later run tries again.
    }
  }
  return n;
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
        create: { clientId, adAccountId: account, ...a, variants: a.variants ?? Prisma.DbNull, syncedAt: now },
        update: { clientId, ...a, variants: a.variants ?? Prisma.DbNull, syncedAt: now },
      })
    ),
  ]);
  return { account, since, rows: rows.length, ads: ads.length };
}
