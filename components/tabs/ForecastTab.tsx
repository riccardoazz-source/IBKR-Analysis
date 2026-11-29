"use client";
import { useEffect, useMemo, useState } from "react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import Stat from "@/components/Stat";
import { fmtCcy, fmtNum, fmtPct } from "@/lib/formatters";
import { projectDividends, addDays, monthKey, type DivEvent, type Projection } from "@/lib/forecast";
import type { ParsedData } from "@/lib/types";

// Dividend forecast: what the current holdings should pay over the coming
// months, from each holding's own per-share history. Months already past show
// what was actually received (IBKR), months ahead what is projected.

type YahooHistory = { ticker: string; currency: string; events: DivEvent[] };
type Fetch = { state: "loading" } | { state: "ok"; data: YahooHistory } | { state: "fail" };

interface Holding {
  symbol: string;
  isin: string;
  description: string;
  currency: string;
  shares: number;
  valueBase: number;
  costBase: number;
}

interface Payment {
  symbol: string;
  date: string;
  perShare: number;
  ccy: string;
  gross: number;
  net: number;
  pending: boolean;
}

interface HoldingForecast extends Holding {
  source: "yahoo" | "ibkr" | null;
  ticker: string | null;
  ccy: string;
  projection: Projection;
  whtRate: number;
  payments: Payment[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FREQ_LABEL: Record<string, string> = { weekly: "Weekly", monthly: "Monthly", quarterly: "Quarterly", semiannual: "Semi-annual", annual: "Annual" };
const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : "");
const ibkrYmd = (s: string) => (s && s.length >= 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : "");
const fmtDay = (s: string) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift()!);
  }));
}

