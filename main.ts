// solana-1h-paper-dec23 — deterministic trend / breakout momentum-rotation
// bot for make.fun's solana-bars-1h template (agent-fun/bars-replay/v1).
//
// Contest shape: 72 hourly bars, no warm-up, 10,000 USDC paper capital,
// seven Solana symbols (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF),
// orders decided on a bar fill at the next bar's open, 10 bps fee + 5 bps
// slippage + constant-product pool impact per side, at most 25% of equity
// in one name, long only. Guardrails: at least 8 trades, max drawdown at
// most 25%, min distinct symbols 0. A paid place also needs net PnL
// strictly above the house equal-weight buy-and-hold baseline.
//
// Family: concentrated momentum rotation, deliberately unlike a
// risk-parity / exposure-dial book (the Dec 22 sibling) and unlike a
// mean-reversion book. The edge sought is cross-sectional: over a 3-day
// window the seven names disperse a lot, and hourly crypto trends persist
// long enough that names already breaking out tend to keep leading for
// the next several hours, while the laggards the baseline is forced to
// hold keep lagging. So the book concentrates into the top names by a
// multi-lookback momentum + breakout score and rotates on a schedule,
// instead of spreading risk across everything.
//
// This is the second, rewritten version. The first version (rotations
// every 8 bars into an equal-weight top 4, purely volatility-normalised
// momentum score, 4%/3x-vol trailing stop, no redeployment of stop
// proceeds) was stress-tested end-to-end over the wire protocol against
// synthetic multi-regime paths and rewritten from what it showed:
//   * purely vol-normalised momentum kept picking the low-beta names
//     (WETH/JITOSOL/SOL) and starved the high-beta memes that drive the
//     equal-weight baseline in a rally — the score now blends raw
//     momentum (which rewards beta when the tape rises) with the
//     vol-normalised t-statistic shape (which rewards a clean climb);
//   * rotating every 6-8 bars churned ~30-35 trades and sold winners
//     just as their trend paid; every 12 bars beat every 6/8/10 on the
//     same paths, with fewer trades;
//   * a top-5 book with descending rank weights (24/22/20/16/14 = 96%
//     gross) beat both the equal top-4 and a top-3 (which caps gross at
//     72% under the 25% name cap and is taxed by the baseline in every
//     rally) on median margin, while keeping real concentration;
//   * trailing-stop proceeds sitting in cash until the next rotation
//     were a steady drag, so they are now redeployed the next batch
//     into the strongest name that was not just stopped out;
//   * rebalancing healthy incumbents back to exactly their rank weight
//     every rotation paid churn for nothing, so an incumbent inside a
//     band under its rank weight is left where it is.
// Variants that lost on the same paths and were dropped: no gross gate,
// a much wider trailing stop, stronger incumbent hysteresis, raw-only
// and vol-only scores. See NOTES.md for the numbers.
//
//   Seed (first tradable batch): equal weight in every priced symbol at
//   ~96% gross. There is no history on bar 0, so no score exists yet, and
//   the baseline is invested from its first fill — waiting in cash for a
//   signal starts with a hole. The seed also banks 7 trades / 7 distinct
//   symbols before any rotation happens.
//
//   Rotations at bars 6, 18, 30, 42, 54 (every 12 bars; the last still
//   has ~17 bars to pay for its churn — no rotation after bar 54, because
//   one decided at bar 62+ fills at 63+ and has too few bars left to earn
//   back ~30-60 bps of round-trip cost). At each rotation every symbol
//   is scored:
//     * momentum over 3, 6, 12 and 24 bars (as available), blended raw
//       and divided by sqrt(lookback) * hourly volatility;
//     * a breakout term: how close the close is to (or above) the highest
//       close of the prior 12 bars — a name making new highs while its
//       momentum is positive is the classic continuation setup;
//     * an efficiency term: net 12-bar move over the sum of absolute
//       hourly moves, rewarding straight-line trends over chop.
//   The top 5 names are held at 24/22/20/16/14% by rank (96% gross);
//   everything else is sold to zero. Incumbents get a small score bonus
//   (hysteresis) so a challenger must actually be better, not just
//   noise-equal, before the book pays rotation churn.
//
//   Gross gate: concentration is not a suicide pact. If the equal-weight
//   universe index is down hard over 12 bars (below -3%) and breadth
//   (share of names above their 12-bar mean) is poor (below 35%), the
//   rotation holds only the top 2 names at 24% each (48% gross) until a
//   later rotation sees the gate clear. In a merely flat or rising tape
//   gross stays at 96% — under-investment is taxed every bar by the
//   baseline, de-risking only pays in a real fall.
//
//   Between rotations:
//     * Trailing stop: a position closing more than max(5%, 4x its hourly
//       vol, capped at 9%) under its peak close since entry is sold in
//       full. Vol-scaled so a meme is not stopped out by its own normal
//       noise, tight enough to cut a genuine reversal before the next
//       scheduled rotation. Proceeds are redeployed next batch into the
//       strongest non-stopped-out name (unless the gross gate is
//       defensive or the window is nearly over); a stopped-out name
//       itself cannot re-enter until the next rotation re-scores it.
//     * Drawdown guard (staged, each once): equity 12% under its peak
//       sells 55% of every position except WETH; 18% under sells the rest
//       of those. Pure insurance for the 25% guardrail.
//     * Trade floor (bars 24, 42, 58): if fewer than 14 fills have landed,
//       trim the weakest held name by a third and top the strongest toward
//       24% next batch. Seed (7) plus the first rotation already clear
//       the 8-trade guardrail with margin in testing; this covers
//       sparse/dead tapes where fills get rejected or symbols never price.
//
// Execution: target-weight rebalancing with a 2%-of-equity deadband; sells
// in one reply, buys deferred to the next batch (sell proceeds never fund
// same-reply buys); a rejected fill re-runs the standing target on the
// next batch (bounded retries); max_slippage_bps 300. Deterministic: no
// clock, no randomness, no environment reads, fixed symbol order from
// hello, score ties broken by that fixed order.

