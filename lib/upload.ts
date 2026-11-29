import "server-only";
import { gzipSync, gunzipSync } from "zlib";
import type { NextRequest } from "next/server";
import { extractMeta } from "@/lib/flex";
import type { PortfolioMeta } from "@/lib/db";

// Shared by the portfolio routes: a Flex XML arrives as the raw request body,
// gzipped by the browser when it can (header x-xml-encoding: gzip) so a
// multi-MB statement stays under Vercel's 4.5 MB request limit.

// The browser can't hold a secret, so writes get a same-origin check: enough to
// stop a third-party page from driving this API with the user's own session.
export function sameOrigin(req: NextRequest): boolean {
  const host = req.headers.get("host");
  const src = req.headers.get("origin") || req.headers.get("referer");
  if (!host || !src) return false;
  try { return new URL(src).host === host; } catch { return false; }
}

export async function readXmlUpload(req: NextRequest): Promise<{ xml: string; xmlGz: Buffer; fileName: string }> {
  const body = Buffer.from(await req.arrayBuffer());
  if (!body.length) throw new Error("Empty upload");
  const gz = req.headers.get("x-xml-encoding") === "gzip";
  const raw = gz ? gunzipSync(body) : body;
  const xml = raw.toString("utf8");
  if (!/<FlexQueryResponse[\s>]/.test(xml.slice(0, 4096))) throw new Error("Not an IBKR Flex Query XML");
  const fileName = decodeURIComponent(req.headers.get("x-file-name") || "upload.xml");
  return { xml, xmlGz: gz ? body : gzipSync(raw), fileName };
}

// The handful of list fields, derived on the server so a client can't store a
// row whose summary disagrees with its statement.
export function metaFromXml(xml: string, name: string, fileName: string): PortfolioMeta {
  const m = extractMeta(xml);
  if (!m.accountIds.length) throw new Error("No FlexStatement found in the XML");
  return {
    name,
    file_name: fileName,
    account_id: m.accountIds.join(" + "),
    account_alias: m.alias,
    account_currency: m.currency,
    from_date: m.fromDate,
    to_date: m.toDate,
    nav_ending: m.navEnding,
  };
}
