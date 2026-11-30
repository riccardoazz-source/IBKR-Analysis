// Margin maths for the simulator: how far the portfolio can fall before a
// margin call, how much more can be borrowed, and what a crash, a new position
// or a deposit would do. Everything in the base currency.
//
// IBKR's rule: Excess liquidity = NLV − maintenance margin; below zero it
// liquidates. A new position needs its initial margin out of NLV − initial
// margin. A fall of d (as a fraction, on every position alike) takes d × market
// value off the NLV and d × maintenance off the requirement.

export interface MarginRate { init: number; maint: number } // fractions, e.g. 0.25

/** The rates IBKR showed for these holdings (per cent), and fallbacks by kind. */
const KNOWN: Record<string, [number, number]> = {
  CEGI: [28.75, 25], MIGA: [49.83, 43.33], YSLV: [49.83, 43.33], SLVY: [49.83, 43.33],
  JEQP: [25, 22], JEPQ: [25, 22], "1EL": [25, 22], "4OQ1": [25, 22], "7MAG": [25, 22], MAGY: [25, 22],
  AAYA: [25, 22], GLDY: [25, 22], IGLT: [20, 15], MSTI: [25, 22],
};

export function defaultRate(symbol: string, kind = ""): MarginRate {
  const k = KNOWN[symbol.toUpperCase()];
  if (k) return { init: k[0] / 100, maint: k[1] / 100 };
  if (/BOND/i.test(kind)) return { init: 0.2, maint: 0.15 };
  return { init: 0.25, maint: 0.22 };
}

export interface MarginState {
  nlv: number;
  /** market value of the positions (long) */
  mkt: number;
  /** maintenance and initial margin requirements */
  maint: number;
  init: number;
}

export const excess = (s: MarginState) => s.nlv - s.maint;

/** The fall (0–1) at which excess liquidity reaches zero. */
export function maxDrop(s: MarginState): number {
  const den = s.mkt - s.maint;
  if (den <= 0) return excess(s) > 0 ? 1 : 0;
  return Math.max(0, Math.min(1, excess(s) / den));
}

export function crash(s: MarginState, d: number): MarginState {
  return { nlv: s.nlv - d * s.mkt, mkt: s.mkt * (1 - d), maint: s.maint * (1 - d), init: s.init * (1 - d) };
}

/** Buy `v` more with borrowed money: NLV unchanged, requirements grow. */
export function borrowToBuy(s: MarginState, v: number, r: MarginRate): MarginState {
  return { nlv: s.nlv, mkt: s.mkt + v, maint: s.maint + v * r.maint, init: s.init + v * r.init };
}

export function deposit(s: MarginState, amount: number): MarginState {
  return { ...s, nlv: s.nlv + amount };
}

/** The most IBKR lets you open now: initial margin must fit in NLV − initial. */
export function maxOpen(s: MarginState, r: MarginRate): number {
  return r.init > 0 ? Math.max(0, (s.nlv - s.init) / r.init) : 0;
}

/** The most you can borrow and still survive a fall of `x` without a margin call. */
export function maxBorrowForDrop(s: MarginState, x: number, r: MarginRate): number {
  const a = s.mkt - s.maint;
  const den = r.maint + x * (1 - r.maint);
  return den > 0 ? Math.max(0, (excess(s) - x * a) / den) : 0;
}

/** Deposit needed so that excess liquidity is `ratio` × maintenance margin. */
export function depositForRatio(s: MarginState, ratio: number): number {
  return Math.max(0, s.maint * (1 + ratio) - s.nlv);
}

export type MarginStatus = "call" | "critical" | "warning" | "safe";
export function marginStatus(s: MarginState): MarginStatus {
  const e = excess(s);
  if (e <= 0) return "call";
  const r = e / (s.maint || 1);
  return r < 0.3 ? "critical" : r < 0.7 ? "warning" : "safe";
}
