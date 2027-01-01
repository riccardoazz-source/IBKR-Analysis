"use client";
import { useEffect, useMemo, useState } from "react";
import { fmtCcy, fmtNum } from "@/lib/formatters";
import { receivedInMonth } from "@/components/MonthPayments";
import { addDays, daysBetween, monthKey, periodDays } from "@/lib/forecast";
import {
  forecastClock, holdingsOf, fxRates, forecastHoldings, ymd,
  type HoldingForecast, type Holding,
} from "@/lib/dividend-forecast";
import { useYahooHistories, loadedHistories } from "@/lib/use-yahoo-histories";
import type { ParsedData } from "@/lib/types";
import { DIV } from "@/lib/palette";

// Dividend calendar: a month grid with each dividend's three dates — when it
// was announced, its ex-date and its pay date — and, on tap, one dividend's
// card (amount, per share × shares, the three dates as a timeline).
//
// Pay dates: received from the IBKR statement; upcoming from the shared
// forecast (lib/dividend-forecast), declared when IBKR has accrued them.
// Announcement dates: Nasdaq, US listings only (/api/dividend-calendar). A US
// dividend Nasdaq already lists but IBKR hasn't accrued yet (announced, ex-date
// still ahead) replaces the matching estimate with the announced dates and amount.

type Status = "received" | "declared" | "announced" | "due" | "estimated";
type Kind = "ann" | "ex" | "pay";

interface Div {
  id: string;
  symbol: string;
  name: string;
  status: Status;
  pay: string;
  ex: string | null;
  exEstimated: boolean;
  /** known announcement date (Nasdaq) */
  ann: string | null;
  perShare: number | null;
  ccy: string;
  shares: number | null;
  /** in the base currency */
  gross: number;
  net: number;
  /** base currency per unit of `ccy`: gross / rate is the amount actually paid, in `ccy` */
  rate: number;
}
interface Ev { kind: Kind; date: string; div: Div }

type CalRow = { declared: string | null; ex: string | null; pay: string | null; amount: number | null };

const STATUS_COLOR: Record<Status, string> = {
  received: DIV.received, declared: DIV.declared, announced: DIV.declared, due: DIV.due, estimated: DIV.estimated,
};
const KIND_COLOR: Record<Kind, string> = { ann: DIV.announced, ex: DIV.ex, pay: DIV.received };
const KIND_LABEL: Record<Kind, string> = { ann: "Announced", ex: "Ex-date", pay: "Payment" };
const STATUS_LABEL: Record<Status, string> = {
  received: "Received", declared: "Declared", announced: "Announced", due: "Due", estimated: "Estimated",
};
const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

const pretty = (s: string) =>
  s.split(/\s+/).map((w) => (w.length <= 3 || /\d/.test(w) ? w : w[0] + w.slice(1).toLowerCase())).join(" ");