import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const CFG = {
  seedGross: 0.96,
  maxWeight: 0.24,
  topK: 5,
  winnerWeights: [0.24, 0.22, 0.2, 0.16, 0.14],
  defensiveK: 2,
  rotationBars: [6, 18, 30, 42, 54],
  rawMomWeight: 22,
  keepBandLow: 0.17,
  incumbentBonus: 0.15,
  gateIndexMom: -0.03,
  gateBreadth: 0.35,
  trailMin: 0.05,
  trailVolMult: 4,
  trailMax: 0.09,
  ddStages: [0.12, 0.18],
  deadbandBps: 200n,
  maxSlippageBps: 300,
  maxRetries: 3,
  floorBars: [24, 42, 58],
  floorFills: 14,
};

type Weights = Map<string, number>;

interface SymbolState {
  closes: number[];
  lastBarTime: number;
  peakClose: number;
  stoppedOut: boolean;
}

class MomentumRotationBot {
  private symbols: string[] = [];
  private state = new Map<string, SymbolState>();
  private bar = -1;
  private seeded = false;
  private fillsLanded = 0;
  private peakEquity = 0n;
  private ddStage = 0;
  private deferredBuys: Weights | null = null;
  private standingTarget: Weights | null = null;
  private retries = 0;
  private pendingRedeploy = false;

  onBatch(state: BarsState, batch: { fills: { status: string }[] }): OrderInput[] {
    this.observe(state);
    this.fillsLanded += batch.fills.filter((f) => f.status === 'filled').length;
    if (state.warmingUp) return [];
    this.bar += 1;
    if (state.equity > this.peakEquity) this.peakEquity = state.equity;
    for (const symbol of this.symbols) {
      if (this.heldQty(state, symbol) === 0n) this.sym(symbol).peakClose = 0;
    }

    if (!this.seeded) return this.seed(state);

    if (this.deferredBuys !== null) {
      const target = this.deferredBuys;
      this.deferredBuys = null;
      return this.moveToward(state, target);
    }

    const guard = this.drawdownGuard(state);
    if (guard !== null) return guard;

    if (this.pendingRedeploy) {
      this.pendingRedeploy = false;
      if (this.bar < 58) {
        const redeploy = this.redeployTarget(state);
        if (redeploy !== null) {
          this.standingTarget = redeploy;
          return this.moveToward(state, redeploy);
        }
      }
    }

    const trail = this.trailingExits(state);
    if (trail.length > 0) {
      this.pendingRedeploy = true;
      return trail;
    }

    if (CFG.rotationBars.includes(this.bar)) {
      this.retries = 0;
      this.standingTarget = this.rotationTarget(state);
      return this.moveToward(state, this.standingTarget);
    }

    if (CFG.floorBars.includes(this.bar) && this.fillsLanded < CFG.floorFills) {
      const tranche = this.rotationTranche(state);
      if (tranche !== null) return tranche;
    }

    if (
      batch.fills.some((f) => f.status === 'rejected') &&
      this.standingTarget !== null &&
      this.retries < CFG.maxRetries
    ) {
      this.retries += 1;
      return this.moveToward(state, this.standingTarget);
    }
    return [];
  }

