import { NextResponse } from "next/server";
import { requireCoach } from "@/lib/auth";
import { googleAdsBlocker, listGoogleAdsAccounts } from "@/lib/google-ads";

// The Google Ads accounts the Hive Google login can read — the picker on a
// client's Ads tab (components/GoogleAdsCard.tsx).
export async function GET() {
  await requireCoach();
  const blocker = await googleAdsBlocker();
  if (blocker) return NextResponse.json({ error: blocker, accounts: [] });
  try {
    return NextResponse.json({ accounts: await listGoogleAdsAccounts() });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Google Ads request failed", accounts: [] });
  }
}