const fmtLong = (s: string) =>
  new Date(`${s}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const fmtShortDay = (s: string) =>
  new Date(`${s}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const monthLabel = (k: string) =>
  new Date(`${k}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const shiftMonth = (k: string, n: number) => {
  const d = new Date(`${k}-15T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
const relDays = (date: string, today: string) => {
  const n = daysBetween(today, date);
  return n === 0 ? "today" : n === 1 ? "tomorrow" : n === -1 ? "yesterday" : n > 0 ? `in ${n} days` : `${-n} days ago`;
};

// Shares behind a received dividend: amount ÷ rate. IBKR's description rounds
// the rate (0.7159 for 0.71579…), so 38 shares came out as 37.99: a result
// within 0.5% of a whole number is that whole number, and the rate is then
// the exact amount ÷ shares.
function sharesOf(amount: number, perShare: number | null): { shares: number | null; perShare: number | null } {
  if (!perShare || !amount) return { shares: null, perShare };
  const raw = amount / perShare;
  const whole = Math.round(raw);
  if (whole > 0 && Math.abs(raw - whole) / whole < 0.005) return { shares: whole, perShare: amount / whole };
  return { shares: Math.round(raw * 1000) / 1000, perShare };
}

// The pay or ex-date of a Nasdaq row that describes the same dividend.
const sameDividend = (r: CalRow, pay: string, ex: string | null, tol: number) =>
  (r.pay != null && Math.abs(daysBetween(r.pay, pay)) <= tol) || (ex != null && r.ex != null && Math.abs(daysBetween(r.ex, ex)) <= tol);

export default function CalendarTab({ data }: { data: ParsedData }) {
  const { dividends, withholding, account } = data;
  const base = account.currency;
  const clock = forecastClock(data);
  const { realToday, today, reportDay, thisYear } = clock;
  const [month, setMonth] = useState(realToday.slice(0, 7));
  const [mode, setMode] = useState<"net" | "gross">("net");
  const [show, setShow] = useState<Record<Kind, boolean>>({ ann: true, ex: true, pay: true });
  const [sel, setSel] = useState<Div | null>(null);
  const [cal, setCal] = useState<Record<string, CalRow[]>>({});

  const holdings = useMemo(() => holdingsOf(data), [data]);
  const fx = useMemo(() => fxRates(data), [data]);
  const yahoo = useYahooHistories(holdings);
  const forecasts: HoldingForecast[] = useMemo(
    () => forecastHoldings(data, holdings, loadedHistories(yahoo), fx, { today, realToday, reportDay, thisYear }),
    [data, holdings, yahoo, fx, today, realToday, reportDay, thisYear],
  );

  // Announcement dates for the US holdings, four at a time (cached server-side).
  useEffect(() => {
    const us = holdings.filter((h) => h.isin.toUpperCase().startsWith("US"));
    let alive = true;
    const queue = [...us];
    const run = async () => {
      while (queue.length && alive) {
        const h = queue.shift()!;
        try {
          const r = await fetch(`/api/dividend-calendar?${new URLSearchParams({ isin: h.isin, symbol: h.symbol })}`);
          const j = r.ok ? ((await r.json()) as { rows?: CalRow[] }) : null;
          if (alive && j?.rows?.length) setCal((p) => ({ ...p, [h.symbol]: j.rows! }));
        } catch { /* best effort */ }
      }
    };
    Array.from({ length: Math.min(4, queue.length) }, run);
    return () => { alive = false; };
  }, [holdings]);

  const divs: Div[] = useMemo(() => {
    const bySym = new Map<string, HoldingForecast>(forecasts.map((f) => [f.symbol, f]));
    const holdingOf = new Map<string, Holding>(holdings.map((h) => [h.symbol, h]));
    const nameOf = (sym: string) => pretty(holdingOf.get(sym)?.description || sym);
    const out: Div[] = [];

    // Received: what the statement shows, with its withholding.
    const months = new Set(dividends.filter((d) => d.date).map((d) => monthKey(ymd(d.date))));
    months.forEach((mk) => {
      receivedInMonth(dividends, withholding, mk).forEach((r) => {
        const past = bySym.get(r.symbol)?.past.find((p) => p.pay === r.pay);
        const ex = past?.ex ?? null;
        const ann = cal[r.symbol]?.find((c) => sameDividend(c, r.pay, ex, 3))?.declared ?? null;
        out.push({
          id: `r|${r.symbol}|${r.pay}`, symbol: r.symbol, name: nameOf(r.symbol), status: "received",
          pay: r.pay, ex, exEstimated: false, ann, ...sharesOf(r.grossOrig, r.perShare), ccy: r.ccy,
          gross: r.gross, net: r.net, rate: r.grossOrig ? r.gross / r.grossOrig : fx[r.ccy] ?? 0,
        });
      });
    });

    // Upcoming: the forecast, sharpened by what Nasdaq already lists.
    forecasts.forEach((f) => {
      const rows = (cal[f.symbol] ?? []).filter((c) => c.pay && c.pay > reportDay);
      const tol = f.projection.frequency ? Math.max(5, periodDays(f.projection.frequency) / 2 - 1) : 15;
      const used = new Set<CalRow>();
      f.payments.forEach((p, i) => {
        const status: Status = p.declared ? "declared" : p.dueSince ? "due" : "estimated";
        const match = rows.find((c) => !used.has(c) && sameDividend(c, p.dueSince ?? p.pay, p.ex, p.declared ? 3 : tol));
        if (match) used.add(match);
        const d: Div = {
          id: `f|${f.symbol}|${p.pay}|${i}`, symbol: f.symbol, name: nameOf(f.symbol), status,
          // a declared dividend past its pay date, not credited yet: on its real pay date
          pay: p.declared && p.dueSince ? p.dueSince : p.pay, ex: p.ex, exEstimated: p.exEstimated, ann: match?.declared ?? null,
          perShare: p.perShare, ccy: p.ccy, shares: f.shares, gross: p.gross, net: p.net,
          rate: p.perShare > 0 && f.shares ? p.gross / (f.shares * p.perShare) : fx[p.ccy] ?? 0,
        };
        // Announced on Nasdaq, not accrued by IBKR yet: its dates and amount are known.
        if (match && !p.declared && match.pay) {
          const rate = p.perShare > 0 ? p.gross / (f.shares * p.perShare) : fx[p.ccy] ?? 0;
          const perShare = match.amount ?? p.perShare;
          const gross = f.shares * perShare * rate;
          Object.assign(d, {
            status: "announced", pay: match.pay, ex: match.ex ?? d.ex, exEstimated: !match.ex && d.exEstimated,
            perShare, gross, net: gross * (1 - f.whtRate),
          });
        }
        out.push(d);
      });
    });
    return out;
  }, [forecasts, holdings, dividends, withholding, cal, reportDay, fx]);

  const events: Ev[] = useMemo(() => {
    const ev: Ev[] = [];
    divs.forEach((d) => {
      ev.push({ kind: "pay", date: d.pay, div: d });
      if (d.ex) ev.push({ kind: "ex", date: d.ex, div: d });
      if (d.ann) ev.push({ kind: "ann", date: d.ann, div: d });
    });
    return ev;
  }, [divs]);

  // The grid: whole weeks, Monday first, covering the month.
  const first = `${month}-01`;
  const firstDow = (new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7;
  const gridStart = addDays(first, -firstDow);
  const lastDay = addDays(`${shiftMonth(month, 1)}-01`, -1);
  const weeks = Math.ceil((daysBetween(gridStart, lastDay) + 1) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(gridStart, i));
  const gridEnd = days[days.length - 1];

  const order: Record<Kind, number> = { pay: 0, ex: 1, ann: 2 };
  const byDay = useMemo(() => {
    const m: Record<string, Ev[]> = {};
    events.forEach((e) => {
      if (!show[e.kind] || e.date < gridStart || e.date > gridEnd) return;
      (m[e.date] ??= []).push(e);
    });
    Object.values(m).forEach((l) => l.sort((a, b) => order[a.kind] - order[b.kind] || b.div.gross - a.div.gross));
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, show, gridStart, gridEnd]);

  const amt = (d: Div) => (mode === "gross" ? d.gross : d.net);
  const orig = (d: Div, v: number) => origAmount(d, v, base);
  const monthPays = divs.filter((d) => d.pay.startsWith(month));
  const monthTotal = monthPays.reduce((s, d) => s + amt(d), 0);
  // What the month pays in each currency, as the money actually arrives.
  const monthByCcy = Object.entries(monthPays.reduce<Record<string, number>>((m, d) => {
    const o = orig(d, amt(d));
    const k = o != null ? d.ccy : base;
    m[k] = (m[k] ?? 0) + (o ?? amt(d));
    return m;
  }, {})).sort((a, b) => (a[0] === base ? 1 : b[0] === base ? -1 : b[1] - a[1]));
  const monthReceived = monthPays.filter((d) => d.status === "received").reduce((s, d) => s + amt(d), 0);
  const agenda = days.filter((d) => d.startsWith(month) && byDay[d]?.length);
  // Where today falls in the month's list: before its first day still ahead.
  const todayAt = realToday.startsWith(month) ? (() => {
    const i = agenda.findIndex((d) => d >= realToday);
    return i < 0 ? agenda.length : i;
  })() : -1;
  const todayLine = (
    <div key="today-line" style={{ display: "flex", alignItems: "center", gap: 8, margin: "6px 0 2px" }}>
      <span style={{ fontSize: 10, fontWeight: 700, color: "#fff", background: "#dc2626", borderRadius: 4, padding: "1px 6px", letterSpacing: ".04em" }}>
        TODAY · {fmtShortDay(realToday).toUpperCase()}
      </span>
      <span style={{ flex: 1, height: 2, background: "#dc2626", borderRadius: 1 }} />
    </div>
  );
  const usCount = holdings.filter((h) => h.isin.toUpperCase().startsWith("US")).length;

  const chip = (e: Ev) => {
    const col = e.kind === "pay" ? STATUS_COLOR[e.div.status] : KIND_COLOR[e.kind];
    const est = (e.kind === "pay" && (e.div.status === "estimated" || e.div.status === "due")) || (e.kind === "ex" && e.div.exEstimated);
    return (
      <button key={e.kind + e.div.id} className="cal-chip" onClick={() => setSel(e.div)} title={`${KIND_LABEL[e.kind]} · ${e.div.symbol}`}
        style={{
          display: "block", width: "100%", textAlign: "left", border: `1px ${est ? "dashed" : "solid"} ${col}`,
          background: est ? "transparent" : col, color: est ? col : "#fff", borderRadius: 4,
          fontWeight: 600, padding: "0 4px",
          marginTop: 2, overflow: "hidden", textOverflow: "clip", whiteSpace: "nowrap", cursor: "pointer",
        }}>
        {e.kind === "ex" ? "x " : e.kind === "ann" ? "a " : ""}{e.div.symbol}
        {e.kind === "pay" && <span className="cal-amt"> {fmtCcy(amt(e.div), base)}</span>}
      </button>
    );
  };

  return (
    <div className="g-main">
      <div className="card" style={{ padding: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button className="btn-s" onClick={() => setMonth((m) => shiftMonth(m, -1))} aria-label="Previous month">‹</button>
            <div style={{ fontSize: 16, fontWeight: 700, minWidth: 150, textAlign: "center" }}>{monthLabel(month)}</div>
            <button className="btn-s" onClick={() => setMonth((m) => shiftMonth(m, 1))} aria-label="Next month">›</button>
            {month !== realToday.slice(0, 7) && (
              <button className="btn-s" onClick={() => setMonth(realToday.slice(0, 7))}>Today</button>
            )}
          </div>
          <div style={{ display: "flex", gap: 4 }}>
            <button className={`btn-s${mode === "net" ? " act" : ""}`} onClick={() => setMode("net")}>Net</button>
            <button className={`btn-s${mode === "gross" ? " act" : ""}`} onClick={() => setMode("gross")}>Gross</button>
          </div>
        </div>

        <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 8 }}>
          <strong style={{ color: "#d97706", fontSize: 14 }}>{fmtCcy(monthTotal, base)}</strong> {mode} paid in {monthLabel(month).split(" ")[0]}
          {monthReceived > 0 && monthReceived < monthTotal - 0.005 && <> · {fmtCcy(monthReceived, base)} received + {fmtCcy(monthTotal - monthReceived, base)} to come</>}
          {monthByCcy.length > 1 || (monthByCcy[0] && monthByCcy[0][0] !== base) ? (
            <div style={{ marginTop: 2 }}>
              as paid: {monthByCcy.map(([c, v], i) => <span key={c}>{i ? " + " : ""}<strong style={{ color: "#374151" }}>{fmtCcy(v, c)}</strong></span>)}
            </div>
          ) : null}
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
          {(["pay", "ex", "ann"] as Kind[]).map((k) => (
            <button key={k} className={`btn-s${show[k] ? " act" : ""}`} style={{ fontSize: 11, padding: "3px 8px" }}
              onClick={() => setShow((s) => ({ ...s, [k]: !s[k] }))}>
              <span style={{ color: k === "pay" ? STATUS_COLOR.received : KIND_COLOR[k] }}>●</span> {k === "pay" ? "Payments" : k === "ex" ? "Ex-dates" : "Announcements"}
            </button>
          ))}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", borderTop: "1px solid #e5e7eb", borderLeft: "1px solid #e5e7eb" }}>
          {WEEKDAYS.map((w, i) => (
            <div key={i} style={{ textAlign: "center", fontSize: 11, fontWeight: 600, color: "#6b7280", padding: "4px 0", borderRight: "1px solid #e5e7eb", borderBottom: "1px solid #e5e7eb", background: "#f9fafb" }}>{w}</div>
          ))}
          {days.map((d) => {
            const inMonth = d.startsWith(month);
            const evs = byDay[d] ?? [];
            const isToday = d === realToday;
            return (
              <div key={d} className="cal-cell" style={{ padding: 2, borderRight: "1px solid #e5e7eb", borderBottom: "1px solid #e5e7eb", background: inMonth ? "#fff" : "#f9fafb", minWidth: 0 }}>
                <div style={{ textAlign: "center", fontSize: 11, marginBottom: 1 }}>
                  <span style={{
                    display: "inline-block", minWidth: 20, lineHeight: "20px", borderRadius: 10,
                    background: isToday ? "#16a34a" : undefined, color: isToday ? "#fff" : inMonth ? "#374151" : "#d1d5db", fontWeight: isToday ? 700 : 400,
                  }}>{+d.slice(8)}</span>
                </div>
                <div style={{ opacity: inMonth ? 1 : 0.45 }}>
                  {evs.slice(0, 4).map((e) => chip(e))}
                  {evs.length > 4 && <div style={{ fontSize: 10, color: "#6b7280", textAlign: "center" }}>+{evs.length - 4}</div>}
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 11, color: "#6b7280", marginTop: 8 }}>
          <span><span style={{ color: STATUS_COLOR.received }}>■</span> received</span>
          <span><span style={{ color: STATUS_COLOR.declared }}>■</span> declared / announced</span>
          <span><span style={{ color: STATUS_COLOR.estimated }}>□</span> estimated</span>
          <span><span style={{ color: KIND_COLOR.ex }}>■</span> x = ex-date</span>
          <span><span style={{ color: KIND_COLOR.ann }}>■</span> a = announced</span>
          <span style={{ color: "#9ca3af" }}>dashed = estimated date · tap for details</span>
        </div>
      </div>

      <div className="card">
        <div className="st">{monthLabel(month)} · day by day</div>
        {agenda.length === 0 && <div style={{ fontSize: 13, color: "#9ca3af" }}>No dividend dates this month.</div>}
        {agenda.map((d, i) => [i === todayAt && todayLine, (
          <div key={d} style={{ borderTop: i === todayAt ? "none" : "1px solid #f3f4f6", padding: "8px 0", opacity: d < realToday ? 0.55 : 1 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: d === realToday ? "#16a34a" : "#6b7280", textTransform: "uppercase", letterSpacing: ".04em", marginBottom: 4 }}>
              {fmtShortDay(d)} {d >= realToday && <span style={{ fontWeight: 400, textTransform: "none" }}>· {relDays(d, realToday)}</span>}
            </div>
            {byDay[d].map((e) => {
              const col = e.kind === "pay" ? STATUS_COLOR[e.div.status] : KIND_COLOR[e.kind];
              return (
                <button key={e.kind + e.div.id} onClick={() => setSel(e.div)}
                  style={{ display: "flex", width: "100%", alignItems: "center", gap: 8, padding: "5px 0", background: "none", border: 0, cursor: "pointer", textAlign: "left", color: "#111827" }}>
                  <span style={{ width: 8, height: 8, borderRadius: 4, background: col, flex: "none" }} />
                  <span style={{ fontWeight: 700, fontSize: 13, flex: "none" }}>{e.div.symbol}</span>
                  <span style={{ fontSize: 12, color: "#9ca3af", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>{e.div.name}</span>
                  <span style={{ fontSize: 11, color: col, fontWeight: 600, flex: "none" }}>
                    {e.kind === "pay" ? STATUS_LABEL[e.div.status] : KIND_LABEL[e.kind]}
                  </span>
                  <span style={{ minWidth: 76, textAlign: "right", flex: "none", color: e.kind === "pay" ? "#111827" : "#9ca3af", lineHeight: 1.25 }}>
                    <span style={{ display: "block", fontSize: 13, fontWeight: 700 }}>
                      {e.div.status === "estimated" || e.div.status === "due" ? "~" : ""}{fmtCcy(amt(e.div), base)}
                    </span>
                    {(() => {
                      const o = orig(e.div, amt(e.div));
                      return o != null && <span style={{ display: "block", fontSize: 11, color: "#9ca3af" }}>{fmtCcy(o, e.div.ccy)}</span>;
                    })()}
                  </span>
                </button>
              );
            })}
          </div>
        )])}
        {todayAt === agenda.length && agenda.length > 0 && todayLine}
        <div className="note">
          Pay dates: IBKR (received and declared), otherwise estimated from each holding&apos;s usual rhythm.
          Ex-dates: IBKR&apos;s dividend accruals, or Yahoo where its amounts match yours.
          Announcement dates: Nasdaq, for US listings only ({usCount} of {holdings.length} holdings) — no free source publishes them for European lines.
        </div>
      </div>

      {sel && <DividendCard d={sel} base={base} mode={mode} today={realToday} onClose={() => setSel(null)} />}
    </div>
  );
}

// The amount in the currency the dividend is paid in, when that isn't the base currency.
function origAmount(d: Div, v: number, base: string): number | null {
  return d.ccy !== base && d.rate > 0 ? v / d.rate : null;
}

function DividendCard({ d, base, mode, today, onClose }: { d: Div; base: string; mode: "net" | "gross"; today: string; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const col = STATUS_COLOR[d.status];
  const est = d.status === "estimated" || d.status === "due";
  const amount = mode === "gross" ? d.gross : d.net;
  const wht = d.gross - d.net;

  const steps: { label: string; done: boolean; text: string }[] = [
    {
      label: "Announced",
      done: d.status !== "estimated" && d.status !== "due",
      text: d.ann ? `Confirmed · ${fmtLong(d.ann)}`
        : d.status === "received" || d.status === "declared" ? "Confirmed · date not published for this listing"
        : "Not announced yet",
    },
    {
      label: "Ex-date",
      done: !!d.ex && d.ex <= today,
      text: d.ex ? `${d.exEstimated ? "~" : ""}${relDays(d.ex, today)} · ${fmtLong(d.ex)}${d.exEstimated ? " (estimated)" : ""}` : "Unknown",
    },
    {
      label: "Payment",
      done: d.status === "received",
      text: `${est ? "~" : ""}${relDays(d.pay, today)} · ${fmtLong(d.pay)}${est ? " (estimated)" : ""}${d.status === "due" ? " — late by its usual rhythm" : ""}`,
    },
  ];

  return (
    <div className="sheet-bg" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`${d.symbol} dividend`}>
        {/* stays in view while the card scrolls */}
        <div className="sheet-x"><button onClick={onClose} aria-label="Close">✕</button></div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", paddingRight: 44 }}>
          <div>
            <div style={{ fontSize: 26, fontWeight: 800, lineHeight: 1.1 }}>Dividend</div>
            <div style={{ fontSize: 14, fontWeight: 600, color: col, marginTop: 4 }}>{d.symbol}</div>
            <div style={{ fontSize: 12, color: "#6b7280" }}>{d.name}</div>
          </div>
        </div>
        <div style={{ fontSize: 14, marginTop: 8, display: "flex", alignItems: "center", gap: 8 }}>
          {est ? "~" : ""}{fmtLong(d.pay)}
          <span className="pill" style={{ fontSize: 10, background: est ? "transparent" : col, color: est ? col : "#fff", border: `1px solid ${col}` }}>{STATUS_LABEL[d.status]}</span>
        </div>

        <div style={{
          width: 190, height: 190, borderRadius: "50%", margin: "22px auto",
          background: est ? "#fff" : col, border: est ? `3px dashed ${col}` : "none", color: est ? col : "#fff",
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
        }}>
          <div style={{ fontSize: 34, fontWeight: 700 }}>{est ? "~" : ""}{fmtCcy(amount, base)}</div>
          {origAmount(d, amount, base) != null && (
            <div style={{ fontSize: 15, fontWeight: 600, opacity: 0.95 }}>= {fmtCcy(origAmount(d, amount, base)!, d.ccy)}</div>
          )}
          <div style={{ fontSize: 12, opacity: 0.9, marginTop: 4 }}>
            {d.perShare != null ? `${fmtNum(d.perShare, 4)} ${d.ccy}` : "—"}{d.shares != null ? ` × ${fmtNum(d.shares, d.shares % 1 ? 2 : 0)} shares` : ""}
          </div>
          <div style={{ fontSize: 11, opacity: 0.8, marginTop: 2 }}>{mode}</div>
        </div>

        {(() => {
          const foreign = origAmount(d, d.gross, base) != null;
          const rows: [string, number][] = [["Gross", d.gross], ["Withholding", -wht], ["Net", d.net]];
          const cell = (v: number, c: string) => (Math.abs(v) < 0.005 ? "—" : fmtCcy(v, c));
          return (
            <table className="tbl-compact" style={{ marginBottom: 18 }}>
              {foreign && (
                <thead><tr><th></th><th style={{ textAlign: "right" }}>{d.ccy}</th><th style={{ textAlign: "right" }}>{base}</th></tr></thead>
              )}
              <tbody>
                {rows.map(([l, v]) => (
                  <tr key={l}>
                    <td style={{ color: "#6b7280", fontWeight: l === "Net" ? 700 : 400 }}>{l}</td>
                    {foreign && <td style={{ textAlign: "right", fontWeight: l === "Net" ? 700 : 400 }}>{cell(origAmount(d, v, base) ?? 0, d.ccy)}</td>}
                    <td style={{ textAlign: "right", fontWeight: l === "Net" ? 700 : 400 }}>{cell(v, base)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          );
        })()}
        {origAmount(d, d.gross, base) != null && (
          <div className="note" style={{ marginTop: -10, marginBottom: 14 }}>
            1 {d.ccy} = {fmtNum(d.rate, 4)} {base}{d.status === "received" ? ", IBKR's rate on the pay date" : ", the latest rate in your statement"}
          </div>
        )}

        {steps.map((s, i) => (
          <div key={s.label} style={{ display: "flex", gap: 14, position: "relative", paddingBottom: i < steps.length - 1 ? 22 : 0 }}>
            {i < steps.length - 1 && <div style={{ position: "absolute", left: 15, top: 32, bottom: 0, width: 2, background: "#e5e7eb" }} />}
            <div style={{
              width: 32, height: 32, borderRadius: 16, flex: "none", display: "flex", alignItems: "center", justifyContent: "center",
              background: s.done ? "#16a34a" : "#d1d5db", color: "#fff", fontSize: s.done ? 16 : 14, fontWeight: 700,
            }}>{s.done ? "✓" : "…"}</div>
            <div>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{s.label}</div>
              <div style={{ fontSize: 13, color: "#374151", marginTop: 2 }}>{s.text}</div>
            </div>
          </div>
        ))}

        <div className="note" style={{ marginTop: 18 }}>
          {d.status === "received" && "Amount and withholding as booked by IBKR."}
          {d.status === "declared" && "Declared: IBKR has accrued it. Net applies this holding's usual withholding."}
          {d.status === "announced" && "Announced on Nasdaq, not accrued by IBKR yet. Net applies this holding's usual withholding."}
          {est && "Estimated from this holding's usual payments: date and amount may change when it is announced."}
        </div>
        <button className="sheet-close" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
