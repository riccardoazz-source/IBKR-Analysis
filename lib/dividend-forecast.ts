// The holdings' upcoming dividends, as the Dividends forecast tab shows them.
// Shared by the tab (components/tabs/ForecastTab) and the iPhone widget
// (/api/widget), so both always tell the same story. Pure: the Yahoo histories
// are fetched by the caller and passed in.
//
// The projection follows each holding's own IBKR payments when it has them
// (that is what the account receives); Yahoo leads only for holdings too new to
// have paid. Ex-dates come from IBKR's dividend accruals when the query
// includes them, else from Yahoo when its amounts agree with IBKR's.

import {
  projectDividends, addDays, daysBetween, periodDays, chooseSource, medianLag, matchExDate,
  amountsConsistent, dropNearDeclared, type DivEvent, type Projection,
} from "@/lib/forecast";
import type { ParsedData } from "@/lib/types";

export type YahooHistory = { ticker: string; currency: string; events: DivEvent[] };

export interface Holding {
  symbol: string;
  isin: string;
  description: string;
  currency: string;
  shares: number;
  valueBase: number;
  costBase: number;
}

export interface Payment {
  symbol: string;
  pay: string;
  ex: string | null;
  /** ex-date is an estimate (derived from the usual lag), not a known date */
  exEstimated: boolean;
  perShare: number;
  ccy: string;
  gross: number;
  net: number;
  declared: boolean;
  /** owed by its usual rhythm but not received yet: the date it was expected */
  dueSince: string | null;
}

export interface PastPayment {
  pay: string;
  ex: string | null;
  perShare: number | null;
  ccy: string;
  gross: number;
}

export interface HoldingForecast extends Holding {
  source: "yahoo" | "ibkr" | null;
  ticker: string | null;
  ccy: string;
  projection: Projection;
  whtRate: number;
  lag: number | null;
  payments: Payment[];
  past: PastPayment[];
}

export const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : "");
export const ibkrYmd = (s: string) => (s && s.length >= 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : "");
const RECENT = 400;

/**
 * The forecast's clock. `today` is the statement's last day when it is behind
 * the calendar: a payment between the two isn't in the statement yet, so
 * starting estimates from the calendar date dropped it from both "received"
 * and "expected".
 */
export function forecastClock(data: ParsedData, now = new Date()) {
  const realToday = ymd(now);
  const reportDay = ibkrYmd(data.account.toDate) || realToday;
  return { realToday, reportDay, today: reportDay < realToday ? reportDay : realToday, thisYear: +realToday.slice(0, 4) };
}

export function holdingsOf(data: ParsedData): Holding[] {
  const m = new Map<string, Holding>();
  data.positions.forEach((p) => {
    const h = m.get(p.symbol) ?? { symbol: p.symbol, isin: p.isin, description: p.description, currency: p.currency, shares: 0, valueBase: 0, costBase: 0 };
    h.shares += p.position;
    h.valueBase += p.positionValue * p.fxRate;
    h.costBase += p.costBasisBase;
    m.set(p.symbol, h);
  });
  return [...m.values()].filter((h) => h.shares !== 0);
}

/** Currency → base-currency rate, from everything the statement knows. */
export function fxRates(data: ParsedData): Record<string, number> {
  const r: Record<string, number> = { [data.account.currency]: 1 };
  [...data.dividends].sort((a, b) => +(a.date || 0) - +(b.date || 0)).forEach((d) => { if (d.fxRate) r[d.currency] = d.fxRate; });
  Object.values(data.cashByCcy || {}).forEach((b) => { if (b.fxRate && b.fxSource !== "unknown") r[b.currency] = b.fxRate; });
  data.positions.forEach((p) => { if (p.fxRate) r[p.currency] = p.fxRate; });
  return r;
}

