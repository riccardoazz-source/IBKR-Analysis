"use client";
import { useState, useMemo } from "react";
import {
  AreaChart, Area, ComposedChart, Line,
  XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine,
} from "recharts";
import { fmtCcy, fmtNum, fmtPct, fmtDateS, dayKey } from "@/lib/formatters";
import type { ParsedData } from "@/lib/types";
import { parseIBDate } from "@/lib/parser";
import { computeTWR } from "@/lib/math";

interface Props {
  data: ParsedData;
}

export default function PortfolioChart({ data }: Props) {
  const [period, setPeriod] = useState("MAX");
  const [view, setView] = useState<"value" | "perf">("perf");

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

  const dailyPts = useMemo(() => {
    if (!hasDailyData) return null;
    const sN = nav.startingValue || 0;
    const depMap: Record<string, number> = {};
    const divMap: Record<string, number> = {};

    deposits.forEach((d) => {
      const dt = d.date || parseIBDate(d.dateTime);
      if (!dt) return;
      const k = dayKey(+dt);
      depMap[k] = (depMap[k] || 0) + d.amount * d.fxRate;
    });
    (transfers || []).forEach((t) => {
      if (!t.date) return;
      const k = dayKey(+t.date);
      depMap[k] = (depMap[k] || 0) + t.amount * t.fxRate;
    });
    dividends.forEach((d) => {
      const dt = d.date || parseIBDate(d.dateTime);
      if (!dt) return;
      const k = dayKey(+dt);
      divMap[k] = (divMap[k] || 0) + d.amount * d.fxRate;
    });

    // Time-weighted return, as IBKR shows it: each day's change net of money
    // moved in or out, chained. idxTotal / idxPrice are the growth of 1 since
    // the statement's start; a period's return is the ratio of two of them.
    // Same daily rule as computeTWR (lib/math); the price line also leaves out
    // the dividends paid that day.
    const assetKey = assetIn.amount && isFinite(assetIn.ts) ? dayKey(assetIn.ts) : null;
    let idxTotal = 1, idxPrice = 1;
    return dailyNav.map((pt, i) => {
      const k = dayKey(+pt.date);
      const div = divMap[k] || 0;
      const dep = (depMap[k] || 0) + (k === assetKey ? assetIn.amount : 0);
      const prevNav = i === 0 ? sN : dailyNav[i - 1].total;
      const denom = prevNav + Math.max(0, dep);
      if (denom > 0 && isFinite(pt.total)) {
        const r = (pt.total - prevNav - dep) / denom;
        if (isFinite(r) && r > -0.9 && r < 2) idxTotal *= 1 + r;
        const rp = (pt.total - div - prevNav - dep) / denom;
        if (isFinite(rp) && rp > -0.9 && rp < 2) idxPrice *= 1 + rp;
      }
      const inv = investedAt(+pt.date);
      return {
        ts: +pt.date,
        dateKey: k,
        label: fmtDateS(pt.date),
        nav: pt.total,
        invested: +inv.toFixed(2),
        idxTotal,
        idxPrice,
      };
    });
  }, [dailyNav, nav, deposits, dividends, transfers, investedAt, assetIn, hasDailyData]);

  // The period's points, each with its return since the period began: the
  // series restarts at 0% whatever the timeframe. The base is the close just
  // before the period (so its first day counts), or the statement's start.
  const filtered = useMemo(() => {
    if (!dailyPts) return [];
    const rebase = (pts: typeof dailyPts, base: { idxTotal: number; idxPrice: number }) => pts.map((p) => ({
      ...p,
      simpleTotal: +((p.idxTotal / base.idxTotal - 1) * 100).toFixed(2),
      simplePrice: +((p.idxPrice / base.idxPrice - 1) * 100).toFixed(2),
    }));
    const START = { idxTotal: 1, idxPrice: 1 };
    if (period === "MAX") return rebase(dailyPts, START);
    const now = Date.now();
    const cuts: Record<string, number> = {
      "5D": now - 5 * 864e5,
      "1M": now - 30 * 864e5,
      "6M": now - 182 * 864e5,
      YTD: +new Date(new Date().getFullYear(), 0, 1),
      "1Y": now - 365 * 864e5,
      "5Y": now - 5 * 365 * 864e5,
    };
    const from = dailyPts.findIndex((p) => p.ts >= (cuts[period] || 0));
    if (from < 0 || dailyPts.length - from < 2) return rebase(dailyPts, START);
    // start the line at 0% on the close before the period
    const start = Math.max(0, from - 1);
    return rebase(dailyPts.slice(start), from > 0 ? dailyPts[from - 1] : START);
  }, [dailyPts, period]);

  const twr = useMemo(() => {
    if (!hasDailyData) return { twr: null, noDiv: null };
    return computeTWR(dailyNav, nav.startingValue || 0, deposits, dividends, transfers || []);
  }, [dailyNav, nav, deposits, dividends, transfers, hasDailyData]);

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
              <div style={{ fontSize: 26, fontWeight: 700, color: (last?.simpleTotal || 0) >= 0 ? "#16a34a" : "#dc2626" }}>
                {fmtPct((last?.simpleTotal || 0) / 100)}
              </div>
              <div style={{ display: "flex", gap: 16, marginTop: 4, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#16a34a" }}>— Total (incl. div.)</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#f59e0b" }}>— Price (excl. div.)</span>
                <span style={{ fontSize: 11, color: "#9ca3af" }}>time-weighted · {period === "MAX" ? "since start" : `from 0 at the start of ${period}`}</span>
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
                    <stop offset={perf?.priceStroke ?? 1} stopColor="#ef4444" />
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
                  stroke={perf?.flatPrice ? ((last?.simplePrice ?? 0) < 0 ? "#ef4444" : "#f59e0b") : "url(#perfPriceStroke)"}
                  strokeWidth={2} strokeDasharray="5 3" isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
            <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 6, padding: "5px 0", borderTop: "1px solid #f3f4f6", flexWrap: "wrap" }}>
              <span style={{ fontSize: 11, color: "#9ca3af", marginRight: 4 }}>TWR (full period):</span>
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
