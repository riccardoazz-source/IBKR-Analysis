import { NextResponse } from "next/server";
import { gunzipSync } from "zlib";
import { dbConfigured, findPortfolioByName, listPortfolios, getPortfolioXml } from "@/lib/db";
import { parseFlexOnServer } from "@/lib/server-parse";
import { forecastClock, holdingsOf, fxRates, forecastHoldings, type YahooHistory } from "@/lib/dividend-forecast";
import { findDividendHistory } from "@/lib/yahoo-dividends";
import { addDays } from "@/lib/forecast";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// GET → the next dividends of the auto-refreshed portfolio, for the iPhone
// widget (scriptable/ibkr-dividends-widget.js). Same figures as the Dividends
// forecast tab (lib/dividend-forecast). The statement changes once a day, so
// Vercel's CDN keeps the answer for an hour: the widget's frequent polls mostly
// never reach this function or wake the database.

const DEFAULT_NAME = "IBKR · auto"; // as in app/api/flex
const DAYS_AHEAD = 90;
const MAX_ITEMS = 25;

// IBKR descriptions are in capitals: "NVIDIA CORP" → "Nvidia Corp", short
// tokens (ETF, JPM, INC) kept as they are.
const pretty = (s: string) =>
  s.split(/\s+/).map((w) => (w.length <= 3 || /\d/.test(w) ? w : w[0] + w.slice(1).toLowerCase())).join(" ");

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift()!);
  }));
}

export async function GET() {
  if (!dbConfigured()) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 503 });
  try {
    const name = process.env.IBKR_FLEX_PORTFOLIO_NAME || DEFAULT_NAME;
    let row: { id: string; name: string; updated_at: string } | null = null;
    const auto = await findPortfolioByName(name);
    if (auto) row = { ...auto, name };
    else row = (await listPortfolios()).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0] ?? null;
    if (!row) return NextResponse.json({ error: "No portfolio saved yet" }, { status: 404 });
    const got = await getPortfolioXml(row.id);
    if (!got) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const multi = parseFlexOnServer(gunzipSync(got.xml_gz).toString("utf8"));
    const data = multi.combined ?? multi.accounts[0];
    const clock = forecastClock(data);
    const holdings = holdingsOf(data);
    const yahoo: Record<string, YahooHistory | null> = {};
    await pool(holdings, 6, async (h) => {
      yahoo[h.symbol] = await findDividendHistory(h.symbol, h.isin, h.currency).catch(() => null);
    });
    const forecasts = forecastHoldings(data, holdings, yahoo, fxRates(data), clock);

    const until = addDays(clock.realToday, DAYS_AHEAD);
    const items = forecasts
      .flatMap((f) => f.payments.map((p) => ({ f, p })))
      .filter(({ p }) => p.pay <= until)
      .sort((a, b) => a.p.pay.localeCompare(b.p.pay) || b.p.net - a.p.net)
      .slice(0, MAX_ITEMS)
      .map(({ f, p }) => ({
        symbol: f.symbol,
        name: pretty(f.description || f.symbol),
        pay: p.pay,
        ex: p.ex,
        net: Math.round(p.net * 100) / 100,
        gross: Math.round(p.gross * 100) / 100,
        status: p.declared ? "declared" : p.dueSince ? "due" : "estimated",
      }));

    return NextResponse.json(
      {
        portfolio: row.name,
        syncedAt: row.updated_at,
        statementTo: clock.reportDay,
        currency: data.account.currency,
        items,
      },
      { headers: { "cache-control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400" } },
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
