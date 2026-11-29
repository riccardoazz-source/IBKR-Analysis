import { NextRequest, NextResponse } from "next/server";

// Declaration (announcement), ex, record and pay dates for a US-listed security,
// from Nasdaq's public dividend history. Only US listings are covered: for UCITS
// funds and other non-US lines no free source publishes declaration dates, so
// those return no rows rather than borrowing a look-alike US ticker's calendar.
//
// GET ?isin&symbol → { ticker, rows: [{ declared, ex, record, pay, amount }] }
// Dates are yyyy-mm-dd or null. Best effort: any upstream failure yields rows: [].

const YAHOO = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];
const Y_HEADERS = { "User-Agent": "Mozilla/5.0 (compatible; bot/1.0)", Accept: "application/json" };
const N_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  Origin: "https://www.nasdaq.com",
  Referer: "https://www.nasdaq.com/",
};
const CACHE = { "Cache-Control": "public, s-maxage=43200, stale-while-revalidate=86400" };
const US_EXCHANGES = new Set(["NMS", "NGM", "NCM", "NYQ", "ASE", "PCX", "BTS", "NAS", "NYS"]);

type Row = { declared: string | null; ex: string | null; record: string | null; pay: string | null; amount: number | null };

// The US line of a security from its ISIN, via Yahoo's search.
async function usTicker(isin: string): Promise<string | null> {
  for (const base of YAHOO) {
    try {
      const r = await fetch(`${base}/v1/finance/search?q=${encodeURIComponent(isin)}&quotesCount=10&newsCount=0&listsCount=0`,
        { headers: Y_HEADERS, signal: AbortSignal.timeout(5000) });
      if (!r.ok) continue;
      const j = (await r.json()) as { quotes?: { symbol: string; exchange?: string }[] };
      const q = (j.quotes || []).find((x) => !x.symbol.includes(".") && (!x.exchange || US_EXCHANGES.has(x.exchange)));
      return q?.symbol ?? null;
    } catch { continue; }
  }
  return null;
}

const usDate = (s: unknown): string | null => {
  const m = typeof s === "string" ? s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/) : null;
  return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
};

async function nasdaqRows(ticker: string): Promise<Row[] | null> {
  for (const assetclass of ["stocks", "etf"]) {
    try {
      const r = await fetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(ticker)}/dividends?assetclass=${assetclass}`,
        { headers: N_HEADERS, signal: AbortSignal.timeout(6000), next: { revalidate: 43200 } });
      if (!r.ok) continue;
      const j = await r.json();
      const rows = j?.data?.dividends?.rows as Record<string, unknown>[] | undefined;
      if (!Array.isArray(rows) || !rows.length) continue;
      return rows.map((x) => ({
        declared: usDate(x.declarationDate),
        ex: usDate(x.exOrEffDate),
        record: usDate(x.recordDate),
        pay: usDate(x.paymentDate),
        amount: typeof x.amount === "string" ? parseFloat(x.amount.replace(/[^0-9.]/g, "")) || null : null,
      }));
    } catch { continue; }
  }
  return null;
}

export async function GET(req: NextRequest) {
  const isin = (req.nextUrl.searchParams.get("isin") || "").toUpperCase();
  if (!isin.startsWith("US")) return NextResponse.json({ ticker: null, rows: [] }, { headers: CACHE });
  const ticker = await usTicker(isin);
  if (!ticker) return NextResponse.json({ ticker: null, rows: [] }, { headers: CACHE });
  const rows = await nasdaqRows(ticker);
  return NextResponse.json({ ticker, rows: rows ?? [] }, { headers: CACHE });
}
