import { NextRequest, NextResponse } from "next/server";
import { requireCoach } from "@/lib/auth";
import { syncGoogleAds } from "@/lib/google-ads";

// "Sync now" on the Google Ads card.
export async function POST(req: NextRequest) {
  await requireCoach();
  const { clientId } = await req.json();
  if (!clientId) return NextResponse.json({ error: "clientId is required" }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, result: await syncGoogleAds(clientId) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Google Ads sync failed" }, { status: 400 });
  }
}