export default function ForecastTab({ data }: { data: ParsedData }) {
  const { positions, dividends, withholding, cashByCcy, account } = data;
  const base = account.currency;
  const today = ymd(new Date());
  const thisYear = +today.slice(0, 4);
  const [year, setYear] = useState(thisYear);
  const [mode, setMode] = useState<"gross" | "net">("net");
  const [yahoo, setYahoo] = useState<Record<string, Fetch>>({});

  const holdings: Holding[] = useMemo(() => {
    const m = new Map<string, Holding>();
    positions.forEach((p) => {
      const h = m.get(p.symbol) ?? { symbol: p.symbol, isin: p.isin, description: p.description, currency: p.currency, shares: 0, valueBase: 0, costBase: 0 };
      h.shares += p.position;
      h.valueBase += p.positionValue * p.fxRate;
      h.costBase += p.costBasis * p.fxRate;
      m.set(p.symbol, h);
    });
    return [...m.values()].filter((h) => h.shares !== 0);
  }, [positions]);

  // Currency → base-currency rate, from everything the statement knows.
  const fx = useMemo(() => {
    const r: Record<string, number> = { [base]: 1 };
    [...dividends].sort((a, b) => +(a.date || 0) - +(b.date || 0)).forEach((d) => { if (d.fxRate) r[d.currency] = d.fxRate; });
    Object.values(cashByCcy || {}).forEach((b) => { if (b.fxRate) r[b.currency] = b.fxRate; });
    positions.forEach((p) => { if (p.fxRate) r[p.currency] = p.fxRate; });
    return r;
  }, [dividends, cashByCcy, positions, base]);

  useEffect(() => {
    let cancelled = false;
    setYahoo(Object.fromEntries(holdings.map((h) => [h.symbol, { state: "loading" } as Fetch])));
    pool(holdings, 4, async (h) => {
      let f: Fetch = { state: "fail" };
      try {
        const q = new URLSearchParams({ symbol: h.symbol, isin: h.isin, currency: h.currency });
        const r = await fetch(`/api/dividend-history?${q}`);
        if (r.ok) f = { state: "ok", data: (await r.json()) as YahooHistory };
      } catch { /* network */ }
      if (!cancelled) setYahoo((prev) => ({ ...prev, [h.symbol]: f }));
    });
    return () => { cancelled = true; };
  }, [holdings]);

  const forecasts: HoldingForecast[] = useMemo(() => {
    const horizon = `${thisYear + 1}-12-31`;
    return holdings.map((h) => {
      const own = dividends.filter((d) => d.symbol === h.symbol);
      const grossBase = own.reduce((s, d) => s + d.amount * d.fxRate, 0);
      const whtBase = withholding.filter((w) => w.symbol === h.symbol).reduce((s, w) => s + w.amount * w.fxRate, 0);
      const whtRate = grossBase > 0 ? Math.min(0.6, Math.max(0, -whtBase / grossBase)) : 0;

      // IBKR's own history: per-share rate from the description, pay date as date.
      const ibkrEvents: DivEvent[] = [];
      let ibkrCcy = h.currency;
      own.forEach((d) => {
        const m = (d.description || "").match(/([\d.]+)\s+PER\s+SHARE/i);
        if (m && d.date && d.amount > 0) { ibkrEvents.push({ date: ymd(d.date), amount: parseFloat(m[1]) }); ibkrCcy = d.currency; }
      });

      const y = yahoo[h.symbol];
      const yh = y?.state === "ok" ? y.data : null;
      const yahooRecent = yh ? yh.events.filter((e) => e.date > addDays(today, -400)) : [];
      let source: HoldingForecast["source"] = null;
      let events: DivEvent[] = [];
      let ccy = h.currency;
      if (yh && yahooRecent.length && fx[yh.currency] != null) { source = "yahoo"; events = yh.events; ccy = yh.currency; }
      else if (ibkrEvents.length && fx[ibkrCcy] != null) { source = "ibkr"; events = ibkrEvents; ccy = ibkrCcy; }

      const projection = projectDividends(events, today, horizon);
      const rate = fx[ccy] ?? 0;
      const pay = (date: string, perShare: number, pending: boolean): Payment => {
        const gross = h.shares * perShare * rate;
        return { symbol: h.symbol, date, perShare, ccy, gross, net: gross * (1 - whtRate), pending };
      };
      const payments = projection.dates.map((d) => pay(d, projection.perShare, false));

      // Declared but not yet paid: a recent ex-date with no matching IBKR payment.
      // It sits before the projection's first date, so it would otherwise vanish.
      if (source === "yahoo") {
        const lastPaid = own.reduce((mx, d) => (d.date && ymd(d.date) > mx ? ymd(d.date) : mx), "");
        events
          .filter((e) => e.date <= today && e.date > addDays(today, -35) && e.date > lastPaid)
          .forEach((e) => {
            const expected = addDays(e.date, 7);
            payments.unshift(pay(expected > today ? expected : addDays(today, 1), e.amount, true));
          });
      }

      return { ...h, source, ticker: yh?.ticker ?? null, ccy, projection, whtRate, payments };
    });
  }, [holdings, dividends, withholding, yahoo, fx, today, thisYear]);

  const allPayments = useMemo(() => forecasts.flatMap((f) => f.payments).sort((a, b) => a.date.localeCompare(b.date)), [forecasts]);
  const amt = (p: { gross: number; net: number }) => (mode === "gross" ? p.gross : p.net);

  // Received, per month, from the statement: dividends plus their withholding.
  const received = useMemo(() => {
    const m: Record<string, { gross: number; net: number }> = {};
    const add = (date: Date | null, v: number, isWht: boolean) => {
      if (!date) return;
      const k = monthKey(ymd(date));
      m[k] ??= { gross: 0, net: 0 };
      if (!isWht) m[k].gross += v;
      m[k].net += v;
    };
    dividends.forEach((d) => add(d.date, d.amount * d.fxRate, false));
    withholding.forEach((w) => add(w.date, w.amount * w.fxRate, true));
    return m;
  }, [dividends, withholding]);

  const chart = MONTHS.map((label, i) => {
    const k = `${year}-${String(i + 1).padStart(2, "0")}`;
    const confirmed = received[k] ? amt(received[k]) : 0;
    const estimated = allPayments.filter((p) => monthKey(p.date) === k).reduce((s, p) => s + amt(p), 0);
    return { label, confirmed: +confirmed.toFixed(2), estimated: +estimated.toFixed(2) };
  });
  const yearConfirmed = chart.reduce((s, r) => s + r.confirmed, 0);
  const yearEstimated = chart.reduce((s, r) => s + r.estimated, 0);

  const in12 = addDays(today, 365);
  const next12 = allPayments.filter((p) => p.date <= in12);
  const next12Amt = next12.reduce((s, p) => s + amt(p), 0);
  const next12Gross = next12.reduce((s, p) => s + p.gross, 0);
  const longValue = holdings.reduce((s, h) => s + Math.max(0, h.valueBase), 0);
  const costAbs = holdings.reduce((s, h) => s + Math.abs(h.costBase), 0);
  const upcoming = allPayments.filter((p) => p.date <= addDays(today, 60));

  const loading = (Object.values(yahoo) as Fetch[]).filter((f) => f.state === "loading").length;
  const reportDay = ibkrYmd(account.toDate);

  const rows = [...forecasts].sort((a, b) =>
    b.payments.filter((p) => p.date <= in12).reduce((s, p) => s + p.gross, 0) -
    a.payments.filter((p) => p.date <= in12).reduce((s, p) => s + p.gross, 0));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 4 }}>
          {[thisYear, thisYear + 1].map((y) => (
            <button key={y} className={`btn-s${year === y ? " act" : ""}`} onClick={() => setYear(y)}>{y}</button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          {loading > 0 && <span style={{ fontSize: 11, color: "#9ca3af", marginRight: 6 }}>Loading history… {holdings.length - loading}/{holdings.length}</span>}
          <button className={`btn-s${mode === "net" ? " act" : ""}`} onClick={() => setMode("net")}>Net</button>
          <button className={`btn-s${mode === "gross" ? " act" : ""}`} onClick={() => setMode("gross")}>Gross</button>
        </div>
      </div>

      <div className="g4">
        <Stat label={`Expected ${year}`} value={fmtCcy(yearConfirmed + yearEstimated, base)} size="lg" color="#d97706"
          sub={`${fmtCcy(yearConfirmed, base)} received · ${fmtCcy(yearEstimated, base)} estimated`} />
        <Stat label="Next 12 months" value={fmtCcy(next12Amt, base)} sub={`~${fmtCcy(next12Amt / 12, base)} / month`} />
        <Stat label="Forward yield" value={fmtPct(longValue > 0 ? next12Gross / longValue : null)} sub="next 12M gross ÷ current value" />
        <Stat label="Yield on cost" value={fmtPct(costAbs > 0 ? next12Gross / costAbs : null)} sub="next 12M gross ÷ cost basis" />
      </div>

      <div className="card">
        <div className="st">{year} by month · {mode}</div>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={chart} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} interval={0} />
            <YAxis tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} width={44} tickFormatter={(v: number) => fmtNum(v, 0)} />
            <Tooltip
              contentStyle={{ borderRadius: 8, fontSize: 12, border: "1px solid #e5e7eb" }}
              formatter={(v: number, n: string) => [fmtCcy(v, base), n === "confirmed" ? "Received" : "Estimated"]}
            />
            <Bar dataKey="confirmed" stackId="a" fill="#f59e0b" name="confirmed" />
            <Bar dataKey="estimated" stackId="a" fill="#fcd9a0" name="estimated" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
        <div style={{ display: "flex", gap: 14, fontSize: 11, color: "#6b7280", marginTop: 6, flexWrap: "wrap" }}>
          <span><span style={{ color: "#f59e0b" }}>■</span> Received (IBKR, to {reportDay ? fmtDay(reportDay) : "last statement"})</span>
          <span><span style={{ color: "#fcd9a0" }}>■</span> Estimated</span>
        </div>
      </div>

      <div className="card">
        <div className="st">Next 60 days · {upcoming.length} payments</div>
        {upcoming.length === 0 && <div style={{ fontSize: 12, color: "#9ca3af" }}>{loading ? "Loading…" : "Nothing expected in the next 60 days."}</div>}
        {upcoming.map((p, i) => (
          <div key={p.symbol + p.date + i} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13, padding: "6px 0", borderBottom: "1px solid #f3f4f6" }}>
            <span style={{ minWidth: 0 }}>
              <span style={{ color: "#9ca3af", marginRight: 10, fontVariantNumeric: "tabular-nums" }}>{fmtDay(p.date)}</span>
              <strong>{p.symbol}</strong>
              {p.pending && <span className="pill pill-g" style={{ marginLeft: 6, fontSize: 10 }}>declared</span>}
            </span>
            <span style={{ fontWeight: 600, flexShrink: 0 }} className={amt(p) < 0 ? "neg" : undefined}>{fmtCcy(amt(p), base)}</span>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="st">By holding</div>
        <div className="tbl-x"><table>
          <thead><tr>
            <th>Symbol</th><th>Frequency</th>
            <th style={{ textAlign: "right" }}>Per share</th>
            <th style={{ textAlign: "right" }}>Shares</th>
            <th>Next</th>
            <th style={{ textAlign: "right" }}>Next 12M ({mode})</th>
            <th style={{ textAlign: "right" }}>Fwd yield</th>
            <th>Source</th>
          </tr></thead>
          <tbody>
            {rows.map((f) => {
              const y12 = f.payments.filter((p) => p.date <= in12);
              const y12Amt = y12.reduce((s, p) => s + amt(p), 0);
              const y12Gross = y12.reduce((s, p) => s + p.gross, 0);
              const st = yahoo[f.symbol]?.state;
              const status = f.projection.status;
              return (
                <tr key={f.symbol}>
                  <td>
                    <strong>{f.symbol}</strong>
                    {f.shares < 0 && <span className="pill pill-r" style={{ marginLeft: 6, fontSize: 9 }}>SHORT</span>}
                  </td>
                  <td style={{ fontSize: 12 }}>
                    {f.projection.frequency ? FREQ_LABEL[f.projection.frequency] : "—"}
                    {status === "single" && <span style={{ color: "#9ca3af" }} title="Only one payment on record — assumed annual"> ?</span>}
                    {status === "stale" && <span className="pill pill-a" style={{ marginLeft: 6, fontSize: 9 }} title="No payment for well over its usual interval">paused?</span>}
                  </td>
                  <td style={{ textAlign: "right" }}>{f.projection.perShare ? `${fmtNum(f.projection.perShare, 4)} ${f.ccy}` : "—"}</td>
                  <td style={{ textAlign: "right" }}>{fmtNum(f.shares, 0)}</td>
                  <td style={{ color: "#6b7280" }}>{f.payments[0] ? fmtDay(f.payments[0].date) : "—"}</td>
                  <td style={{ textAlign: "right", fontWeight: 700 }} className={y12Amt < 0 ? "neg" : undefined}>{y12.length ? fmtCcy(y12Amt, base) : "—"}</td>
                  <td style={{ textAlign: "right" }}>{y12.length && f.valueBase > 0 ? fmtPct(y12Gross / f.valueBase) : "—"}</td>
                  <td style={{ fontSize: 11, color: "#9ca3af" }}>
                    {st === "loading" ? "…" : f.source === "yahoo" ? (f.ticker ?? "Yahoo") : f.source === "ibkr" ? "IBKR history" : "no dividends"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
        <div style={{ fontSize: 10.5, color: "#9ca3af", marginTop: 10, lineHeight: 1.5 }}>
          Estimates, not announcements: each holding&apos;s recent per-share payout (averaged for weekly and monthly payers),
          repeated at its usual interval, times the shares held today. Dates are ex-dates — the cash usually lands a few days later.
          Net applies each holding&apos;s withholding rate observed in your statements. Holdings silent for well over their usual
          interval are treated as paused and left out.
        </div>
      </div>
    </div>
  );
}