  // ---------------------------------------------------------- market state

  private sym(symbol: string): SymbolState {
    let s = this.state.get(symbol);
    if (s === undefined) {
      s = { closes: [], lastBarTime: -1, peakClose: 0, stoppedOut: false };
      this.state.set(symbol, s);
    }
    return s;
  }

  private observe(state: BarsState): void {
    if (this.symbols.length === 0) this.symbols = state.hello.symbols.map((s) => s.symbol);
    for (const { symbol, price_scale } of state.hello.symbols) {
      const latest = state.latest.get(symbol);
      if (latest === undefined) continue;
      const s = this.sym(symbol);
      if (s.lastBarTime === latest.t) continue;
      s.lastBarTime = latest.t;
      const close = Number(latest.c) / 10 ** price_scale;
      s.closes.push(close);
      if (this.heldQty(state, symbol) > 0n && close > s.peakClose) s.peakClose = close;
    }
  }

  private heldQty(state: BarsState, symbol: string): bigint {
    return state.positions.get(symbol)?.qty ?? 0n;
  }

  private heldValue(state: BarsState, symbol: string): bigint {
    const qty = this.heldQty(state, symbol);
    return qty === 0n ? 0n : state.value(symbol, qty);
  }

  private heldWeight(state: BarsState, symbol: string): number {
    return state.equity === 0n ? 0 : Number(this.heldValue(state, symbol)) / Number(state.equity);
  }

  private closePrice(state: BarsState, symbol: string): number | null {
    const info = state.symbols.get(symbol);
    const close = state.close(symbol);
    if (info === undefined || close === null) return null;
    return Number(close) / 10 ** info.price_scale;
  }

  private momentum(s: SymbolState, lookback: number): number {
    const n = s.closes.length;
    const back = Math.min(lookback, n - 1);
    if (back <= 0) return 0;
    return s.closes[n - 1]! / s.closes[n - 1 - back]! - 1;
  }

  private hourlyVol(s: SymbolState): number {
    const n = s.closes.length;
    let sumSq = 0;
    let count = 0;
    for (let i = Math.max(1, n - 24); i < n; i++) {
      const r = s.closes[i]! / s.closes[i - 1]! - 1;
      sumSq += r * r;
      count += 1;
    }
    return count === 0 ? 0.01 : Math.sqrt(sumSq / count);
  }

  /** Equal-weight chained index momentum over `lookback` bars. */
  private indexMomentum(lookback: number): number {
    const histories = this.symbols.map((symbol) => this.sym(symbol).closes);
    const len = Math.min(...histories.map((h) => h.length));
    if (len < 2) return 0;
    const levels = [100];
    for (let i = 1; i < len; i++) {
      let sum = 0;
      let count = 0;
      for (const h of histories) {
        const prev = h[h.length - len + i - 1]!;
        if (prev > 0) {
          sum += h[h.length - len + i]! / prev - 1;
          count += 1;
        }
      }
      levels.push(levels[levels.length - 1]! * (1 + (count === 0 ? 0 : sum / count)));
    }
    const back = Math.min(lookback, levels.length - 1);
    return levels[levels.length - 1]! / levels[levels.length - 1 - back]! - 1;
  }

  /** Share of symbols closing above their own 12-bar mean. */
  private breadth(): number {
    let above = 0;
    let total = 0;
    for (const symbol of this.symbols) {
      const closes = this.sym(symbol).closes;
      if (closes.length < 4) continue;
      const window = closes.slice(-12);
      const mean = window.reduce((a, b) => a + b, 0) / window.length;
      total += 1;
      if (closes[closes.length - 1]! > mean) above += 1;
    }
    return total === 0 ? 0.5 : above / total;
  }

  private gateDefensive(): boolean {
    return this.indexMomentum(12) < CFG.gateIndexMom && this.breadth() < CFG.gateBreadth;
  }

  // ---------------------------------------------------------- scoring

