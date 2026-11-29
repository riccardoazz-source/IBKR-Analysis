// The FX rate a position's cost was actually paid at.
//
// IBKR reports a position's cost basis in the security's own currency. Turning
// it into the base currency at today's rate — as a naive cost × fxRate does —
// hides the currency effect: a USD fund bought when the dollar was weaker shows
// the same EUR cost as if bought today, and its EUR P&L is wrong by the move in
// EUR/USD since. Each trade, though, carries the rate of its own day. Rebuilding
// the lots still held (FIFO, as IBKR does) and weighting their rates by their
// local cost gives the rate the remaining position was really bought at.

export interface LotTrade {
  /** ms since epoch; only the order matters */
  t: number;
  /** signed: positive buys, negative sells */
  quantity: number;
  tradePrice: number;
  /** to the base currency, on the trade's day */
  fxRate: number;
}

export interface AcquisitionFx {
  fx: number;
  /**
   * trades: every share still held is covered by a trade in the period ·
   * partial: some came from before the period or a transfer and use today's rate ·
   * current: no usable trades (or a short), today's rate throughout
   */
  source: "trades" | "partial" | "current";
}

export function acquisitionFx(trades: LotTrade[], positionQty: number, currentFx: number): AcquisitionFx {
  if (!(positionQty > 0) || !trades.length) return { fx: currentFx, source: "current" };

  const lots: { q: number; price: number; fx: number }[] = [];
  for (const tr of [...trades].sort((a, b) => a.t - b.t)) {
    if (tr.quantity > 0) {
      lots.push({ q: tr.quantity, price: tr.tradePrice, fx: tr.fxRate > 0 ? tr.fxRate : currentFx });
    } else if (tr.quantity < 0) {
      let left = -tr.quantity;
      while (left > 1e-9 && lots.length) {
        const take = Math.min(left, lots[0].q);
        lots[0].q -= take;
        left -= take;
        if (lots[0].q <= 1e-9) lots.shift();
      }
    }
  }

  let held = lots.reduce((s, l) => s + l.q, 0);
  // More shares in the lots than held: a sale the period doesn't show — the
  // oldest lots are the ones gone (FIFO).
  while (held - positionQty > 1e-9 && lots.length) {
    const drop = Math.min(held - positionQty, lots[0].q);
    lots[0].q -= drop;
    held -= drop;
    if (lots[0].q <= 1e-9) lots.shift();
  }
  if (held <= 1e-9) return { fx: currentFx, source: "current" };

  let num = 0, den = 0;
  for (const l of lots) { num += l.q * l.price * l.fx; den += l.q * l.price; }
  // Fewer shares in the lots than held: the rest came in by transfer or before
  // the period, at a rate we don't know — today's stands in for it.
  const uncovered = positionQty - held;
  if (uncovered > 1e-9) {
    const avgPrice = den / held;
    num += uncovered * avgPrice * currentFx;
    den += uncovered * avgPrice;
  }
  if (!(den > 0)) return { fx: currentFx, source: "current" };
  return { fx: num / den, source: uncovered > 1e-9 ? "partial" : "trades" };
}
