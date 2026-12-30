import { dayKey } from "./formatters";
import type { DailyNavPoint, CashTxn, Transfer, DividendAccrual } from "./types";
import { parseIBDate } from "./parser";

export interface CashFlow {
  date: Date;
  amount: number;
}

export function xirr(cf: CashFlow[]): number | null {
  if (!cf || cf.length < 2) return null;
  if (!cf.some((c) => c.amount < 0) || !cf.some((c) => c.amount > 0)) return null;

  const t0 = +cf[0].date;
  const yrs = cf.map((c) => (+c.date - t0) / (365.25 * 86400000));
  const amts = cf.map((c) => c.amount);

  const npv = (r: number) => amts.reduce((s, a, j) => s + a / Math.pow(1 + r, yrs[j]), 0);

  const try_ = (g: number): number | null => {
    let r = g;
    for (let i = 0; i < 1000; i++) {
      if (r <= -1 || !isFinite(r)) return null;
      const f = npv(r);
      if (!isFinite(f)) return null;
      if (Math.abs(f) < 1e-8) return Math.abs(r) < 100 ? r : null;
      let df = 0;
      amts.forEach((a, j) => {
        if (yrs[j] !== 0) df -= (yrs[j] * a) / ((1 + r) * Math.pow(1 + r, yrs[j]));
      });
      if (!df || !isFinite(df)) return null;
      const nr = r - f / df;
      if (!isFinite(nr) || nr <= -1) return null;
      if (Math.abs(nr - r) < 1e-12) return Math.abs(nr) < 100 ? nr : null;
      r = nr;
    }
    return Math.abs(npv(r)) < 1 && Math.abs(r) < 100 ? r : null;
  };

  for (const g of [-0.9, -0.5, -0.2, -0.05, 0, 0.05, 0.1, 0.3, 0.6, 1.0, 2.0, 5.0]) {
    const r = try_(g);
    if (r !== null) return r;
  }
  return null;
}

export interface TWRResult {
  twr: number | null;
  noDiv: number | null;
}

export interface Flow {
  /** when it was booked (ms) */
  ts: number;
  /** base currency; positive = money in */
  amount: number;
}

const growth = (r: number) => Math.abs(Math.log(Math.max(1e-6, 1 + r)));

/**
 * Daily time-weighted return as growth indices: total[i] / price[i] are what
 * 1 invested at the statement's start had become by dailyNav[i] (price also
 * leaves out the dividends paid). Each day's return is its NAV change net of
 * the money moved in or out that day.
 *
 * Flows have to land on the day the NAV takes them in, or a small account's
 * returns go wild: a deposit counted a day early reads as a fall, a day late
 * as a jump, and the two don't cancel. So each flow is first moved to the
 * next day with a NAV (a deposit booked on a weekend or holiday otherwise
 * matched no day at all and was taken for profit), then, within two days
 * either side, to the day where it best explains the NAV's move.
 */
