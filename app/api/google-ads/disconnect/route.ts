import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCoach } from "@/lib/auth";

// Stops syncing. The synced rows stay, so past spend keeps counting in reports
// (lib/google-ads.ts reads every account the client had once disconnected).
export async function POST(req: NextRequest) {
  await requireCoach();
  const { clientId } = await req.json();
  if (!clientId) return NextResponse.json({ error: "clientId is required" }, { status: 400 });
  await prisma.client.update({
    where: { id: clientId },
    data: { googleAdsCustomerId: null, googleAdsCustomerName: null, googleAdsLoginCustomerId: null, googleAdsSyncError: null },
  });
  return NextResponse.json({ ok: true });
}