  /**
   * Multi-lookback momentum + breakout + trend-efficiency score.
   * Momentum legs blend the raw move (rewards high-beta leaders when the
   * tape rises) with a vol-normalised t-statistic shape (rewards a clean
   * persistent climb over one noisy wick); the breakout leg rewards
   * closing at/above the prior 12-bar high; efficiency rewards
   * straight-line moves. Higher is stronger.
   */
  private score(symbol: string): number {
    const s = this.sym(symbol);
    const n = s.closes.length;
    if (n < 3) return -Infinity;
    const vol = Math.min(0.04, Math.max(0.002, this.hourlyVol(s)));
    const legs: [number, number][] = [
      [3, 0.2],
      [6, 0.35],
      [12, 0.3],
      [24, 0.15],
    ];
    let momScore = 0;
    let rawScore = 0;
    let weightSum = 0;
    for (const [lookback, w] of legs) {
      if (n - 1 < Math.min(lookback, 3)) continue;
      const back = Math.min(lookback, n - 1);
      momScore += (w * this.momentum(s, lookback)) / (vol * Math.sqrt(back));
      rawScore += w * this.momentum(s, lookback);
      weightSum += w;
    }
    if (weightSum > 0) {
      momScore /= weightSum;
      rawScore /= weightSum;
    }

    const prior = s.closes.slice(Math.max(0, n - 13), n - 1);
    const priorHigh = prior.length > 0 ? Math.max(...prior) : s.closes[n - 1]!;
    const breakout = priorHigh > 0 ? s.closes[n - 1]! / priorHigh - 1 : 0;
    const breakoutScore = Math.max(-1, Math.min(1, breakout / (vol * 3)));

    let path = 0;
    for (let i = Math.max(1, n - 12); i < n; i++) {
      path += Math.abs(s.closes[i]! / s.closes[i - 1]! - 1);
    }
    const efficiency = path > 0 ? this.momentum(s, 12) / path : 0;

    return 0.7 * momScore + CFG.rawMomWeight * rawScore + 0.5 * breakoutScore + 0.6 * efficiency;
  }

  private ranked(state: BarsState, incumbentBonus: boolean): { symbol: string; value: number }[] {
    return this.symbols
      .map((symbol, i) => ({
        symbol,
        i,
        value:
          this.score(symbol) +
          (incumbentBonus && this.heldQty(state, symbol) > 0n ? CFG.incumbentBonus : 0),
      }))
      .filter((r) => Number.isFinite(r.value))
      .sort((a, b) => b.value - a.value || a.i - b.i)
      .map(({ symbol, value }) => ({ symbol, value }));
  }

  // ---------------------------------------------------------- decisions

  private seed(state: BarsState): OrderInput[] {
    const priced = this.symbols.filter((s) => state.close(s) !== null);
    if (priced.length === 0) return [];
    this.seeded = true;
    const each = Math.min(CFG.maxWeight, CFG.seedGross / priced.length);
    const target: Weights = new Map(this.symbols.map((s) => [s, priced.includes(s) ? each : 0]));
    this.standingTarget = target;
    return this.moveToward(state, target);
  }

  private rotationTarget(state: BarsState): Weights {
    // A fresh rotation re-scores everything, including stopped-out names.
    for (const symbol of this.symbols) this.sym(symbol).stoppedOut = false;
    const defensive = this.gateDefensive();
    const k = defensive ? CFG.defensiveK : CFG.topK;
    const winners = this.ranked(state, true).slice(0, k);
    const want = new Map(
      winners.map((r, rank) => [r.symbol, defensive ? CFG.maxWeight : CFG.winnerWeights[rank]!]),
    );

    const target: Weights = new Map();
    for (const symbol of this.symbols) {
      const w = want.get(symbol);
      if (w === undefined) {
        target.set(symbol, 0);
        continue;
      }
      const held = this.heldWeight(state, symbol);
      // Keep a healthy incumbent where it is instead of paying churn to
      // rebalance it to exactly its rank weight every rotation.
      target.set(
        symbol,
        held >= w - 0.07 && held >= CFG.keepBandLow ? Math.min(held, CFG.maxWeight) : w,
      );
    }
    return target;
  }

  private trailingExits(state: BarsState): OrderInput[] {
    const sells: OrderInput[] = [];
    for (const symbol of this.symbols) {
      const qty = this.heldQty(state, symbol);
      if (qty === 0n) continue;
      const s = this.sym(symbol);
      const px = this.closePrice(state, symbol);
      const trail = Math.min(
        CFG.trailMax,
        Math.max(CFG.trailMin, CFG.trailVolMult * this.hourlyVol(s)),
      );
      if (px !== null && s.peakClose > 0 && px < s.peakClose * (1 - trail)) {
        sells.push({ side: 'sell', symbol, qty, max_slippage_bps: CFG.maxSlippageBps });
        s.peakClose = 0;
        s.stoppedOut = true;
      }
    }
    return sells.slice(0, state.hello.caps.max_orders_per_bar);
  }

