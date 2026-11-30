"use client";
import { useMemo, useState } from "react";
import { ComposedChart, Area, Line, ReferenceLine, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import Stat from "@/components/Stat";
import { fmtCcy, fmtNum, fmtDate, fmtMY } from "@/lib/formatters";
import { analyzeLeverage } from "@/lib/leverage";
import { BENCH } from "@/lib/constants";
import type { ParsedData, Benchmarks } from "@/lib/types";

const RED = "#dc2626";
const LTV = "#0f766e"; // apart from the index colours (lib/constants BENCH)

// Margin debt over the period: how much, when, what it cost and what it earned.
export default function LeverageCard({ data }: { data: ParsedData }) {
  const base = data.account.currency;
  const res = useMemo(() => {
    const flows = [
      ...data.deposits.map((d) => ({ date: d.date, amount: d.amount * d.fxRate })),
      ...(data.transfers || []).map((t) => ({ date: t.date, amount: t.amount * t.fxRate })),
    ];
    const interest = data.cashTxns
      .filter((t) => /broker interest/i.test(t.type) && t.amount < 0)
      .map((t) => ({ date: t.date, amount: t.amount * t.fxRate }));
    return analyzeLeverage(data.dailyNav, flows, interest);
  }, [data]);

  // An index drawn over the debt, to judge the timing: was money borrowed
  // before rises or before falls?
  const [benchKey, setBenchKey] = useState<string>("");
  const [benchData, setBenchData] = useState<Benchmarks | null>(null);
  const [benchState, setBenchState] = useState<"" | "loading" | "error">("");
  const pickBench = async (key: string) => {
    setBenchKey(key);
    if (!key || benchData || !res) return;
    setBenchState("loading");
    try {
      const from = res.days[0].date.toISOString().slice(0, 10);
      const to = new Date(+res.days[res.days.length - 1].date + 86400000).toISOString().slice(0, 10);
      const r = await fetch(`/api/benchmarks?from=${from}&to=${to}`);
      if (!r.ok) throw new Error();
      setBenchData((await r.json()) as Benchmarks);
      setBenchState("");
    } catch {
      setBenchState("error");
    }
  };
  const bench = BENCH.find((b) => b.key === benchKey);
  const benchSeries = bench && benchData ? benchData[bench.key as keyof Benchmarks]?.series ?? null : null;

  if (!res) {
    return (
      <div className="card">
        <div className="st" style={{ marginBottom: 4 }}>Margin debt over time</div>
        <div style={{ fontSize: 12, color: "#9ca3af" }}>
          Needs the daily cash balance: in the Flex Query, select the <strong>Cash</strong> field (or Select All) in the
          <strong> Net Asset Value (NAV) in Base</strong> section, then refresh from IBKR.
        </div>
      </div>
    );
  }
  if (res.daysInDebt === 0) {
    return (
      <div className="card">
        <div className="st" style={{ marginBottom: 4 }}>Margin debt over time</div>
        <div style={{ fontSize: 12.5, color: "#16a34a" }}>No margin debt on any day of the period.</div>
      </div>
    );
  }

  // index return since the period start, carried to each report day
  const benchAt = (() => {
    if (!benchSeries?.length) return null;
    const pts = benchSeries.map((b) => ({ t: Date.parse(b.date), cum: b.cum })).sort((a, b) => a.t - b.t);
    let j = 0;
    return res.days.map((d) => {
      while (j + 1 < pts.length && pts[j + 1].t <= +d.date + 43200000) j++;
      return pts[j].t <= +d.date + 43200000 ? pts[j].cum : null;
    });
  })();
  const chart = res.days.map((d, i) => ({
    ts: +d.date, debt: +d.debt.toFixed(2), lev: +Math.max(0, d.leverage).toFixed(3),
    idx: benchAt && benchAt[i] != null ? +(benchAt[i]! * 100).toFixed(2) : undefined,
  }));
  // Timing: the index's compounded return over the days you held debt, and
  // over the days you didn't.
  const timing = (() => {
    if (!benchAt) return null;
    let withDebt = 1, without = 1, nWith = 0, nWithout = 0;
    for (let i = 1; i < res.days.length; i++) {
      const a = benchAt[i - 1], b = benchAt[i];
      if (a == null || b == null) continue;
      const r = (1 + b) / (1 + a);
      if (res.days[i - 1].debt > 0.5) { withDebt *= r; nWith++; } else { without *= r; nWithout++; }
    }
    // per year, so stretches of different length compare fairly
    const ann = (g: number, n: number) => (n >= 5 ? Math.pow(g, 252 / n) - 1 : null);
    return { withDebt: withDebt - 1, without: without - 1, nWith, nWithout, annWith: ann(withDebt, nWith), annWithout: ann(without, nWithout) };
  })();
  // LTV axis from 0 (all cash) through 1x (no debt) to the highest, in clean steps
  const levMax = Math.max(1, ...chart.map((c) => c.lev));
  const levStep = levMax > 2 ? 0.5 : 0.25;
  const levTop = Math.ceil(levMax / levStep) * levStep;
  const levTicks = Array.from({ length: Math.round(levTop / levStep) + 1 }, (_, i) => +(i * levStep).toFixed(2));
  const months = res.months.filter((m) => m.maxDebt > 0.5 || m.interest < -0.005);
  const good = res.net >= 0;

  // one tick per month start, so labels never repeat
  const ticks: number[] = [];
  {
    const a = new Date(chart[0].ts), b = chart[chart.length - 1].ts;
    for (let d = Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + 1, 1); d <= b; d = Date.UTC(new Date(d).getUTCFullYear(), new Date(d).getUTCMonth() + 1, 1)) ticks.push(d);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="g4">
        <Stat label="Debt now" value={fmtCcy(res.current.debt, base)} color={res.current.debt > 0.5 ? RED : "#16a34a"}
          sub={`leverage ${fmtNum(res.current.leverage, 2)}x`} />
        <Stat label="Highest debt" value={fmtCcy(res.max.debt, base)} color={RED}
          sub={`${fmtDate(res.max.date)} · ${fmtNum(res.max.leverage, 2)}x`} />
        <Stat label="Days with debt" value={`${res.daysInDebt} of ${res.totalDays}`}
          sub={`avg ${fmtCcy(res.avgDebt, base)} when in debt`} />
        <Stat label="Interest paid" value={fmtCcy(res.interest, base)} color={RED}
          sub={res.effRate != null ? `≈ ${fmtNum(res.effRate * 100, 1)}% a year on the average debt` : "margin interest"} />
      </div>

      <div className="card">
      <div className="st">Margin debt over time</div>

      {/* Did it pay for itself? */}
      <div style={{ padding: "10px 12px", borderRadius: 8, marginBottom: 12, background: good ? "#f0fdf4" : "#fef2f2", border: `1px solid ${good ? "#bbf7d0" : "#fecaca"}` }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "4px 14px", fontSize: 13 }}>
          <span>Borrowed money earned <strong className={res.earned >= 0 ? "pos" : "neg"}>{fmtCcy(res.earned, base)}</strong></span>
          <span>interest cost <strong className="neg">{fmtCcy(res.interest, base)}</strong></span>
          <span style={{ fontWeight: 700 }}>= net <span className={good ? "pos" : "neg"} style={{ fontSize: 15 }}>{fmtCcy(res.net, base)}</span></span>
        </div>
        <div style={{ fontSize: 11.5, color: "#6b7280", marginTop: 4 }}>
          {good
            ? "The debt paid for itself: what the borrowed money made on your positions beat the interest."
            : res.earned < 0
              ? "The debt hurt twice: the borrowed money lost along with your positions, and it cost interest on top."
              : "The debt earned less than it cost: without it you would be better off by the net amount."}
          {" "}Earned = each day's debt × that day's return on your positions (dividends included).
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", marginBottom: 6 }}>
        <span style={{ fontSize: 11, color: "#6b7280", marginRight: 4 }}>Compare with</span>
        <button className={`btn-s${!benchKey ? " act" : ""}`} style={{ padding: "3px 9px", fontSize: 11 }} onClick={() => pickBench("")}>None</button>
        {BENCH.map((b) => (
          <button key={b.key} className={`btn-s${benchKey === b.key ? " act" : ""}`} style={{ padding: "3px 9px", fontSize: 11 }} onClick={() => pickBench(b.key)}>
            <span style={{ color: benchKey === b.key ? "#fff" : b.color }}>╌</span> {b.label.replace(/ \(.*\)$/, "")}
          </button>
        ))}
        {benchState === "loading" && <span style={{ fontSize: 11, color: "#9ca3af" }}>loading…</span>}
        {benchState === "error" && <span style={{ fontSize: 11, color: "#dc2626" }}>could not load the index — try again</span>}
        {bench && benchData && !benchSeries && <span style={{ fontSize: 11, color: "#dc2626" }}>no data for {bench.label}</span>}
      </div>
      <ResponsiveContainer width="100%" height={200}>
        <ComposedChart data={chart} margin={{ top: 4, right: 0, left: 0, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
          <XAxis dataKey="ts" type="number" scale="time" domain={["dataMin", "dataMax"]} ticks={ticks} tickFormatter={(v: number) => new Date(v).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}
            tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} minTickGap={30} />
          <YAxis yAxisId="debt" tick={{ fontSize: 10, fill: "#9ca3af" }} width={50} axisLine={false} tickLine={false} tickFormatter={(v: number) => fmtNum(v, 0)} />
          <YAxis yAxisId="lev" orientation="right" domain={[0, levTop]} ticks={levTicks} allowDataOverflow
            tick={{ fontSize: 10, fill: LTV }} width={40} axisLine={false} tickLine={false} tickFormatter={(v: number) => `${fmtNum(v, 2)}x`} />
          <Tooltip
            labelFormatter={(v: number) => fmtDate(new Date(v))}
            formatter={(v: number, name: string) => (name === "lev" ? [`${fmtNum(v, 2)}x`, "LTV (positions ÷ NAV)"]
              : name === "idx" ? [`${v >= 0 ? "+" : ""}${fmtNum(v, 2)}% since ${fmtDate(res.days[0].date)}`, bench?.label ?? "Index"]
              : [fmtCcy(v, base), "Debt"])}
            contentStyle={{ borderRadius: 8, fontSize: 12, border: "1px solid #e5e7eb" }} />
          <Area yAxisId="debt" type="stepAfter" dataKey="debt" stroke={RED} strokeWidth={1.5} fill={RED} fillOpacity={0.15} isAnimationActive={false} />
          {benchAt && <YAxis yAxisId="idx" hide domain={["auto", "auto"]} />}
          {benchAt && (
            <Line yAxisId="idx" type="monotone" dataKey="idx" stroke={bench!.color} strokeWidth={1.5} strokeDasharray="5 4" dot={false} connectNulls isAnimationActive={false} />
          )}
          <ReferenceLine yAxisId="lev" y={1} stroke={LTV} strokeDasharray="3 3" strokeOpacity={0.5} />
          <Line yAxisId="lev" type="stepAfter" dataKey="lev" stroke={LTV} strokeWidth={1.5} dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
      <div style={{ display: "flex", gap: 14, fontSize: 11, color: "#6b7280", margin: "2px 0 4px" }}>
        <span><span style={{ color: RED }}>■</span> Debt ({base}, left)</span>
        <span><span style={{ color: LTV }}>━</span> LTV = positions ÷ NAV (right) · highest {fmtNum(Math.max(...res.days.map((d) => d.leverage)), 2)}x</span>
        {bench && benchAt && <span><span style={{ color: bench.color }}>╌</span> {bench.label}</span>}
      </div>
      {timing && bench && (
        <div style={{ fontSize: 12, color: "#374151", background: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: 7, padding: "7px 10px", margin: "6px 0" }}>
          {bench.label} on the days you had debt: <strong className={timing.withDebt >= 0 ? "pos" : "neg"}>{timing.withDebt >= 0 ? "+" : ""}{fmtNum(timing.withDebt * 100, 1)}%</strong>
          <span style={{ color: "#9ca3af" }}> ({timing.nWith} days)</span>
          {" · "}on the days without: <strong className={timing.without >= 0 ? "pos" : "neg"}>{timing.without >= 0 ? "+" : ""}{fmtNum(timing.without * 100, 1)}%</strong>
          <span style={{ color: "#9ca3af" }}> ({timing.nWithout} days)</span>
          {timing.annWith != null && timing.annWithout != null && (
            <div style={{ fontSize: 11, color: "#6b7280", marginTop: 2 }}>
              Per year: {fmtNum(timing.annWith * 100, 1)}% with debt vs {fmtNum(timing.annWithout * 100, 1)}% without —{" "}
              {Math.abs(timing.annWith - timing.annWithout) < 0.02
                ? "about the same: the timing made little difference."
                : timing.annWith > timing.annWithout
                  ? "good timing: the market rose faster while you were borrowing."
                  : "the market did better while you weren't borrowing: the debt came at less favourable moments."}
            </div>
          )}
        </div>
      )}
      <div style={{ fontSize: 10.5, color: "#9ca3af", margin: "2px 0 12px" }}>
        Borrowed from IBKR each day (cash below zero, all currencies netted in {base}). A debt in one currency held
        against cash in another still pays interest, so the interest can exceed what this curve suggests.
      </div>

      <div className="tbl-x"><table className="stack-sm tbl-compact">
        <thead><tr>
          <th>Month</th>
          <th style={{ textAlign: "right" }}>Avg debt</th>
          <th style={{ textAlign: "right" }}>Max debt</th>
          <th style={{ textAlign: "right" }}>Days</th>
          <th style={{ textAlign: "right" }}>Earned</th>
          <th style={{ textAlign: "right" }}>Interest</th>
          <th style={{ textAlign: "right" }}>Net</th>
        </tr></thead>
        <tbody>
          {months.map((m) => (
            <tr key={m.key}>
              <td style={{ fontWeight: 600 }}>{fmtMY(new Date(`${m.key}-15T12:00:00Z`))}</td>
              <td style={{ textAlign: "right" }}>{fmtCcy(m.avgDebt, base)}</td>
              <td style={{ textAlign: "right", color: RED }}>{fmtCcy(m.maxDebt, base)}</td>
              <td style={{ textAlign: "right", color: "#6b7280" }}>{m.daysInDebt} of {m.days}</td>
              <td style={{ textAlign: "right" }} className={m.earned >= 0 ? "pos" : "neg"}>{fmtCcy(m.earned, base)}</td>
              <td style={{ textAlign: "right" }} className="neg">{m.interest ? fmtCcy(m.interest, base) : "—"}</td>
              <td style={{ textAlign: "right", fontWeight: 700 }} className={m.net >= 0 ? "pos" : "neg"}>{fmtCcy(m.net, base)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr>
          <td>TOTAL</td>
          <td style={{ textAlign: "right" }}>{fmtCcy(res.avgDebt, base)}</td>
          <td style={{ textAlign: "right", color: RED }}>{fmtCcy(res.max.debt, base)}</td>
          <td style={{ textAlign: "right", color: "#6b7280" }}>{res.daysInDebt} of {res.totalDays}</td>
          <td style={{ textAlign: "right" }} className={res.earned >= 0 ? "pos" : "neg"}>{fmtCcy(res.earned, base)}</td>
          <td style={{ textAlign: "right" }} className="neg">{fmtCcy(res.interest, base)}</td>
          <td style={{ textAlign: "right" }} className={good ? "pos" : "neg"}>{fmtCcy(res.net, base)}</td>
        </tr></tfoot>
      </table></div>
      </div>
    </div>
  );
}