/** `yahoo[symbol]` is the holding's Yahoo history, or null/undefined when there is none (yet). */
export function forecastHoldings(
  data: ParsedData,
  holdings: Holding[],
  yahoo: Record<string, YahooHistory | null | undefined>,
  fx: Record<string, number>,
  clock: ReturnType<typeof forecastClock>,
): HoldingForecast[] {
  const { dividends, withholding, dividendAccruals } = data;
  const { today, realToday, reportDay, thisYear } = clock;
  const horizon = `${thisYear + 1}-12-31`;
  const recentCut = addDays(today, -RECENT);
  return holdings.map((h) => {
    const own = dividends.filter((d) => d.symbol === h.symbol && d.date);
    const grossBase = own.reduce((s, d) => s + d.amount * d.fxRate, 0);
    const whtBase = withholding.filter((w) => w.symbol === h.symbol).reduce((s, w) => s + w.amount * w.fxRate, 0);
    const whtRate = grossBase > 0 ? Math.min(0.6, Math.max(0, -whtBase / grossBase)) : 0;

    // IBKR's payments, one per pay date (two accounts paying the same day merge).
    const byPay = new Map<string, PastPayment>();
    own.forEach((d) => {
      const pay = ymd(d.date);
      const m = (d.description || "").match(/([\d.]+)\s+PER\s+SHARE/i);
      const prev = byPay.get(pay) ?? { pay, ex: null, perShare: m ? parseFloat(m[1]) : null, ccy: d.currency, gross: 0 };
      prev.gross += d.amount * d.fxRate;
      byPay.set(pay, prev);
    });
    const pastAll = [...byPay.values()].filter((p) => p.gross !== 0).sort((a, b) => a.pay.localeCompare(b.pay));
    const ibkrEvents: DivEvent[] = pastAll.filter((p) => p.perShare && p.gross > 0).map((p) => ({ date: p.pay, amount: p.perShare! }));
    const ibkrCcy = pastAll.find((p) => p.perShare)?.ccy ?? h.currency;
    const ibkrRecent = ibkrEvents.filter((e) => e.date > recentCut);

    // Accruals: one per ex-date (two accounts accrue the same dividend twice).
    const accr = new Map<string, { ex: string; pay: string | null; rate: number; ccy: string; fx: number; amount: number; open: boolean }>();
    dividendAccruals.filter((a) => a.symbol === h.symbol && a.exDate).forEach((a) => {
      const ex = ymd(a.exDate);
      const prev = accr.get(ex);
      if (prev) { prev.amount += a.grossAmount; prev.open ||= a.open; return; }
      accr.set(ex, { ex, pay: a.payDate ? ymd(a.payDate) : null, rate: a.grossRate, ccy: a.currency, fx: a.fxRate || fx[a.currency] || 0, amount: a.grossAmount, open: a.open });
    });
    const accruals = [...accr.values()];

    const yh = yahoo[h.symbol] ?? null;
    const yRecent = yh ? yh.events.filter((e) => e.date > recentCut && e.date <= today) : [];
    // Yahoo's dates are only usable when its amounts describe the same payout.
    const yahooAgrees = !!yh && fx[yh.currency] != null && (ibkrRecent.length === 0 ||
      amountsConsistent(yRecent.map((e) => e.amount * fx[yh.currency]), ibkrRecent.map((e) => e.amount * (fx[ibkrCcy] ?? 0))));

    const source = chooseSource(ibkrRecent.length, yahooAgrees || ibkrRecent.length === 0 ? yRecent.length : 0);
    const exList = accruals.length ? accruals.map((a) => a.ex) : yahooAgrees && yh ? yh.events.map((e) => e.date) : [];

    // Ex-date for each past payment, and the usual ex→pay lag.
    pastAll.forEach((p) => {
      const a = accruals.find((x) => x.pay && Math.abs(daysBetween(x.pay, p.pay)) <= 3);
      p.ex = a?.ex ?? matchExDate(p.pay, exList);
    });
    const lag = medianLag([
      ...accruals.filter((a) => a.pay).map((a) => ({ ex: a.ex, pay: a.pay! })),
      ...pastAll.filter((p) => p.ex).map((p) => ({ ex: p.ex!, pay: p.pay })),
    ]) ?? (source === "yahoo" ? 7 : null);

    const events = source === "ibkr" ? ibkrEvents : source === "yahoo" && yh ? yh.events : [];
    const ccy = source === "yahoo" && yh ? yh.currency : ibkrCcy;
    const projection = projectDividends(events, today, horizon);
    const rate = fx[ccy] ?? 0;

    const make = (pay: string, ex: string | null, exEstimated: boolean, perShare: number, gross: number, declared: boolean, pccy = ccy): Payment =>
      ({ symbol: h.symbol, pay, ex, exEstimated, perShare, ccy: pccy, gross, net: gross * (1 - whtRate), declared, dueSince: null });

    // Declared: IBKR accruals still unpaid, then (Yahoo-led holdings only) a
    // recent ex-date with no payment yet. Both outrank the projection nearby.
    // An accrual whose pay date has passed without the cash arriving yet (IBKR
    // credits a day or two late, or the statement stops on the pay date) is
    // still declared and still owed: dated tomorrow, with its pay date kept as
    // dueSince. Leaving it out let the projection count the same dividend a
    // second time, as an estimate "due".
    const declaredAt: string[] = [];
    const declared: Payment[] = accruals
      .filter((a) => a.open && a.pay)
      .map((a) => {
        const late = a.pay! <= reportDay;
        const p = make(late ? addDays(realToday, 1) : a.pay!, a.ex, false, a.rate, (a.amount > 0 ? a.amount : h.shares * a.rate) * a.fx, true, a.ccy);
        if (late) p.dueSince = a.pay!;
        declaredAt.push(a.pay!);
        return p;
      });
    if (source === "yahoo" && yh && !accruals.length) {
      const lastPaid = pastAll.at(-1)?.pay ?? "";
      yh.events
        .filter((e) => e.date <= today && e.date > addDays(today, -35) && e.date > lastPaid)
        .forEach((e) => {
          const pay = addDays(e.date, lag ?? 7);
          const p = make(pay > today ? pay : addDays(today, 1), e.date, false, e.amount, h.shares * e.amount * rate, true);
          declared.push(p);
          declaredAt.push(p.pay);
        });
    }

    // Projection dates are pay dates when IBKR leads, ex-dates when Yahoo does.
    const projected = projection.dates.map((d) => {
      const pay = source === "yahoo" ? addDays(d, lag ?? 7) : d;
      const ex = source === "yahoo" ? d : lag != null ? addDays(d, -lag) : null;
      return make(pay, ex, source !== "yahoo", projection.perShare, h.shares * projection.perShare * rate, false);
    });
    // Late by its own rhythm and not in the statement: still owed, so it stays,
    // dated tomorrow, unless a declared payment nearby already accounts for it.
    if (source === "ibkr") {
      projection.overdue.forEach((d) => {
        const p = make(addDays(realToday, 1), lag != null ? addDays(d, -lag) : null, true, projection.perShare, h.shares * projection.perShare * rate, false);
        p.dueSince = d;
        projected.unshift(p);
      });
    }
    const window = projection.frequency ? periodDays(projection.frequency) / 2 : 15;
    const keepPays = new Set(dropNearDeclared(projected.map((p) => p.dueSince ?? p.pay), declaredAt, window));
    const payments = [...declared, ...projected.filter((p) => keepPays.has(p.dueSince ?? p.pay))]
      .filter((p) => p.pay > today || p.declared)
      .sort((a, b) => a.pay.localeCompare(b.pay));

    return { ...h, source, ticker: yh?.ticker ?? null, ccy, projection, whtRate, lag, payments, past: pastAll };
  });
}
