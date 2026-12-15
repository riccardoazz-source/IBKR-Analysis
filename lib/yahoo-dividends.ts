// Per-share dividend history (ex-dates) for one holding, from Yahoo Finance, for
// the dividend forecast (/api/dividend-history, /api/widget). Ticker resolution
// follows /api/stock: an ISIN listing in the holding's own currency first, then
// the symbol with that currency's exchange suffixes, then any ISIN listing.
// Amounts are in the listing currency; pence listings are turned into pounds.

const HEADERS = { "User-Agent": "Mozilla/5.0 (compatible; bot/1.0)", Accept: "application/json" };
const BASES = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];
const CCY_SUFFIXES: Record<string, string[]> = {
  EUR: [".DE", ".AS", ".MI", ".PA", ".F", ".BE", ".MU", ""],
  GBP: [".L", ""],
  GBX: [".L", ""],
  CHF: [".SW", ""],
  USD: [""],
};

export type Found = { ticker: string; currency: string; events: { date: string; amount: number }[] };

async function searchByISIN(isin: string, currency: string): Promise<{ exact: string | null; any: string | null }> {
  for (const base of BASES) {
    try {
      const url = `${base}/v1/finance/search?q=${encodeURIComponent(isin)}&quotesCount=10&newsCount=0&listsCount=0`;
      const resp = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(6000) });
      if (!resp.ok) continue;
      const json = (await resp.json()) as { quotes?: { symbol: string; quoteType: string; currency?: string }[] };
      const quotes = (json.quotes || []).filter((q) => ["EQUITY", "ETF", "MUTUALFUND", "FUND"].includes(q.quoteType));
      if (!quotes.length) continue;
      const norm = currency === "GBX" ? "GBp" : currency;
      return { exact: quotes.find((q) => q.currency === norm)?.symbol ?? null, any: quotes[0].symbol };
    } catch { continue; }
  }
  return { exact: null, any: null };
}

// Two years of ex-dates: enough for frequency and a trailing average, short enough
// that a long-gone payout pattern doesn't linger.
async function fetchDividends(ticker: string): Promise<Found | null> {
  const p2 = Math.floor(Date.now() / 1000);
  const p1 = p2 - 760 * 86400;
  for (const base of BASES) {
    try {
      const url = `${base}/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1wk&period1=${p1}&period2=${p2}&events=div`;
      const resp = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(6000), next: { revalidate: 43200 } });
      if (!resp.ok) continue;
      const json = await resp.json();
      const result = json?.chart?.result?.[0];
      if (!result?.meta) continue;
      let currency: string = result.meta.currency || "USD";
      let scale = 1;
      if (currency === "GBp" || currency === "GBX") { currency = "GBP"; scale = 0.01; }
      const raw = (result.events?.dividends ?? {}) as Record<string, { amount: number; date: number }>;
      const events = Object.values(raw)
        .filter((d) => d && d.amount > 0 && d.date)
        .map((d) => ({ date: new Date(d.date * 1000).toISOString().slice(0, 10), amount: d.amount * scale }))
        .sort((a, b) => a.date.localeCompare(b.date));
      return { ticker, currency, events };
    } catch { continue; }
  }
  return null;
}

export async function findDividendHistory(symbol: string, isin: string, currency: string): Promise<Found | null> {
  let anyFallback: string | null = null;
  if (isin) {
    const { exact, any } = await searchByISIN(isin, currency);
    anyFallback = any;
    if (exact) {
      const f = await fetchDividends(exact);
      if (f) return f;
    }
  }
  if (symbol) {
    const suffixes = CCY_SUFFIXES[currency] ?? ["", ".DE", ".AS", ".L", ".MI", ".PA"];
    const candidates = [...new Set([...suffixes.map((s) => `${symbol}${s}`), `${symbol}.L`, `${symbol}.DE`, `${symbol}.AS`, symbol])];
    for (const c of candidates) {
      const f = await fetchDividends(c);
      if (f) return f;
    }
  }
  return anyFallback ? fetchDividends(anyFallback) : null;
}
