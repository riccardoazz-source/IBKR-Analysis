// Margin debt over time, and whether it paid for itself.
//
// The Equity Summary gives each day's NAV and cash in the base currency; cash
// below zero is money borrowed from IBKR. What the debt earned is the debt held
// each day times that day's return on the positions (the borrowed euros were
// invested like the rest); what it cost is the margin interest IBKR charged.
// Earned minus cost says whether borrowing helped or hurt.

export interface LevPoint { date: Date; total: number; cash?: number }
export interface Flow { date: Date | null; amount: number }

export interface LeverageDay {
  date: Date;
  nav: number;
  /** borrowed, ≥ 0 */
  debt: number;
  /** positions = NAV − cash */
  invested: number;
  /** positions ÷ NAV */
  leverage: number;
}

export interface LeverageMonth {
  key: string;
  days: number;
  daysInDebt: number;
  avgDebt: number;
  maxDebt: number;
  /** what the borrowed money made on the positions' return */
  earned: number;
  /** margin interest charged in the month (negative) */
  interest: number;
  net: number;
}

export interface LeverageResult {
  days: LeverageDay[];
  current: LeverageDay;
  max: LeverageDay;
  /** report days with debt, and all report days */
  daysInDebt: number;
  totalDays: number;
  firstDebt: Date | null;
  /** average debt over the days with debt */
  avgDebt: number;
  /** margin interest paid (negative) */
  interest: number;
  /** interest ÷ average debt over time, per year; null with too little debt */
  effRate: number | null;
  earned: number;
  net: number;
  months: LeverageMonth[];
}

const DAY = 86400000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * @param flows deposits, withdrawals and transfers in the base currency
 * @param interest margin interest charged, in the base currency (negative)
 */
export function analyzeLeverage(series: LevPoint[], flows: Flow[], interest: Flow[]): LeverageResult | null {
  const pts = series.filter((p) => p.cash != null && isFinite(p.cash) && isFinite(p.total));
  if (pts.length < 2) return null;

  const days: LeverageDay[] = pts.map((p) => {
    const invested = p.total - p.cash!;
    return { date: p.date, nav: p.total, debt: Math.max(0, -p.cash!), invested, leverage: p.total > 0 ? invested / p.total : 0 };
  });

  // Flows and interest summed onto the report day they fall in (after the
  // previous report day, up to and including this one).
  const bucket = (list: Flow[]) => {
    const out = new Array(days.length).fill(0) as number[];
    list.forEach((f) => {
      if (!f.date || !isFinite(f.amount)) return;
      const t = +f.date;
      if (t <= +days[0].date) return;
      let i = days.findIndex((d) => +d.date >= t - DAY / 2);
      if (i < 0) i = days.length - 1;
      out[i] += f.amount;
    });
    return out;
  };
  const flowAt = bucket(flows);
  const intAt = bucket(interest);

  const months = new Map<string, LeverageMonth & { debtSum: number }>();
  const month = (d: Date) => {
    const key = ymd(d).slice(0, 7);
    let m = months.get(key);
    if (!m) { m = { key, days: 0, daysInDebt: 0, avgDebt: 0, maxDebt: 0, earned: 0, interest: 0, net: 0, debtSum: 0 }; months.set(key, m); }
    return m;
  };

  let earned = 0;
  let debtDays = 0; // Σ debt × calendar days held, for the yearly rate
  let calDays = 0;
  days.forEach((d, i) => {
    const m = month(d.date);
    m.days++;
    m.debtSum += d.debt;
    m.maxDebt = Math.max(m.maxDebt, d.debt);
    if (d.debt > 0.5) m.daysInDebt++;
    if (i === 0) return;
    const prev = days[i - 1];
    const gap = Math.max(1, Math.round((+d.date - +prev.date) / DAY));
    debtDays += prev.debt * gap;
    calDays += gap;
    m.interest += intAt[i];
    if (!(prev.invested > 0) || !(prev.debt > 0)) return;
    // the positions' own return that step: NAV change less money moved in or
    // out, with the interest added back (it is the cost, counted apart)
    const r = (d.nav - prev.nav - flowAt[i] - intAt[i]) / prev.invested;
    if (!isFinite(r) || Math.abs(r) > 0.25) return; // a transfer of positions, not a return
    const e = prev.debt * r;
    earned += e;
    m.earned += e;
  });
  // interest booked before the first report day still belongs to the period
  interest.forEach((f) => {
    if (f.date && +f.date <= +days[0].date && isFinite(f.amount)) month(days[0].date).interest += f.amount;
  });

  const inDebt = days.filter((d) => d.debt > 0.5);
  const interestTotal = interest.reduce((s, f) => s + (isFinite(f.amount) ? f.amount : 0), 0);
  const avgDebtTime = calDays > 0 ? debtDays / calDays : 0;
  const years = calDays / 365;

  return {
    days,
    current: days[days.length - 1],
    max: days.reduce((a, b) => (b.debt > a.debt ? b : a)),
    daysInDebt: inDebt.length,
    totalDays: days.length,
    firstDebt: inDebt[0]?.date ?? null,
    avgDebt: inDebt.length ? inDebt.reduce((s, d) => s + d.debt, 0) / inDebt.length : 0,
    interest: interestTotal,
    effRate: avgDebtTime > 50 && years > 0 ? -interestTotal / (avgDebtTime * years) : null,
    earned,
    net: earned + interestTotal,
    months: [...months.values()].map(({ debtSum, ...m }) => ({ ...m, avgDebt: m.days ? debtSum / m.days : 0, net: m.earned + m.interest })),
  };
}
