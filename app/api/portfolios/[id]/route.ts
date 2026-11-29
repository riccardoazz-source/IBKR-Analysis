import { NextRequest, NextResponse } from "next/server";
import { dbConfigured, getPortfolioXml, updatePortfolio, deletePortfolio } from "@/lib/db";
import { sameOrigin, readXmlUpload, metaFromXml } from "@/lib/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

// GET    → the stored XML, gzipped as stored (x-xml-encoding: gzip), x-file-name header
// PUT    → replace the XML of an existing portfolio (name kept); same body as POST
// DELETE → remove it

export async function GET(_req: NextRequest, { params }: Ctx) {
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  const { id } = await params;
  try {
    const row = await getPortfolioXml(id);
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return new NextResponse(new Uint8Array(row.xml_gz), {
      headers: {
        "content-type": "application/octet-stream",
        "x-xml-encoding": "gzip",
        "x-file-name": encodeURIComponent(row.file_name),
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  const { id } = await params;
  try {
    const { xml, xmlGz, fileName } = await readXmlUpload(req);
    const { name: _unused, ...meta } = metaFromXml(xml, "", fileName);
    void _unused;
    const found = await updatePortfolio(id, meta, xmlGz);
    if (!found) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ id });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  const { id } = await params;
  try {
    await deletePortfolio(id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
