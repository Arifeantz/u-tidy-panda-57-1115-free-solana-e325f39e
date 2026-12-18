// Calm Strength, Cash Brake — hourly Solana rotation for the 72h net-PnL sprint.
//
// Idea: the house buy-and-hold holds all seven symbols equally, all the time. To finish
// above it we need two things buy-and-hold cannot do: concentrate in the strongest names
// when the tape is rising, and step aside into cash when it is falling. Everything else
// is kept deliberately slow, because every round trip pays fee + slippage and hourly
// crypto momentum whipsaws badly at short review intervals.
//
//   - Reviews every 12 bars (not every bar): score each symbol by a weighted blend of
//     trailing 6h/12h/24h log returns, lightly penalised for realised volatility, and
//     rank cross-sectionally. A held symbol within a small hysteresis band of the
//     cutoff is kept, so near-ties do not churn the book.
//   - Deployment follows the market, not the picks: median 12h return and breadth
//     (how many symbols are up over 12h) set the regime. Rising tape: top 4 at the
//     weight cap, near fully invested. Flat tape: top 3 at 60%. Falling tape or
//     breadth of two or fewer: sell everything and hold cash until the next review.
//   - The first review has no history, so it probes at half deployment into the
//     higher-beta names (memecoins move first when Solana risk turns on), tilted by
//     the first bar's own return. That also banks the first trades toward the
//     minimum-trades guardrail whatever the regime does next.
//   - Between reviews, one emergency brake: if the median symbol is down more than
//     4% over 6h, exit to cash immediately rather than waiting for the review.
//   - Sells never fund buys in the same reply (the harness fills both at the next
//     open), so a rotation sells on the review bar and buys on the bar after, once
//     the proceeds are actually in cash. Rebalance band: ignore drifts under 3.5% of
//     equity, trim only above 1.6x target weight — fees punish fiddling.
//   - Fully deterministic: no clock, no randomness, no network, no environment.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const REVIEW_BARS = 12;
const MAX_WEIGHT = 0.24; // a shade under the 25% cap, so a gap-up fill cannot breach it
const REBALANCE_BAND = 0.035; // fraction of equity; smaller drifts are left alone
const HYSTERESIS = 0.015; // score band in which a held symbol survives the cutoff
const MAX_SLIPPAGE_BPS = 2000;
const CRASH_BRAKE_6H = -0.04;

// Rough beta ordering of the universe, used only for the no-history probe.
const BETA_PRIOR: Record<string, number> = {
  FARTCOIN: 1.1, POPCAT: 1.0, WIF: 0.95, RAY: 0.95, SOL: 0.65, JITOSOL: 0.65, WETH: 0.55,
};

/** Close history per symbol, oldest first, as plain prices. */
const closes = new Map<string, number[]>();
/** First bar's open->close return per symbol, for the probe tilt. */
const firstBarReturn = new Map<string, number>();
let firstTradable = 0;
let nextReview = 0;
let ordersSent = 0;
let brakedUntilReview = false;
/** Target weights chosen on a review bar whose sells must fill before buys can be sized. */
let pendingTarget: Map<string, number> | null = null;

function price(state: BarsState, symbol: string): number | null {
  const bar = state.latest.get(symbol);
  const meta = state.symbols.get(symbol);
  if (!bar || !meta) return null;
  return Number(BigInt(bar.c)) / 10 ** meta.price_scale;
}

function logReturn(symbol: string, bars: number): number | null {
  const h = closes.get(symbol);
  if (!h || h.length <= bars) return null;
  const then = h[h.length - 1 - bars]!;
  const now = h[h.length - 1]!;
  if (then <= 0 || now <= 0) return null;
  return Math.log(now / then);
}

function realisedVol(symbol: string): number {
  const h = closes.get(symbol) ?? [];
  const rets: number[] = [];
  for (let i = Math.max(1, h.length - 24); i < h.length; i++) {
    if (h[i - 1]! > 0 && h[i]! > 0) rets.push(Math.log(h[i]! / h[i - 1]!));
  }
  if (rets.length < 4) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  return Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length);
}

