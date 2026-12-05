// Run: npx tsx --test lib/meta-creative.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCreative } from "./meta-creative";

test("plain fields win", () => {
  const c = parseCreative({ id: "1", title: "Book now", body: "Text", thumbnail_url: "https://x/t.jpg", image_url: "https://x/i.jpg", call_to_action_type: "LEARN_MORE", object_type: "SHARE" });
  assert.deepEqual([c.creativeId, c.title, c.body, c.thumbnailUrl, c.imageUrl, c.cta, c.objectType, c.variants], ["1", "Book now", "Text", "https://x/t.jpg", "https://x/i.jpg", "LEARN_MORE", "SHARE", null]);
});

test("image ad with an instant form: wording from link_data, form id, no fake landing page", () => {
  const c = parseCreative({
    id: "2",
    effective_object_story_id: "123_456",
    object_story_spec: { link_data: { message: "Free quote today", name: "Water filters", link: "http://fb.me/", picture: "https://x/p.jpg", call_to_action: { type: "SIGN_UP", value: { lead_gen_form_id: "999" } } } },
  });
  assert.deepEqual([c.title, c.body, c.imageUrl, c.cta, c.formId, c.linkUrl, c.postId], ["Water filters", "Free quote today", "https://x/p.jpg", "SIGN_UP", "999", null, "123_456"]);
});

test("video ad: wording, cover image and video id from video_data", () => {
  const c = parseCreative({ object_story_spec: { video_data: { message: "Watch", title: "Workshop", image_url: "https://x/cover.jpg", video_id: "v1", call_to_action: { type: "LEARN_MORE", value: { link: "https://site.com/lp" } } } } });
  assert.deepEqual([c.title, c.body, c.imageUrl, c.videoId, c.linkUrl], ["Workshop", "Watch", "https://x/cover.jpg", "v1", "https://site.com/lp"]);
});

test("dynamic creative: first headline and text, the rest as variants", () => {
  const c = parseCreative({
    asset_feed_spec: { titles: [{ text: "A" }, { text: "B" }, { text: "A" }], bodies: [{ text: "One" }, { text: "Two" }], call_to_action_types: ["BOOK_TRAVEL"], link_urls: [{ website_url: "https://site.com" }], videos: [{ video_id: "v9" }] },
  });
  assert.deepEqual([c.title, c.body, c.cta, c.linkUrl, c.videoId], ["A", "One", "BOOK_TRAVEL", "https://site.com", "v9"]);
  assert.deepEqual(c.variants, { titles: ["A", "B"], bodies: ["One", "Two"] });
});

test("empty creative gives nulls, not a crash", () => {
  const c = parseCreative(undefined);
  assert.equal(c.title, null);
  assert.equal(c.variants, null);
});
