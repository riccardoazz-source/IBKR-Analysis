import { NextRequest, NextResponse } from "next/server";
import { dbConfigured, getSetting, setSetting } from "@/lib/db";
import { sameOrigin } from "@/lib/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Small JSON settings by key, for the app's own preferences.
//   GET ?key=margin       → { value }  (null when never saved)
//   PUT { key, value }    → save
const KEYS = new Set(["margin"]);
const MAX_BYTES = 20000;

export async function GET(req: NextRequest) {
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  const key = req.nextUrl.searchParams.get("key") || "";
  if (!KEYS.has(key)) return NextResponse.json({ error: "Unknown key" }, { status: 400 });
  try {
    return NextResponse.json({ value: await getSetting(key) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  try {
    const body = (await req.json()) as { key?: unknown; value?: unknown };
    const key = typeof body.key === "string" ? body.key : "";
    if (!KEYS.has(key)) return NextResponse.json({ error: "Unknown key" }, { status: 400 });
    if (body.value == null || typeof body.value !== "object") return NextResponse.json({ error: "value must be an object" }, { status: 400 });
    if (JSON.stringify(body.value).length > MAX_BYTES) return NextResponse.json({ error: "value too large" }, { status: 400 });
    await setSetting(key, body.value);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