/** Momentum score: 6h/12h/24h log returns weighted 0.5/0.3/0.2, minus a vol penalty. */
function score(symbol: string): number {
  const legs: [number, number][] = [[6, 0.5], [12, 0.3], [24, 0.2]];
  let sum = 0;
  let weight = 0;
  for (const [bars, w] of legs) {
    const r = logReturn(symbol, bars);
    if (r !== null) {
      sum += w * r;
      weight += w;
    }
  }
  if (weight === 0) {
    // No history yet (the probe): beta prior plus half the first bar's own move.
    return 0.01 * (BETA_PRIOR[symbol] ?? 0.7) + 0.5 * (firstBarReturn.get(symbol) ?? 0);
  }
  return sum / weight - 0.17 * realisedVol(symbol);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Median trailing return across the universe, and how many symbols are up. */
function marketTrend(state: BarsState, bars: number): { trend: number | null; breadth: number } {
  const rets: number[] = [];
  let breadth = 0;
  for (const { symbol } of state.hello.symbols) {
    const r = logReturn(symbol, bars);
    if (r !== null) {
      rets.push(r);
      if (r > 0) breadth++;
    }
  }
  return { trend: median(rets), breadth };
}

/** Choose target weights (fraction of equity per symbol) for this review. */
function chooseTarget(state: BarsState): Map<string, number> {
  const symbols = state.hello.symbols.map((s) => s.symbol).filter((s) => price(state, s) !== null);
  const scores = new Map(symbols.map((s) => [s, score(s)]));
  const ranked = [...symbols].sort((a, b) => scores.get(b)! - scores.get(a)! || (a < b ? -1 : 1));

  const { trend, breadth } = marketTrend(state, 12);
  let deploy: number;
  let topN: number;
  if (trend === null) {
    deploy = 0.5; // probe: half in, half cash, until there is a tape to read
    topN = 4;
  } else if (trend > 0.005 || (trend > 0 && breadth >= 5)) {
    deploy = 1.0;
    topN = 4;
  } else if (trend > -0.01 && breadth >= 3) {
    deploy = 0.6;
    topN = 3;
  } else {
    deploy = 0; // falling tape: cash is the position
    topN = 0;
  }

  // Guardrail insurance: never drift deep into the window with too few trades.
  if (ordersSent < 8 && state.seq - firstTradable >= 36 && deploy < 0.36) {
    deploy = 0.36;
    topN = 3;
  }

  const target = ranked.slice(0, topN);
  // Hysteresis: a held name near the cutoff keeps its seat over a non-held name.
  if (target.length > 0) {
    const cutoff = scores.get(target[target.length - 1]!)!;
    for (const symbol of symbols) {
      if (state.positions.has(symbol) && !target.includes(symbol) && scores.get(symbol)! >= cutoff - HYSTERESIS) {
        for (let j = target.length - 1; j >= 0; j--) {
          if (!state.positions.has(target[j]!)) {
            target[j] = symbol;
            break;
          }
        }
      }
    }
  }

  const each = target.length > 0 ? Math.min(MAX_WEIGHT, deploy / target.length) : 0;
  return new Map(target.map((s) => [s, each]));
}

/** Sell orders to reach the target's shape: exit non-targets, trim heavy overweights. */
function sellsFor(state: BarsState, target: Map<string, number>): OrderInput[] {
  const equity = Number(state.equity);
  const orders: OrderInput[] = [];
  for (const [symbol, position] of state.positions) {
    const want = target.get(symbol) ?? 0;
    const value = Number(state.value(symbol, position.qty));
    if (want === 0) {
      orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    } else if (value > equity * want * 1.6) {
      const excess = 1 - (equity * want) / value;
      const qty = (position.qty * BigInt(Math.floor(excess * 1_000_000))) / 1_000_000n;
      if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }
  return orders;
}

/** Buy orders topping target symbols up to their weight, sized from cash actually held. */
function buysFor(state: BarsState, target: Map<string, number>): OrderInput[] {
  const equity = Number(state.equity);
  const minNotional = Number(BigInt(state.hello.fees.min_notional_quote_units));
  let cash = Number(state.cash);
  const orders: OrderInput[] = [];
  for (const [symbol, want] of target) {
    const held = state.positions.get(symbol);
    const value = held ? Number(state.value(symbol, held.qty)) : 0;
    const room = Number(state.weightRoom(symbol));
    const need = Math.min(equity * want - value, room, cash);
    if (need > equity * REBALANCE_BAND && need >= minNotional) {
      const notional = BigInt(Math.floor(need));
      orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= need;
    }
  }
  return orders;
}

await runBars({
  onHello(state) {
    firstTradable = state.warmupBars;
    nextReview = firstTradable;
    for (const { symbol } of state.hello.symbols) closes.set(symbol, []);
  },
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const meta = state.symbols.get(bar.symbol);
      if (!meta) continue;
      const scale = 10 ** meta.price_scale;
      const close = Number(BigInt(bar.c)) / scale;
      const history = closes.get(bar.symbol) ?? [];
      if (history.length === 0) {
        const open = Number(BigInt(bar.o)) / scale;
        if (open > 0) firstBarReturn.set(bar.symbol, close / open - 1);
      }
      history.push(close);
      closes.set(bar.symbol, history);
    }
    if (state.warmingUp) return [];

    // Buys deferred from a review whose sells have now filled.
    if (pendingTarget !== null) {
      const target = pendingTarget;
      pendingTarget = null;
      const orders = buysFor(state, target);
      ordersSent += orders.length;
      return orders;
    }

    if (state.seq >= nextReview) {
      nextReview = state.seq + REVIEW_BARS;
      brakedUntilReview = false;
      const target = chooseTarget(state);
      const sells = sellsFor(state, target);
      if (sells.length > 0) {
        pendingTarget = target;
        ordersSent += sells.length;
        return sells;
      }
      const orders = buysFor(state, target);
      ordersSent += orders.length;
      return orders;
    }

    // No fast entry between reviews: replay showed chasing broad 6h relief rallies
    // buys their tops and pushes the exit review back. Entries wait for reviews;
    // only the exit brake below is allowed to act early.
    // Emergency brake between reviews: a fast market-wide drop exits to cash now.
    if (!brakedUntilReview && state.positions.size > 0) {
      const { trend } = marketTrend(state, 6);
      if (trend !== null && trend < CRASH_BRAKE_6H) {
        brakedUntilReview = true;
        const orders: OrderInput[] = [...state.positions].map(([symbol, position]) => ({
          side: 'sell', symbol, qty: position.qty, max_slippage_bps: MAX_SLIPPAGE_BPS,
        }));
        ordersSent += orders.length;
        return orders;
      }
    }
    return [];
  },
});
