import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCoach } from "@/lib/auth";
import { buildGoogleAdsScript, currentScriptKey, newScriptKey } from "@/lib/google-ads-script";

// The Google Ads Script for a client (GoogleAdsCard). GET = the current one
// (null if none yet); POST = a new key, which stops any older copy working.
async function scriptFor(clientId: string, regenerate: boolean) {
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { name: true } });
  if (!client) return NextResponse.json({ error: "Client not found" }, { status: 404 });
  const key = regenerate ? await newScriptKey(clientId) : await currentScriptKey(clientId);
  return NextResponse.json({ script: key ? buildGoogleAdsScript(clientId, client.name, key) : null });
}

export async function GET(req: NextRequest) {
  await requireCoach();
  const clientId = req.nextUrl.searchParams.get("clientId");
  if (!clientId) return NextResponse.json({ error: "clientId is required" }, { status: 400 });
  return scriptFor(clientId, false);
}

export async function POST(req: NextRequest) {
  await requireCoach();
  const { clientId } = await req.json();
  if (!clientId) return NextResponse.json({ error: "clientId is required" }, { status: 400 });
  return scriptFor(clientId, true);
}
