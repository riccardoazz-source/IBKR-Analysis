// What a position cost in the base currency, lot by lot.
//
// IBKR reports a position's cost basis in the security's own currency. Turning
// it into the base currency at today's rate hides the currency effect: a USD
// fund bought when the dollar stood elsewhere shows a EUR cost as if bought
// today. Each trade, though, carries the rate of its own day. Rebuilding the
// lots still held (FIFO, as IBKR does) — each with its share of the purchase
// commission and its own rate — gives the real base-currency cost, and the same
// lots give every open trade its own unrealized P&L, so the trades add up to the
// position exactly.

export interface LotTrade<T = unknown> {
  /** ms since epoch; only the order matters */
  t: number;
  /** signed: positive buys, negative sells */
  quantity: number;
  tradePrice: number;
  /** signed as IBKR reports it: negative is a cost */
  commission: number;
  /** to the base currency, on the trade's day */
  fxRate: number;
  /** the caller's own trade object, handed back on each lot */
  ref?: T;
}

export interface OpenLot<T = unknown> {
  ref?: T;
  /** shares of this purchase still held */
  qty: number;
  /** local cost of those shares: price × qty plus their share of the commission */
  localCost: number;
  fx: number;
}

export interface PositionCost<T = unknown> {
  lots: OpenLot<T>[];
  /** the position's cost in the base currency */
  costBase: number;
  /**
   * trades: every share held is a lot from a trade in the period ·
   * partial: some shares (transfers in, or bought before the period) have no
   * trade and are costed at today's rate · current: no usable trades at all
   */
  source: "trades" | "partial" | "current";
  /** local cost not covered by any lot, costed at today's rate */
  uncoveredLocal: number;
  uncoveredQty: number;
}

export function positionCost<T>(trades: LotTrade<T>[], positionQty: number, costBasisLocal: number, currentFx: number): PositionCost<T> {
  const none = (): PositionCost<T> => ({ lots: [], costBase: costBasisLocal * currentFx, source: "current", uncoveredLocal: costBasisLocal, uncoveredQty: positionQty });
  if (!(positionQty > 0) || !trades.length) return none();

  const lots: OpenLot<T>[] = [];
  for (const tr of [...trades].sort((a, b) => a.t - b.t)) {
    if (tr.quantity > 0) {
      lots.push({ ref: tr.ref, qty: tr.quantity, localCost: tr.quantity * tr.tradePrice + Math.abs(tr.commission || 0), fx: tr.fxRate > 0 ? tr.fxRate : currentFx });
    } else if (tr.quantity < 0) {
      consume(lots, -tr.quantity);
    }
  }
  // More shares in the lots than held: a sale the period doesn't show — the
  // oldest are the ones gone (FIFO).
  const held = lots.reduce((s, l) => s + l.qty, 0);
  if (held - positionQty > 1e-9) consume(lots, held - positionQty);
  if (!lots.length) return none();

  const lotQty = lots.reduce((s, l) => s + l.qty, 0);
  const uncoveredQty = Math.max(0, positionQty - lotQty);
  let lotLocal = lots.reduce((s, l) => s + l.localCost, 0);
  // When the lots are the whole position, IBKR's own cost basis is the truth for
  // the local amount (it includes commissions even when the query's trade rows
  // don't): spread it over the lots in proportion, keeping each lot's rate.
  if (uncoveredQty <= 1e-9 && lotLocal > 0 && costBasisLocal > 0) {
    const k = costBasisLocal / lotLocal;
    lots.forEach((l) => { l.localCost *= k; });
    lotLocal = costBasisLocal;
  }
  const lotBase = lots.reduce((s, l) => s + l.localCost * l.fx, 0);
  // Whatever of IBKR's cost basis the lots don't account for (shares transferred
  // in, or bought before the period) is costed at today's rate.
  const uncoveredLocal = uncoveredQty > 1e-9 ? Math.max(0, costBasisLocal - lotLocal) : 0;
  return {
    lots,
    costBase: lotBase + uncoveredLocal * currentFx,
    source: uncoveredQty > 1e-9 ? "partial" : "trades",
    uncoveredLocal,
    uncoveredQty,
  };
}

function consume(lots: OpenLot<unknown>[], qty: number) {
  let left = qty;
  while (left > 1e-9 && lots.length) {
    const lot = lots[0];
    const take = Math.min(left, lot.qty);
    lot.localCost -= lot.localCost * (take / lot.qty);
    lot.qty -= take;
    left -= take;
    if (lot.qty <= 1e-9) lots.shift();
  }
}
