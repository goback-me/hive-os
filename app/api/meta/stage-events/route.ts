import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCoach } from "@/lib/auth";
import { decryptToken } from "@/lib/crypto";
import { stageEventSummary } from "@/lib/meta-capi";

// Settings for sending a client's lead stages to Meta (lib/meta-capi.ts):
// GET = current settings + the last 7 days of sends; POST = save them.
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  await requireCoach();
  const clientId = req.nextUrl.searchParams.get("clientId");
  if (!clientId) return NextResponse.json({ error: "clientId is required" }, { status: 400 });
  const c = await prisma.client.findUnique({
    where: { id: clientId },
    select: { metaPixelId: true, metaStageEvents: true, metaTestEventCode: true, metaStageEventsSince: true, metaAccessToken: true },
  });
  if (!c) return NextResponse.json({ error: "Client not found" }, { status: 404 });
  return NextResponse.json({
    pixelId: c.metaPixelId,
    mode: c.metaStageEvents,
    testEventCode: c.metaTestEventCode,
    since: c.metaStageEventsSince?.toISOString() ?? null,
    connected: Boolean(c.metaAccessToken),
    ...(await stageEventSummary(clientId)),
  });
}

export async function POST(req: NextRequest) {
  await requireCoach();
  const { clientId, pixelId, mode, testEventCode } = await req.json();
  if (!clientId || !["OFF", "TEST", "ON"].includes(mode)) return NextResponse.json({ error: "clientId and mode (OFF, TEST or ON) are required" }, { status: 400 });
  const c = await prisma.client.findUnique({ where: { id: clientId }, select: { metaAccessToken: true, metaStageEvents: true } });
  if (!c) return NextResponse.json({ error: "Client not found" }, { status: 404 });
  const pixel = String(pixelId ?? "").replace(/\D/g, "") || null;
  const code = String(testEventCode ?? "").trim() || null;

  if (mode !== "OFF") {
    if (!c.metaAccessToken) return NextResponse.json({ error: "Connect the Meta ad account first" }, { status: 400 });
    if (!pixel) return NextResponse.json({ error: "The pixel (dataset) ID is required" }, { status: 400 });
    if (mode === "TEST" && !code) return NextResponse.json({ error: "TEST needs the test event code from Events Manager → Test events" }, { status: 400 });
    // The token must be able to see the pixel, or every send would fail.
    const check = await fetch(`https://graph.facebook.com/v21.0/${pixel}?fields=name&access_token=${encodeURIComponent(decryptToken(c.metaAccessToken))}`, { cache: "no-store" });
    if (!check.ok) {
      const body = await check.json().catch(() => ({}));
      return NextResponse.json(
        { error: `Meta won't let this client's token use that pixel: ${body?.error?.message ?? check.status}. Assign the pixel to the same system user in Business Settings.` },
        { status: 400 }
      );
    }
  }

  await prisma.client.update({
    where: { id: clientId },
    data: {
      metaPixelId: pixel,
      metaStageEvents: mode,
      metaTestEventCode: code,
      // Switching on (or OFF → TEST → ON) starts from now, plus Meta's 7 days.
      ...(mode !== "OFF" && mode !== c.metaStageEvents ? { metaStageEventsSince: new Date(Date.now() - 7 * 86_400_000) } : {}),
    },
  });
  return NextResponse.json({ ok: true });
}
