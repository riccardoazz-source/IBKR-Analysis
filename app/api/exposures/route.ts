import { NextRequest, NextResponse } from "next/server";
import { dbConfigured, getExposureOverrides, setExposureOverride } from "@/lib/db";
import { sameOrigin } from "@/lib/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET → { overrides: { [isinOrSymbol]: exposure } }
// PUT { key, exposure } → set; exposure null → back to automatic

export async function GET() {
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  try {
    return NextResponse.json({ overrides: await getExposureOverrides() });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  try {
    const body = (await req.json()) as { key?: unknown; exposure?: unknown };
    const key = typeof body.key === "string" ? body.key.trim().toUpperCase() : "";
    const exposure = body.exposure == null ? null : String(body.exposure).trim();
    if (!key || key.length > 64) return NextResponse.json({ error: "Invalid key" }, { status: 400 });
    // "Category › Subcategory": up to 60 characters each, plus the separator
    if (exposure !== null && (!exposure || exposure.length > 125)) {
      return NextResponse.json({ error: "Exposure must be 1–125 characters" }, { status: 400 });
    }
    await setExposureOverride(key, exposure);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
