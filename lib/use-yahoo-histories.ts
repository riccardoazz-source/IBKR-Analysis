"use client";
import { useEffect, useState } from "react";
import type { Holding, YahooHistory } from "@/lib/dividend-forecast";

// The holdings' Yahoo dividend histories (/api/dividend-history), for the
// forecast. Shared by the Dividends and Forecast tabs; a module-level cache
// means switching between them doesn't fetch everything again.

export type Fetch<T> = { state: "loading" } | { state: "ok"; data: T } | { state: "fail" };

const cache = new Map<string, Promise<YahooHistory | null>>();

function load(h: Holding): Promise<YahooHistory | null> {
  const key = `${h.symbol}|${h.isin}|${h.currency}`;
  let p = cache.get(key);
  if (!p) {
    const q = new URLSearchParams({ symbol: h.symbol, isin: h.isin, currency: h.currency });
    p = fetch(`/api/dividend-history?${q}`)
      .then((r) => (r.ok ? (r.json() as Promise<YahooHistory>) : null))
      .catch(() => { cache.delete(key); return null; }); // network error: retry next time
    cache.set(key, p);
  }
  return p;
}

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift()!);
  }));
}

export function useYahooHistories(holdings: Holding[]): Record<string, Fetch<YahooHistory>> {
  const [yahoo, setYahoo] = useState<Record<string, Fetch<YahooHistory>>>({});
  useEffect(() => {
    let cancelled = false;
    setYahoo(Object.fromEntries(holdings.map((h) => [h.symbol, { state: "loading" }])));
    pool(holdings, 4, async (h) => {
      const data = await load(h);
      const f: Fetch<YahooHistory> = data ? { state: "ok", data } : { state: "fail" };
      if (!cancelled) setYahoo((prev) => ({ ...prev, [h.symbol]: f }));
    });
    return () => { cancelled = true; };
  }, [holdings]);
  return yahoo;
}

/** The histories that loaded, as forecastHoldings takes them. */
export const loadedHistories = (y: Record<string, Fetch<YahooHistory>>) =>
  Object.fromEntries(Object.entries(y).map(([k, f]) => [k, f.state === "ok" ? f.data : null]));
