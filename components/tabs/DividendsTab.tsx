"use client";
import { useState, useMemo, useEffect, Fragment } from "react";
import { DIV } from "@/lib/palette";
import { BarChart, Bar, Cell, Rectangle, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, LineChart, Line, ReferenceLine } from "recharts";
import Stat from "@/components/Stat";
import PinnedPanel from "@/components/PinnedPanel";
import MonthPayments, { receivedInMonth, ACCRUED, EXPECTED, type ReceivedRow } from "@/components/MonthPayments";
import { forecastClock, holdingsOf, fxRates, forecastHoldings } from "@/lib/dividend-forecast";
import { monthKey } from "@/lib/forecast";
import { useYahooHistories, loadedHistories } from "@/lib/use-yahoo-histories";
import { fmtCcy, fmtNum, fmtDate, fmtMY } from "@/lib/formatters";
import { COLORS } from "@/lib/constants";
import { parseIBDate } from "@/lib/parser";
import type { ParsedData } from "@/lib/types";

function YieldBadge({ symbol, isin, currency }: { symbol: string; isin: string; currency: string }) {
  const [yld, setYld] = useState<number | null | "loading">("loading");
  useEffect(() => {
    fetch(`/api/dividend-yield?symbol=${encodeURIComponent(symbol)}&isin=${encodeURIComponent(isin)}&currency=${encodeURIComponent(currency)}`)
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(d => setYld(typeof d.yield === "number" ? d.yield : null))
      .catch(() => setYld(null));
  }, [symbol, isin, currency]);

  if (yld === "loading") return <span style={{ fontSize: 11, color: "#9ca3af" }}>yield…</span>;
  if (yld == null) return null;
  return (
    <span style={{ fontSize: 11, color: "#16a34a", background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: 4, padding: "2px 6px", fontWeight: 600 }}>
      ~{fmtNum(yld * 100, 2)}% yield
    </span>
  );
}

interface PriceResult { series: { date: string; price: number }[]; currency: string; ticker: string; }