export function twrIndex(
  dailyNav: DailyNavPoint[],
  startNAV: number,
  flows: Flow[],
  dividends: Flow[] = [],
): { total: number[]; price: number[]; flows: number[]; dividends: number[] } {
  const n = dailyNav.length;
  if (!n) return { total: [], price: [], flows: [], dividends: [] };
  const keys = dailyNav.map((p) => dayKey(+p.date));
  // index of the first NAV day on or after ts; -1 when after the last one
  const dayOf = (ts: number) => {
    const k = dayKey(ts);
    let lo = 0, hi = n;
    while (lo < hi) { const m = (lo + hi) >> 1; if (keys[m] < k) lo = m + 1; else hi = m; }
    return lo < n ? lo : -1;
  };

  const F = new Array<number>(n).fill(0);
  const D = new Array<number>(n).fill(0);
  const placed: { i: number; amount: number }[] = [];
  flows.forEach((f) => {
    const i = dayOf(f.ts);
    if (i < 0 || !f.amount) return;
    F[i] += f.amount;
    placed.push({ i, amount: f.amount });
  });
  dividends.forEach((d) => { const i = dayOf(d.ts); if (i >= 0) D[i] += d.amount; });

  const prevOf = (j: number) => (j === 0 ? startNAV : dailyNav[j - 1].total);
  const raw = (j: number, extra = 0) => {
    const prev = prevOf(j);
    const flow = F[j];
    const denom = prev + Math.max(0, flow);
    if (!(denom > 0) || !isFinite(dailyNav[j].total)) return 0;
    const r = (dailyNav[j].total - extra - prev - flow) / denom;
    return isFinite(r) ? r : 0;
  };
  // a day still beyond −90% / +200% after alignment is a data glitch: left out
  const ret = (j: number, extra = 0) => { const r = raw(j, extra); return r > -0.9 && r < 2 ? r : 0; };

  // Align each flow with the NAV move it explains.
  const SPAN = 2;
  placed.forEach((f) => {
    const lo = Math.max(0, f.i - SPAN), hi = Math.min(n - 1, f.i + SPAN);
    // judged on the unfiltered returns: a misplaced flow must cost, not vanish in the filter
    const cost = () => { let c = 0; for (let j = lo; j <= hi; j++) c += growth(raw(j)); return c; };
    let best = f.i, bestCost = cost();
    F[f.i] -= f.amount;
    for (let s = lo; s <= hi; s++) {
      if (s === f.i) continue;
      F[s] += f.amount;
      const c = cost() + Math.abs(s - f.i) * 1e-4; // keep the booked day unless another is clearly better
      if (c < bestCost) { best = s; bestCost = c; }
      F[s] -= f.amount;
    }
    F[best] += f.amount;
    f.i = best;
  });

  const total: number[] = [];
  const price: number[] = [];
  let t = 1, p = 1;
  for (let j = 0; j < n; j++) {
    t *= 1 + ret(j);
    p *= 1 + ret(j, D[j]);
    total.push(t);
    price.push(p);
  }
  // flows / dividends: per NAV day, as aligned above
  return { total, price, flows: F, dividends: D };
}

/**
 * Dividends dated when they enter the NAV. IBKR adds a dividend to the NAV as
 * an accrual on its ex-date (when the price drops by it) and only turns it into
 * cash on the pay date. So a received dividend with a matching accrual is
 * moved to that ex-date, and accruals still unpaid count from their ex-date
 * too; otherwise the "excluding dividends" lines would count them as price
 * gains until paid. Gross, in the base currency, as the dividends themselves.
 *
 * Only from `settledAt` on: the day after the statement starts, or later when
 * the positions were transferred in after it. Before then the capital is not
 * all there (a dividend on a few hundred euros of opening cash reads as a fall
 * of several percent), and the accrual may not even be in this account's NAV:
 * those dividends stay on their pay date, as IBKR pays them.
 */
export function dividendsAtEx(dividends: CashTxn[], accruals: DividendAccrual[] = [], settledAt = -Infinity): Flow[] {
  const DAY = 86400000;
  const out: Flow[] = [];
  const ok = (ts: number) => ts >= settledAt;
  dividends.forEach((d) => {
    const dt = d.date || parseIBDate(d.dateTime);
    if (!dt) return;
    const a = accruals.find((x) => x.symbol === d.symbol && x.exDate && x.payDate
      && Math.abs(+x.payDate - +dt) <= 3 * DAY && +x.exDate <= +dt);
    const ex = a?.exDate && ok(+a.exDate) ? +a.exDate : +dt;
    out.push({ ts: ex, amount: d.amount * d.fxRate });
  });
  accruals.filter((a) => a.open && a.exDate && a.grossAmount > 0 && ok(+a.exDate))
    .forEach((a) => out.push({ ts: +a.exDate!, amount: a.grossAmount * (a.fxRate > 0 ? a.fxRate : 1) }));
  return out;
}

