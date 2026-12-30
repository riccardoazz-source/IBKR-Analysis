import { positionCost } from "./costbase";
import type { ParsedData, Position, CashTxn, Trade, Transfer, DailyNavPoint, NAVSummary, AccountInfo, CashByCcy, DividendAccrual } from "./types";

export function parseIBDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  const raw = (s + "").split(";")[0].replace(/-/g, "");
  if (raw.length !== 8) return null;
  return new Date(`${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T12:00:00Z`);
}

export function parseIBDateTime(s: string | null | undefined): Date | null {
  if (!s) return null;
  const parts = (s + "").replace(/;.*/, "").trim().split(/[,\s]+/);
  const d = parts[0].replace(/-/g, "");
  const t = parts[1] || "120000";
  if (d.length !== 8) return null;
  return new Date(
    `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`
  );
}

// ChangeInNAV components that shift the NAV but get no dedicated row in the
// reconciliation (accruals have their own, below). They are folded into
// "other" so they cannot silently vanish.
// Deliberately excluded: depositsWithdrawals / assetTransfers / internalTransfers
// (rebuilt from cash transactions) and mtm / changeInUnrealized (would double
// count against the trade- and position-derived P&L).
const NAV_EXTRA = [
  "paymentInLieuOfDividends",
  "corporateActionProceeds",
  "advisorFees",
  "clientFees",
  "softDollars",
  "salesTax",
  "otherIncome",
  "linkingAdjustments",
];

export interface MultiAccountData {
  /** One ParsedData per account, in document order. */
  accounts: ParsedData[];
  /** All accounts summed; null when there is only one, or their base currencies differ. */
  combined: ParsedData | null;
}

/**
 * A Flex Query can cover several accounts, each arriving as its own set of
 * FlexStatement elements. They must be parsed per account and then combined:
 * treating them as consecutive periods of one account takes the starting value
 * from one account and the ending value from another, and double-counts flows.
 */
export function parseFlexXMLMulti(xml: string): MultiAccountData {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const all = [...doc.querySelectorAll("FlexStatement")];
  if (!all.length) throw new Error("No FlexStatement found");

  const groups = new Map<string, Element[]>();
  all.forEach((s) => {
    const id = s.getAttribute("accountId") || "";
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(s);
  });

  const accounts = [...groups.values()].map(parseStatements);
  const currencies = new Set(accounts.map((a) => a.account.currency));
  const combined = accounts.length > 1 && currencies.size === 1 ? combineAccounts(accounts) : null;
  return { accounts, combined };
}

/** Single-account view: the combined total, or the lone account. */
export function parseFlexXML(xml: string): ParsedData {
  const m = parseFlexXMLMulti(xml);
  return m.combined ?? m.accounts[0];
}

/**
 * Rates to the base currency for each cash balance, from the most to the least
 * authoritative source: the statement's own field when present; the Conversion
 * Rates section (latest report date); the rate on the account's open positions
 * in that currency; the latest cash transaction or trade in it. If exactly one
 * currency is still unknown and IBKR's base-currency total is available, its
 * rate is whatever makes the balances add up to that total.
 */
function resolveCashFx(
  cash: Record<string, CashByCcy>,
  baseTotal: number | null,
  base: string,
  last: Element,
  positions: Position[],
  cashTxns: CashTxn[],
  trades: Trade[],
) {
  const conv: Record<string, { date: string; rate: number }> = {};
  last.querySelectorAll("ConversionRate").forEach((el) => {
    const from = el.getAttribute("fromCurrency") || "";
    const to = el.getAttribute("toCurrency") || "";
    const rate = parseFloat(el.getAttribute("rate") || "NaN");
    const date = el.getAttribute("reportDate") || "";
    if (!from || to !== base || !(rate > 0)) return;
    if (!conv[from] || date > conv[from].date) conv[from] = { date, rate };
  });
  const fromPositions: Record<string, number> = {};
  positions.forEach((p) => { if (p.fxRate > 0) fromPositions[p.currency] = p.fxRate; });
  const fromTxns: Record<string, { t: number; rate: number }> = {};
  [...cashTxns, ...trades].forEach((x) => {
    const t = x.date ? +x.date : 0;
    if (x.currency && x.fxRate > 0 && (!fromTxns[x.currency] || t >= fromTxns[x.currency].t)) fromTxns[x.currency] = { t, rate: x.fxRate };
  });

  Object.values(cash).forEach((c) => {
    if (c.fxSource !== "unknown") return;
    if (c.currency === base) { c.fxRate = 1; c.fxSource = "base"; }
    else if (conv[c.currency]) { c.fxRate = conv[c.currency].rate; c.fxSource = "conversion-rates"; }
    else if (fromPositions[c.currency]) { c.fxRate = fromPositions[c.currency]; c.fxSource = "positions"; }
    else if (fromTxns[c.currency]) { c.fxRate = fromTxns[c.currency].rate; c.fxSource = "transactions"; }
  });

  const unknown = Object.values(cash).filter((c) => c.fxSource === "unknown");
  if (unknown.length === 1 && baseTotal != null && Math.abs(unknown[0].endingCash) > 0.005) {
    const known = Object.values(cash).filter((c) => c.fxSource !== "unknown").reduce((s, c) => s + c.endingCash * c.fxRate, 0);
    const rate = (baseTotal - known) / unknown[0].endingCash;
    if (rate > 0) { unknown[0].fxRate = rate; unknown[0].fxSource = "derived"; }
  }
  // Still unknown: 1 as a placeholder, flagged so the UI can say so.
  Object.values(cash).forEach((c) => { if (!(c.fxRate > 0)) c.fxRate = 1; });
}

