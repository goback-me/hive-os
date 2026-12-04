import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCoach } from "@/lib/auth";
import { digits, gaql, googleAdsBlocker, syncGoogleAds } from "@/lib/google-ads";

// Points a client at one Google Ads account (picked from /api/google-ads/accounts).
// Checked with a real query first, so a wrong id never sits there "connected".
export async function POST(req: NextRequest) {
  await requireCoach();
  const { clientId, customerId, loginCustomerId } = await req.json();
  const id = digits(customerId);
  const login = digits(loginCustomerId) || null;
  if (!clientId || !id) return NextResponse.json({ error: "clientId and customerId are required" }, { status: 400 });

  const blocker = await googleAdsBlocker();
  if (blocker) return NextResponse.json({ error: blocker }, { status: 400 });

  const current = await prisma.client.findUnique({ where: { id: clientId }, select: { googleAdsMode: true } });
  if (current?.googleAdsMode === "script") return NextResponse.json({ error: "This client sends Google Ads data by script — disconnect it first, then connect through the API." }, { status: 409 });

  let name: string | null = null;
  try {
    const [row] = await gaql(id, "SELECT customer.descriptive_name FROM customer LIMIT 1", login);
    name = row?.customer?.descriptiveName ?? null;
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Google Ads rejected that account" }, { status: 400 });
  }

  await prisma.client.update({
    where: { id: clientId },
    data: { googleAdsMode: "api", googleAdsCustomerId: id, googleAdsCustomerName: name, googleAdsLoginCustomerId: login, googleAdsSyncedAt: null, googleAdsSyncError: null, googleAdsScriptKey: null },
  });

  // First sync pulls the account's history — in the background; the cron
  // retries within the hour if it fails.
  void syncGoogleAds(clientId).catch((err) => console.error("Google Ads sync failed:", err));
  return NextResponse.json({ ok: true, name });
}
