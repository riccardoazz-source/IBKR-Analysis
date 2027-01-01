import { NextResponse } from "next/server";
import { gunzipSync } from "zlib";
import { dbConfigured, findPortfolioByName, listPortfolios, getPortfolioXml } from "@/lib/db";
import { parseFlexOnServer } from "@/lib/server-parse";
import { forecastClock, holdingsOf, fxRates, forecastHoldings, type YahooHistory } from "@/lib/dividend-forecast";
import { findDividendHistory } from "@/lib/yahoo-dividends";
import { addDays, monthKey } from "@/lib/forecast";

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
    const r2 = (v: number) => Math.round(v * 100) / 100;

    // Each payment against the one before it of the same holding, per share
    // (so buying or selling shares doesn't count as a raise or a cut): the
    // first upcoming one against the last received, then each against the last.
    const SAME = 0.005;
    const versus = (cur: number, prev: number | null) =>
      prev == null || !(prev > 0) ? null : Math.abs(cur / prev - 1) < SAME ? "same" : cur > prev ? "up" : "down";
    const items = forecasts
      .flatMap((f) => {
        const last = [...f.past].reverse().find((x) => x.perShare && x.perShare > 0);
        let prevRate: number | null = last?.perShare ?? null;
        let prevCcy = last?.ccy ?? null;
        return f.payments.map((p) => {
          const comparable = prevRate != null && prevCcy === p.ccy;
          const change = comparable ? versus(p.perShare, prevRate) : null;
          const changePct = comparable && prevRate! > 0 ? Math.round((p.perShare / prevRate! - 1) * 1000) / 10 : null;
          prevRate = p.perShare;
          prevCcy = p.ccy;
          return { f, p, change, changePct };
        });
      })
      .filter(({ p }) => p.pay <= until)
      .sort((a, b) => a.p.pay.localeCompare(b.p.pay) || b.p.net - a.p.net)
      .slice(0, MAX_ITEMS)
      .map(({ f, p, change, changePct }) => ({
        symbol: f.symbol,
        name: pretty(f.description || f.symbol),
        pay: p.pay,
        ex: p.ex,
        net: r2(p.net),
        gross: r2(p.gross),
        status: p.declared ? "declared" : p.dueSince ? "due" : "estimated",
        /** per share, against the holding's previous payment */
        change,
        changePct,
      }));

    // This month: received so far plus everything still due in it (declared or
    // estimated), against what the previous month brought.
    const thisMonth = monthKey(clock.realToday);
    const prevMonth = monthKey(addDays(`${thisMonth}-01`, -1));
    const receivedIn = (m: string) => {
      const t = { gross: 0, net: 0 };
      data.dividends.forEach((d) => { if (d.date && monthKey(d.date.toISOString().slice(0, 10)) === m) { t.gross += d.amount * d.fxRate; t.net += d.amount * d.fxRate; } });
      data.withholding.forEach((w) => { if (w.date && monthKey(w.date.toISOString().slice(0, 10)) === m) t.net += w.amount * w.fxRate; });
      return t;
    };
    // Each payment in the month of its pay date, as the Dividends tab counts
    // them: a declared dividend past its pay date and not credited yet
    // (listed as tomorrow) belongs to the month it was due in, not this one.
    const all = forecasts.flatMap((f) => f.payments);
    const monthOf = (p: (typeof all)[number]) => monthKey(p.dueSince ?? p.pay);
    const sum = (ps: typeof all) => ps.reduce((t, p) => ({ gross: t.gross + p.gross, net: t.net + p.net }), { gross: 0, net: 0 });
    const rec = receivedIn(thisMonth);
    const toCome = sum(all.filter((p) => monthOf(p) === thisMonth));
    const prevRec = receivedIn(prevMonth);
    const prevLate = sum(all.filter((p) => p.declared && p.dueSince && monthOf(p) === prevMonth));
    const month = {
      key: thisMonth,
      net: r2(rec.net + toCome.net),
      gross: r2(rec.gross + toCome.gross),
      receivedNet: r2(rec.net),
      receivedGross: r2(rec.gross),
      prevKey: prevMonth,
      prevNet: r2(prevRec.net + prevLate.net),
      prevGross: r2(prevRec.gross + prevLate.gross),
    };

    return NextResponse.json(
      {
        portfolio: row.name,
        syncedAt: row.updated_at,
        statementTo: clock.reportDay,
        currency: data.account.currency,
        month,
        items,
      },
      { headers: { "cache-control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400" } },
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
