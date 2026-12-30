"use client";
import { useState, useMemo } from "react";
import {
  AreaChart, Area, ComposedChart, Line,
  XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine,
} from "recharts";
import { fmtCcy, fmtNum, fmtPct, fmtDateS, dayKey } from "@/lib/formatters";
import type { ParsedData } from "@/lib/types";
import { parseIBDate } from "@/lib/parser";
import { twrIndex, cashFlows, dividendsAtEx, exSettledAt } from "@/lib/math";

interface Props {
  data: ParsedData;
}

export default function PortfolioChart({ data }: Props) {
  const [period, setPeriod] = useState("MAX");
  const [view, setView] = useState<"value" | "perf">("perf");
  // Simple: gain ÷ capital (what the NAV reconciliation shows). TWR: time-weighted, as IBKR.
  const [retType, setRetType] = useState<"simple" | "twr">("simple");

  const { nav, deposits, dividends, account, dailyNav, transfers } = data;
  const hasDailyData = dailyNav && dailyNav.length >= 2;

  // nav.assetTransfers has no date — infer arrival from first daily NAV point
  // that reaches the expected level, to avoid a false -100% spike at period start.
  const assetIn = useMemo(() => {
    const amount = nav.assetTransfers || 0;
    let ts = -Infinity;
    if (amount > 0 && dailyNav.length > 0) {
      const threshold = (nav.startingValue || 0) + amount * 0.7;
      const found = dailyNav.find(pt => pt.total >= threshold);
      ts = found ? +found.date : -Infinity;
    }
    return { amount, ts };
  }, [nav, dailyNav]);

  const investedAt = useMemo(() => {
    const { amount: assetAmt, ts: assetTs } = assetIn;
    return (ts: number) => {
      let inv = nav.startingValue || 0;
      if (ts >= assetTs) inv += assetAmt;
      deposits.filter((d) => d.amount > 0).forEach((d) => {
        const dt = d.date || parseIBDate(d.dateTime);
        if (dt && +dt <= ts) inv += d.amount * d.fxRate;
      });
      (transfers || []).forEach((t) => {
        if (t.date && +t.date <= ts) inv += t.amount * t.fxRate;
      });
      return inv;
    };
  }, [nav, deposits, transfers, assetIn]);

  // Money in and out, with the asset transfer at the day it was inferred to arrive.
  const flows = useMemo(() => [
    ...cashFlows(deposits.map((d) => ({ ...d, date: d.date || parseIBDate(d.dateTime) })), transfers || []),
    ...(assetIn.amount && isFinite(assetIn.ts) ? [{ ts: assetIn.ts, amount: assetIn.amount }] : []),
  ], [deposits, transfers, assetIn]);
  // dated at the ex-date, when the NAV takes them in as accruals
  const divFlows = useMemo(() => dividendsAtEx(dividends, data.dividendAccruals, exSettledAt(dailyNav, nav.startingValue, nav.assetTransfers)),
    [dividends, data.dividendAccruals, dailyNav, nav]);

  // Per day: the NAV, the money moved in or out up to then (cumFlow) and the
  // dividends received (cumDiv), with flows on the day the NAV took them in
  // (lib/math twrIndex), plus the time-weighted index for the TWR line below.
  const dailyPts = useMemo(() => {
    if (!hasDailyData) return null;
    const idx = twrIndex(dailyNav, nav.startingValue || 0, flows, divFlows);
    let cumFlow = 0, cumDiv = 0;
    return dailyNav.map((pt, i) => {
      cumFlow += idx.flows[i];
      cumDiv += idx.dividends[i];
      return {
        ts: +pt.date,
        dateKey: dayKey(+pt.date),
        label: fmtDateS(pt.date),
        nav: pt.total,
        invested: +investedAt(+pt.date).toFixed(2),
        cumFlow,
        cumDiv,
        idxTotal: idx.total[i],
        idxPrice: idx.price[i],
      };
    });
  }, [dailyNav, nav, flows, divFlows, investedAt, hasDailyData]);

  // The period's points, each with its return since the period began: the
  // series restarts at 0% whatever the timeframe. The base is the close just
  // before the period (so its first day counts), or the statement's start.
  const filtered = useMemo(() => {
    if (!dailyPts) return [];
    // Return on the money at work, as the NAV reconciliation computes it:
    // the gain since the period began over the capital — the NAV at its start
    // plus the money put in (or taken out) since. Over MAX this is exactly
    // Profit / Loss ÷ Capital base.
    // TWR instead: the ratio of the time-weighted indices.
    type Base = { nav: number; cumFlow: number; cumDiv: number; idxTotal: number; idxPrice: number };
    const rebase = (pts: typeof dailyPts, base: Base) => pts.map((p) => {
      if (retType === "twr") {
        return {
          ...p,
          simpleTotal: +((p.idxTotal / base.idxTotal - 1) * 100).toFixed(2),
          simplePrice: +((p.idxPrice / base.idxPrice - 1) * 100).toFixed(2),
        };
      }
      const flowsSince = p.cumFlow - base.cumFlow;
      const capital = base.nav + flowsSince;
      const gain = p.nav - base.nav - flowsSince;
      const ok = capital > 0;
      return {
        ...p,
        simpleTotal: ok ? +((gain / capital) * 100).toFixed(2) : 0,
        simplePrice: ok ? +(((gain - (p.cumDiv - base.cumDiv)) / capital) * 100).toFixed(2) : 0,
      };
    });
    const START: Base = { nav: nav.startingValue || 0, cumFlow: 0, cumDiv: 0, idxTotal: 1, idxPrice: 1 };
    if (period === "MAX") return rebase(dailyPts, START);
    // Counted back from the last day with data, not from today: when the data
    // is a few days old (holidays, a failed refresh) 5D would otherwise be empty.
    const now = dailyPts[dailyPts.length - 1].ts;
    const cuts: Record<string, number> = {
      "5D": now - 5 * 864e5,
      "1M": now - 30 * 864e5,
      "6M": now - 182 * 864e5,
      YTD: Date.UTC(new Date(now).getUTCFullYear(), 0, 1),
      "1Y": now - 365 * 864e5,
      "5Y": now - 5 * 365 * 864e5,
    };
    const from = dailyPts.findIndex((p) => p.ts >= (cuts[period] || 0));
    if (from < 0 || dailyPts.length - from < 2) return rebase(dailyPts, START);
    // start the line at 0% on the close before the period
    const start = Math.max(0, from - 1);
    return rebase(dailyPts.slice(start), from > 0 ? dailyPts[from - 1] : START);
  }, [dailyPts, period, nav, retType]);

  // The other measure over the whole statement, for the footer: TWR under
  // Simple, Simple under TWR — the same numbers as the chart's MAX in that mode.
  const twr = useMemo(() => {
    const lastPt = dailyPts?.[dailyPts.length - 1];
    if (!hasDailyData || !lastPt) return { twr: null, noDiv: null };
    if (retType === "simple") return { twr: lastPt.idxTotal - 1, noDiv: lastPt.idxPrice - 1 };
    const capital = (nav.startingValue || 0) + lastPt.cumFlow;
    if (!(capital > 0)) return { twr: null, noDiv: null };
    const gain = lastPt.nav - capital;
    return { twr: gain / capital, noDiv: (gain - lastPt.cumDiv) / capital };
  }, [dailyPts, hasDailyData, retType, nav]);

  const last = filtered[filtered.length - 1];

  // Performance chart geometry: a fixed y-domain that always includes 0, with
  // regular steps, and per-series gradient stops at 0 so each line turns red
  // where it goes negative. SVG gradients default to the shape's
  // own bounding box, so each stop is placed within that series' own range.
  const perf = useMemo(() => {
    const t = filtered.map((p) => p.simpleTotal);
    const pr = filtered.map((p) => p.simplePrice);
    const all = [...t, ...pr];
    if (!all.length) return null;
    const min = Math.min(...all), max = Math.max(...all);
    const span = Math.max(max, 0) - Math.min(min, 0) || 1;
    const step = [1, 2, 5, 10, 20, 25, 50, 100].find((s) => span / s <= 6) ?? 200;
    const pad = span * 0.06;
    const lo = min >= 0 ? 0 : Math.floor((min - pad) / step) * step;
    const hi = max <= 0 ? 0 : Math.ceil((max + pad) / step) * step;
    // Where 0 falls inside [hi..lo], top to bottom, clamped: 1 = all positive.
    const zeroAt = (top: number, bottom: number) =>
      top <= 0 ? 0 : bottom >= 0 ? 1 : top / (top - bottom);
    const tMax = Math.max(...t), tMin = Math.min(...t), pMax = Math.max(...pr), pMin = Math.min(...pr);
    const ticks: number[] = [];
    for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(+v.toFixed(6));
    return {
      domain: [lo, hi] as [number, number],
      ticks,
      totalStroke: zeroAt(tMax, tMin),
      priceStroke: zeroAt(pMax, pMin),
      // a perfectly flat series has a zero-height box, where a gradient paints nothing
      flatTotal: tMax === tMin,
      flatPrice: pMax === pMin,
    };
  }, [filtered]);

  if (!hasDailyData) return (
    <div className="card">
      <div style={{ background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 8, padding: "10px 14px", fontSize: 12, color: "#92400e" }}>
        <strong>⚠ No daily NAV data.</strong> Add <strong>Equity Summary in Base Currency (Daily)</strong> to your Flex Query.
      </div>
    </div>
  );

  return (
    <div className="card" style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ padding: "14px 16px 0", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <button className={`btn-s${view === "value" ? " act" : ""}`} onClick={() => setView("value")}>Value</button>
          <button className={`btn-s${view === "perf" ? " act" : ""}`} onClick={() => setView("perf")}>Performance</button>
          <span style={{ fontSize: 10, color: "#16a34a", background: "#f0fdf4", padding: "2px 7px", borderRadius: 99, border: "1px solid #bbf7d0" }}>● daily</span>
        </div>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {["5D", "1M", "6M", "YTD", "1Y", "5Y", "MAX"].map((p) => (
            <button key={p} className={`btn-s${period === p ? " act" : ""}`} onClick={() => setPeriod(p)}>{p}</button>
          ))}
        </div>
      </div>

      <div style={{ padding: "10px 16px 4px" }}>
        {view === "value" ? (
          <>
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 26, fontWeight: 700, color: "#111827" }}>{fmtCcy(last?.nav, account.currency)}</div>
              <div style={{ display: "flex", gap: 20, marginTop: 4 }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: (last?.simpleTotal || 0) >= 0 ? "#16a34a" : "#dc2626" }}>
                  Return {period === "MAX" ? "since start" : period}: {fmtPct((last?.simpleTotal || 0) / 100)}
                </span>
                <span style={{ fontSize: 13, fontWeight: 600, color: (last?.simplePrice || 0) >= 0 ? "#f59e0b" : "#dc2626" }}>
                  Excl. div.: {fmtPct((last?.simplePrice || 0) / 100)}
                </span>
              </div>
            </div>
            <ResponsiveContainer width="100%" height={200}>
              <AreaChart data={filtered} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="gN" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#2563eb" stopOpacity={0.12} />
                    <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="gI" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#9ca3af" stopOpacity={0.08} />
                    <stop offset="95%" stopColor="#9ca3af" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                <YAxis tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} width={72} tickFormatter={(v) => fmtNum(v, 0)} />
                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 12, border: "1px solid #e5e7eb" }} formatter={(v: number, n: string) => [fmtCcy(v, account.currency), n === "nav" ? "NAV" : "Invested"]} />
                <Area type="monotone" dataKey="invested" stroke="#d1d5db" strokeWidth={1.5} strokeDasharray="4 3" fill="url(#gI)" name="invested" connectNulls />
                <Area type="monotone" dataKey="nav" stroke="#2563eb" strokeWidth={2} fill="url(#gN)" name="nav" connectNulls />
              </AreaChart>
            </ResponsiveContainer>
          </>
        ) : (
          <>
            <div style={{ marginBottom: 6 }}>
              <div style={{ display: "flex", gap: 4, marginBottom: 6 }}>
                <button className={`btn-s${retType === "simple" ? " act" : ""}`} onClick={() => setRetType("simple")}
                  title="Gain ÷ capital (NAV at the start + money put in since), as the NAV reconciliation">Simple</button>
                <button className={`btn-s${retType === "twr" ? " act" : ""}`} onClick={() => setRetType("twr")}
                  title="Time-weighted return (chain-linked daily returns), as IBKR shows it">TWR</button>
              </div>
              <div style={{ fontSize: 26, fontWeight: 700, color: (last?.simpleTotal || 0) >= 0 ? "#16a34a" : "#dc2626" }}>
                {fmtPct((last?.simpleTotal || 0) / 100)}
              </div>
              <div style={{ display: "flex", gap: 16, marginTop: 4, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#16a34a" }}>— Total (incl. div.)</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#f59e0b" }}>— Price (excl. div.)</span>
                <span style={{ fontSize: 11, color: "#9ca3af" }}>{retType === "twr" ? "time-weighted" : "gain ÷ capital"} · {period === "MAX" ? "since start" : `from 0 at the start of ${period}`}</span>
              </div>
            </div>
            <ResponsiveContainer width="100%" height={200}>
              <ComposedChart data={filtered} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="perfTotalStroke" x1="0" y1="0" x2="0" y2="1">
                    <stop offset={perf?.totalStroke ?? 1} stopColor="#16a34a" />
                    <stop offset={perf?.totalStroke ?? 1} stopColor="#dc2626" />
                  </linearGradient>
                  <linearGradient id="perfPriceStroke" x1="0" y1="0" x2="0" y2="1">
                    <stop offset={perf?.priceStroke ?? 1} stopColor="#f59e0b" />
                    <stop offset={perf?.priceStroke ?? 1} stopColor="#dc2626" />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                <YAxis
                  domain={perf?.domain ?? ["auto", "auto"]}
                  ticks={perf?.ticks}
                  interval={0}
                  allowDataOverflow
                  tick={(props: { x: number; y: number; payload: { value: number } }) => (
                    <text x={props.x} y={props.y} dy={3} textAnchor="end" fontSize={10}
                      fill={props.payload.value < 0 ? "#dc2626" : "#9ca3af"} fontWeight={props.payload.value === 0 ? 700 : 400}>
                      {props.payload.value.toFixed(1)}%
                    </text>
                  )}
                  axisLine={false} tickLine={false} width={44}
                />
                <Tooltip
                  contentStyle={{ borderRadius: 8, fontSize: 12, border: "1px solid #e5e7eb" }}
                  formatter={(v: number, n: string) => [
                    <span key="v" style={{ color: v < 0 ? "#dc2626" : undefined, fontWeight: 600 }}>{(v >= 0 ? "+" : "") + v?.toFixed(2)}%</span>,
                    n === "simpleTotal" ? "Total (incl. div.)" : "Price (excl. div.)",
                  ]}
                />
                <ReferenceLine y={0} stroke="#6b7280" strokeWidth={1.25} />
                <Line
                  type="monotone" dataKey="simpleTotal" name="simpleTotal" connectNulls dot={false}
                  stroke={perf?.flatTotal ? ((last?.simpleTotal ?? 0) < 0 ? "#dc2626" : "#16a34a") : "url(#perfTotalStroke)"}
                  strokeWidth={2.5} isAnimationActive={false}
                />
                <Line
                  type="monotone" dataKey="simplePrice" name="simplePrice" connectNulls dot={false}
                  stroke={perf?.flatPrice ? ((last?.simplePrice ?? 0) < 0 ? "#dc2626" : "#f59e0b") : "url(#perfPriceStroke)"}
                  strokeWidth={2} strokeDasharray="5 3" isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
            <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 6, padding: "5px 0", borderTop: "1px solid #f3f4f6", flexWrap: "wrap" }}>
              <span style={{ fontSize: 11, color: "#9ca3af", marginRight: 4 }}>{retType === "simple" ? "Time-weighted (TWR)" : "Simple (gain ÷ capital)"}, full period:</span>
              <span style={{ fontSize: 11, fontWeight: 600, color: twr.twr != null ? (twr.twr >= 0 ? "#16a34a" : "#dc2626") : "#9ca3af" }}>
                {fmtPct(twr.twr)} incl. div.
              </span>
              <span style={{ fontSize: 10, color: "#d1d5db" }}>·</span>
              <span style={{ fontSize: 11, fontWeight: 600, color: twr.noDiv != null ? (twr.noDiv >= 0 ? "#f59e0b" : "#dc2626") : "#9ca3af" }}>
                {fmtPct(twr.noDiv)} excl. div.
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