  /**
   * Put trailing-stop proceeds back to work in the strongest name that was
   * not just stopped out, instead of sitting in cash until the next
   * scheduled rotation. Skipped when the gross gate says defensive.
   */
  private redeployTarget(state: BarsState): Weights | null {
    if (state.equity === 0n) return null;
    const cashWeight = Number(state.cash) / Number(state.equity);
    if (cashWeight < 0.04) return null;
    if (this.gateDefensive()) return null;
    const candidate = this.ranked(state, false).find(
      (r) => !this.sym(r.symbol).stoppedOut && this.heldWeight(state, r.symbol) < CFG.maxWeight - 0.03,
    );
    if (candidate === undefined) return null;
    const target: Weights = new Map();
    for (const symbol of this.symbols) {
      target.set(
        symbol,
        symbol === candidate.symbol ? CFG.maxWeight : this.heldWeight(state, symbol),
      );
    }
    return target;
  }

  private drawdownGuard(state: BarsState): OrderInput[] | null {
    if (this.ddStage >= CFG.ddStages.length || this.peakEquity === 0n) return null;
    const threshold = CFG.ddStages[this.ddStage]!;
    const limit = (this.peakEquity * BigInt(Math.round((1 - threshold) * 10_000))) / BPS;
    if (state.equity >= limit) return null;
    const fraction = this.ddStage === 0 ? 55n : 100n;
    this.ddStage += 1;
    const sells: OrderInput[] = [];
    for (const symbol of this.symbols) {
      if (symbol === 'WETH') continue;
      const qty = (this.heldQty(state, symbol) * fraction) / 100n;
      if (qty > 0n) sells.push({ side: 'sell', symbol, qty, max_slippage_bps: CFG.maxSlippageBps });
    }
    return sells.length > 0 ? sells.slice(0, state.hello.caps.max_orders_per_bar) : null;
  }

  private rotationTranche(state: BarsState): OrderInput[] | null {
    const ranked = this.ranked(state, false);
    const held = ranked.filter((r) => this.heldQty(state, r.symbol) > 0n);
    if (held.length < 2 || state.equity === 0n) return null;
    const strong = held[0]!.symbol;
    const weak = held[held.length - 1]!.symbol;
    const target: Weights = new Map();
    for (const symbol of this.symbols) {
      target.set(symbol, symbol === strong ? CFG.maxWeight : this.heldWeight(state, symbol));
    }
    this.deferredBuys = target;
    this.standingTarget = target;
    const qty = (this.heldQty(state, weak) * 34n) / 100n;
    if (qty === 0n) return null;
    return [{ side: 'sell', symbol: weak, qty, max_slippage_bps: CFG.maxSlippageBps }];
  }

  // ---------------------------------------------------------- execution

  /** Orders moving the book toward target weights (fractions of equity). */
  private moveToward(state: BarsState, target: Weights): OrderInput[] {
    const { caps, fees } = state.hello;
    const deadband = (state.equity * CFG.deadbandBps) / BPS;
    const sells: OrderInput[] = [];
    const buys: { symbol: string; need: bigint }[] = [];

    for (const symbol of this.symbols) {
      if (state.close(symbol) === null) continue;
      const qty = this.heldQty(state, symbol);
      const value = this.heldValue(state, symbol);
      const want = (BigInt(Math.round((target.get(symbol) ?? 0) * 10_000)) * state.equity) / BPS;
      if (qty > 0n && value > want + deadband) {
        const sellQty = want === 0n ? qty : (qty * (value - want)) / value;
        if (sellQty > 0n) sells.push({ side: 'sell', symbol, qty: sellQty, max_slippage_bps: CFG.maxSlippageBps });
      } else if (want > value + deadband) {
        buys.push({ symbol, need: want - value });
      }
    }

    if (sells.length > 0) {
      this.deferredBuys = buys.length > 0 ? target : null;
      return sells.slice(0, caps.max_orders_per_bar);
    }

    this.deferredBuys = null;
    const totalNeed = buys.reduce((a, b) => a + b.need, 0n);
    const scaleNum = totalNeed > state.cash ? state.cash : totalNeed;
    const orders: OrderInput[] = [];
    let cash = state.cash;
    for (const { symbol, need } of buys) {
      if (orders.length >= caps.max_orders_per_bar || cash <= 0n) break;
      let spend = totalNeed === 0n ? 0n : (need * scaleNum) / totalNeed;
      const room = state.weightRoom(symbol);
      if (spend > room) spend = room;
      if (spend > cash) spend = cash;
      if (spend < BigInt(fees.min_notional_quote_units)) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: CFG.maxSlippageBps });
      cash -= spend;
    }
    return orders;
  }
}

const bot = new MomentumRotationBot();
await runBars({
  onBatch: (state, batch) => bot.onBatch(state, batch),
});