function parseStatements(all: Element[]): ParsedData {
  all.sort((a, b) =>
    (a.getAttribute("fromDate") || "").localeCompare(b.getAttribute("fromDate") || "")
  );

  const first = all[0];
  const last = all[all.length - 1];
  const ai = all.map((s) => s.querySelector("AccountInformation")).find(Boolean) ?? null;

  const account: AccountInfo = {
    id: first.getAttribute("accountId") || "",
    // The alias lives in Account Information; many other sections can carry it
    // too (an "Account Alias" column), so fall back to the first one that does.
    alias: ai?.getAttribute("acctAlias")
      || all.map((s) => s.querySelector("[acctAlias]:not([acctAlias=''])")?.getAttribute("acctAlias")).find(Boolean)
      || "",
    currency: ai?.getAttribute("currency") || "EUR",
    name: ai?.getAttribute("name") || "",
    fromDate: first.getAttribute("fromDate") || "",
    toDate: last.getAttribute("toDate") || "",
  };

  const navMap: Record<string, number> = {};
  const nav: NAVSummary = {
    startingValue: 0,
    endingValue: 0,
    assetTransfers: 0,
    dividends: 0,
    withholdingTax: 0,
    interest: 0,
    commissions: 0,
    mtm: 0,
    twr: 0,
    realized: 0,
    fxTranslation: 0,
    otherFees: 0,
    dividendAccruals: 0,
    interestAccruals: 0,
    other: 0,
  };

  let fN = true;

  all.forEach((s) => {
    const nv = s.querySelector("ChangeInNAV");
    if (!nv) return;
    const ds = s.getAttribute("fromDate");
    const ev = parseFloat(nv.getAttribute("endingValue") || "NaN");
    if (ds && isFinite(ev)) navMap[ds] = ev;
    if (fN) {
      nav.startingValue = parseFloat(nv.getAttribute("startingValue") || "0");
      fN = false;
    }
    nav.endingValue = isFinite(ev) ? ev : nav.endingValue;
    nav.assetTransfers += parseFloat(nv.getAttribute("assetTransfers") || "0");
    nav.dividends += parseFloat(nv.getAttribute("dividends") || "0");
    nav.withholdingTax += parseFloat(nv.getAttribute("withholdingTax") || "0");
    nav.interest += parseFloat(nv.getAttribute("interest") || "0");
    nav.commissions += parseFloat(nv.getAttribute("commissions") || "0");
    nav.mtm += parseFloat(nv.getAttribute("mtm") || "0");
    nav.realized += parseFloat(nv.getAttribute("realized") || "0");
    nav.fxTranslation += parseFloat(nv.getAttribute("fxTranslation") || "0");
    nav.otherFees +=
      parseFloat(nv.getAttribute("otherFees") || "0") +
      parseFloat(nv.getAttribute("brokerFees") || "0");
    nav.other +=
      parseFloat(nv.getAttribute("other") || "0") +
      parseFloat(nv.getAttribute("netFxTrading") || "0");
    // Dividends declared and past ex-date but unpaid are already in NAV: their
    // own lines, so the reconciliation can name them.
    nav.dividendAccruals += parseFloat(nv.getAttribute("changeInDividendAccruals") || "0") || 0;
    nav.interestAccruals += parseFloat(nv.getAttribute("changeInInterestAccruals") || "0") || 0;
    // These move the NAV but have no line of their own. Dropping them silently is
    // what turns a small real effect into an unexplained reconciliation gap.
    NAV_EXTRA.forEach((k) => {
      const v = parseFloat(nv.getAttribute(k) || "0");
      if (isFinite(v)) nav.other += v;
    });
  });

  // Daily NAV. The "Equity Summary in Base Currency" section carries one row per
  // report date and is the proper source: a single statement spanning a year has
  // just one ChangeInNAV, so the per-statement fallback below only yields a daily
  // curve when the export happens to hold one statement per day.
  const eqMap: Record<string, number> = {};
  const eqCash: Record<string, number> = {};
  all.forEach((s) => {
    s.querySelectorAll("EquitySummaryByReportDateInBase").forEach((el) => {
      const d = el.getAttribute("reportDate") || "";
      const total = parseFloat(el.getAttribute("total") || "NaN");
      if (d && isFinite(total)) eqMap[d] = total;
      const cash = parseFloat(el.getAttribute("cash") ?? "NaN");
      if (d && isFinite(cash)) eqCash[d] = cash;
    });
  });
  const navSource = Object.keys(eqMap).length >= 2 ? eqMap : navMap;
  const dailyNav: DailyNavPoint[] = Object.entries(navSource)
    .map(([d, total]): DailyNavPoint => (navSource === eqMap && d in eqCash ? { date: parseIBDate(d)!, total, cash: eqCash[d] } : { date: parseIBDate(d)!, total }))
    .filter((p) => p.date && isFinite(p.total))
    .sort((a, b) => +a.date - +b.date);

  // The newest statement that reports an OpenPositions *section* is authoritative,
  // including when that section is empty because everything has been sold. Looking
  // for OpenPosition rows instead would fall back to an older statement and
  // resurrect positions that are already closed.
  const rev = [...all].reverse();
  const lastPos =
    rev.find((s) => s.querySelector("OpenPositions")) ||
    rev.find((s) => s.querySelector("OpenPosition")) ||
    last;

  const positions: Position[] = [...lastPos.querySelectorAll("OpenPosition")].map((el) => ({
    symbol: el.getAttribute("symbol") || "",
    isin: el.getAttribute("isin") || "",
    description: el.getAttribute("description") || "",
    assetClass: el.getAttribute("assetCategory") || "",
    subCategory: el.getAttribute("subCategory") || "",
    currency: el.getAttribute("currency") || "",
    fxRate: parseFloat(el.getAttribute("fxRateToBase") || "1"),
    position: parseFloat(el.getAttribute("position") || "0"),
    markPrice: parseFloat(el.getAttribute("markPrice") || "0"),
    positionValue: parseFloat(el.getAttribute("positionValue") || "0"),
    openPrice: parseFloat(el.getAttribute("openPrice") || "0"),
    costBasis: parseFloat(el.getAttribute("costBasisMoney") || "0"),
    unrealizedPnl: parseFloat(el.getAttribute("fifoPnlUnrealized") || "0"),
    pctOfNAV: parseFloat(el.getAttribute("percentOfNAV") || "0"),
    reportDate: el.getAttribute("reportDate") || "",
    accountId: account.id,
    // filled in once the trades are parsed (below)
    costBasisBase: 0,
    unrealizedPnlBase: 0,
    costFxSource: "current" as Position["costFxSource"],
    unrealizedNoTradeBase: 0,
  })).filter((p) => p.position !== 0);

  // Cash per currency. The Cash Report carries no FX rate of its own (reading a
  // missing fxRateToBase as 1 valued a USD debit at par with euros), so rates
  // are resolved further down from the sections that do carry them.
  const cashByCcy: Record<string, CashByCcy> = {};
  let cashBaseTotal: number | null = null;
  [...last.querySelectorAll("CashReportCurrency")].forEach((el) => {
    const c = el.getAttribute("currency");
    const ending = parseFloat(el.getAttribute("endingCash") || el.getAttribute("endingSettledCash") || "NaN");
    if (c === "BASE_SUMMARY") { if (isFinite(ending)) cashBaseTotal = ending; return; }
    if (!c) return;
    const attr = parseFloat(el.getAttribute("fxRateToBase") || "NaN");
    cashByCcy[c] = {
      currency: c,
      endingCash: isFinite(ending) ? ending : 0,
      fxRate: isFinite(attr) && attr > 0 ? attr : NaN,
      fxSource: isFinite(attr) && attr > 0 ? "statement" : "unknown",
    };
  });

  const cashTxns: CashTxn[] = all.flatMap((s) =>
    [...s.querySelectorAll("CashTransaction")].map((el) => ({
      dateTime: el.getAttribute("dateTime") || "",
      date: parseIBDateTime(el.getAttribute("dateTime")),
      symbol: el.getAttribute("symbol") || "",
      description: el.getAttribute("description") || "",
      amount: parseFloat(el.getAttribute("amount") || "0"),
      currency: el.getAttribute("currency") || "",
      fxRate: parseFloat(el.getAttribute("fxRateToBase") || "1"),
      type: el.getAttribute("type") || "",
      transactionID: el.getAttribute("transactionID") || "",
      accountId: account.id,
    }))
  );

  const transfers: Transfer[] = [];
  all.forEach((s) => {
    const bs = s.querySelector("CashReportCurrency[currency='BASE_SUMMARY']");
    if (!bs) return;
    const amt = parseFloat(bs.getAttribute("accountTransfers") || "0");
    if (amt !== 0) {
      transfers.push({
        date: parseIBDate(s.getAttribute("fromDate")),
        amount: amt,
        currency: "EUR",
        fxRate: 1,
      });
    }
  });

  if (!transfers.length) {
    const bs = last.querySelector("CashReportCurrency[currency='BASE_SUMMARY']");
    const y = parseFloat(
      bs?.getAttribute("accountTransfersYTD") || bs?.getAttribute("accountTransfersMTD") || "0"
    );
    if (y !== 0) {
      transfers.push({
        date: parseIBDate(first.getAttribute("fromDate")),
        amount: y,
        currency: "EUR",
        fxRate: 1,
      });
    }
  }

  const accountTransferTotal = transfers.reduce((s, t) => s + t.amount * t.fxRate, 0);

  const trades: Trade[] = all
    .flatMap((s) =>
      [...s.querySelectorAll("Trade")].map((el) => ({
        dateTime: el.getAttribute("dateTime") || "",
        date: parseIBDateTime(el.getAttribute("dateTime")),
        symbol: el.getAttribute("symbol") || "",
        description: el.getAttribute("description") || "",
        assetCategory: el.getAttribute("assetCategory") || "",
        buySell: el.getAttribute("buySell") || "",
        quantity: parseFloat(el.getAttribute("quantity") || "0"),
        tradePrice: parseFloat(el.getAttribute("tradePrice") || "0"),
        proceeds: parseFloat(el.getAttribute("proceeds") || "0"),
        fifoPnlRealized: parseFloat(el.getAttribute("fifoPnlRealized") || "0"),
        currency: el.getAttribute("currency") || "",
        fxRate: parseFloat(el.getAttribute("fxRateToBase") || "1"),
        // Only present when the Flex query includes the commission column; the
        // account-level ChangeInNAV total is the fallback where it is missing.
        // Net Cash is proceeds after commission, so it recovers the commission
        // when the query has that column but not the commission itself.
        commission: parseFloat(
          el.getAttribute("ibCommission") ??
          el.getAttribute("commission") ??
          el.getAttribute("brokerCommission") ??
          (el.getAttribute("netCash") != null && el.getAttribute("proceeds") != null
            ? String(parseFloat(el.getAttribute("netCash")!) - parseFloat(el.getAttribute("proceeds")!))
            : "0")
        ) || 0,
        transactionID: el.getAttribute("transactionID") || "",
        accountId: account.id,
        openQty: 0,
        unrealizedPnlBase: null as number | null,
      }))
    )
    .filter((t) => t.symbol);

  // Each position's cost in the base currency, lot by lot at the rates they were
  // bought at; the same lots give each open purchase its own unrealized P&L, so
  // the trades add up to the position (plus any shares with no trade).
  positions.forEach((p) => {
    const own = trades
      .filter((t) => t.symbol === p.symbol && t.currency === p.currency)
      .map((t) => ({ t: t.date ? +t.date : 0, quantity: t.quantity, tradePrice: t.tradePrice, commission: t.commission, fxRate: t.fxRate, ref: t }));
    const pc = positionCost(own, p.position, p.costBasis, p.fxRate);
    const valuePerShareBase = p.position ? (p.positionValue / p.position) * p.fxRate : 0;
    pc.lots.forEach((l) => {
      const t = l.ref!;
      t.openQty += l.qty;
      t.unrealizedPnlBase = (t.unrealizedPnlBase ?? 0) + l.qty * valuePerShareBase - l.localCost * l.fx;
    });
    p.costBasisBase = pc.costBase;
    p.unrealizedPnlBase = p.positionValue * p.fxRate - p.costBasisBase;
    p.costFxSource = pc.source;
    p.unrealizedNoTradeBase = pc.source === "current"
      ? p.unrealizedPnlBase
      : pc.uncoveredQty * valuePerShareBase - pc.uncoveredLocal * p.fxRate;
  });

  // Dividend accruals give each dividend's ex-date and pay date, which the cash
  // transaction alone doesn't. Optional sections: empty when the query lacks them.
  // A dividend shows up once per statement it was accrued in (and again as a
  // reversal when paid), so keep one row per symbol and ex-date. "Open" means
  // still unpaid at the end: listed under Open Dividend Accruals in the last
  // statement or, when the query lacks that section, posted under Change in
  // Dividend Accruals and not yet reversed (the signed amounts don't net to 0).
  const accrualMap = new Map<string, DividendAccrual>();
  const changeNet = new Map<string, { gross: number; tax: number }>();
  const num = (el: Element, a: string) => parseFloat(el.getAttribute(a) || "0") || 0;
  const hasOpenSection = !!last.querySelector("OpenDividendAccruals");
  all.forEach((s) => {
    const isLast = s === last;
    s.querySelectorAll("ChangeInDividendAccrual, OpenDividendAccrual").forEach((el) => {
      const exDate = parseIBDate(el.getAttribute("exDate"));
      const symbol = el.getAttribute("symbol") || "";
      const grossAmount = num(el, "grossAmount");
      const quantity = num(el, "quantity");
      let grossRate = Math.abs(num(el, "grossRate"));
      if (!(grossRate > 0) && quantity) grossRate = Math.abs(grossAmount / quantity);
      if (!symbol || !exDate) return;
      const key = `${symbol}|${+exDate}`;
      const isOpenRow = el.tagName === "OpenDividendAccrual";
      if (!isOpenRow) {
        const c = changeNet.get(key) ?? { gross: 0, tax: 0 };
        c.gross += grossAmount;
        c.tax += num(el, "tax");
        changeNet.set(key, c);
      }
      const open = isLast && isOpenRow;
      const tax = Math.abs(num(el, "tax"));
      const prev = accrualMap.get(key);
      if (prev) {
        prev.open ||= open;
        if (!(prev.grossAmount > 0) && grossAmount) prev.grossAmount = Math.abs(grossAmount);
        if (!(prev.grossRate > 0) && grossRate > 0) prev.grossRate = grossRate;
        if (!prev.payDate) prev.payDate = parseIBDate(el.getAttribute("payDate"));
        if (open) {
          prev.grossAmount = Math.abs(grossAmount) || prev.grossAmount; prev.tax = tax;
          if (quantity) prev.quantity = Math.abs(quantity);
          // valued at the statement's closing rate, as IBKR's balance shows it
          const fx = parseFloat(el.getAttribute("fxRateToBase") || "") || 0;
          if (fx > 0) prev.fxRate = fx;
        }
        return;
      }
      accrualMap.set(key, {
        symbol,
        isin: el.getAttribute("isin") || "",
        exDate,
        payDate: parseIBDate(el.getAttribute("payDate")),
        grossRate,
        quantity: Math.abs(quantity),
        grossAmount: Math.abs(grossAmount),
        tax,
        currency: el.getAttribute("currency") || "",
        fxRate: parseFloat(el.getAttribute("fxRateToBase") || "1") || 1,
        open,
      });
    });
  });
  if (!hasOpenSection) {
    changeNet.forEach((c, key) => {
      const a = accrualMap.get(key);
      if (!a || !(c.gross > 0.005)) return;
      a.open = true;
      a.grossAmount = c.gross;
      a.tax = Math.abs(c.tax);
    });
  }
  const dividendAccruals = [...accrualMap.values()].sort((a, b) => +(a.exDate || 0) - +(b.exDate || 0));

  resolveCashFx(cashByCcy, cashBaseTotal, account.currency, last, positions, cashTxns, trades);

  const dividends = cashTxns.filter(
    (t) => t.type === "Dividends" || t.type === "Payment In Lieu Of Dividends"
  );

  return {
    account,
    nav,
    positions,
    cashTxns,
    cashByCcy,
    cashBaseTotal,
    dailyNav,
    trades,
    transfers,
    accountTransferTotal,
    dividends,
    withholding: cashTxns.filter((t) => t.type === "Withholding Tax"),
    dividendAccruals,
    deposits: cashTxns.filter((t) => t.type === "Deposits/Withdrawals"),
  };
}

