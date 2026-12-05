import { timingSafeEqual } from "crypto";
import { prisma } from "./prisma";
import { decryptToken } from "./crypto";

// One ad's preview from Meta, for the Hive Brain's ads library: the ad as it
// shows in the feed, its video playable (what "Preview" shows in Ads
// Manager). Meta makes this preview to be shown on other sites, unlike a
// page's videos, which many pages don't allow to be embedded. Read-only on
// Meta. Its address is short-lived, so it's asked for when someone opens the
// ad and kept here for a while.

const GRAPH = "https://graph.facebook.com/v21.0";
const KEEP_MS = 20 * 60_000;
const MAX_KEPT = 500;

/** The placements the Brain can ask for (Meta's ad_format names). */
export const PREVIEW_FORMATS = ["MOBILE_FEED_STANDARD", "DESKTOP_FEED_STANDARD", "INSTAGRAM_STANDARD", "INSTAGRAM_STORY", "FACEBOOK_STORY_MOBILE"] as const;
export type PreviewFormat = (typeof PREVIEW_FORMATS)[number];

export type AdPreview = { src: string; width: number | null; height: number | null };

/**
 * The iframe in Meta's preview HTML → its address and size. Only a
 * facebook.com https address is accepted, so nothing else can be framed.
 */
export function previewFromBody(body: string): AdPreview | null {
  const tag = body.match(/<iframe\b[^>]*>/i)?.[0];
  if (!tag) return null;
  const raw = tag.match(/\ssrc="([^"]+)"/i)?.[1];
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.replace(/&amp;/g, "&"));
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !/(^|\.)facebook\.com$/i.test(url.hostname)) return null;
  const num = (attr: string) => {
    const v = tag.match(new RegExp(`\\s${attr}="(\\d{2,4})"`, "i"))?.[1];
    return v ? Number(v) : null;
  };
  return { src: url.toString(), width: num("width"), height: num("height") };
}

/** The Brain's x-brain-secret header against BRAIN_PREVIEW_SECRET (off when that isn't set). */
export function brainAuthorized(given: string | null) {
  const expected = process.env.BRAIN_PREVIEW_SECRET;
  if (!expected || expected.length < 32 || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const g = globalThis as unknown as { __adPreviews?: Map<string, { p: AdPreview; at: number }> };
const kept = (g.__adPreviews ??= new Map());

export class PreviewError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/** The preview for one ad, with the token of the client that owns the ad. */
export async function adPreview(adId: string, format: PreviewFormat): Promise<AdPreview> {
  const key = `${adId}:${format}`;
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.p;

  const ad = await prisma.metaAd.findFirst({ where: { adId }, select: { client: { select: { metaAccessToken: true } } } });
  if (!ad) throw new PreviewError("Hive HQ doesn't have this ad.", 404);
  if (!ad.client.metaAccessToken) throw new PreviewError("This client's Meta account isn't connected in Hive HQ.", 409);
  const token = decryptToken(ad.client.metaAccessToken);

  const res = await fetch(`${GRAPH}/${adId}/previews?ad_format=${format}&access_token=${encodeURIComponent(token)}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.error) throw new PreviewError(`Meta: ${data?.error?.message ?? `error ${res.status}`}`, 502);
  const body = data?.data?.[0]?.body;
  const p = typeof body === "string" ? previewFromBody(body) : null;
  if (!p) throw new PreviewError("Meta sent no preview for this ad.", 502);

  kept.set(key, { p, at: Date.now() });
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  return p;
}
