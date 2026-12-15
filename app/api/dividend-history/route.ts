import { NextRequest, NextResponse } from "next/server";
import { findDividendHistory } from "@/lib/yahoo-dividends";

// Per-share dividend history (ex-dates) for one holding, from Yahoo Finance, for
// the dividend forecast. See lib/yahoo-dividends for how the listing is found.
//
// GET ?symbol&isin&currency → { ticker, currency, events: [{ date, amount }] }
//                             404 when no listing could be found at all

const CACHE = { "Cache-Control": "public, s-maxage=43200, stale-while-revalidate=86400" };

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const symbol = sp.get("symbol") || "";
  const isin = sp.get("isin") || "";
  const currency = sp.get("currency") || "USD";
  if (!symbol && !isin) return NextResponse.json({ error: "symbol or isin required" }, { status: 400 });
  const f = await findDividendHistory(symbol, isin, currency);
  return f ? NextResponse.json(f, { headers: CACHE }) : NextResponse.json({ error: "not found" }, { status: 404 });
}
