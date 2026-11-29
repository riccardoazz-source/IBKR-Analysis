import { NextRequest, NextResponse } from "next/server";
import { dbConfigured, listPortfolios, insertPortfolio } from "@/lib/db";
import { sameOrigin, readXmlUpload, metaFromXml } from "@/lib/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  → the saved portfolios, without their XML
// POST → save a new one: raw XML body (optionally gzipped, see lib/upload),
//        x-portfolio-name and x-file-name headers (URL-encoded)

export async function GET() {
  if (!dbConfigured()) return NextResponse.json({ configured: false, error: "DATABASE_URL is not set" }, { status: 503 });
  try {
    return NextResponse.json({ configured: true, rows: await listPortfolios() });
  } catch (e) {
    return NextResponse.json({ configured: true, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  try {
    const { xml, xmlGz, fileName } = await readXmlUpload(req);
    const name = decodeURIComponent(req.headers.get("x-portfolio-name") || "").trim() || fileName.replace(/\.xml$/i, "");
    const id = await insertPortfolio(metaFromXml(xml, name, fileName), xmlGz);
    return NextResponse.json({ id });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
