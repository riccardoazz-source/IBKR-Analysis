"use client";
import { Fragment, useEffect, useMemo, useState } from "react";
import { BarChart, Bar, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import Stat from "@/components/Stat";
import PinnedPanel from "@/components/PinnedPanel";
import { fmtCcy, fmtNum, fmtPct } from "@/lib/formatters";
import MonthPayments, { receivedInMonth } from "@/components/MonthPayments";
import {
  projectDividends, addDays, monthKey, daysBetween, periodDays, chooseSource, medianLag, matchExDate,
  amountsConsistent, dropNearDeclared, type DivEvent, type Projection,
} from "@/lib/forecast";
import type { ParsedData } from "@/lib/types";

// Dividend forecast: what the current holdings should pay over the coming
// months. The projection follows each holding's own IBKR payments when it has
// them (that is what the account receives); Yahoo leads only for holdings too
// new to have paid. Months already past show what IBKR actually paid.
//
// Dates: pay dates drive the calendar. Ex-dates come from IBKR's dividend
// accruals when the query includes them, else from Yahoo when its amounts agree
// with IBKR's; announcement dates exist only for US listings (Nasdaq).

type YahooHistory = { ticker: string; currency: string; events: DivEvent[] };
type Fetch<T> = { state: "loading" } | { state: "ok"; data: T } | { state: "fail" };
type CalendarRow = { declared: string | null; ex: string | null; record: string | null; pay: string | null; amount: number | null };
type Calendar = { ticker: string | null; rows: CalendarRow[] };

interface Holding {
  symbol: string;
  isin: string;
  currency: string;
  shares: number;
  valueBase: number;
  costBase: number;
}

interface Payment {
  symbol: string;
  pay: string;
  ex: string | null;
  /** ex-date is an estimate (derived from the usual lag), not a known date */
  exEstimated: boolean;
  perShare: number;
  ccy: string;
  gross: number;
  net: number;
  declared: boolean;
  /** owed by its usual rhythm but not received yet: the date it was expected */
  dueSince: string | null;
}

interface PastPayment {
  pay: string;
  ex: string | null;
  perShare: number | null;
  ccy: string;
  gross: number;
}

interface HoldingForecast extends Holding {
  source: "yahoo" | "ibkr" | null;
  ticker: string | null;
  ccy: string;
  projection: Projection;
  whtRate: number;
  lag: number | null;
  payments: Payment[];
  past: PastPayment[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FREQ_LABEL: Record<string, string> = { weekly: "Weekly", monthly: "Monthly", quarterly: "Quarterly", semiannual: "Semi-annual", annual: "Annual" };
const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : "");
const ibkrYmd = (s: string) => (s && s.length >= 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : "");
const fmtDay = (s: string | null | undefined) =>
  s ? new Date(`${s}T12:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—";
const RECENT = 400;

// Bring an opened month's payments into view, clear of the sticky header.
function scrollToId(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }));
}

// declared: fixed by the payer · due: owed by its usual rhythm, not received yet
// · estimated: projected from history.
function statusPill(p: { declared: boolean; dueSince: string | null }) {
  if (p.declared) return <span className="pill pill-g" style={{ fontSize: 10 }}>declared</span>;
  if (p.dueSince) {
    return <span className="pill pill-r" style={{ fontSize: 10 }} title={`Usually paid around ${fmtDay(p.dueSince)} — not in your statement yet`}>due</span>;
  }
  return <span className="pill pill-a" style={{ fontSize: 10 }}>estimated</span>;
}

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift()!);
  }));
}

export default function ForecastTab({ data }: { data: ParsedData }) {
  const { positions, dividends, withholding, dividendAccruals, cashByCcy, account } = data;
  const base = account.currency;
  const realToday = ymd(new Date());
  const thisYear = +realToday.slice(0, 4);
  const reportDay = ibkrYmd(account.toDate) || realToday;
  // The forecast's clock is the statement's last day, not the calendar's: a
  // payment between the two isn't in the statement yet, so starting estimates
  // from the calendar date dropped it from both "received" and "expected".
  const today = reportDay < realToday ? reportDay : realToday;
  const [year, setYear] = useState(thisYear + 1);
  const [mode, setMode] = useState<"gross" | "net">("net");
  const [yahoo, setYahoo] = useState<Record<string, Fetch<YahooHistory>>>({});
  const [calendars, setCalendars] = useState<Record<string, Fetch<Calendar>>>({});
  const [open, setOpen] = useState<string | null>(null);
  // Month opened under the chart: what was received in it and what is expected.
  const [openMonth, setOpenMonth] = useState<string | null>(null);
  useEffect(() => { if (openMonth) scrollToId("forecast-month"); }, [openMonth]);

  const holdings: Holding[] = useMemo(() => {
    const m = new Map<string, Holding>();
    positions.forEach((p) => {
      const h = m.get(p.symbol) ?? { symbol: p.symbol, isin: p.isin, currency: p.currency, shares: 0, valueBase: 0, costBase: 0 };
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
    Object.values(cashByCcy || {}).forEach((b) => { if (b.fxRate && b.fxSource !== "unknown") r[b.currency] = b.fxRate; });
    positions.forEach((p) => { if (p.fxRate) r[p.currency] = p.fxRate; });
    return r;
  }, [dividends, cashByCcy, positions, base]);

  useEffect(() => {
    let cancelled = false;
    setYahoo(Object.fromEntries(holdings.map((h) => [h.symbol, { state: "loading" }])));
    pool(holdings, 4, async (h) => {
      let f: Fetch<YahooHistory> = { state: "fail" };
      try {
        const q = new URLSearchParams({ symbol: h.symbol, isin: h.isin, currency: h.currency });
        const r = await fetch(`/api/dividend-history?${q}`);
        if (r.ok) f = { state: "ok", data: (await r.json()) as YahooHistory };
      } catch { /* network */ }
      if (!cancelled) setYahoo((prev) => ({ ...prev, [h.symbol]: f }));
    });
    return () => { cancelled = true; };
  }, [holdings]);

  // Announcement dates: fetched when a US-listed holding is opened.
  useEffect(() => {
    const h = holdings.find((x) => x.symbol === open);
    if (!h || !h.isin.toUpperCase().startsWith("US") || calendars[h.symbol]) return;
    setCalendars((p) => ({ ...p, [h.symbol]: { state: "loading" } }));
    fetch(`/api/dividend-calendar?${new URLSearchParams({ isin: h.isin, symbol: h.symbol })}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((c: Calendar) => setCalendars((p) => ({ ...p, [h.symbol]: { state: "ok", data: c } })))
      .catch(() => setCalendars((p) => ({ ...p, [h.symbol]: { state: "fail" } })));
  }, [open, holdings, calendars]);

  const forecasts: HoldingForecast[] = useMemo(() => {
    const horizon = `${thisYear + 1}-12-31`;
    const recentCut = addDays(today, -RECENT);
    return holdings.map((h) => {
      const own = dividends.filter((d) => d.symbol === h.symbol && d.date);
      const grossBase = own.reduce((s, d) => s + d.amount * d.fxRate, 0);
      const whtBase = withholding.filter((w) => w.symbol === h.symbol).reduce((s, w) => s + w.amount * w.fxRate, 0);
      const whtRate = grossBase > 0 ? Math.min(0.6, Math.max(0, -whtBase / grossBase)) : 0;

      // IBKR's payments, one per pay date (two accounts paying the same day merge).
      const byPay = new Map<string, PastPayment>();
      own.forEach((d) => {
        const pay = ymd(d.date);
        const m = (d.description || "").match(/([\d.]+)\s+PER\s+SHARE/i);
        const prev = byPay.get(pay) ?? { pay, ex: null, perShare: m ? parseFloat(m[1]) : null, ccy: d.currency, gross: 0 };
        prev.gross += d.amount * d.fxRate;
        byPay.set(pay, prev);
      });
      const pastAll = [...byPay.values()].filter((p) => p.gross !== 0).sort((a, b) => a.pay.localeCompare(b.pay));
      const ibkrEvents: DivEvent[] = pastAll.filter((p) => p.perShare && p.gross > 0).map((p) => ({ date: p.pay, amount: p.perShare! }));
      const ibkrCcy = pastAll.find((p) => p.perShare)?.ccy ?? h.currency;
      const ibkrRecent = ibkrEvents.filter((e) => e.date > recentCut);

      // Accruals: one per ex-date (two accounts accrue the same dividend twice).
      const accr = new Map<string, { ex: string; pay: string | null; rate: number; ccy: string; fx: number; amount: number; open: boolean }>();
      dividendAccruals.filter((a) => a.symbol === h.symbol && a.exDate).forEach((a) => {
        const ex = ymd(a.exDate);
        const prev = accr.get(ex);
        if (prev) { prev.amount += a.grossAmount; prev.open ||= a.open; return; }
        accr.set(ex, { ex, pay: a.payDate ? ymd(a.payDate) : null, rate: a.grossRate, ccy: a.currency, fx: a.fxRate || fx[a.currency] || 0, amount: a.grossAmount, open: a.open });
      });
      const accruals = [...accr.values()];

      const y = yahoo[h.symbol];
      const yh = y?.state === "ok" ? y.data : null;
      const yRecent = yh ? yh.events.filter((e) => e.date > recentCut && e.date <= today) : [];
      // Yahoo's dates are only usable when its amounts describe the same payout.
      const yahooAgrees = !!yh && fx[yh.currency] != null && (ibkrRecent.length === 0 ||
        amountsConsistent(yRecent.map((e) => e.amount * fx[yh.currency]), ibkrRecent.map((e) => e.amount * (fx[ibkrCcy] ?? 0))));

      const source = chooseSource(ibkrRecent.length, yahooAgrees || ibkrRecent.length === 0 ? yRecent.length : 0);
      const exList = accruals.length ? accruals.map((a) => a.ex) : yahooAgrees && yh ? yh.events.map((e) => e.date) : [];

      // Ex-date for each past payment, and the usual ex→pay lag.
      pastAll.forEach((p) => {
        const a = accruals.find((x) => x.pay && Math.abs(daysBetween(x.pay, p.pay)) <= 3);
        p.ex = a?.ex ?? matchExDate(p.pay, exList);
      });
      const lag = medianLag([
        ...accruals.filter((a) => a.pay).map((a) => ({ ex: a.ex, pay: a.pay! })),
        ...pastAll.filter((p) => p.ex).map((p) => ({ ex: p.ex!, pay: p.pay })),
      ]) ?? (source === "yahoo" ? 7 : null);

      const events = source === "ibkr" ? ibkrEvents : source === "yahoo" && yh ? yh.events : [];
      const ccy = source === "yahoo" && yh ? yh.currency : ibkrCcy;
      const projection = projectDividends(events, today, horizon);
      const rate = fx[ccy] ?? 0;

      const make = (pay: string, ex: string | null, exEstimated: boolean, perShare: number, gross: number, declared: boolean, pccy = ccy): Payment =>
        ({ symbol: h.symbol, pay, ex, exEstimated, perShare, ccy: pccy, gross, net: gross * (1 - whtRate), declared, dueSince: null });

      // Declared: IBKR accruals still unpaid, then (Yahoo-led holdings only) a
      // recent ex-date with no payment yet. Both outrank the projection nearby.
      const declared: Payment[] = accruals
        .filter((a) => a.open && a.pay && a.pay > reportDay)
        .map((a) => make(a.pay!, a.ex, false, a.rate, (a.amount > 0 ? a.amount : h.shares * a.rate) * a.fx, true, a.ccy));
      if (source === "yahoo" && yh && !accruals.length) {
        const lastPaid = pastAll.at(-1)?.pay ?? "";
        yh.events
          .filter((e) => e.date <= today && e.date > addDays(today, -35) && e.date > lastPaid)
          .forEach((e) => {
            const pay = addDays(e.date, lag ?? 7);
            declared.push(make(pay > today ? pay : addDays(today, 1), e.date, false, e.amount, h.shares * e.amount * rate, true));
          });
      }

      // Projection dates are pay dates when IBKR leads, ex-dates when Yahoo does.
      const projected = projection.dates.map((d) => {
        const pay = source === "yahoo" ? addDays(d, lag ?? 7) : d;
        const ex = source === "yahoo" ? d : lag != null ? addDays(d, -lag) : null;
        return make(pay, ex, source !== "yahoo", projection.perShare, h.shares * projection.perShare * rate, false);
      });
      // Late by its own rhythm and not in the statement: still owed, so it stays,
      // dated tomorrow, unless a declared payment nearby already accounts for it.
      if (source === "ibkr") {
        projection.overdue.forEach((d) => {
          const p = make(addDays(realToday, 1), lag != null ? addDays(d, -lag) : null, true, projection.perShare, h.shares * projection.perShare * rate, false);
          p.dueSince = d;
          projected.unshift(p);
        });
      }
      const window = projection.frequency ? periodDays(projection.frequency) / 2 : 15;
      const keepPays = new Set(dropNearDeclared(projected.map((p) => p.dueSince ?? p.pay), declared.map((d) => d.pay), window));
      const payments = [...declared, ...projected.filter((p) => keepPays.has(p.dueSince ?? p.pay))]
        .filter((p) => p.pay > today || p.declared)
        .sort((a, b) => a.pay.localeCompare(b.pay));

      return { ...h, source, ticker: yh?.ticker ?? null, ccy, projection, whtRate, lag, payments, past: pastAll };
    });
  }, [holdings, dividends, withholding, dividendAccruals, yahoo, fx, today, realToday, thisYear, reportDay]);

  const allPayments = useMemo(() => forecasts.flatMap((f) => f.payments).sort((a, b) => a.pay.localeCompare(b.pay)), [forecasts]);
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
    const estimated = allPayments.filter((p) => monthKey(p.pay) === k).reduce((s, p) => s + amt(p), 0);
    return { key: k, label, confirmed: +confirmed.toFixed(2), estimated: +estimated.toFixed(2) };
  });
  const yearConfirmed = chart.reduce((s, r) => s + r.confirmed, 0);
  const yearEstimated = chart.reduce((s, r) => s + r.estimated, 0);

  const in12 = addDays(today, 365);
  const next12 = allPayments.filter((p) => p.pay <= in12);
  const next12Amt = next12.reduce((s, p) => s + amt(p), 0);
  const next12Gross = next12.reduce((s, p) => s + p.gross, 0);
  const longValue = holdings.reduce((s, h) => s + Math.max(0, h.valueBase), 0);
  const costAbs = holdings.reduce((s, h) => s + Math.abs(h.costBase), 0);
  const upcoming = allPayments.filter((p) => p.pay <= addDays(realToday, 60));
  const upcomingTotal = upcoming.reduce((s, p) => s + amt(p), 0);

  const loading = (Object.values(yahoo) as Fetch<YahooHistory>[]).filter((f) => f.state === "loading").length;
  const sum12 = (f: HoldingForecast, pick: (p: Payment) => number) => f.payments.filter((p) => p.pay <= in12).reduce((s, p) => s + pick(p), 0);
  // By next pay date; same day → larger first; nothing projected → last.
  const rows = [...forecasts].sort((a, b) => {
    const da = a.payments[0]?.pay ?? "9999", db = b.payments[0]?.pay ?? "9999";
    return da !== db ? da.localeCompare(db) : sum12(b, (p) => p.gross) - sum12(a, (p) => p.gross);
  });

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
        <div className="st">{year} by month · {mode} · by pay date</div>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={chart} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} interval={0} />
            <YAxis tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} width={44} tickFormatter={(v: number) => fmtNum(v, 0)} />
            <Tooltip
              contentStyle={{ borderRadius: 8, fontSize: 12, border: "1px solid #e5e7eb" }}
              formatter={(v: number, n: string) => [fmtCcy(v, base), n === "confirmed" ? "Received" : "Estimated"]}
            />
            <Bar dataKey="confirmed" stackId="a" fill="#f59e0b" name="confirmed" cursor="pointer"
              onClick={(d: { payload?: { key: string } }) => d?.payload?.key && setOpenMonth((c) => (c === d.payload!.key ? null : d.payload!.key))}>
              {chart.map((r) => <Cell key={r.key} fill="#f59e0b" fillOpacity={openMonth && openMonth !== r.key ? 0.35 : 1} />)}
            </Bar>
            <Bar dataKey="estimated" stackId="a" fill="#fcd9a0" name="estimated" radius={[4, 4, 0, 0]} cursor="pointer"
              onClick={(d: { payload?: { key: string } }) => d?.payload?.key && setOpenMonth((c) => (c === d.payload!.key ? null : d.payload!.key))}>
              {chart.map((r) => <Cell key={r.key} fill="#fcd9a0" fillOpacity={openMonth && openMonth !== r.key ? 0.35 : 1} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
        <div style={{ display: "flex", gap: 14, fontSize: 11, color: "#6b7280", marginTop: 6, flexWrap: "wrap" }}>
          <span><span style={{ color: "#f59e0b" }}>■</span> Received (IBKR, to {fmtDay(reportDay)})</span>
          <span><span style={{ color: "#fcd9a0" }}>■</span> Expected</span>
          <span style={{ color: "#9ca3af" }}>· tap a month for its payments</span>
        </div>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 8 }}>
          {chart.map((r) => (
            <button key={r.key} className={`btn-s${openMonth === r.key ? " act" : ""}`} style={{ padding: "4px 8px", fontSize: 11 }}
              onClick={() => setOpenMonth((c) => (c === r.key ? null : r.key))}>{r.label}</button>
          ))}
        </div>
      </div>

      {openMonth && (() => {
        const label = new Date(`${openMonth}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
        const received = receivedInMonth(dividends, withholding, openMonth);
        const expected = allPayments.filter((p) => monthKey(p.pay) === openMonth);
        const sharesOf = Object.fromEntries(forecasts.map((f) => [f.symbol, f.shares]));
        const recTotal = received.reduce((s, r) => s + (mode === "gross" ? r.gross : r.net), 0);
        const expTotal = expected.reduce((s, p) => s + amt(p), 0);
        return (
          <div className="card" id="forecast-month" style={{ scrollMarginTop: 120 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
              <div className="st" style={{ marginBottom: 0 }}>{label} · {fmtCcy(recTotal + expTotal, base)} {mode}</div>
              <button className="btn-s" onClick={() => setOpenMonth(null)}>Close</button>
            </div>

            <div style={{ fontSize: 11, fontWeight: 700, color: "#d97706", textTransform: "uppercase", letterSpacing: ".05em", margin: "2px 0 6px" }}>
              Received · {fmtCcy(recTotal, base)}
            </div>
            <MonthPayments rows={received} base={base}
              emptyText={openMonth > monthKey(reportDay) ? "Not reached yet." : "Nothing received this month."} />

            <div style={{ fontSize: 11, fontWeight: 700, color: "#b45309", textTransform: "uppercase", letterSpacing: ".05em", margin: "14px 0 6px" }}>
              Expected · {fmtCcy(expTotal, base)}
            </div>
            <div className="tbl-x"><table className="tbl-compact stack-sm">
              <thead><tr>
                <th>Pay date</th><th>Symbol</th><th>Ex-date</th>
                <th style={{ textAlign: "right" }}>Per share × shares</th>
                <th style={{ textAlign: "right" }}>Amount</th>
                <th></th>
              </tr></thead>
              <tbody>
                {expected.length === 0 && (
                  <tr><td colSpan={6} style={{ color: "#9ca3af" }}>
                    {openMonth < monthKey(today) ? "Month already covered by your statement." : "Nothing expected this month."}
                  </td></tr>
                )}
                {expected.map((p, i) => (
                  <tr key={p.symbol + p.pay + i}>
                    <td style={{ color: "#6b7280" }}>{p.declared ? "" : "~"}{fmtDay(p.pay)}</td>
                    <td><strong>{p.symbol}</strong></td>
                    <td style={{ color: "#9ca3af" }}>{p.ex ? `${p.exEstimated ? "~" : ""}${fmtDay(p.ex)}` : "—"}</td>
                    <td style={{ textAlign: "right", color: "#6b7280" }}>{fmtNum(p.perShare, 4)} {p.ccy} × {fmtNum(sharesOf[p.symbol] ?? 0, 0)}</td>
                    <td style={{ textAlign: "right", fontWeight: 600 }} className={amt(p) < 0 ? "neg" : undefined}>{fmtCcy(amt(p), base)}</td>
                    <td>{statusPill(p)}</td>
                  </tr>
                ))}
              </tbody>
              {expected.length > 1 && (
                <tfoot><tr>
                  <td colSpan={4}>TOTAL · {expected.length} payments</td>
                  <td style={{ textAlign: "right" }}>{fmtCcy(expTotal, base)}</td>
                  <td></td>
                </tr></tfoot>
              )}
            </table></div>
          </div>
        );
      })()}

      <div className="card">
        <div className="st">Next 60 days · {upcoming.length} payments</div>
        <div className="tbl-x"><table>
          <thead><tr>
            <th>Pay date</th><th>Symbol</th><th>Ex-date</th>
            <th style={{ textAlign: "right" }}>Amount</th>
          </tr></thead>
          <tbody>
            {upcoming.length === 0 && (
              <tr><td colSpan={4} style={{ color: "#9ca3af" }}>{loading ? "Loading…" : "Nothing expected in the next 60 days."}</td></tr>
            )}
            {upcoming.map((p, i) => (
              <tr key={p.symbol + p.pay + i}>
                <td style={{ color: "#6b7280" }}>{fmtDay(p.pay)}</td>
                <td>
                  <strong>{p.symbol}</strong>
                  {(p.declared || p.dueSince) && <span style={{ marginLeft: 6 }}>{statusPill(p)}</span>}
                </td>
                <td style={{ color: "#9ca3af" }}>{p.ex ? `${p.exEstimated ? "~" : ""}${fmtDay(p.ex)}` : "—"}</td>
                <td style={{ textAlign: "right", fontWeight: 600 }} className={amt(p) < 0 ? "neg" : undefined}>{fmtCcy(amt(p), base)}</td>
              </tr>
            ))}
          </tbody>
          {upcoming.length > 0 && (
            <tfoot><tr>
              <td colSpan={3}>TOTAL</td>
              <td style={{ textAlign: "right" }}>{fmtCcy(upcomingTotal, base)}</td>
            </tr></tfoot>
          )}
        </table></div>
      </div>

      <div className="card">
        <div className="st">By holding · by next pay date · tap a row for its dates</div>
        <div className="tbl-x"><table className="stack-sm">
          <thead><tr>
            <th>Symbol</th><th>Frequency</th>
            <th style={{ textAlign: "right" }}>Per share</th>
            <th style={{ textAlign: "right" }}>Shares</th>
            <th>Next pay</th>
            <th style={{ textAlign: "right" }}>Next 12M ({mode})</th>
            <th style={{ textAlign: "right" }}>Fwd yield</th>
            <th>Source</th>
          </tr></thead>
          <tbody>
            {rows.map((f) => {
              const y12Amt = sum12(f, amt);
              const y12Gross = sum12(f, (p) => p.gross);
              const has12 = f.payments.some((p) => p.pay <= in12);
              const status = f.projection.status;
              const isOpen = open === f.symbol;
              return (
                <Fragment key={f.symbol}>
                  <tr style={{ cursor: "pointer", background: isOpen ? "#fffbeb" : undefined }} onClick={() => setOpen(isOpen ? null : f.symbol)}>
                    <td>
                      <span style={{ color: "#9ca3af", marginRight: 4, fontSize: 10 }}>{isOpen ? "▾" : "▸"}</span>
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
                    <td style={{ color: "#6b7280" }}>{fmtDay(f.payments[0]?.pay)}</td>
                    <td style={{ textAlign: "right", fontWeight: 700 }} className={y12Amt < 0 ? "neg" : undefined}>{has12 ? fmtCcy(y12Amt, base) : "—"}</td>
                    <td style={{ textAlign: "right" }}>{has12 && f.valueBase > 0 ? fmtPct(y12Gross / f.valueBase) : "—"}</td>
                    <td style={{ fontSize: 11, color: "#9ca3af" }}>
                      {yahoo[f.symbol]?.state === "loading" ? "…" : f.source === "ibkr" ? "IBKR history" : f.source === "yahoo" ? (f.ticker ?? "Yahoo") : "no dividends"}
                    </td>
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={8} style={{ padding: 0 }}>
                        <PinnedPanel>
                          <HoldingDates f={f} calendar={calendars[f.symbol]} base={base} mode={mode} />
                        </PinnedPanel>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
          <tfoot><tr>
            <td colSpan={5}>TOTAL</td>
            <td style={{ textAlign: "right" }}>{fmtCcy(next12Amt, base)}</td>
            <td style={{ textAlign: "right" }}>{longValue > 0 ? fmtPct(next12Gross / longValue) : "—"}</td>
            <td></td>
          </tr></tfoot>
        </table></div>
        <div style={{ fontSize: 10.5, color: "#9ca3af", marginTop: 10, lineHeight: 1.5 }}>
          Estimates, not announcements: each holding&apos;s recent per-share payout (averaged for weekly and monthly payers),
          repeated at its usual interval, times the shares held today — following IBKR&apos;s own payments whenever there are
          at least two. &quot;Declared&quot; payments are already fixed. Net applies each holding&apos;s withholding rate observed
          in your statements. Holdings silent for well over their usual interval are treated as paused and left out.
        </div>
      </div>
    </div>
  );
}

function HoldingDates({ f, calendar, base, mode }: {
  f: HoldingForecast;
  calendar: Fetch<Calendar> | undefined;
  base: string;
  mode: "gross" | "net";
}) {
  const isUS = f.isin.toUpperCase().startsWith("US");
  const cal = calendar?.state === "ok" ? calendar.data.rows : [];
  const announced = (ex: string | null, pay: string | null) => {
    const r = cal.find((c) =>
      (ex && c.ex && Math.abs(daysBetween(c.ex, ex)) <= 3) || (pay && c.pay && Math.abs(daysBetween(c.pay, pay)) <= 3));
    return r?.declared ?? null;
  };
  const announcementCell = (ex: string | null, pay: string | null) => {
    if (!isUS) return <span title="Not published for non-US listings by any free source">n/a</span>;
    if (calendar?.state === "loading") return "…";
    const d = announced(ex, pay);
    return d ? fmtDay(d) : "—";
  };
  const amt = (p: Payment) => (mode === "gross" ? p.gross : p.net);
  const past = [...f.past].reverse().slice(0, 12);
  const box: React.CSSProperties = { padding: "12px 16px", background: "#fffdf7", borderTop: "1px solid #f3f4f6" };
  const h: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: ".05em", margin: "4px 0 6px" };

  return (
    <div style={box}>
      <div style={h}>Upcoming</div>
      <div className="tbl-x"><table className="tbl-compact stack-sm">
        <thead><tr>
          <th>Announcement</th><th>Ex-date</th><th>Pay date</th>
          <th style={{ textAlign: "right" }}>Per share</th>
          <th style={{ textAlign: "right" }}>Amount ({mode})</th>
          <th></th>
        </tr></thead>
        <tbody>
          {f.payments.length === 0 && <tr><td colSpan={6} style={{ color: "#9ca3af" }}>Nothing projected.</td></tr>}
          {f.payments.slice(0, 6).map((p, i) => (
            <tr key={p.pay + i}>
              <td style={{ color: "#6b7280" }}>{announcementCell(p.ex, p.pay)}</td>
              <td>{p.ex ? `${p.exEstimated ? "~" : ""}${fmtDay(p.ex)}` : "—"}</td>
              <td style={{ fontWeight: 600 }}>{p.declared ? "" : "~"}{fmtDay(p.pay)}</td>
              <td style={{ textAlign: "right" }}>{fmtNum(p.perShare, 4)} {p.ccy}</td>
              <td style={{ textAlign: "right", fontWeight: 600 }}>{fmtCcy(amt(p), base)}</td>
              <td>{statusPill(p)}</td>
            </tr>
          ))}
        </tbody>
      </table></div>

      <div style={{ ...h, marginTop: 14 }}>Received</div>
      <div className="tbl-x"><table className="tbl-compact stack-sm">
        <thead><tr>
          <th>Announcement</th><th>Ex-date</th><th>Pay date</th>
          <th style={{ textAlign: "right" }}>Per share</th>
          <th style={{ textAlign: "right" }}>Gross ({base})</th>
        </tr></thead>
        <tbody>
          {past.length === 0 && <tr><td colSpan={5} style={{ color: "#9ca3af" }}>No payments in your statements yet.</td></tr>}
          {past.map((p) => (
            <tr key={p.pay}>
              <td style={{ color: "#6b7280" }}>{announcementCell(p.ex, p.pay)}</td>
              <td>{fmtDay(p.ex)}</td>
              <td style={{ fontWeight: 600 }}>{fmtDay(p.pay)}</td>
              <td style={{ textAlign: "right" }}>{p.perShare != null ? `${fmtNum(p.perShare, 4)} ${p.ccy}` : "—"}</td>
              <td style={{ textAlign: "right" }} className={p.gross < 0 ? "neg" : undefined}>{fmtCcy(p.gross, base)}</td>
            </tr>
          ))}
        </tbody>
      </table></div>

      <div style={{ fontSize: 10.5, color: "#9ca3af", marginTop: 10, lineHeight: 1.5 }}>
        Pay dates come from IBKR. {f.lag != null ? `Usual ex→pay gap: ${f.lag} days. ` : ""}
        Ex-dates: {f.past.some((p) => p.ex) ? "from IBKR's dividend accruals, or Yahoo where its amounts match yours" : "not available — add the Dividend Accruals sections to the Flex Query"}.
        {" "}Announcement dates: {isUS ? "Nasdaq, US listing" : "not published by any free source for non-US listings"}.
        {" "}~ = estimated.
      </div>
    </div>
  );
}