const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function shortTs(ts: number) {
  const d = new Date(ts);
  return `${String(d.getUTCDate()).padStart(2,"0")} ${MONTHS[d.getUTCMonth()]}`;
}
function longTs(ts: number) {
  const d = new Date(ts);
  return `${String(d.getUTCDate()).padStart(2,"0")} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function PriceChartInDiv({ symbol, isin, currency, from, to, domainMin, domainMax, divDates }: {
  symbol: string; isin: string; currency: string; from: string; to: string;
  domainMin: number; domainMax: number; divDates: string[];
}) {
  const [stock, setStock] = useState<PriceResult | null | "loading">("loading");
  useEffect(() => {
    if (!from) return;
    setStock("loading");
    fetch(`/api/stock?symbol=${encodeURIComponent(symbol)}&isin=${encodeURIComponent(isin)}&currency=${encodeURIComponent(currency)}&from=${from}&to=${to}`)
      .then(r => r.ok ? r.json() as Promise<PriceResult> : Promise.reject())
      .then(d => setStock(d))
      .catch(() => setStock(null));
  }, [symbol, isin, currency, from, to]);

  const divDateSet = new Set(divDates);
  const tsSeries = stock && stock !== "loading"
    ? stock.series.map(pt => ({ ts: new Date(pt.date).getTime(), price: pt.price, isDiv: divDateSet.has(pt.date) }))
    : [];

  const divDot = (props: { cx?: number; cy?: number; payload?: { ts: number; isDiv?: boolean } }) => {
    const { cx, cy, payload } = props;
    if (!payload?.isDiv) return null;
    return (
      <g key={`d-${payload.ts}`}>
        <circle cx={cx} cy={cy} r={5} fill={DIV.received} stroke="#fff" strokeWidth={1.5} />
        <text x={cx} y={(cy ?? 0) - 8} textAnchor="middle" fontSize={8} fill={DIV.text} fontWeight={700}>D</text>
      </g>
    );
  };

  return (
    <div style={{ padding: "14px 16px 0" }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: ".05em", marginBottom: 8 }}>
        {stock && stock !== "loading" ? `Price history — ${stock.ticker} (${stock.currency})` : "Price history"}
      </div>
      {stock === "loading" ? (
        <div style={{ fontSize: 11, color: "#9ca3af", padding: "8px 0" }}>Loading price data…</div>
      ) : stock && tsSeries.length > 0 ? (
        <>
          <ResponsiveContainer width="100%" height={120}>
            <LineChart data={tsSeries} margin={{ top: 14, right: 8, left: 0, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
              <XAxis dataKey="ts" type="number" scale="time" domain={[domainMin, domainMax]} tickFormatter={shortTs} tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
              <YAxis tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} width={52} tickFormatter={(v: number) => fmtNum(v, 2)} domain={["auto", "auto"]} />
              <Tooltip contentStyle={{ borderRadius: 8, fontSize: 11, border: "1px solid #e5e7eb" }}
                formatter={(v: number) => [`${fmtNum(v, 2)} ${(stock as PriceResult).currency}`, "Price"]}
                labelFormatter={(ts: number) => longTs(ts)} />
              <Line type="monotone" dataKey="price" stroke="#374151" strokeWidth={2} dot={divDot as never} connectNulls />
            </LineChart>
          </ResponsiveContainer>
          <div style={{ fontSize: 10, color: "#9ca3af", marginTop: 4 }}>● Green = dividend payment date</div>
        </>
      ) : (
        <div style={{ fontSize: 11, color: "#9ca3af", padding: "6px 0" }}>No price data found for &ldquo;{symbol}&rdquo;</div>
      )}
    </div>
  );
}

// Bring an opened month's payments into view, clear of the sticky header.
function scrollToId(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }));
}

export default function DividendsTab({ data }: { data: ParsedData }) {
  const { dividends, withholding, account, positions } = data;
  const base = account.currency;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [secFilter, setSecFilter] = useState("all");
  const [divFilter, setDivFilter] = useState("all");
  // Month opened to show its individual payments, from the chart or the table.
  const [openMonth, setOpenMonth] = useState<string | null>(null);
  const toggleMonth = (k: string) => setOpenMonth((cur) => (cur === k ? null : k));
  // Years of the monthly summary the user opened or closed; by default only the
  // newest year is open, so the list stays short as the years add up.
  const [yearOpen, setYearOpen] = useState<Record<string, boolean>>({});
  useEffect(() => { if (openMonth) scrollToId(`div-month-${openMonth}`); }, [openMonth]);
  const onBarClick = (d: { payload?: { key: string } }) => { if (d?.payload?.key) toggleMonth(d.payload.key); };

  // One entry per symbol, summed across accounts (same security, same currency).
  const posMap = positions.reduce<Record<string, typeof positions[0]>>((m, p) => {
    const prev = m[p.symbol];
    m[p.symbol] = prev && prev.currency === p.currency
      ? { ...prev, position: prev.position + p.position, positionValue: prev.positionValue + p.positionValue, costBasis: prev.costBasis + p.costBasis, costBasisBase: prev.costBasisBase + p.costBasisBase, unrealizedPnlBase: prev.unrealizedPnlBase + p.unrealizedPnlBase, unrealizedNoTradeBase: prev.unrealizedNoTradeBase + p.unrealizedNoTradeBase }
      : p;
    return m;
  }, {});
  const totalGrossEUR = dividends.reduce((s, d) => s + d.amount * d.fxRate, 0);
  const totalWHEUR = withholding.reduce((s, d) => s + d.amount * d.fxRate, 0);

  const bySymbol = dividends.reduce<Record<string, typeof dividends>>((m, d) => {
    if (!m[d.symbol]) m[d.symbol] = [];
    m[d.symbol].push(d);
    return m;
  }, {});

  const whBySymbol = withholding.reduce<Record<string, number>>((m, d) => {
    if (d.symbol) m[d.symbol] = (m[d.symbol] || 0) + d.amount * d.fxRate;
    return m;
  }, {});

  const whOrigBySymbol = withholding.reduce<Record<string, number>>((m, d) => {
    if (d.symbol) m[d.symbol] = (m[d.symbol] || 0) + d.amount;
    return m;
  }, {});

  const byMonth = useMemo(() => {
    const m: Record<string, { key: string; label: string; gross: number; wh: number; grossByCcy: Record<string, number>; whByCcy: Record<string, number> }> = {};
    for (const d of dividends) {
      const dt = d.date || parseIBDate(d.dateTime);
      if (!dt) continue;
      const k = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
      if (!m[k]) m[k] = { key: k, label: fmtMY(dt) ?? "", gross: 0, wh: 0, grossByCcy: {}, whByCcy: {} };
      m[k].gross += d.amount * d.fxRate;
      m[k].grossByCcy[d.currency] = (m[k].grossByCcy[d.currency] || 0) + d.amount;
    }
    for (const d of withholding) {
      const dt = d.date || parseIBDate(d.dateTime);
      if (!dt) continue;
      const k = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
      if (!m[k]) m[k] = { key: k, label: fmtMY(dt) ?? "", gross: 0, wh: 0, grossByCcy: {}, whByCcy: {} };
      m[k].wh += d.amount * d.fxRate;
      m[k].whByCcy[d.currency] = (m[k].whByCcy[d.currency] || 0) + d.amount;
    }
    return Object.values(m).sort((a, b) => a.key.localeCompare(b.key)).map((r) => {
      const net = r.gross + r.wh;
      const netByCcy: Record<string, number> = { ...r.grossByCcy };
      Object.entries(r.whByCcy).forEach(([ccy, wh]) => { netByCcy[ccy] = (netByCcy[ccy] || 0) + wh; });
      const netOrigStr = Object.entries(netByCcy)
        .filter(([, v]) => Math.abs(v) > 0.0001)
        .map(([ccy, v]) => `${fmtNum(v, 2)} ${ccy}`)
        .join(" · ");
      return { ...r, net, netByCcy, netOrigStr };
    });
  }, [dividends, withholding]);

  // Dividends IBKR has accrued — declared, past the ex-date — but not paid yet,
  // placed in the month they are due to be paid.
  const accruals = useMemo(() => (data.dividendAccruals || [])
    .filter((a) => a.open && a.grossAmount > 0)
    .map((a) => {
      const when = a.payDate || a.exDate;
      const fx = a.fxRate > 0 ? a.fxRate : 1;
      const key = when ? `${when.getUTCFullYear()}-${String(when.getUTCMonth() + 1).padStart(2, "0")}` : "";
      return { ...a, key, label: when ? fmtMY(when) ?? "" : "", grossBase: a.grossAmount * fx, taxBase: -a.tax * fx, netBase: (a.grossAmount - a.tax) * fx };
    })
    .sort((a, b) => +(a.payDate || a.exDate || 0) - +(b.payDate || b.exDate || 0)), [data.dividendAccruals]);
  const accruedNet = accruals.reduce((s, a) => s + a.netBase, 0);

  // The same totals in the currencies the money was actually paid in.
  const byCcy = (rows: { currency: string; amount: number }[]) => rows.reduce<Record<string, number>>((m, x) => {
    m[x.currency] = (m[x.currency] ?? 0) + x.amount;
    return m;
  }, {});
  const asPaid = (m: Record<string, number>) => {
    const e = Object.entries(m).filter(([, v]) => Math.abs(v) >= 0.005);
    if (!e.length || (e.length === 1 && e[0][0] === base)) return undefined;
    return e.sort((a, b) => (a[0] === base ? 1 : b[0] === base ? -1 : Math.abs(b[1]) - Math.abs(a[1])))
      .map(([c, v]) => fmtCcy(v, c)).join(" + ");
  };
  const grossCcy = byCcy(dividends);
  const whtCcy = byCcy(withholding);
  const netCcy = { ...grossCcy };
  Object.entries(whtCcy).forEach(([c, v]) => { netCcy[c] = (netCcy[c] ?? 0) + v; });
  const accruedCcy = byCcy(accruals.map((a) => ({ currency: a.currency, amount: a.grossAmount - a.tax })));
  const accruedByMonth = accruals.reduce<Record<string, { label: string; net: number }>>((m, a) => {
    if (!a.key) return m;
    m[a.key] = { label: a.label, net: (m[a.key]?.net || 0) + a.netBase };
    return m;
  }, {});

  // Payments still to come this month that aren't declared yet, estimated from
  // each holding's usual rhythm exactly as the Forecast tab does — so the month
  // in progress shows everything it should bring, not just what IBKR knows of.
  const holdings = useMemo(() => holdingsOf(data), [data]);
  const yahoo = useYahooHistories(holdings);
  const expected = useMemo(() => {
    const clock = forecastClock(data);
    const thisMonth = monthKey(clock.realToday);
    return forecastHoldings(data, holdings, loadedHistories(yahoo), fxRates(data), clock).flatMap((f) => f.payments
      .filter((p) => !p.declared && monthKey(p.pay) <= thisMonth)
      .map((p) => ({
        key: monthKey(p.pay),
        row: {
          pay: p.pay, symbol: p.symbol, perShare: p.perShare, ccy: p.ccy, grossOrig: p.perShare * f.shares,
          gross: p.gross, wht: p.net - p.gross, net: p.net, expected: true, due: !!p.dueSince,
        } as ReceivedRow,
      })));
  }, [data, holdings, yahoo]);
  const expectedByMonth = expected.reduce<Record<string, number>>((m, e) => {
    m[e.key] = (m[e.key] || 0) + e.row.net;
    return m;
  }, {});
  const hasExp = expected.length > 0;
  const expectedRows = (k: string) => expected.filter((e) => e.key === k).map((e) => e.row).sort((a, b) => a.pay.localeCompare(b.pay));

  // Months on the chart: those with payments, accruals due or payments expected.
  const chartMonths = useMemo(() => {
    const m = new Map<string, { key: string; label: string; net: number; accrued: number; expected: number }>();
    const get = (k: string, label: string) => {
      const r = m.get(k) ?? { key: k, label, net: 0, accrued: 0, expected: 0 };
      m.set(k, r);
      return r;
    };
    byMonth.forEach((r) => { get(r.key, r.label).net = r.net; });
    Object.entries(accruedByMonth).forEach(([k, a]) => { get(k, a.label).accrued += a.net; });
    Object.entries(expectedByMonth).forEach(([k, v]) => { get(k, fmtMY(new Date(`${k}-15T12:00:00Z`)) ?? k).expected += v; });
    return [...m.values()].sort((a, b) => a.key.localeCompare(b.key));
  }, [byMonth, accruedByMonth, expectedByMonth]);

  const divFilterOptions = useMemo(() => {
    const years = [...new Set(chartMonths.map((m) => m.key.slice(0, 4)))].sort().reverse();
    const opts: { value: string; label: string }[] = [{ value: "all", label: "All periods" }];
    years.forEach((y) => opts.push({ value: `y:${y}`, label: y }));
    [...chartMonths].sort((a, b) => b.key.localeCompare(a.key)).forEach((m) =>
      opts.push({ value: `m:${m.key}`, label: m.label })
    );
    return opts;
  }, [chartMonths]);
  const inFilter = (k: string) =>
    divFilter === "all" ? true : divFilter.startsWith("y:") ? k.startsWith(divFilter.slice(2)) : divFilter.startsWith("m:") ? k === divFilter.slice(2) : true;
  const filteredChart = chartMonths.filter((m) => inFilter(m.key));
  // The monthly summary: newest month first, grouped by year.
  const summaryYears = useMemo(() => {
    const years = new Map<string, { year: string; rows: typeof filteredChart; gross: number; wh: number; net: number; accrued: number; expected: number }>();
    [...filteredChart].sort((a, b) => b.key.localeCompare(a.key)).forEach((m) => {
      const y = m.key.slice(0, 4);
      const g = years.get(y) ?? { year: y, rows: [], gross: 0, wh: 0, net: 0, accrued: 0, expected: 0 };
      const paid = byMonth.find((b) => b.key === m.key);
      g.rows.push(m);
      g.gross += paid?.gross ?? 0;
      g.wh += paid?.wh ?? 0;
      g.net += paid?.net ?? 0;
      g.accrued += m.accrued;
      g.expected += m.expected;
      years.set(y, g);
    });
    return [...years.values()];
  }, [filteredChart, byMonth]);
  const paidByKey = Object.fromEntries(byMonth.map((m) => [m.key, m]));
  const hasAcc = accruals.length > 0;
  // Accrued dividends due in a month, as rows of that month's payment list.
  const accruedRows = (k: string): ReceivedRow[] => accruals.filter((a) => a.key === k).map((a) => ({
    pay: (a.payDate || a.exDate)!.toISOString().slice(0, 10),
    symbol: a.symbol,
    perShare: a.grossRate || null,
    ccy: a.currency,
    grossOrig: a.grossAmount,
    gross: a.grossBase,
    wht: a.taxBase,
    net: a.netBase,
    accrued: true,
  }));

  const filteredByMonth = byMonth.filter((m) => inFilter(m.key));

  const filteredGross = filteredByMonth.reduce((s, m) => s + m.gross, 0);
  const filteredWH = filteredByMonth.reduce((s, m) => s + m.wh, 0);
  const filteredNet = filteredGross + filteredWH;

  const filteredNetByCcy = filteredByMonth.reduce<Record<string, number>>((acc, m) => {
    Object.entries(m.netByCcy).forEach(([ccy, v]) => { acc[ccy] = (acc[ccy] || 0) + v; });
    return acc;
  }, {});
  const filteredNetOrigStr = Object.entries(filteredNetByCcy)
    .filter(([, v]) => Math.abs(v) > 0.0001)
    .map(([ccy, v]) => `${fmtNum(v, 2)} ${ccy}`)
    .join(" · ");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className={accruals.length || Math.abs(data.nav.dividendAccruals || 0) > 0.005 ? "g5" : "g4"}>
        <Stat label={`Gross (${account.currency})`} value={fmtCcy(totalGrossEUR, account.currency)} sub={asPaid(grossCcy)} />
        <Stat label="Withholding Tax" value={fmtCcy(totalWHEUR, account.currency)} color="#dc2626" sub={asPaid(whtCcy)} />
        <Stat label="Net" value={fmtCcy(totalGrossEUR + totalWHEUR, account.currency)} color={DIV.text} size="lg" sub={asPaid(netCcy)} />
        <Stat label="Payments" value={dividends.length.toString()} sub={`${Object.keys(bySymbol).length} securities`} />
        {accruals.length > 0 && (
          <Stat label="Dividend accruals" value={fmtCcy(accruedNet, base)} color={ACCRUED}
            sub={`${accruals.length} declared, not paid yet${asPaid(accruedCcy) ? ` · ${asPaid(accruedCcy)}` : ""}`} />
        )}
        {/* No accrual rows in the query, but IBKR's NAV shows some: give the
            figure, and say where the detail comes from. */}
        {!accruals.length && Math.abs(data.nav.dividendAccruals || 0) > 0.005 && (
          <Stat label="Dividend accruals" value={fmtCcy(data.nav.dividendAccruals, base)} color={ACCRUED}
            sub="change in the period, from the NAV · add Open Dividend Accruals to the Flex Query for the list" />
        )}
      </div>

      {chartMonths.length > 0 && (
        <>
          <div className="card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
              <div className="st" style={{ marginBottom: 0 }}>Monthly net dividends ({account.currency})</div>
              <select
                value={divFilter}
                onChange={(e) => setDivFilter(e.target.value)}
                className="sel"
              >
                {divFilterOptions.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <ResponsiveContainer width="100%" height={160}>
              <BarChart data={filteredChart.map((m) => ({ key: m.key, label: m.label, Net: +m.net.toFixed(2), Accrued: +m.accrued.toFixed(2), Expected: +m.expected.toFixed(2) }))} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: "#9ca3af" }} width={55} axisLine={false} tickLine={false} tickFormatter={(v) => fmtNum(v, 0)} />
                <Tooltip
                  formatter={(v: number, name: string) => [fmtCcy(v, base), name === "Accrued" ? "Accrued, not paid yet" : name === "Expected" ? "Expected, not declared yet" : "Net received"]}
                  // a month with nothing in one of the two series keeps its tooltip to the other
                  itemSorter={() => 0}
                  contentStyle={{ borderRadius: 8, fontSize: 12, border: "1px solid #e5e7eb" }} />
                <Bar dataKey="Net" stackId="m" fill={DIV.received} cursor="pointer" onClick={onBarClick}
                  // round the top only when nothing sits on it
                  shape={(props: unknown) => {
                    const p = props as { payload?: { Accrued?: number; Expected?: number } };
                    return <Rectangle {...(props as object)} radius={p.payload?.Accrued || p.payload?.Expected ? 0 : [4, 4, 0, 0]} />;
                  }}>
                  {filteredChart.map((m) => (
                    <Cell key={m.key} fill={openMonth && openMonth !== m.key ? DIV.receivedDim : DIV.received} />
                  ))}
                </Bar>
                {accruals.length > 0 && (
                  <Bar dataKey="Accrued" stackId="m" fill={ACCRUED} cursor="pointer" onClick={onBarClick}
                    shape={(props: unknown) => {
                      const p = props as { payload?: { Expected?: number } };
                      return <Rectangle {...(props as object)} radius={p.payload?.Expected ? 0 : [4, 4, 0, 0]} />;
                    }}>
                    {filteredChart.map((m) => (
                      <Cell key={m.key} fill={openMonth && openMonth !== m.key ? DIV.declaredDim : ACCRUED} />
                    ))}
                  </Bar>
                )}
                {hasExp && (
                  <Bar dataKey="Expected" stackId="m" fill={DIV.estimatedBar} radius={[4, 4, 0, 0]} cursor="pointer" onClick={onBarClick}>
                    {filteredChart.map((m) => (
                      <Cell key={m.key} fill={openMonth && openMonth !== m.key ? DIV.estimatedDim : DIV.estimatedBar} />
                    ))}
                  </Bar>
                )}
              </BarChart>
            </ResponsiveContainer>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 12px", fontSize: 11, color: "#9ca3af", marginTop: 2 }}>
              <span>Tap a bar or a month below to see its payments</span>
              {(accruals.length > 0 || hasExp) && (
                <span style={{ display: "inline-flex", gap: 10, flexWrap: "wrap" }}>
                  <span><span style={{ color: DIV.received }}>■</span> received</span>
                  {accruals.length > 0 && <span><span style={{ color: ACCRUED }}>■</span> accrued, by pay date</span>}
                  {hasExp && <span><span style={{ color: DIV.estimatedBar }}>■</span> expected this month, not declared yet</span>}
                </span>
              )}
            </div>
            {filteredByMonth.length >= 2 && (
              <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 6, marginTop: 8, fontSize: 12, color: "#6b7280" }}>
                Avg / month:
                <strong style={{ color: DIV.text }}>{fmtCcy(filteredNet / filteredByMonth.length, account.currency)}</strong>
                <span style={{ color: "#9ca3af" }}>({filteredByMonth.length} months)</span>
              </div>
            )}
          </div>

          <div className="card">
            <div className="st">Monthly summary</div>
            <div className="tbl-x"><table className="stack-sm">
              <thead>
                <tr>
                  <th>Month</th>
                  <th style={{ textAlign: "right" }}>Gross</th>
                  <th style={{ textAlign: "right" }}>Withholding</th>
                  <th style={{ textAlign: "right" }}>Net (orig.)</th>
                  <th style={{ textAlign: "right" }}>Net ({account.currency})</th>
                  {hasAcc && <th style={{ textAlign: "right" }}>Accrued</th>}
                  {hasExp && <th style={{ textAlign: "right" }}>Expected</th>}
                  <th style={{ textAlign: "right" }}>% total</th>
                </tr>
              </thead>
              <tbody>
                {/* Newest first, grouped by year: a year row with its totals,
                    then its months when the year is open. */}
                {summaryYears.map(({ year, rows, gross, wh, net, accrued: yAcc, expected: yExp }) => {
                  // a month opened from the chart opens its year too
                  const isOpen = !!openMonth?.startsWith(year) || (yearOpen[year] ?? (year === summaryYears[0].year || divFilter !== "all"));
                  return (
                  <Fragment key={year}>
                  <tr onClick={() => {
                    setYearOpen((o) => ({ ...o, [year]: !isOpen }));
                    if (isOpen && openMonth?.startsWith(year)) setOpenMonth(null);
                  }} style={{ cursor: "pointer", background: "#f3f4f6" }}>
                    <td style={{ fontWeight: 800 }}>
                      <span style={{ color: "#6b7280", marginRight: 4, fontSize: 10 }}>{isOpen ? "▾" : "▸"}</span>
                      {year} <span style={{ fontSize: 11, fontWeight: 500, color: "#9ca3af", marginLeft: 4 }}>{rows.length} months</span>
                    </td>
                    <td style={{ textAlign: "right", fontWeight: 700 }}>{fmtCcy(gross, account.currency)}</td>
                    <td style={{ textAlign: "right", color: "#dc2626", fontWeight: 700 }}>{fmtCcy(wh, account.currency)}</td>
                    <td style={{ textAlign: "right", color: "#d1d5db" }}>—</td>
                    <td style={{ textAlign: "right", color: "#111827", fontWeight: 800 }}>{fmtCcy(net, account.currency)}</td>
                    {hasAcc && <td style={{ textAlign: "right", color: yAcc ? ACCRUED : "#d1d5db", fontWeight: 700 }}>{yAcc ? fmtCcy(yAcc, base) : "—"}</td>}
                    {hasExp && <td style={{ textAlign: "right", color: yExp ? EXPECTED : "#d1d5db", fontWeight: 700 }}>{yExp ? `~${fmtCcy(yExp, base)}` : "—"}</td>}
                    <td style={{ textAlign: "right", color: "#6b7280" }}>{filteredGross > 0 ? fmtNum(gross / filteredGross * 100, 2) + "%" : "—"}</td>
                  </tr>
                  {isOpen && (<>
                  {rows.map(({ key, label, accrued, expected: exp }) => {
                    const m = paidByKey[key] ?? { key, label, gross: 0, wh: 0, net: 0, netOrigStr: "" };
                    return (
                    <Fragment key={m.key}>
                    <tr id={`div-month-${m.key}`} onClick={() => toggleMonth(m.key)} style={{ cursor: "pointer", scrollMarginTop: 120, background: openMonth === m.key ? "#f0fdf4" : undefined }}>
                      <td style={{ fontWeight: 600 }}>
                        <span style={{ color: "#9ca3af", marginRight: 4, fontSize: 10 }}>{openMonth === m.key ? "▾" : "▸"}</span>
                        {m.label}
                      </td>
                      <td style={{ textAlign: "right" }}>{paidByKey[key] ? fmtCcy(m.gross, account.currency) : "—"}</td>
                      <td style={{ textAlign: "right", color: "#dc2626" }}>{paidByKey[key] ? fmtCcy(m.wh, account.currency) : "—"}</td>
                      <td style={{ textAlign: "right", color: "#6b7280", fontSize: 12 }}>{m.netOrigStr || "—"}</td>
                      <td style={{ textAlign: "right", color: "#111827", fontWeight: 700 }}>{paidByKey[key] ? fmtCcy(m.net, account.currency) : "—"}</td>
                      {hasAcc && <td style={{ textAlign: "right", color: accrued ? ACCRUED : "#d1d5db", fontWeight: accrued ? 700 : 400 }}>{accrued ? fmtCcy(accrued, base) : "—"}</td>}
                      {hasExp && <td style={{ textAlign: "right", color: exp ? EXPECTED : "#d1d5db", fontWeight: exp ? 700 : 400 }}>{exp ? `~${fmtCcy(exp, base)}` : "—"}</td>}
                      <td style={{ textAlign: "right", color: "#9ca3af" }}>{filteredGross > 0 && paidByKey[key] ? fmtNum(m.gross / filteredGross * 100, 2) + "%" : "—"}</td>
                    </tr>
                    {openMonth === m.key && (
                      <tr>
                        <td colSpan={6 + (hasAcc ? 1 : 0) + (hasExp ? 1 : 0)} style={{ padding: 0 }}>
                          <PinnedPanel>
                            <div style={{ padding: "10px 14px", background: "#f9fafb", borderTop: "1px solid #f3f4f6" }}>
                              <MonthPayments rows={[...receivedInMonth(dividends, withholding, m.key), ...accruedRows(m.key), ...expectedRows(m.key)]} base={account.currency} />
                            </div>
                          </PinnedPanel>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                    );
                  })}
                  </>)}
                  </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td>{divFilter === "all" ? "TOTAL" : divFilterOptions.find((o) => o.value === divFilter)?.label ?? "TOTAL"}</td>
                  <td style={{ textAlign: "right" }}>{fmtCcy(filteredGross, account.currency)}</td>
                  <td style={{ textAlign: "right", color: "#dc2626" }}>{fmtCcy(filteredWH, account.currency)}</td>
                  <td style={{ textAlign: "right", color: "#6b7280" }}>{filteredNetOrigStr || "—"}</td>
                  <td style={{ textAlign: "right" }}>{fmtCcy(filteredNet, account.currency)}</td>
                  {hasAcc && <td style={{ textAlign: "right", color: ACCRUED }}>{fmtCcy(filteredChart.reduce((s, m) => s + m.accrued, 0), base)}</td>}
                  {hasExp && <td style={{ textAlign: "right", color: "#6b7280" }}>~{fmtCcy(filteredChart.reduce((s, m) => s + m.expected, 0), base)}</td>}
                  <td style={{ textAlign: "right", color: "#9ca3af" }}>100,00%</td>
                </tr>
              </tfoot>
            </table></div>
          </div>
        </>
      )}


      <div className="card">
        <div className="st">By security</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {Object.entries(bySymbol)
            .sort((a, b) => b[1].reduce((s, d) => s + d.amount * d.fxRate, 0) - a[1].reduce((s, d) => s + d.amount * d.fxRate, 0))
            .map(([sk, divs], i) => {
              const tG = divs.reduce((s, d) => s + d.amount * d.fxRate, 0);
              const tW = whBySymbol[sk] || 0;
              const tN = tG + tW;
              const divCcy = divs[0]?.currency ?? account.currency;
              const tG_orig = divs.reduce((s, d) => s + d.amount, 0);
              const tW_orig = whOrigBySymbol[sk] || 0;
              const tN_orig = tG_orig + tW_orig;
              const showOrig = divCcy !== account.currency;
              const isOpen = expanded === sk;
              const pos = posMap[sk];
              return (
                <div key={sk} style={{ border: "1px solid #e5e7eb", borderRadius: 8, overflow: "hidden" }}>
                  <div
                    style={{ padding: "10px 14px", cursor: "pointer", background: isOpen ? "#f9fafb" : "#fff" }}
                    onClick={() => { setExpanded(isOpen ? null : sk); setSecFilter("all"); }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, overflow: "hidden" }}>
                        <span style={{ color: COLORS[i % 12], fontWeight: 700, flexShrink: 0 }}>●</span>
                        <span style={{ fontWeight: 700, fontSize: 14, flexShrink: 0 }}>{sk}</span>
                        <span className="pill pill-a" style={{ flexShrink: 0 }}>{divs.length} payments</span>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                        <div style={{ textAlign: "right" }}>
                          {showOrig && (
                            <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280" }}>{fmtNum(tN_orig, 2)} {divCcy}</div>
                          )}
                          <div style={{ fontSize: 16, fontWeight: 700, color: DIV.text }}>{fmtCcy(tN, account.currency)}</div>
                          {tW !== 0 && <div style={{ fontSize: 11, color: "#dc2626" }}>({fmtCcy(tG, account.currency)} gross)</div>}
                        </div>
                        <span style={{ color: "#9ca3af", fontSize: 12 }}>{isOpen ? "▲" : "▼"}</span>
                      </div>
                    </div>
                    {pos && (
                      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 5 }}>
                        <span style={{ fontSize: 12, color: "#6b7280" }}>
                          Cost: <strong style={{ color: "#374151" }}>{fmtNum(pos.costBasis, 2)} {pos.currency}</strong>
                        </span>
                        <span style={{ fontSize: 12, color: "#6b7280" }}>
                          Value: <strong style={{ color: "#374151" }}>{fmtNum(pos.positionValue, 2)} {pos.currency}</strong>
                        </span>
                        <YieldBadge symbol={sk} isin={pos.isin} currency={pos.currency} />
                      </div>
                    )}
                  </div>
                  {isOpen && (() => {
                    const sortedDivs = [...divs].sort((a, b) => (a.dateTime || "").localeCompare(b.dateTime || ""));

                    /* Per-security filter options */
                    const secFilterYears = [...new Set(sortedDivs.map(d => { const dt = d.date ?? parseIBDate(d.dateTime); return dt ? dt.getUTCFullYear().toString() : null; }).filter(Boolean) as string[])].sort().reverse();
                    const secFilterMonths = [...new Set(sortedDivs.map(d => { const dt = d.date ?? parseIBDate(d.dateTime); return dt ? `${dt.getUTCFullYear()}-${String(dt.getUTCMonth()+1).padStart(2,"0")}` : null; }).filter(Boolean) as string[])].sort().reverse();
                    const secFilterOpts: {value:string;label:string}[] = [{ value:"all", label:"All periods" }];
                    secFilterYears.forEach(y => secFilterOpts.push({ value:`y:${y}`, label:y }));
                    secFilterMonths.forEach(m => { const [y,mo]=m.split("-"); const dt=new Date(Number(y),Number(mo)-1,1); secFilterOpts.push({ value:`m:${m}`, label:dt.toLocaleDateString("en-GB",{month:"short",year:"numeric"}) }); });
                    const showSecFilter = secFilterMonths.length > 1;

                    const activeDivs = secFilter==="all" ? sortedDivs : sortedDivs.filter(d => {
                      const dt = d.date ?? parseIBDate(d.dateTime); if (!dt) return false;
                      if (secFilter.startsWith("y:")) return dt.getUTCFullYear().toString()===secFilter.slice(2);
                      if (secFilter.startsWith("m:")) { const [y,mo]=secFilter.slice(2).split("-"); return dt.getUTCFullYear()===Number(y)&&dt.getUTCMonth()+1===Number(mo); }
                      return true;
                    });

                    /* Shared time domain for X-axis alignment across all charts */
                    const firstDivDate = sortedDivs[0]?.date ?? parseIBDate(sortedDivs[0]?.dateTime);
                    const reportDate = parseIBDate(account.toDate) ?? new Date();
                    const divDates = [...new Set(sortedDivs.map(d => {
                      const dt = d.date ?? parseIBDate(d.dateTime);
                      return dt ? dt.toISOString().slice(0, 10) : null;
                    }).filter((s): s is string => s !== null))];

                    /* Chart domain and price fetch range — zoom to selected period */
                    let chartDomainMin: number;
                    let chartDomainMax: number;
                    let priceFrom: string;
                    let priceTo: string;
                    if (secFilter.startsWith("y:")) {
                      const year = Number(secFilter.slice(2));
                      chartDomainMin = Date.UTC(year, 0, 1);
                      chartDomainMax = Math.min(Date.UTC(year, 11, 31), +reportDate);
                      priceFrom = `${year}-01-01`;
                      priceTo = new Date(Math.min(Date.UTC(year + 1, 0, 1), +reportDate + 86400000)).toISOString().slice(0, 10);
                    } else if (secFilter.startsWith("m:")) {
                      const [y, mo] = secFilter.slice(2).split("-").map(Number);
                      chartDomainMin = Date.UTC(y, mo - 1, 1);
                      const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
                      chartDomainMax = Math.min(Date.UTC(y, mo - 1, lastDay), +reportDate);
                      priceFrom = `${y}-${String(mo).padStart(2, "0")}-01`;
                      const rawPriceTo = mo === 12 ? Date.UTC(y + 1, 0, 1) : Date.UTC(y, mo, 1);
                      priceTo = new Date(Math.min(rawPriceTo, +reportDate + 86400000)).toISOString().slice(0, 10);
                    } else {
                      chartDomainMin = firstDivDate ? +firstDivDate : +reportDate - 365 * 86400000;
                      chartDomainMax = +reportDate;
                      priceFrom = firstDivDate ? firstDivDate.toISOString().slice(0, 10) : "";
                      priceTo = new Date(+reportDate + 86400000).toISOString().slice(0, 10);
                    }

                    /* per-share series with timestamps */
                    const perShareByDate: Record<string, { label: string; ts: number; perShare: number; currency: string }> = {};
                    activeDivs.forEach((d) => {
                      const dt = d.date ?? parseIBDate(d.dateTime);
                      const psMatch = (d.description || "").match(/([\d.]+)\s+PER\s+SHARE/i);
                      const perShare = psMatch ? parseFloat(psMatch[1]) : null;
                      const label = fmtDate(dt) ?? "";
                      const ts = dt ? +dt : 0;
                      if (perShare != null && !perShareByDate[label])
                        perShareByDate[label] = { label, ts, perShare, currency: d.currency };
                    });
                    const perShareSeries = Object.values(perShareByDate).sort((a, b) => a.ts - b.ts);
                    const hasPerShare = perShareSeries.length >= 1;
                    const avgPerShare = hasPerShare
                      ? perShareSeries.reduce((s, r) => s + r.perShare, 0) / perShareSeries.length
                      : null;

                    /* amount series with timestamps */
                    const amountCcy = activeDivs[0]?.currency ?? sortedDivs[0]?.currency ?? account.currency;
                    const amountByDate: Record<string, { label: string; ts: number; amount: number }> = {};
                    activeDivs.forEach((d) => {
                      const dt = d.date ?? parseIBDate(d.dateTime);
                      const label = fmtDate(dt) ?? "";
                      const ts = dt ? +dt : 0;
                      if (!amountByDate[label]) amountByDate[label] = { label, ts, amount: 0 };
                      amountByDate[label].amount += d.amount;
                    });
                    const amountSeries = Object.values(amountByDate).sort((a, b) => a.ts - b.ts).map(r => ({ ...r, amount: +r.amount.toFixed(4) }));
                    const avgAmount = amountSeries.reduce((s, r) => s + r.amount, 0) / amountSeries.length;

                    /* shares on which dividend was received = total amount ÷ per-share rate */
                    const sharesMap: Record<number, { ts: number; label: string; qty: number }> = {};
                    Object.entries(amountByDate).forEach(([label, entry]) => {
                      const ps = perShareByDate[label];
                      if (!ps || ps.perShare <= 0) return;
                      // Negative on a short, where the dividend is paid out rather
                      // than received — dropping those hid the position entirely.
                      const qty = Math.round(entry.amount / ps.perShare);
                      if (qty !== 0) sharesMap[entry.ts] = { ts: entry.ts, label, qty };
                    });
                    const sharesSeries = Object.values(sharesMap).sort((a, b) => a.ts - b.ts);
                    const hasShares = sharesSeries.length >= 1;

                    const activeTotalNet = activeDivs.reduce((s, d) => s + d.amount * d.fxRate, 0);

                    return (
                      <div style={{ borderTop: "1px solid #f3f4f6" }}>

                        {/* Period filter */}
                        {showSecFilter && (
                          <div style={{ padding: "10px 16px 6px", display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ fontSize: 11, color: "#6b7280", fontWeight: 600 }}>Period:</span>
                            <select
                              value={secFilter}
                              onChange={e => setSecFilter(e.target.value)}
                              className="sel"
                            >
                              {secFilterOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          </div>
                        )}

                        {/* 1. Price history — aligned to same domain */}
                        <PriceChartInDiv
                          symbol={sk}
                          isin={pos?.isin ?? ""}
                          currency={pos?.currency ?? divCcy}
                          from={priceFrom}
                          to={priceTo}
                          domainMin={chartDomainMin}
                          domainMax={chartDomainMax}
                          divDates={divDates}
                        />

                        {/* 2. Dividend per share over time */}
                        {hasPerShare && (
                          <div style={{ padding: "10px 16px 0" }}>
                            <div style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: ".05em", marginBottom: 6 }}>
                              Dividend per share over time ({perShareSeries[0].currency}/share)
                            </div>
                            <ResponsiveContainer width="100%" height={85}>
                              <LineChart data={perShareSeries} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
                                <XAxis dataKey="ts" type="number" scale="time" domain={[chartDomainMin, chartDomainMax]} ticks={perShareSeries.map(r => r.ts)} tickFormatter={shortTs} tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} />
                                <YAxis tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} width={52} tickFormatter={(v: number) => v.toFixed(4)} domain={["auto", "auto"]} />
                                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 11, border: "1px solid #e5e7eb" }} formatter={(v: number) => [`${v.toFixed(4)} ${perShareSeries[0].currency}/sh`, "Per share"]} labelFormatter={(ts: number) => longTs(ts)} />
                                {avgPerShare != null && (
                                  <ReferenceLine y={avgPerShare} stroke="#d1d5db" strokeDasharray="4 3" label={{ value: `avg ${avgPerShare.toFixed(4)}`, position: "right", fontSize: 10, fill: "#9ca3af" }} />
                                )}
                                <Line type="monotone" dataKey="perShare" stroke={DIV.received} strokeWidth={2} dot={{ r: 4, fill: DIV.received, strokeWidth: 0 }} connectNulls />
                              </LineChart>
                            </ResponsiveContainer>
                          </div>
                        )}

                        {/* 3. Dividend amount over time */}
                        {amountSeries.length >= 1 && (
                          <div style={{ padding: "10px 16px 0" }}>
                            <div style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: ".05em", marginBottom: 6 }}>
                              Dividend amount over time ({amountCcy})
                            </div>
                            <ResponsiveContainer width="100%" height={85}>
                              <LineChart data={amountSeries} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
                                <XAxis dataKey="ts" type="number" scale="time" domain={[chartDomainMin, chartDomainMax]} ticks={amountSeries.map(r => r.ts)} tickFormatter={shortTs} tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} />
                                <YAxis tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} width={52} tickFormatter={(v: number) => fmtNum(v, 4)} domain={["auto", "auto"]} />
                                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 11, border: "1px solid #e5e7eb" }} formatter={(v: number) => [`${fmtNum(v, 4)} ${amountCcy}`, "Amount"]} labelFormatter={(ts: number) => longTs(ts)} />
                                <ReferenceLine y={avgAmount} stroke="#d1d5db" strokeDasharray="4 3" label={{ value: "avg", position: "right", fontSize: 10, fill: "#9ca3af" }} />
                                <Line type="monotone" dataKey="amount" stroke="#2563eb" strokeWidth={2} dot={{ r: 4, fill: "#2563eb", strokeWidth: 0 }} connectNulls />
                              </LineChart>
                            </ResponsiveContainer>
                          </div>
                        )}

                        {/* 4. Shares qualifying for dividend */}
                        {hasShares && (
                          <div style={{ padding: "10px 16px 0" }}>
                            <div style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: ".05em", marginBottom: 6 }}>
                              Shares qualifying for dividend
                            </div>
                            <ResponsiveContainer width="100%" height={75}>
                              <LineChart data={sharesSeries} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
                                <XAxis dataKey="ts" type="number" scale="time" domain={[chartDomainMin, chartDomainMax]} ticks={sharesSeries.map(r => r.ts)} tickFormatter={shortTs} tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} />
                                <YAxis tick={{ fontSize: 10, fill: "#9ca3af" }} axisLine={false} tickLine={false} width={52} tickFormatter={(v: number) => fmtNum(v, 0)} domain={[0, "auto"]} />
                                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 11, border: "1px solid #e5e7eb" }} formatter={(v: number) => [`${fmtNum(v, 0)} shares`, "Qualifying"]} labelFormatter={(ts: number) => longTs(ts)} />
                                <Line type="stepAfter" dataKey="qty" stroke="#9333ea" strokeWidth={2} dot={{ r: 4, fill: "#9333ea", strokeWidth: 0 }} connectNulls />
                              </LineChart>
                            </ResponsiveContainer>
                          </div>
                        )}

                        {/* 5. Payments table */}
                        <div style={{ marginTop: 14 }} className="tbl-x"><table className="stack-sm">
                          <thead>
                            <tr>
                              <th>Date</th>
                              <th style={{ textAlign: "right" }}>Amount</th>
                              <th>CCY</th>
                              <th style={{ textAlign: "right" }}>Per Share</th>
                              <th style={{ textAlign: "right" }}>FX Rate</th>
                              <th style={{ textAlign: "right" }}>In {account.currency}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {activeDivs.map((d, j) => {
                              const psMatch = (d.description || "").match(/([\d.]+)\s+PER\s+SHARE/i);
                              const perShare = psMatch ? parseFloat(psMatch[1]) : null;
                              return (
                                <tr key={j}>
                                  <td style={{ color: "#9ca3af" }}>{fmtDate(d.date || parseIBDate(d.dateTime))}</td>
                                  <td style={{ textAlign: "right", fontWeight: 600 }}>{fmtNum(d.amount, 4)} {d.currency}</td>
                                  <td style={{ color: "#9ca3af" }}>{d.currency}</td>
                                  <td style={{ textAlign: "right", color: "#6b7280" }}>{perShare != null ? `${fmtNum(perShare, 4)} ${d.currency}/sh` : "—"}</td>
                                  <td style={{ textAlign: "right", color: "#9ca3af" }}>{fmtNum(d.fxRate, 4)}</td>
                                  <td style={{ textAlign: "right", color: "#111827", fontWeight: 700 }}>{fmtCcy(d.amount * d.fxRate, account.currency)}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                          <tfoot>
                            <tr>
                              <td>{secFilter === "all" ? "Net total" : secFilterOpts.find(o => o.value === secFilter)?.label ?? "Net total"}</td>
                              <td></td><td></td><td></td><td></td>
                              <td style={{ textAlign: "right" }}>{fmtCcy(activeTotalNet, account.currency)}</td>
                            </tr>
                          </tfoot>
                        </table></div>
                      </div>
                    );
                  })()}
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
}
