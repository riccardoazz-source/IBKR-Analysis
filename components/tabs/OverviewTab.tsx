"use client";
import Stat from "@/components/Stat";
import PortfolioChart from "@/components/PortfolioChart";
import AllocationCard from "@/components/AllocationCard";
import { fmtCcy, fmtPct, fmtNum, fmtDate } from "@/lib/formatters";
import { COLORS } from "@/lib/constants";
import { parseIBDate } from "@/lib/parser";
import type { ParsedData, Benchmarks } from "@/lib/types";

export default function OverviewTab({ data }: { data: ParsedData; benchmarks?: Benchmarks | null }) {
  const { positions, nav, account, deposits, transfers } = data;
  const startV = (nav.startingValue || 0) + (nav.assetTransfers || 0);

  // Leverage has to be measured on gross exposure. Netting a short against a long
  // shrinks the total and makes a leveraged book report as debt-free — the wrong
  // direction to be wrong in — when a short consumes margin just as a long does.
  const grossExposure = positions.reduce((s, p) => s + Math.abs(p.positionValue * p.fxRate), 0);
  const shortExposure = positions.reduce((s, p) => s + Math.max(0, -(p.positionValue * p.fxRate)), 0);
  const hasShorts = shortExposure > 0.005;
  const marginEUR = Math.max(0, grossExposure - nav.endingValue);

  // A debit balance in one currency funded by cash in another is not leverage, but
  // it is still a debt — reporting a flat "no debt" hides it entirely.
  const debitCcys = Object.values(data.cashByCcy || {}).filter((b) => b.endingCash < -0.005);
  const debitBase = debitCcys.reduce((s, b) => s + b.endingCash * b.fxRate, 0);
  const ltvLabel = marginEUR > 0 ? "⚠ leverage" : debitCcys.length ? "FX debit balance" : "no debt";
  const ltvColor = marginEUR > 0 ? "#d97706" : debitCcys.length ? "#0891b2" : "#16a34a";
  // Weights are shares of the NAV, as in the allocation card: positions plus
  // cash make 100%, and with margin debt the positions sum above it.
  const cashBase = data.cashBaseTotal ?? Object.values(data.cashByCcy || {}).reduce((s, b) => s + b.endingCash * b.fxRate, 0);
  const posValue = positions.reduce((s, p) => s + p.positionValue * p.fxRate, 0);
  // IBKR's NAV also holds accruals (dividends declared, interest): shown as
  // their own line so the rows add up to the NAV in the header.
  const otherBase = nav.endingValue ? nav.endingValue - posValue - cashBase : 0;
  const hasOther = Math.abs(otherBase) > 0.5;
  const navTotal = posValue + cashBase + (hasOther ? otherBase : 0);
  const wBase = navTotal > 0 ? navTotal : grossExposure || 1;
  const pnlTotal = positions.reduce((s, p) => s + p.unrealizedPnlBase, 0);
  const costTotal = positions.reduce((s, p) => s + Math.abs(p.costBasisBase), 0);


  const transferNet = data.accountTransferTotal || 0;
  const depNet = deposits.reduce((s, d) => s + d.amount * d.fxRate, 0);
  const totalCash = depNet + transferNet;

  const totalInvested = startV + totalCash;
  const totalGain = nav.endingValue - totalInvested;
  // Net dividends received, plus the change in those declared but not paid yet
  // (IBKR's dividend accruals): the NAV already holds them from the ex-date, so
  // leaving them out would count them as price gains.
  const netDivs = (nav.dividends || 0) + (nav.withholdingTax || 0) + (nav.dividendAccruals || 0);
  const priceGain = totalGain - netDivs;
  const simpleReturnTotal = totalInvested > 0 ? totalGain / totalInvested : null;
  const simpleReturnPrice = totalInvested > 0 ? priceGain / totalInvested : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="g3">
        <Stat label="Net Liquidation (NAV)" value={fmtCcy(nav.endingValue, account.currency)} size="lg" />
        <Stat label="Total Return — incl. dividends" value={fmtPct(simpleReturnTotal)} color={simpleReturnTotal != null ? (simpleReturnTotal >= 0 ? "#16a34a" : "#dc2626") : undefined} sub="(NAV − invested) / invested" />
        <Stat label="Price Return — excl. dividends" value={fmtPct(simpleReturnPrice)} color={simpleReturnPrice != null ? (simpleReturnPrice >= 0 ? "#f59e0b" : "#dc2626") : undefined} sub="NAV excl. dividends, received and accrued" />
      </div>
      <div className="g3">
        <Stat label="Starting Capital" value={fmtCcy(startV, account.currency)} sub="opening NAV + asset transfers" />
        <Stat label="Net Cash In / Out" value={fmtCcy(totalCash, account.currency)} sub={`${deposits.filter((d) => d.amount > 0).length} deposits · ${(data.transfers || []).length} transfers`} />
        <Stat
          label={`LTV · ${ltvLabel}`}
          value={marginEUR > 0 ? fmtNum(nav.endingValue > 0 ? grossExposure / nav.endingValue : null, 2) + "x" : debitCcys.length ? fmtCcy(debitBase, account.currency) : "—"}
          color={ltvColor}
          sub={
            marginEUR > 0
              ? `~${fmtCcy(marginEUR, account.currency)} margin${hasShorts ? ` · ${fmtCcy(shortExposure, account.currency)} short` : ""}`
              : debitCcys.length
                ? `${debitCcys.map((b) => `${fmtNum(b.endingCash, 2)} ${b.currency}`).join(" · ")} — covered by cash in other currencies`
                : hasShorts
                  ? `${fmtCcy(shortExposure, account.currency)} short · fully covered`
                  : "no leverage"
          }
        />
      </div>

      <PortfolioChart data={data} />

      <div className="g-main">
        <div className="card">
          <div className="st">Holdings · {positions.length} positions</div>
          <div className="tbl-x"><table className="stack-sm">
            <thead>
              <tr>
                <th>Symbol</th><th>Type</th>
                <th style={{ textAlign: "right" }}>Qty</th>
                <th style={{ textAlign: "right" }}>Value</th>
                <th style={{ textAlign: "right" }}>P&amp;L</th>
                <th style={{ textAlign: "right" }}>P&amp;L%</th>
                <th style={{ textAlign: "right" }}>% NAV</th>
              </tr>
            </thead>
            <tbody>
              {[...positions].sort((a, b) => Math.abs(b.positionValue * b.fxRate) - Math.abs(a.positionValue * a.fxRate)).map((p, i) => {
                const base = Math.abs(p.costBasisBase);
                const pp = base > 0 ? p.unrealizedPnlBase / base : null;
                return (
                  <tr key={p.symbol + i}>
                    <td>
                      <span style={{ color: COLORS[i % 12], marginRight: 5 }}>●</span><strong>{p.symbol}</strong>
                      {p.position < 0 && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: "#dc2626", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 4, padding: "1px 4px" }}>SHORT</span>}
                    </td>
                    <td style={{ fontSize: 11 }}><span className="pill pill-b">{p.subCategory || p.assetClass || "—"}</span></td>
                    <td style={{ textAlign: "right" }}>{fmtNum(p.position, 2)}</td>
                    <td style={{ textAlign: "right", fontWeight: 700 }}>{fmtCcy(p.positionValue * p.fxRate, account.currency)}</td>
                    <td style={{ textAlign: "right" }} className={p.unrealizedPnlBase >= 0 ? "pos" : "neg"}>{fmtCcy(p.unrealizedPnlBase, account.currency)}</td>
                    <td style={{ textAlign: "right" }} className={pp != null && pp >= 0 ? "pos" : "neg"}>{fmtPct(pp)}</td>
                    <td style={{ textAlign: "right", color: "#9ca3af" }}>{fmtNum((p.positionValue * p.fxRate) / wBase * 100, 2)}%</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td>Positions</td><td></td><td></td>
                <td style={{ textAlign: "right" }}>{fmtCcy(posValue, account.currency)}</td>
                <td style={{ textAlign: "right" }} className={pnlTotal >= 0 ? "pos" : "neg"}>{fmtCcy(pnlTotal, account.currency)}</td>
                <td style={{ textAlign: "right" }} className={pnlTotal >= 0 ? "pos" : "neg"}>{fmtPct(costTotal > 0 ? pnlTotal / costTotal : null)}</td>
                <td style={{ textAlign: "right" }}>{fmtNum(posValue / wBase * 100, 2)}%</td>
              </tr>
              {Math.abs(cashBase) > 0.005 && (
                <tr>
                  <td style={{ color: cashBase < 0 ? "#dc2626" : undefined }}>{cashBase < 0 ? "Cash · margin debt" : "Cash"}</td><td></td><td></td>
                  <td style={{ textAlign: "right" }} className={cashBase < 0 ? "neg" : undefined}>{fmtCcy(cashBase, account.currency)}</td>
                  <td></td><td></td>
                  <td style={{ textAlign: "right" }} className={cashBase < 0 ? "neg" : undefined}>{fmtNum(cashBase / wBase * 100, 2)}%</td>
                </tr>
              )}
              {hasOther && (
                <tr>
                  <td>Accruals &amp; other</td><td></td><td></td>
                  <td style={{ textAlign: "right" }}>{fmtCcy(otherBase, account.currency)}</td>
                  <td></td><td></td>
                  <td style={{ textAlign: "right" }}>{fmtNum(otherBase / wBase * 100, 2)}%</td>
                </tr>
              )}
              <tr>
                <td>NAV</td><td></td><td></td>
                <td style={{ textAlign: "right" }}>{fmtCcy(navTotal, account.currency)}</td>
                <td></td><td></td>
                <td style={{ textAlign: "right" }}>100,00%</td>
              </tr>
            </tfoot>
          </table></div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="card">
            <div className="st">Account</div>
            {[
              ["Holder", account.alias || account.name],
              ["Currency", account.currency],
              ["Period", `${account.fromDate?.slice(6, 8)}/${account.fromDate?.slice(4, 6)}/${account.fromDate?.slice(0, 4)} → ${account.toDate?.slice(6, 8)}/${account.toDate?.slice(4, 6)}/${account.toDate?.slice(0, 4)}`],
              ["Commissions", fmtCcy(nav.commissions, account.currency)],
              ["Interest", fmtCcy(nav.interest, account.currency)],
              ["Dividends (gross)", fmtCcy(nav.dividends, account.currency)],
            ].map(([l, v]) => (
              <div key={l} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "4px 0", borderBottom: "1px solid #f3f4f6" }}>
                <span style={{ color: "#9ca3af" }}>{l}</span>
                <span style={{ fontWeight: 500 }}>{v}</span>
              </div>
            ))}
          </div>

          <AllocationCard positions={positions} currency={account.currency}
            cash={cashBase} other={hasOther ? otherBase : 0} />
        </div>
      </div>
    </div>
  );
}
