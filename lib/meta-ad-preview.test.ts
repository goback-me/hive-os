// Run: npx tsx --test lib/meta-ad-preview.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { brainAuthorized, previewFromBody } from "./meta-ad-preview";

test("reads the iframe's address and size from Meta's preview HTML", () => {
  const body = '<iframe src="https://www.facebook.com/ads/api/preview_iframe.php?d=AQ123&amp;t=AQ456" width="540" height="690" scrolling="yes" style="border: none;"></iframe>';
  assert.deepEqual(previewFromBody(body), { src: "https://www.facebook.com/ads/api/preview_iframe.php?d=AQ123&t=AQ456", width: 540, height: 690 });
});

test("only a facebook.com https address is accepted", () => {
  assert.equal(previewFromBody('<iframe src="https://evil.example/x" width="540" height="690"></iframe>'), null);
  assert.equal(previewFromBody('<iframe src="http://www.facebook.com/x"></iframe>'), null);
  assert.equal(previewFromBody('<iframe src="https://facebook.com.evil.example/x"></iframe>'), null);
  assert.equal(previewFromBody("no iframe here"), null);
  assert.deepEqual(previewFromBody('<iframe src="https://business.facebook.com/ads/api/preview_iframe.php?d=1"></iframe>'), { src: "https://business.facebook.com/ads/api/preview_iframe.php?d=1", width: null, height: null });
});

test("the Brain's secret must match exactly", () => {
  const before = process.env.BRAIN_PREVIEW_SECRET;
  process.env.BRAIN_PREVIEW_SECRET = "a".repeat(48);
  assert.equal(brainAuthorized("a".repeat(48)), true);
  assert.equal(brainAuthorized("a".repeat(47)), false);
  assert.equal(brainAuthorized(null), false);
  process.env.BRAIN_PREVIEW_SECRET = "short";
  assert.equal(brainAuthorized("short"), false); // too short to count
  delete process.env.BRAIN_PREVIEW_SECRET;
  assert.equal(brainAuthorized("a".repeat(48)), false); // off when not set
  if (before !== undefined) process.env.BRAIN_PREVIEW_SECRET = before;
});
