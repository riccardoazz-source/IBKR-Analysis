export interface Position {
  symbol: string;
  isin: string;
  description: string;
  assetClass: string;
  subCategory: string;
  currency: string;
  fxRate: number;
  position: number;
  markPrice: number;
  positionValue: number;
  openPrice: number;
  costBasis: number;
  unrealizedPnl: number;
  pctOfNAV: number;
  reportDate: string;
  accountId: string;
  /** cost in the base currency at the FX rates it was bought at (lib/costbase) */
  costBasisBase: number;
  /** value at today's rate minus costBasisBase: includes the currency effect */
  unrealizedPnlBase: number;
  costFxSource: "trades" | "partial" | "current";
  /** unrealized P&L of shares with no trade in the period (transfers in), base currency */
  unrealizedNoTradeBase: number;
}

export interface CashTxn {
  dateTime: string;
  date: Date | null;
  symbol: string;
  description: string;
  amount: number;
  currency: string;
  fxRate: number;
  type: string;
  transactionID: string;
  accountId: string;
}

export interface Trade {
  dateTime: string;
  date: Date | null;
  symbol: string;
  description: string;
  assetCategory: string;
  buySell: string;
  quantity: number;
  tradePrice: number;
  proceeds: number;
  fifoPnlRealized: number;
  currency: string;
  fxRate: number;
  commission: number;
  transactionID: string;
  accountId: string;
  /** shares of this purchase still held (FIFO); 0 for sells and fully sold buys */
  openQty: number;
  /** unrealized P&L of those shares at today's value and rate, base currency; null when none are held */
  unrealizedPnlBase: number | null;
}

export interface Transfer {
  date: Date | null;
  amount: number;
  currency: string;
  fxRate: number;
}

export interface DailyNavPoint {
  date: Date;
  total: number;
  /** cash in the base currency that day (negative = margin debt), from the Equity Summary; absent with other sources */
  cash?: number;
}

export interface NAVSummary {
  startingValue: number;
  endingValue: number;
  assetTransfers: number;
  dividends: number;
  withholdingTax: number;
  interest: number;
  commissions: number;
  mtm: number;
  twr: number;
  realized: number;
  fxTranslation: number;
  otherFees: number;
  /** change in dividends declared and past ex-date but not yet paid */
  dividendAccruals: number;
  /** change in interest accrued but not yet credited or charged */
  interestAccruals: number;
  other: number;
}

export interface AccountInfo {
  id: string;
  alias: string;
  currency: string;
  name: string;
  fromDate: string;
  toDate: string;
}

export interface CashByCcy {
  currency: string;
  endingCash: number;
  /** to the base currency */
  fxRate: number;
  /** where the rate came from; "unknown" means it is a placeholder of 1 */
  fxSource: "base" | "statement" | "conversion-rates" | "positions" | "transactions" | "derived" | "unknown";
}

/**
 * One dividend as IBKR accrues it: declared, past its ex-date, with the pay date
 * known. From the Change in / Open Dividend Accruals sections of the Flex Query.
 */
export interface DividendAccrual {
  symbol: string;
  isin: string;
  exDate: Date | null;
  payDate: Date | null;
  /** per share, in `currency` */
  grossRate: number;
  quantity: number;
  /** total for `quantity` shares, in `currency` */
  grossAmount: number;
  /** withholding tax IBKR expects on it, positive, in `currency` (0 when not given) */
  tax: number;
  currency: string;
  fxRate: number;
  /** still unpaid at the end of the statement */
  open: boolean;
}

export interface ParsedData {
  account: AccountInfo;
  nav: NAVSummary;
  positions: Position[];
  cashTxns: CashTxn[];
  cashByCcy: Record<string, CashByCcy>;
  /** IBKR's own total of all cash in the base currency (Cash Report BASE_SUMMARY), when present */
  cashBaseTotal: number | null;
  dailyNav: DailyNavPoint[];
  trades: Trade[];
  transfers: Transfer[];
  accountTransferTotal: number;
  dividends: CashTxn[];
  withholding: CashTxn[];
  dividendAccruals: DividendAccrual[];
  deposits: CashTxn[];
}

export interface BenchmarkSeries {
  date: string; // ISO date
  cum: number;  // cumulative return from period start (0-based)
}

export interface BenchmarkData {
  ytd: number;
  series: BenchmarkSeries[];
}

export interface Benchmarks {
  sp500?: BenchmarkData;
  nasdaq?: BenchmarkData;
  world?: BenchmarkData;
  btc?: BenchmarkData;
  gold?: BenchmarkData;
}

export interface StoredPortfolio {
  id: string;
  name: string;
  file_name: string;
  account_id: string | null;
  account_alias: string | null;
  account_currency: string | null;
  from_date: string | null;
  to_date: string | null;
  nav_ending: number | null;
  created_at: string;
  updated_at: string;
}
