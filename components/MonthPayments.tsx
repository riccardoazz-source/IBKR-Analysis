"use client";
import { fmtCcy, fmtNum } from "@/lib/formatters";
import type { CashTxn } from "@/lib/types";

// The dividends actually received in one month, one row per security and pay
// date (two accounts paid the same day merge), each with the withholding IBKR
// took from it. Shared by the Dividends and Forecast tabs.

export interface ReceivedRow {
  pay: string;
  symbol: string;
  perShare: number | null;
  ccy: string;
  grossOrig: number;
  gross: number;
  wht: number;
  net: number;
  /** declared and past the ex-date, not paid yet: `pay` is the date it is due */
  accrued?: boolean;
}

export const ACCRUED = "#ea580c";

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");
const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

export function receivedInMonth(dividends: CashTxn[], withholding: CashTxn[], month: string): ReceivedRow[] {
  const rows = new Map<string, ReceivedRow>();
  dividends.forEach((d) => {
    const pay = ymd(d.date);
    if (!pay.startsWith(month)) return;
    const k = `${d.symbol}|${pay}`;
    const m = (d.description || "").match(/([\d.]+)\s+PER\s+SHARE/i);
    const r = rows.get(k) ?? { pay, symbol: d.symbol, perShare: m ? parseFloat(m[1]) : null, ccy: d.currency, grossOrig: 0, gross: 0, wht: 0, net: 0 };
    r.grossOrig += d.amount;
    r.gross += d.amount * d.fxRate;
    rows.set(k, r);
  });
  const list = [...rows.values()];
  // Withholding is its own cash transaction: attach it to the same security's
  // payment closest in date within the month.
  withholding.forEach((w) => {
    const date = ymd(w.date);
    if (!date.startsWith(month)) return;
    const cands = list.filter((r) => r.symbol === w.symbol);
    if (!cands.length) return;
    const best = cands.reduce((a, b) => (dayDiff(a.pay, date) <= dayDiff(b.pay, date) ? a : b));
    best.wht += w.amount * w.fxRate;
  });
  list.forEach((r) => { r.net = r.gross + r.wht; });
  return list.sort((a, b) => a.pay.localeCompare(b.pay) || b.net - a.net);
}

export const fmtDay = (s: string | null | undefined) =>
  s ? new Date(`${s}T12:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—";

export default function MonthPayments({ rows, base, emptyText = "No payments received this month." }: {
  rows: ReceivedRow[];
  base: string;
  emptyText?: string;
}) {
  const sum = (rs: ReceivedRow[]) => rs.reduce((s, r) => ({ gross: s.gross + r.gross, wht: s.wht + r.wht, net: s.net + r.net }), { gross: 0, wht: 0, net: 0 });
  const paid = rows.filter((r) => !r.accrued);
  const accrued = rows.filter((r) => r.accrued);
  const tot = sum(rows);
  const totPaid = sum(paid);
  const totAcc = sum(accrued);
  return (
    <div className="tbl-x"><table className="tbl-compact stack-sm">
      <thead><tr>
        <th>Pay date</th><th>Symbol</th>
        <th style={{ textAlign: "right" }}>Per share</th>
        <th style={{ textAlign: "right" }}>Gross</th>
        <th style={{ textAlign: "right" }}>Withholding</th>
        <th style={{ textAlign: "right" }}>Net ({base})</th>
      </tr></thead>
      <tbody>
        {rows.length === 0 && <tr><td colSpan={6} style={{ color: "#9ca3af" }}>{emptyText}</td></tr>}
        {rows.map((r) => (
          <tr key={r.symbol + r.pay + (r.accrued ? "a" : "")} style={r.accrued ? { background: "#fff7ed" } : undefined}>
            <td style={{ color: r.accrued ? ACCRUED : "#6b7280" }}>
              {fmtDay(r.pay)}
              {r.accrued && <span className="pill" style={{ marginLeft: 6, background: "#ffedd5", color: ACCRUED, border: "1px solid #fed7aa", fontSize: 10 }}>accrued</span>}
            </td>
            <td><strong>{r.symbol}</strong></td>
            <td style={{ textAlign: "right", color: "#6b7280" }}>{r.perShare != null ? `${fmtNum(r.perShare, 4)} ${r.ccy}` : "—"}</td>
            <td style={{ textAlign: "right", color: "#d97706" }}>
              {r.ccy !== base && <span style={{ fontSize: 10.5, color: "#9ca3af", marginRight: 6 }}>{fmtNum(r.grossOrig, 2)} {r.ccy}</span>}
              {fmtCcy(r.gross, base)}
            </td>
            <td style={{ textAlign: "right", color: "#dc2626" }}>{r.wht ? fmtCcy(r.wht, base) : "—"}</td>
            <td style={{ textAlign: "right", color: r.accrued ? ACCRUED : "#16a34a", fontWeight: 700 }}>{fmtCcy(r.net, base)}</td>
          </tr>
        ))}
      </tbody>
      {accrued.length > 0 ? (
        <tfoot>
          {paid.length > 0 && (
            <tr>
              <td colSpan={3}>Received · {paid.length} payments</td>
              <td style={{ textAlign: "right", color: "#d97706" }}>{fmtCcy(totPaid.gross, base)}</td>
              <td style={{ textAlign: "right", color: "#dc2626" }}>{fmtCcy(totPaid.wht, base)}</td>
              <td style={{ textAlign: "right", color: "#16a34a" }}>{fmtCcy(totPaid.net, base)}</td>
            </tr>
          )}
          <tr>
            <td colSpan={3} style={{ color: ACCRUED }}>Accrued · {accrued.length} not paid yet</td>
            <td style={{ textAlign: "right", color: "#d97706" }}>{fmtCcy(totAcc.gross, base)}</td>
            <td style={{ textAlign: "right", color: "#dc2626" }}>{fmtCcy(totAcc.wht, base)}</td>
            <td style={{ textAlign: "right", color: ACCRUED }}>{fmtCcy(totAcc.net, base)}</td>
          </tr>
          {paid.length > 0 && (
            <tr>
              <td colSpan={3}>TOTAL</td>
              <td style={{ textAlign: "right", color: "#d97706" }}>{fmtCcy(tot.gross, base)}</td>
              <td style={{ textAlign: "right", color: "#dc2626" }}>{fmtCcy(tot.wht, base)}</td>
              <td style={{ textAlign: "right", color: "#374151" }}>{fmtCcy(tot.net, base)}</td>
            </tr>
          )}
        </tfoot>
      ) : rows.length > 1 && (
        <tfoot><tr>
          <td colSpan={3}>TOTAL · {rows.length} payments</td>
          <td style={{ textAlign: "right", color: "#d97706" }}>{fmtCcy(tot.gross, base)}</td>
          <td style={{ textAlign: "right", color: "#dc2626" }}>{fmtCcy(tot.wht, base)}</td>
          <td style={{ textAlign: "right", color: "#16a34a" }}>{fmtCcy(tot.net, base)}</td>
        </tr></tfoot>
      )}
    </table></div>
  );
}
