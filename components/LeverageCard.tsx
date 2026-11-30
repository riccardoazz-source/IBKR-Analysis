"use client";
import { useMemo } from "react";
import { ComposedChart, Area, Line, ReferenceLine, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import Stat from "@/components/Stat";
import { fmtCcy, fmtNum, fmtDate, fmtMY } from "@/lib/formatters";
import { analyzeLeverage } from "@/lib/leverage";
import type { ParsedData } from "@/lib/types";

const RED = "#dc2626";
const LTV = "#2563eb";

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

  const chart = res.days.map((d) => ({ ts: +d.date, debt: +d.debt.toFixed(2), lev: +Math.max(0, d.leverage).toFixed(3) }));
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

      <ResponsiveContainer width="100%" height={170}>
        <ComposedChart data={chart} margin={{ top: 4, right: 0, left: 0, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
          <XAxis dataKey="ts" type="number" scale="time" domain={["dataMin", "dataMax"]} ticks={ticks} tickFormatter={(v: number) => new Date(v).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}
            tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} minTickGap={30} />
          <YAxis yAxisId="debt" tick={{ fontSize: 10, fill: "#9ca3af" }} width={50} axisLine={false} tickLine={false} tickFormatter={(v: number) => fmtNum(v, 0)} />
          <YAxis yAxisId="lev" orientation="right" domain={[0, levTop]} ticks={levTicks} allowDataOverflow
            tick={{ fontSize: 10, fill: LTV }} width={40} axisLine={false} tickLine={false} tickFormatter={(v: number) => `${fmtNum(v, 2)}x`} />
          <Tooltip
            labelFormatter={(v: number) => fmtDate(new Date(v))}
            formatter={(v: number, name: string) => (name === "lev" ? [`${fmtNum(v, 2)}x`, "LTV (positions ÷ NAV)"] : [fmtCcy(v, base), "Debt"])}
            contentStyle={{ borderRadius: 8, fontSize: 12, border: "1px solid #e5e7eb" }} />
          <Area yAxisId="debt" type="stepAfter" dataKey="debt" stroke={RED} strokeWidth={1.5} fill={RED} fillOpacity={0.15} isAnimationActive={false} />
          <ReferenceLine yAxisId="lev" y={1} stroke={LTV} strokeDasharray="3 3" strokeOpacity={0.5} />
          <Line yAxisId="lev" type="stepAfter" dataKey="lev" stroke={LTV} strokeWidth={1.5} dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
      <div style={{ display: "flex", gap: 14, fontSize: 11, color: "#6b7280", margin: "2px 0 4px" }}>
        <span><span style={{ color: RED }}>■</span> Debt ({base}, left)</span>
        <span><span style={{ color: LTV }}>━</span> LTV = positions ÷ NAV (right) · highest {fmtNum(Math.max(...res.days.map((d) => d.leverage)), 2)}x</span>
      </div>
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