// Sum several accounts' daily NAV series by date. Their dates don't line up
// exactly, so each account carries its last known value forward and counts as
// 0 before its first point — which is what an account that didn't exist yet
// is worth.
function combineDailyNav(series: DailyNavPoint[][]): DailyNavPoint[] {
  const dates = [...new Set(series.flatMap((s) => s.map((p) => +p.date)))].sort((a, b) => a - b);
  const idx = series.map(() => 0);
  const last = series.map(() => 0);
  const lastCash = series.map(() => 0 as number | undefined);
  return dates.map((ts) => {
    let total = 0;
    let cash: number | undefined = 0;
    series.forEach((s, i) => {
      while (idx[i] < s.length && +s[idx[i]].date <= ts) {
        last[i] = s[idx[i]].total;
        lastCash[i] = s[idx[i]].cash;
        idx[i]++;
      }
      total += last[i];
      // summed only when every account reports its cash
      cash = cash == null || lastCash[i] == null ? undefined : cash + lastCash[i]!;
    });
    return cash == null ? { date: new Date(ts), total } : { date: new Date(ts), total, cash };
  });
}

function flat<T>(parts: ParsedData[], pick: (p: ParsedData) => T[]): T[] {
  return parts.flatMap(pick);
}

function combineAccounts(parts: ParsedData[]): ParsedData {
  const navKeys = Object.keys(parts[0].nav) as (keyof NAVSummary)[];
  const nav = Object.fromEntries(
    navKeys.map((k) => [k, parts.reduce((s, p) => s + (p.nav[k] || 0), 0)])
  ) as unknown as NAVSummary;
  nav.twr = 0; // a rate, meaningless summed; nothing reads it from here

  const cashByCcy: Record<string, CashByCcy> = {};
  parts.forEach((p) =>
    Object.values(p.cashByCcy).forEach((b) => {
      const cur = cashByCcy[b.currency];
      cashByCcy[b.currency] = cur
        ? { ...cur, endingCash: cur.endingCash + b.endingCash,
            // keep a resolved rate over a placeholder
            ...(cur.fxSource === "unknown" && b.fxSource !== "unknown" ? { fxRate: b.fxRate, fxSource: b.fxSource } : {}) }
        : { ...b };
    })
  );

  const froms = parts.map((p) => p.account.fromDate).filter(Boolean).sort();
  const tos = parts.map((p) => p.account.toDate).filter(Boolean).sort();

  return {
    account: {
      id: parts.map((p) => p.account.id).join(" + "),
      alias: "All accounts",
      currency: parts[0].account.currency,
      name: parts.map((p) => p.account.alias || p.account.id).join(" + "),
      fromDate: froms[0] || "",
      toDate: tos[tos.length - 1] || "",
    },
    nav,
    positions: flat(parts, (p) => p.positions),
    cashTxns: flat(parts, (p) => p.cashTxns),
    cashByCcy,
    // IBKR's base totals sum across accounts only when every account has one
    cashBaseTotal: parts.every((p) => p.cashBaseTotal != null) ? parts.reduce((s, p) => s + (p.cashBaseTotal ?? 0), 0) : null,
    dailyNav: combineDailyNav(parts.map((p) => p.dailyNav)),
    trades: flat(parts, (p) => p.trades),
    // A transfer between the two accounts shows up once with each sign and nets
    // to zero here — correct, since no capital entered or left the whole.
    transfers: flat(parts, (p) => p.transfers),
    accountTransferTotal: parts.reduce((s, p) => s + p.accountTransferTotal, 0),
    dividends: flat(parts, (p) => p.dividends),
    withholding: flat(parts, (p) => p.withholding),
    dividendAccruals: flat(parts, (p) => p.dividendAccruals),
    deposits: flat(parts, (p) => p.deposits),
  };
}
