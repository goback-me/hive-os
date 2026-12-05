import { NextRequest, NextResponse } from "next/server";
import { PREVIEW_FORMATS, PreviewError, adPreview, brainAuthorized, type PreviewFormat } from "@/lib/meta-ad-preview";

// For the Hive Brain: one ad's Meta preview address (lib/meta-ad-preview.ts).
// Public in middleware.ts — the x-brain-secret header is the only auth.
//   GET /api/meta/ad-preview/<adId>?format=MOBILE_FEED_STANDARD → { src, width, height }
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: { adId: string } }) {
  if (!brainAuthorized(req.headers.get("x-brain-secret"))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!/^\d{5,25}$/.test(params.adId)) return NextResponse.json({ error: "Bad ad id" }, { status: 400 });
  const asked = req.nextUrl.searchParams.get("format") ?? "MOBILE_FEED_STANDARD";
  if (!(PREVIEW_FORMATS as readonly string[]).includes(asked)) return NextResponse.json({ error: "Unknown format" }, { status: 400 });
  try {
    const p = await adPreview(params.adId, asked as PreviewFormat);
    return NextResponse.json(p, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const status = e instanceof PreviewError ? e.status : 500;
    const message = e instanceof PreviewError ? e.message : "Couldn't get the preview.";
    if (!(e instanceof PreviewError)) console.error("ad preview failed", e);
    return NextResponse.json({ error: message }, { status });
  }
}
