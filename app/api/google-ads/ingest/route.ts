import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { keyMatches } from "@/lib/google-ads-script";
import { STATUS, digits, nextSyncWindow, saveGoogleAdsData } from "@/lib/google-ads";

// Where a client's Google Ads Script sends its data (lib/google-ads-script.ts).
// Public route (middleware.ts) — authenticated by the client's script key.
//   action "plan": which days to send → { since, until }
//   action "data": one chunk of days → replaces those days' rows
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.client !== "string") return fail("Bad request");

  const client = await prisma.client.findUnique({
    where: { id: body.client },
    select: { id: true, googleAdsScriptKey: true, googleAdsMode: true, googleAdsCustomerId: true },
  });
  if (!client || !keyMatches(client.googleAdsScriptKey, body.key)) return fail("Unknown client or key — get the current script from the client's Ads tab in Hive HQ.", 401);

  const customerId = digits(body.customerId);
  if (!customerId) return fail("Missing customerId");
  // One Google Ads account per client, and never on top of the API sync —
  // so two sources can't write over each other.
  if (client.googleAdsMode === "api") return fail("This client's Google Ads is connected through the API — disconnect it in Hive HQ before using the script.", 409);
  if (client.googleAdsCustomerId && client.googleAdsCustomerId !== customerId)
    return fail(`This client is linked to Google Ads account ${client.googleAdsCustomerId}, not ${customerId}. Disconnect it in Hive HQ to switch accounts.`, 409);

  if (body.action === "plan") return NextResponse.json(await nextSyncWindow(customerId));
  if (body.action !== "data") return fail("Unknown action");
  if (!DAY.test(body.since) || !DAY.test(body.until) || body.since > body.until) return fail("Bad since/until");
  if (!Array.isArray(body.rows) || !Array.isArray(body.campaigns ?? [])) return fail("Bad rows");

  const rows = body.rows
    .filter((r: any) => r && DAY.test(r.date) && r.campaignId)
    .map((r: any) => ({
      campaignId: String(r.campaignId),
      campaignName: String(r.campaignName ?? "").slice(0, 300),
      date: r.date as string,
      spend: Math.round(Number(r.costMicros ?? 0) / 10_000) / 100,
      impressions: Math.trunc(Number(r.impressions ?? 0)) || 0,
      clicks: Math.trunc(Number(r.clicks ?? 0)) || 0,
    }));
  const campaigns = (body.campaigns ?? [])
    .filter((c: any) => c && c.id)
    .map((c: any) => ({
      id: String(c.id),
      name: String(c.name ?? "").slice(0, 300),
      status: STATUS[c.status] ?? String(c.status ?? "UNKNOWN"),
      startedAt: typeof c.startedAt === "string" && DAY.test(c.startedAt) ? c.startedAt : null,
    }));

  await prisma.client.update({
    where: { id: client.id },
    data: {
      googleAdsMode: "script",
      googleAdsCustomerId: customerId,
      googleAdsCustomerName: typeof body.accountName === "string" ? body.accountName.slice(0, 200) : null,
      googleAdsLoginCustomerId: null,
    },
  });
  const saved = await saveGoogleAdsData(client.id, customerId, { since: body.since, until: body.until, rows, campaigns });
  return NextResponse.json({ ok: true, rows: saved });
}
