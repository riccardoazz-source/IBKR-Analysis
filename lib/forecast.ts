// Dividend forecast: from a holding's per-share payment history, infer how often
// it pays and how much, then lay the next payments out on the calendar. Pure
// functions over yyyy-mm-dd strings, so the projection is testable without a
// browser or a network.

export type Frequency = "weekly" | "monthly" | "quarterly" | "semiannual" | "annual";

export interface DivEvent {
  /** yyyy-mm-dd — an ex-date from Yahoo, or a pay date from IBKR's history */
  date: string;
  /** per share, in the listing currency */
  amount: number;
}

export interface Projection {
  /**
   * ok: regular payer · single: one payment on record, assumed annual ·
   * stale: no payment for well over its usual interval, assumed suspended ·
   * none: no history to project from
   */
  status: "ok" | "single" | "stale" | "none";
  frequency: Frequency | null;
  /** per-share amount assumed for future payments */
  perShare: number;
  lastDate: string | null;
  /** future payments, after `today` and up to the horizon, inclusive */
  dates: string[];
  /**
   * Payments the rhythm says should already have come but aren't in the
   * history yet — a late payer, or one whose cycle shifted. Still owed, so the
   * caller keeps them as due rather than letting them vanish.
   */
  overdue: string[];
}

const DAY = 86400000;
const toUtc = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const fromUtc = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Same day-of-month n months later, clamped to the month's last day. */
export function addMonths(date: string, n: number): string {
  const y = +date.slice(0, 4), m = +date.slice(5, 7) - 1, d = +date.slice(8, 10);
  const target = new Date(Date.UTC(y, m + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return fromUtc(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d, last)));
}

export const addDays = (date: string, n: number) => fromUtc(toUtc(date) + n * DAY);

const STEP: Record<Frequency, (d: string) => string> = {
  weekly: (d) => addDays(d, 7),
  monthly: (d) => addMonths(d, 1),
  quarterly: (d) => addMonths(d, 3),
  semiannual: (d) => addMonths(d, 6),
  annual: (d) => addMonths(d, 12),
};
const PERIOD_DAYS: Record<Frequency, number> = { weekly: 7, monthly: 30.4, quarterly: 91, semiannual: 182, annual: 365 };
// How many recent payments the per-share amount is averaged over: enough to
// smooth an option-income fund's week-to-week swings, few enough to track a cut.
const AVERAGE_OVER: Record<Frequency, number> = { weekly: 8, monthly: 3, quarterly: 2, semiannual: 1, annual: 1 };

export function inferFrequency(gapDays: number): Frequency {
  if (gapDays <= 10) return "weekly";
  if (gapDays <= 45) return "monthly";
  if (gapDays <= 120) return "quarterly";
  if (gapDays <= 240) return "semiannual";
  return "annual";
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function projectDividends(events: DivEvent[], today: string, horizonEnd: string): Projection {
  // Only the last ~13 months describe the current payout pattern.
  const recent = events
    .filter((e) => e.amount > 0 && toUtc(e.date) <= toUtc(today) && toUtc(e.date) > toUtc(today) - 400 * DAY)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!recent.length) return { status: "none", frequency: null, perShare: 0, lastDate: null, dates: [], overdue: [] };

  const last = recent[recent.length - 1];
  let frequency: Frequency;
  let status: Projection["status"] = "ok";
  if (recent.length === 1) {
    frequency = "annual";
    status = "single";
  } else {
    const gaps = recent.slice(-9).map((e, i, a) => (i ? (toUtc(e.date) - toUtc(a[i - 1].date)) / DAY : 0)).slice(1);
    frequency = inferFrequency(median(gaps));
  }

  const perShare = recent.slice(-AVERAGE_OVER[frequency]).reduce((s, e) => s + e.amount, 0) /
    Math.min(AVERAGE_OVER[frequency], recent.length);

  // Silent for more than two and a half of its own periods: treat as suspended
  // rather than keep promising payments.
  if ((toUtc(today) - toUtc(last.date)) / DAY > PERIOD_DAYS[frequency] * 2.5) {
    return { status: "stale", frequency, perShare, lastDate: last.date, dates: [], overdue: [] };
  }

  // A step at or before today with no payment on record is late, not gone —
  // up to three-quarters of a period (capped at 45 days); beyond that the cycle
  // has moved and the next step stands on its own.
  const grace = Math.min(PERIOD_DAYS[frequency] * 0.75, 45);
  const dates: string[] = [];
  const overdue: string[] = [];
  for (let d = STEP[frequency](last.date); toUtc(d) <= toUtc(horizonEnd); d = STEP[frequency](d)) {
    if (toUtc(d) > toUtc(today)) dates.push(d);
    else if ((toUtc(today) - toUtc(d)) / DAY <= grace) overdue.push(d);
  }
  return { status, frequency, perShare, lastDate: last.date, dates, overdue };
}

/** "2026-03" for a date. */
export const monthKey = (date: string) => date.slice(0, 7);

export const daysBetween = (from: string, to: string) => Math.round((toUtc(to) - toUtc(from)) / DAY);

export const periodDays = (f: Frequency) => PERIOD_DAYS[f];

/**
 * Which history the projection should follow. IBKR's own payments win whenever
 * there are two or more in the last ~13 months: they are what the account
 * actually receives, whereas Yahoo can resolve to a different listing or a
 * look-alike fund (a US JEPQ for a UCITS one) with other amounts and dates.
 * Yahoo leads only for holdings too new to have paid yet.
 */
export function chooseSource(ibkrRecent: number, yahooRecent: number): "ibkr" | "yahoo" | null {
  if (ibkrRecent >= 2) return "ibkr";
  if (yahooRecent >= 1) return "yahoo";
  if (ibkrRecent >= 1) return "ibkr";
  return null;
}

/** Median ex→pay lag in days, from known pairs; null when there are none. */
export function medianLag(pairs: { ex: string; pay: string }[]): number | null {
  const lags = pairs.map((p) => daysBetween(p.ex, p.pay)).filter((d) => d >= 0 && d <= 90);
  return lags.length ? Math.round(median(lags)) : null;
}

/** The latest ex-date on or before a pay date, within `maxDays`. */
export function matchExDate(payDate: string, exDates: string[], maxDays = 45): string | null {
  let best: string | null = null;
  for (const ex of exDates) {
    const d = daysBetween(ex, payDate);
    if (d >= 0 && d <= maxDays && (!best || ex > best)) best = ex;
  }
  return best;
}

/**
 * Whether two per-share series (already in one currency) describe the same
 * payout: medians within a third of each other. Used to decide if another
 * source's dates can be trusted for a holding.
 */
export function amountsConsistent(a: number[], b: number[]): boolean {
  if (!a.length || !b.length) return false;
  const r = median(a) / median(b);
  return r > 0.75 && r < 1.33;
}

/** Drop projected dates that fall within `window` days of an already declared one. */
export function dropNearDeclared(projected: string[], declared: string[], window: number): string[] {
  return projected.filter((p) => !declared.some((d) => Math.abs(daysBetween(d, p)) <= window));
}