/** The first day dividends can be dated at their ex-date (see dividendsAtEx). */
export function exSettledAt(dailyNav: DailyNavPoint[], startingValue: number, assetTransfers: number): number {
  if (!dailyNav.length) return -Infinity;
  let ts = +dailyNav[0].date + 86400000;
  if (assetTransfers > 0) {
    const threshold = (startingValue || 0) + assetTransfers * 0.7;
    const found = dailyNav.find((p) => p.total >= threshold);
    if (found) ts = Math.max(ts, +found.date + 86400000);
  }
  return ts;
}

/** Money in and out of the account, as twrIndex takes it. */
export function cashFlows(deposits: CashTxn[], transfers: Transfer[]): Flow[] {
  return [
    ...deposits.filter((d) => d.date).map((d) => ({ ts: +d.date!, amount: d.amount * d.fxRate })),
    ...(transfers || []).filter((t) => t.date).map((t) => ({ ts: +t.date!, amount: t.amount * t.fxRate })),
  ];
}

export function computeTWR(
  dailyNav: DailyNavPoint[],
  startNAV: number,
  deposits: CashTxn[],
  dividends: CashTxn[],
  transfers: Transfer[],
  extraFlows: Flow[] = [],
): TWRResult {
  if (!dailyNav || dailyNav.length < 1) return { twr: null, noDiv: null };
  const divs = dividends.filter((d) => d.date).map((d) => ({ ts: +d.date!, amount: d.amount * d.fxRate }));
  const { total, price } = twrIndex(dailyNav, startNAV, [...cashFlows(deposits, transfers), ...extraFlows], divs);
  return { twr: total[total.length - 1] - 1, noDiv: price[price.length - 1] - 1 };
}

export function modDietz(
  sV: number,
  eV: number,
  cfs: { date: Date | null; amount: number }[],
  from: Date,
  to: Date
): number | null {
  const T = Math.max(1, (+to - +from) / 86400000);
  let net = 0;
  let w = 0;

  cfs.forEach(({ date, amount }) => {
    if (!date) return;
    const t = Math.max(0, Math.min(T, (+date - +from) / 86400000));
    net += amount;
    w += amount * ((T - t) / T);
  });

  const d = sV + w;
  if (d <= 0) return null;
  return (eV - sV - net) / d;
}

export function posXirr(
  p: { symbol: string; position: number; costBasis: number; positionValue: number; fxRate: number; costBasisBase?: number },
  allTrades: { symbol: string; date: Date | null; quantity: number; proceeds: number; commission: number; fxRate: number }[],
  allDivs: { symbol: string; date: Date | null; amount: number; fxRate: number }[],
  from: Date,
  to: Date
): number | null {
  const flows: CashFlow[] = [];
  const symT = allTrades.filter((t) => t.symbol === p.symbol);
  // cost in the base currency at the rates it was bought at, when known
  const costBase = p.costBasisBase ?? p.costBasis * p.fxRate;

  // A short carries a negative position and a negative costBasis (cash received on
  // opening), so these flows are gated on magnitude and keep whatever sign the data
  // gives them: the opening flow comes out positive for a short, negative for a long.
  if (symT.length === 0) {
    if (Math.abs(p.costBasis) > 0.005) flows.push({ date: from, amount: -costBase });
    else return null;
  } else {
    let netBought = 0;
    symT.forEach((t) => { netBought += t.quantity || 0; });
    const atStart = p.position - netBought;
    if (Math.abs(atStart) > 0.001 && Math.abs(p.position) > 1e-9 && Math.abs(p.costBasis) > 0.005) {
      flows.push({ date: from, amount: -(atStart / p.position) * costBase });
    }
    symT.forEach((t) => {
      if (t.date) flows.push({ date: t.date, amount: (t.proceeds + t.commission) * t.fxRate });
    });
  }

  allDivs.filter((d) => d.symbol === p.symbol).forEach((d) => {
    if (d.date) flows.push({ date: d.date, amount: d.amount * d.fxRate });
  });

  flows.push({ date: to, amount: p.positionValue * p.fxRate });
  flows.sort((a, b) => +a.date - +b.date);

  if (!flows.some((f) => f.amount < 0) || !flows.some((f) => f.amount > 0) || flows.length < 2) return null;
  return xirr(flows);
}
