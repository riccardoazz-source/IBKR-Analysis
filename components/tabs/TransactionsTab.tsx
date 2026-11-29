"use client";
import { useState, useMemo } from "react";
import { fmtCcy, fmtNum, fmtDate } from "@/lib/formatters";
import Stat from "@/components/Stat";
import type { ParsedData } from "@/lib/types";

export default function TransactionsTab({ data }: { data: ParsedData }) {
  const { cashTxns, trades, account, nav, positions } = data;
  const [section, setSection] = useState<"trades" | "cash">("trades");
  const [cashQ, setCashQ] = useState("");
  const [tradeQ, setTradeQ] = useState("");

  const realizedBySymbol = useMemo(() => {
    const m: Record<string, { symbol: string; description: string; totalPnl: number; totalPnlBase: number; trades: number; currency: string; wins: number; losses: number }> = {};
    trades.forEach((t) => {
      if (!m[t.symbol]) m[t.symbol] = { symbol: t.symbol, description: t.description, totalPnl: 0, totalPnlBase: 0, trades: 0, currency: t.currency, wins: 0, losses: 0 };
      m[t.symbol].totalPnl += t.fifoPnlRealized;
      m[t.symbol].totalPnlBase += t.fifoPnlRealized * t.fxRate;
      m[t.symbol].trades++;
      if (t.fifoPnlRealized > 0) m[t.symbol].wins++;
      else if (t.fifoPnlRealized < 0) m[t.symbol].losses++;
    });
    return Object.values(m).sort((a, b) => b.totalPnlBase - a.totalPnlBase);
  }, [trades]);

  const totalRealizedBase = realizedBySymbol.reduce((s, r) => s + r.totalPnlBase, 0);
  // Commissions are a memo here, not a deduction: IBKR's fifoPnlRealized is already
  // net of them. Trade rows only carry a commission when the Flex query includes
  // that column, so fall back to the account-level total rather than showing zero
  // and implying the trading was free.
  const tradeCommBase = trades.reduce((s, t) => s + t.commission * t.fxRate, 0);
  const commFromTrades = Math.abs(tradeCommBase) > 0.005;
  const totalCommBase = commFromTrades ? tradeCommBase : (nav.commissions || 0);

  // Unrealized P&L, trade by trade: each purchase still (partly) held carries its
  // own, from the same lots that cost the positions (lib/costbase), so these add
  // up to the positions' total once shares with no trade are counted.
  const tradeUnrealized = trades.reduce((s, t) => s + (t.unrealizedPnlBase ?? 0), 0);
  const noTradeUnrealized = positions.reduce((s, p) => s + p.unrealizedNoTradeBase, 0);
  const positionsUnrealized = positions.reduce((s, p) => s + p.unrealizedPnlBase, 0);
  const symbolsWithPnl = realizedBySymbol.filter((r) => r.totalPnl !== 0);

  const filteredTrades = useMemo(() => {
    const q = tradeQ.toLowerCase();
    return [...trades].sort((a, b) => +(b.date || 0) - +(a.date || 0)).filter((t) => !q || t.symbol?.toLowerCase().includes(q) || t.buySell?.toLowerCase().includes(q));
  }, [trades, tradeQ]);

  const filteredCash = useMemo(() => {
    const q = cashQ.toLowerCase();
    return [...cashTxns].sort((a, b) => +(b.date || 0) - +(a.date || 0)).filter((t) => !q || t.symbol?.toLowerCase().includes(q) || t.type?.toLowerCase().includes(q) || t.description?.toLowerCase().includes(q));
  }, [cashTxns, cashQ]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", gap: 8, background: "#f3f4f6", padding: 4, borderRadius: 10, width: "fit-content" }}>
        <button className={`btn-s${section === "trades" ? " act" : ""}`} style={{ padding: "6px 14px" }} onClick={() => setSection("trades")}>📈 Trading P&L</button>
        <button className={`btn-s${section === "cash" ? " act" : ""}`} style={{ padding: "6px 14px" }} onClick={() => setSection("cash")}>💸 Cash Transactions</button>
      </div>

      {section === "trades" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {trades.length === 0 ? (
            <div style={{ background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 12, padding: 24, textAlign: "center" }}>
              <div style={{ fontSize: 32, marginBottom: 10 }}>📋</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: "#92400e", marginBottom: 8 }}>No trade data in this export</div>
              <div style={{ fontSize: 13, color: "#78350f" }}>Add the <strong>Trades</strong> section to your IBKR Flex Query.</div>
            </div>
          ) : (
            <>
              {/* Same stat cards as every other tab */}
              <div className="g4">
                <Stat
                  label="Total realized P&L"
                  value={`${totalRealizedBase >= 0 ? "▲" : "▼"} ${fmtCcy(Math.abs(totalRealizedBase), account.currency)}`}
                  color={totalRealizedBase >= 0 ? "#16a34a" : "#dc2626"}
                  size="lg"
                  sub={`net of commissions · paid ${fmtCcy(totalCommBase, account.currency)}${!commFromTrades && Math.abs(totalCommBase) > 0.005 ? " (account total)" : ""}`}
                />
                <Stat label="Profitable" value={String(realizedBySymbol.filter((r) => r.totalPnlBase > 0).length)} color="#16a34a" sub="symbols closed in profit" />
                <Stat label="Loss-making" value={String(realizedBySymbol.filter((r) => r.totalPnlBase < 0).length)} color="#dc2626" sub="symbols closed at a loss" />
                <Stat label="Total trades" value={String(trades.length)} sub="executions in the period" />
              </div>

              {symbolsWithPnl.length > 0 && (
                <div className="card">
                  <div className="st">Realized P&L by symbol</div>
                  <div className="tbl-x"><table className="stack-sm">
                    <thead><tr><th style={{ textAlign: "left" }}>Symbol</th><th style={{ textAlign: "left" }}>Description</th><th style={{ textAlign: "right" }}># Trades</th><th style={{ textAlign: "right" }}>W/L</th><th style={{ textAlign: "right" }}>Realized ({account.currency})</th><th style={{ textAlign: "center" }}>Result</th></tr></thead>
                    <tbody>
                      {symbolsWithPnl.map((r) => (
                        <tr key={r.symbol}>
                          <td><strong>{r.symbol}</strong></td>
                          <td style={{ color: "#9ca3af", fontSize: 11 }}>{r.description}</td>
                          <td style={{ textAlign: "right", color: "#6b7280" }}>{r.trades}</td>
                          <td style={{ textAlign: "right", fontSize: 11 }}><span className="pos">{r.wins}W</span>{" / "}<span className="neg">{r.losses}L</span></td>
                          <td style={{ textAlign: "right", fontWeight: 700 }} className={r.totalPnlBase >= 0 ? "pos" : "neg"}>{fmtCcy(r.totalPnlBase, account.currency)}</td>
                          <td style={{ textAlign: "center" }}><span className={r.totalPnlBase >= 0 ? "pill pill-g" : "pill pill-r"}>{r.totalPnlBase >= 0 ? "PROFIT" : "LOSS"}</span></td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr><td colSpan={3}>TOTAL</td><td></td><td style={{ textAlign: "right" }} className={totalRealizedBase >= 0 ? "pos" : "neg"}>{fmtCcy(totalRealizedBase, account.currency)}</td><td></td></tr></tfoot>
                  </table></div>
                </div>
              )}

              <div className="card">
                <div className="st">All trades · {trades.length}</div>
                <input className="search-box" placeholder="Search symbol, BUY/SELL…" value={tradeQ} onChange={(e) => setTradeQ(e.target.value)} />
                <div style={{ overflowX: "auto" }}>
                  <table className="stack-sm">
                    <thead><tr><th>Date</th><th style={{ textAlign: "left" }}>Symbol</th><th style={{ textAlign: "left" }}>B/S</th><th style={{ textAlign: "right" }}>Qty</th><th style={{ textAlign: "right" }}>Price</th><th style={{ textAlign: "right" }}>Proceeds</th><th style={{ textAlign: "right" }}>Commission</th><th style={{ textAlign: "right" }}>Realized P&L</th><th style={{ textAlign: "right" }}>Open qty</th><th style={{ textAlign: "right" }}>Unrealized ({account.currency})</th><th>CCY</th></tr></thead>
                    <tbody>
                      {filteredTrades.map((t, i) => (
                        <tr key={t.transactionID || i}>
                          <td style={{ color: "#9ca3af", whiteSpace: "nowrap" }}>{fmtDate(t.date)}</td>
                          <td><strong>{t.symbol}</strong></td>
                          <td><span style={{ fontWeight: 700, color: t.buySell === "BUY" ? "#2563eb" : "#dc2626" }}>{t.buySell}</span></td>
                          <td style={{ textAlign: "right" }}>{fmtNum(t.quantity, 2)}</td>
                          <td style={{ textAlign: "right", color: "#6b7280" }}>{fmtNum(t.tradePrice, 4)}</td>
                          <td style={{ textAlign: "right" }}>{fmtNum(t.proceeds, 2)}</td>
                          <td style={{ textAlign: "right", color: "#dc2626" }}>{t.commission ? fmtNum(t.commission, 2) : "—"}</td>
                          <td style={{ textAlign: "right", fontWeight: 600 }} className={t.fifoPnlRealized > 0 ? "pos" : t.fifoPnlRealized < 0 ? "neg" : "muted"}>{t.fifoPnlRealized !== 0 ? fmtNum(t.fifoPnlRealized, 2) : "—"}</td>
                          <td style={{ textAlign: "right", color: t.openQty > 0 ? "#374151" : "#9ca3af" }}>{t.openQty > 0 ? fmtNum(t.openQty, t.openQty % 1 ? 2 : 0) : "—"}</td>
                          <td style={{ textAlign: "right", fontWeight: 600 }} className={t.unrealizedPnlBase == null ? "muted" : t.unrealizedPnlBase >= 0 ? "pos" : "neg"}>
                            {t.unrealizedPnlBase == null ? "—" : fmtCcy(t.unrealizedPnlBase, account.currency)}
                          </td>
                          <td style={{ color: "#9ca3af" }}>{t.currency}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr><td colSpan={6}>TOTALS</td><td style={{ textAlign: "right", color: "#dc2626" }}>{fmtCcy(tradeCommBase, account.currency)}</td><td style={{ textAlign: "right" }} className={totalRealizedBase >= 0 ? "pos" : "neg"}>{fmtCcy(totalRealizedBase, account.currency)}</td><td></td><td style={{ textAlign: "right" }} className={tradeUnrealized >= 0 ? "pos" : "neg"}>{fmtCcy(tradeUnrealized, account.currency)}</td><td></td></tr></tfoot>
                  </table>
                </div>
                {/* How the open trades add up to the positions' unrealized P&L */}
                <div style={{ marginTop: 10, padding: "8px 10px", background: "#f8f9fb", borderRadius: 8, fontSize: 12, display: "flex", flexDirection: "column", gap: 3 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ color: "#6b7280" }}>Unrealized P&amp;L of open purchases</span>
                    <span style={{ fontWeight: 600 }} className={tradeUnrealized >= 0 ? "pos" : "neg"}>{fmtCcy(tradeUnrealized, account.currency)}</span>
                  </div>
                  {Math.abs(noTradeUnrealized) > 0.005 && (
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                      <span style={{ color: "#6b7280" }}>+ shares with no trade in the period <span style={{ color: "#9ca3af" }}>(transfers in)</span></span>
                      <span style={{ fontWeight: 600 }} className={noTradeUnrealized >= 0 ? "pos" : "neg"}>{fmtCcy(noTradeUnrealized, account.currency)}</span>
                    </div>
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, borderTop: "1px solid #e5e7eb", paddingTop: 4 }}>
                    <span style={{ fontWeight: 700, color: "#374151" }}>= Unrealized P&amp;L of positions</span>
                    <span style={{ fontWeight: 700 }} className={positionsUnrealized >= 0 ? "pos" : "neg"}>{fmtCcy(positionsUnrealized, account.currency)}</span>
                  </div>
                  <div style={{ fontSize: 10.5, color: "#9ca3af", marginTop: 2 }}>
                    Each open purchase: today&apos;s value of the shares still held, minus what they cost incl. commission, at the exchange rate of the purchase day.
                    {!commFromTrades && " Per-trade commissions aren't in your Flex query (add IB Commission to the Trades section); costs still include them via IBKR's cost basis."}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {section === "cash" && (
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
            <div className="st" style={{ marginBottom: 0 }}>All cash transactions · {cashTxns.length}</div>
            <div style={{ fontSize: 11, color: "#6b7280" }}>{[...new Set(cashTxns.map((t) => t.type))].join(" · ")}</div>
          </div>
          <input className="search-box" placeholder="Search symbol, type, description…" value={cashQ} onChange={(e) => setCashQ(e.target.value)} />
          <div style={{ overflowX: "auto" }}>
            <table className="stack-sm">
              <thead><tr><th>Date</th><th style={{ textAlign: "left" }}>Type</th><th style={{ textAlign: "left" }}>Symbol</th><th style={{ textAlign: "left" }}>Description</th><th style={{ textAlign: "right" }}>Amount</th><th>CCY</th><th style={{ textAlign: "right" }}>In {account.currency}</th></tr></thead>
              <tbody>
                {filteredCash.map((t, i) => (
                  <tr key={t.transactionID || i}>
                    <td style={{ color: "#9ca3af", whiteSpace: "nowrap" }}>{fmtDate(t.date)}</td>
                    <td style={{ fontSize: 11 }}><span className="pill pill-b">{t.type}</span></td>
                    <td><strong>{t.symbol || ""}</strong></td>
                    <td style={{ color: "#9ca3af", fontSize: 11, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.description}</td>
                    <td style={{ textAlign: "right", fontWeight: 600 }} className={t.amount >= 0 ? "pos" : "neg"}>{fmtNum(t.amount, 2)}</td>
                    <td style={{ color: "#9ca3af" }}>{t.currency}</td>
                    <td style={{ textAlign: "right", fontWeight: 600 }} className={t.amount >= 0 ? "pos" : "neg"}>{fmtCcy(t.amount * t.fxRate, account.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
