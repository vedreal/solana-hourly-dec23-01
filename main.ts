// Hourly Solana momentum bot (bars-replay/v1).
//
// Strategy (chosen for robustness across rolling 72h windows of the dev data,
// not for the best in-sample number; see NOTES.md):
//   - Every 4 bars, starting 3 bars into the scored window, score each symbol by
//     volatility-adjusted log momentum averaged over 3h and 9h lookbacks
//     (return / (hourly stdev * sqrt(lookback))).
//   - Hold the top 2 symbols whose score clears +0.10; when nothing clears the
//     gate the bot sits in cash, which is how it can beat buy-and-hold in a
//     falling tape instead of riding the whole universe down.
//   - Hysteresis: a held symbol ranked 3rd with score above -0.30 is kept
//     (at most 3 held), cutting churn and fees on borderline rotations.
//   - Each position targets 25% of equity (the per-symbol weight cap), so at
//     most ~75% is invested; kept positions are topped up only when they have
//     drifted more than 5 points below target and no sells are pending.
//   - Sells are sent first and buys on the next batch, because sell proceeds
//     land at the next open and cannot fund buys in the same reply.
//   - Late min-trades insurance: if almost nothing has traded by bar 60, take
//     two small 6% positions in the best-scoring symbols so the >=8-trade
//     guardrail is reachable; normal rebalances then manage them.
// Fully deterministic: no randomness, no clock, no network, no floats in order
// sizing (bigint quote units throughout).

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACKS = [3, 9];
const TOP_N = 2;
const REBALANCE_EVERY = 4;
const FIRST_DECISION = 3;
const GATE = 0.1; // entry gate; neighbours 0 and +0.2 backtested similarly (plateau, not argmax)
const KEEP_SCORE = -0.3; // hysteresis exit gate = GATE - 0.4
const TARGET_BPS = 2500n; // 25% of equity per position
const TOPUP_BELOW_BPS = 2000n; // top up only below 20%
const MAX_SLIPPAGE_BPS = 500;
const INSURANCE_BAR = 60;
const INSURANCE_BPS = 600n; // 6% each

/** Latest close (as float log-price) per symbol for every batch, null before its first bar. */
const logHistory = new Map<string, (number | null)[]>();
/** Symbols to buy on this batch, chosen on the previous batch whose sells have now filled. */
let entering: string[] | null = null;
let ordersSent = 0;
let insuranceDone = false;

function score(symbol: string): number | null {
  const h = logHistory.get(symbol);
  if (!h || h.length === 0) return null;
  const i = h.length - 1;
  const now = h[i];
  if (now === null || now === undefined) return null;
  const parts: number[] = [];
  for (const look of LOOKBACKS) {
    if (i < look) continue;
    const then = h[i - look];
    if (then === null || then === undefined) continue;
    const rets: number[] = [];
    let ok = true;
    for (let j = i - look + 1; j <= i; j++) {
      const a = h[j];
      const b = h[j - 1];
      if (a === null || a === undefined || b === null || b === undefined) { ok = false; break; }
      rets.push(a - b);
    }
    if (!ok || rets.length === 0) continue;
    const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
    const sd = Math.sqrt(rets.reduce((s, r) => s + (r - mean) * (r - mean), 0) / rets.length);
    parts.push((now - then) / (sd * Math.sqrt(look) + 1e-9));
  }
  if (parts.length === 0) return null;
  return parts.reduce((s, p) => s + p, 0) / parts.length;
}

function buys(state: BarsState, want: readonly string[], targetBps: bigint): BuyInput[] {
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  const out: BuyInput[] = [];
  let cashLeft = state.cash;
  for (const symbol of want) {
    if (state.close(symbol) === null) continue;
    const held = state.positions.get(symbol);
    const heldValue = held ? state.value(symbol, held.qty) : 0n;
    const target = (targetBps * state.equity) / BPS;
    if (held && heldValue >= (TOPUP_BELOW_BPS * state.equity) / BPS) continue;
    let spend = target - heldValue;
    const room = state.weightRoom(symbol);
    if (spend > room) spend = room;
    if (spend > cashLeft) spend = cashLeft;
    if (spend < minNotional) continue;
    cashLeft -= spend;
    out.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
  }
  return out;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const h = logHistory.get(symbol) ?? [];
      const c = state.close(symbol);
      h.push(c === null ? null : Math.log(Number(c)));
      logHistory.set(symbol, h);
    }
    if (state.warmingUp) return [];
    const rel = batch.seq - state.warmupBars;

    if (entering !== null) {
      const orders = buys(state, entering, TARGET_BPS);
      entering = null;
      ordersSent += orders.length;
      return orders;
    }

    const isDecision = rel >= FIRST_DECISION && (rel - FIRST_DECISION) % REBALANCE_EVERY === 0;
    const insurance = !insuranceDone && rel >= INSURANCE_BAR && ordersSent < 6;
    if (!isDecision && !insurance) return [];

    const scored = state.hello.symbols
      .map((s) => ({ symbol: s.symbol, score: score(s.symbol) }))
      .filter((x): x is { symbol: string; score: number } => x.score !== null)
      .sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
    if (scored.length === 0) return [];

    if (insurance && !isDecision) {
      insuranceDone = true;
      const want = scored.slice(0, TOP_N).map((x) => x.symbol);
      const orders = buys(state, want, INSURANCE_BPS);
      ordersSent += orders.length;
      return orders;
    }
    if (insurance) insuranceDone = true;

    const want = scored.slice(0, TOP_N).filter((x) => x.score > GATE).map((x) => x.symbol);
    // Hysteresis: keep a held symbol that is still ranked just below the cut.
    for (const symbol of state.positions.keys()) {
      if (want.includes(symbol) || want.length >= TOP_N + 1) continue;
      const rank = scored.findIndex((x) => x.symbol === symbol);
      if (rank >= 0 && rank < TOP_N + 1 && scored[rank]!.score > KEEP_SCORE) want.push(symbol);
    }

    const sells: OrderInput[] = [...state.positions]
      .filter(([symbol]) => !want.includes(symbol))
      .map(([symbol, p]) => ({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }));
    if (sells.length > 0) {
      entering = want;
      ordersSent += sells.length;
      return sells;
    }
    const orders = buys(state, want, TARGET_BPS);
    ordersSent += orders.length;
    return orders;
  },
});
