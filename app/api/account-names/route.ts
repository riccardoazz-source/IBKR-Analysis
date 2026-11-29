import { NextRequest, NextResponse } from "next/server";
import { dbConfigured, getAccountNames, setAccountName } from "@/lib/db";
import { sameOrigin } from "@/lib/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET → { names: { [accountId]: name } }
// PUT { accountId, name } → set; name null or empty → back to IBKR's alias

export async function GET() {
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  try {
    return NextResponse.json({ names: await getAccountNames() });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  try {
    const body = (await req.json()) as { accountId?: unknown; name?: unknown };
    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : null;
    if (!/^[A-Za-z0-9]{3,20}$/.test(accountId)) return NextResponse.json({ error: "Invalid account id" }, { status: 400 });
    if (name && name.length > 40) return NextResponse.json({ error: "Name must be at most 40 characters" }, { status: 400 });
    await setAccountName(accountId, name);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
