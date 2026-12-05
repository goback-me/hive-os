// Turns a Meta ad's creative (as the Marketing API returns it) into what the
// ads library shows. Ads keep their wording in different places: plain fields
// (title, body), the post spec (object_story_spec: link_data for image/link
// ads, video_data for video ads) or, for dynamic / Advantage+ creative, the
// asset feed (asset_feed_spec) with several headlines and texts.

export type Creative = {
  creativeId: string | null;
  thumbnailUrl: string | null;
  imageUrl: string | null;
  videoId: string | null;
  objectType: string | null;
  title: string | null;
  body: string | null;
  cta: string | null;
  linkUrl: string | null;
  formId: string | null;
  postId: string | null;
  variants: { titles: string[]; bodies: string[] } | null;
};

const str = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : null);
const texts = (list: unknown) =>
  Array.isArray(list) ? [...new Set(list.map((t) => str((t as { text?: unknown })?.text)).filter((t): t is string => !!t))] : [];
// Instant-form ads carry a placeholder link (fb.me / facebook.com/…); that's not a landing page.
const realLink = (u: string | null) => (u && !/^https?:\/\/(www\.)?(fb\.me|facebook\.com|m\.facebook\.com)\b/i.test(u) ? u : null);

export function parseCreative(c: any): Creative {
  const oss = c?.object_story_spec ?? {};
  const ld = oss.link_data ?? {};
  const vd = oss.video_data ?? {};
  const afs = c?.asset_feed_spec ?? {};
  const titles = texts(afs.titles);
  const bodies = texts(afs.bodies);
  const cta = ld.call_to_action ?? vd.call_to_action ?? {};
  const body = str(c?.body) ?? str(ld.message) ?? str(vd.message) ?? bodies[0] ?? null;
  return {
    creativeId: str(c?.id),
    thumbnailUrl: str(c?.thumbnail_url),
    imageUrl: str(c?.image_url) ?? str(ld.picture) ?? str(vd.image_url) ?? str(afs.images?.[0]?.url) ?? null,
    videoId: str(c?.video_id) ?? str(vd.video_id) ?? str(afs.videos?.[0]?.video_id) ?? null,
    objectType: str(c?.object_type),
    title: str(c?.title) ?? str(ld.name) ?? str(vd.title) ?? titles[0] ?? null,
    body: body ? body.slice(0, 4000) : null,
    cta: str(c?.call_to_action_type) ?? str(cta.type) ?? str(afs.call_to_action_types?.[0]) ?? null,
    linkUrl: realLink(str(ld.link) ?? str(cta.value?.link) ?? str(afs.link_urls?.[0]?.website_url)),
    formId: str(cta.value?.lead_gen_form_id) ?? null,
    postId: str(c?.effective_object_story_id),
    variants: titles.length > 1 || bodies.length > 1 ? { titles: titles.slice(0, 10), bodies: bodies.slice(0, 10).map((b) => b.slice(0, 2000)) } : null,
  };
}

/** The best picture to save for an ad: Meta's sized thumbnail, else the full image. */
export const imageSource = (c: { thumbnailUrl: string | null; imageUrl: string | null }) => c.thumbnailUrl ?? c.imageUrl;
