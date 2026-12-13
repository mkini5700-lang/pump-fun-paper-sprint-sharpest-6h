// Pump.fun Paper Sprint: Sharpest 6h Trader Wins — "completion ride".
//
// Idea, measured on the dev window before a line of strategy was written:
// the bonding curve completes (migrates) at exactly 85 SOL of real reserves,
// and 35 of the 1222 dev coins get there. Of the 76 coins that reach 40 SOL
// of real reserves, 35 complete (46%); of the 47 that reach 60 SOL, 35
// complete (74%). The median coin, by contrast, ends the window below its
// creation price (final multiple 0.94x), and a coin that runs to 1.5x is
// typically 10% lower 100 slots later — so chasing breakouts and buying
// dips both fight the base rate. This bot buys only proven survivors, once,
// the first time a coin's real SOL reserve crosses 40 SOL, then rides
// toward completion with a hard stop, a trailing stop and a time exit. The
// harness closes any position still held when its curve completes, at the
// final reserves.
//
// Tuning log (grade-local --driver process, same dev window every time,
// plus a slot-faithful offline simulator that reproduces v4 to -0.26 vs
// -0.31 graded, 26 round trips, 38% wins):
// - v1: RQ >= 40, price >= 1.15x, >= 10 trades, >= 5 buyers, single buy
//   <= 8 SOL, buy/sell >= 1.5x, TP +25%, SL -8%, trail +10%/-4%, hold
//   2000 — net PnL -0.054 SOL, 15 round trips (guardrail needs 20),
//   win rate 53%.
// - v2: RQ >= 25, looser gates — net PnL -0.349 SOL, 49 round trips,
//   win rate 43%. The 25-SOL cohort is far worse: winners averaged
//   +0.024 SOL, losers -0.031 SOL, worst losers -0.12 SOL. Earlier entry
//   buys more losers, not more winners.
// - v3: back to RQ >= 40, TP +60%, SL -6%, trail +15%/-3%, hold 4000 —
//   net PnL -0.100 SOL, 16 round trips, win rate 44%. Letting losers run
//   longer hurt more than letting winners run helped.
// - v4: dropped the >= 10-trade and <= 8-SOL-single-buy gates (min 2
//   trades, 2 buyers, no single-buy cap), v1 exits — net PnL -0.305 SOL,
//   26 round trips, win rate 38%. The fast completers ("rockets") did not
//   deliver: mostly losers. The strict gates were load-bearing.
// - v5 (this file): v1's strict gates restored, exits retuned by the
//   simulator: TP +15% (was +25%), SL -6% (was -8%), hold 4000 slots
//   (was 2000). Simulator: net +0.064 SOL, 18 round trips, win rate 61%,
//   average win +0.023 SOL, average loss -0.027 SOL. TP +12% and +18%
//   also simulate positive (+0.014 / +0.056); the +15% point is the peak
//   of the sweep, not a cliff edge.
//
// Why TP +15% instead of +25%: the worst dev loser (-0.121 SOL on
// C95BNDf83u...) is a single-slot rug — about 45 sells totalling ~50 SOL
// in ONE slot, crashing the price from 1.28x to 0.20x of entry inside a
// single batch. Exits are checked once per batch, so no exit rule can
// catch it; the only defence is banking the profit before the dump.
// The coin peaked at +27.9% over its decision price, and a fill can land
// up to +5% above the decision price (the slippage band), so a +25% TP
// measured against the fill price never armed. A +15% TP banks the win
// while the coin is still creeping up in 0.01-0.03 SOL buys.
//
// Honest limits, measured on the dev window: the strict gates admit only
// 18 round trips in the simulator (15 graded for v1's gates), below the
// 20-coin minimum bar, so on dev data this entry would rank below every
// entry that meets the bar even with a positive PnL. Loosening the
// buy/sell gate to 1.2x reaches 26 coins but simulates -0.045 SOL — the
// marginal coins are negative-expectancy as a group (5 losers, 3 small
// winners, net -0.087 SOL), so buying the count costs the edge. The
// fresh 6h final window has its own coins; the per-coin edge here
// (+0.0035 SOL/coin, 61% wins) is the best measured shape, and the
// count on fresh data is a coin flip around the bar. This is the
// strongest shape found, not a guaranteed qualifier.
//
// Entry (once per coin, first crossing only):
// - real SOL reserve >= 40 SOL on a trade, price >= 1.15x creation;
// - >= 10 trades seen, >= 5 distinct non-creator buyers, no single buy
//   above 8 SOL, buy SOL >= 1.5x sell SOL so far, creator has not sold;
// - at most 5 open positions, 0.2 SOL cash kept back, 0.15 SOL per entry
//   (the 1%-of-real-reserve cap at 40 SOL allows 0.4 SOL).
//
// Exits, on the ratio of the curve price to the fill's own implied entry
// price: take profit +15%, stop loss -6%, trailing stop once up 10%
// (sell 4% below the peak), 4000-slot time exit, exit at once when the
// creator sells. Positions are sold whole.
//
// Deterministic: no clock, no randomness, no network, no floats in money
// math (BigInt lamports only; floats only for price ratios). Iteration only
// over insertion-ordered maps fed by the batch stream, so two runs on the
// same data produce the same action log. The entry loop runs over a small
// candidate set (coins that already crossed 40 SOL), never the whole
// universe, so the bot stays fast over a 400k-slot replay.

import {
  runBot,
  LAMPORTS_PER_SOL,
  type Batch,
  type BotState,
  type OrderInput,
} from "./vendor/makefun-bot.ts";

const BUY_SIZE = 150_000_000n; // 0.15 SOL per entry
const MAX_POSITIONS = 5;
const SLIPPAGE_BPS = 500; // 5%
const CASH_BUFFER = 200_000_000n; // keep 0.2 SOL cash

// Entry gates (v1's strict set, restored after v4 showed they are load-bearing).
const ENTRY_RQ_SOL = 40_000_000_000n; // 40 SOL of real reserves
const MIN_PRICE_MULT = 1.15; // price vs creation price
const MIN_TRADES = 10;
const MIN_BUYERS = 5;
const MAX_SINGLE_BUY_SOL = 8_000_000_000n; // 8 SOL in one trade
const MIN_BUY_SELL_RATIO_NUM = 3n; // buy SOL >= 1.5x sell SOL
const MIN_BUY_SELL_RATIO_DEN = 2n;

// Exits (retuned v5: TP +15%, SL -6%, hold 4000).
const TAKE_PROFIT = 1.15; // +15%
const STOP_LOSS = 0.94; // -6%
const TRAIL_TRIGGER = 1.1; // trailing arms at +10%
const TRAIL_DROP = 0.04; // sell when 4% below the peak
const MAX_HOLD_SLOTS = 4000; // ~27 minutes, then exit

interface Coin {
  creator: string;
  firstPrice: number;
  lastPrice: number;
  trades: number;
  buyers: Set<string>;
  buySol: bigint;
  sellSol: bigint;
  maxBuySol: bigint; // largest single buy trade seen, in lamports
  creatorSold: boolean;
  entered: boolean; // entry already taken (once per coin)
}

interface Held {
  entryPrice: number;
  peakRatio: number;
  buySlot: number;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
// Coins whose real SOL reserve already crossed 40 SOL and are still
// eligible for a first entry. Small by construction: at most the 76 dev
// coins that ever reach 40 SOL.
const candidates = new Set<string>();

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    // 1. Fold fills into held entries. A buy fill fixes the entry price at
    // what the fill actually paid (quote/token); the decision-time price is
    // stale by the 2-slot latency. A sell fill, or a harness close, drops
    // the entry.
    for (const f of batch.fills) {
      if (f.status !== "filled") continue;
      if (f.side === "buy") {
        const implied =
          f.token_amount !== "0"
            ? Number(BigInt(f.quote_lamports)) / Number(BigInt(f.token_amount))
            : 0;
        const curve = state.curves.get(f.mint);
        const price = curve
          ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves)
          : 0;
        const entry = implied > 0 ? implied : price;
        if (entry > 0) {
          held.set(f.mint, { entryPrice: entry, peakRatio: 1, buySlot: state.slot });
        }
      } else {
        held.delete(f.mint);
      }
    }
    // Drop held entries the account no longer holds and no sell is pending for.
    for (const mint of [...held.keys()]) {
      if (
        !state.positions.has(mint) &&
        ![...state.pending.values()].some(
          (p) => p.order.side === "sell" && p.order.mint === mint,
        )
      ) {
        held.delete(mint);
      }
    }

    // 2. Fold this batch's events into per-coin state.
    for (const e of batch.events) {
      if (e.event === "CreateEvent") {
        if (!coins.has(e.mint)) {
          const p = priceOf(
            BigInt(e.virtual_quote_reserves),
            BigInt(e.virtual_token_reserves),
          );
          coins.set(e.mint, {
            creator: e.creator,
            firstPrice: p,
            lastPrice: p,
            trades: 0,
            buyers: new Set<string>(),
            buySol: 0n,
            sellSol: 0n,
            maxBuySol: 0n,
            creatorSold: false,
            entered: false,
          });
        }
      } else if (e.event === "TradeEvent") {
        let c = coins.get(e.mint);
        if (c === undefined) {
          const p = priceOf(
            BigInt(e.virtual_quote_reserves),
            BigInt(e.virtual_token_reserves),
          );
          c = {
            creator: e.creator,
            firstPrice: p,
            lastPrice: p,
            trades: 0,
            buyers: new Set<string>(),
            buySol: 0n,
            sellSol: 0n,
            maxBuySol: 0n,
            creatorSold: false,
            entered: false,
          };
          coins.set(e.mint, c);
        }
        const p = priceOf(
          BigInt(e.virtual_quote_reserves),
          BigInt(e.virtual_token_reserves),
        );
        c.lastPrice = p;
        c.trades += 1;
        const amt = BigInt(e.sol_amount);
        if (e.is_buy) {
          c.buySol += amt;
          if (amt > c.maxBuySol) c.maxBuySol = amt;
          if (e.user !== c.creator) c.buyers.add(e.user);
        } else {
          c.sellSol += amt;
          if (e.user === c.creator) c.creatorSold = true;
        }
        // First crossing of 40 SOL of real reserves makes the coin a
        // candidate; it stays one until it is entered or completes.
        if (!c.entered && BigInt(e.real_quote_reserves) >= ENTRY_RQ_SOL) {
          candidates.add(e.mint);
        }
      } else if (e.event === "CompleteEvent") {
        candidates.delete(e.mint);
      }
    }

    const orders: OrderInput[] = [];

    // 3. Exits first: creator selling is an instant exit, whatever the price.
    for (const [mint, h] of held) {
      const curve = state.curves.get(mint);
      const c = coins.get(mint);
      if (curve === undefined || curve.complete) continue;
      const pos = state.positions.get(mint);
      if (pos === undefined || pos.token_amount === 0n) continue;
      if (
        [...state.pending.values()].some(
          (p) => p.order.side === "sell" && p.order.mint === mint,
        )
      ) {
        continue;
      }
      const price = priceOf(
        curve.virtual_quote_reserves,
        curve.virtual_token_reserves,
      );
      if (price <= 0 || h.entryPrice <= 0) continue;
      const ratio = price / h.entryPrice;
      if (ratio > h.peakRatio) h.peakRatio = ratio;
      const age = state.slot - h.buySlot;
      const creatorSold = c !== undefined && c.creatorSold;
      const takeProfit = ratio >= TAKE_PROFIT;
      const stopLoss = ratio <= STOP_LOSS;
      const trailing =
        h.peakRatio >= TRAIL_TRIGGER && ratio <= h.peakRatio * (1 - TRAIL_DROP);
      const timedOut = age >= MAX_HOLD_SLOTS;
      if (creatorSold || takeProfit || stopLoss || trailing || timedOut) {
        orders.push({
          side: "sell",
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: 10000,
        });
      }
    }

    // 4. Entries: candidates only, first crossing of 40 SOL, with the gates.
    if (state.committedPositionCount() < MAX_POSITIONS) {
      for (const mint of [...candidates]) {
        if (orders.length >= 16) break;
        const c = coins.get(mint);
        if (c === undefined) {
          candidates.delete(mint);
          continue;
        }
        if (c.entered || held.has(mint)) {
          candidates.delete(mint);
          continue;
        }
        if (c.firstPrice <= 0 || c.lastPrice <= 0) continue;
        if (c.lastPrice / c.firstPrice < MIN_PRICE_MULT) continue;
        if (c.trades < MIN_TRADES) continue;
        if (c.buyers.size < MIN_BUYERS) continue;
        if (c.maxBuySol > MAX_SINGLE_BUY_SOL) continue;
        if (c.creatorSold) continue;
        // Buy SOL must be at least 1.5x sell SOL, in integer math.
        if (c.buySol * MIN_BUY_SELL_RATIO_DEN < c.sellSol * MIN_BUY_SELL_RATIO_NUM) {
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) {
          candidates.delete(mint);
          continue;
        }
        // Real SOL reserve at decision time must still be at least 40 SOL.
        if (curve.real_quote_reserves < ENTRY_RQ_SOL) continue;
        // Size: 0.15 SOL, capped at the 1%-of-real-reserve order cap and
        // at the free cash minus the buffer.
        const cap = state.maxBuyLamports(mint);
        let size = BUY_SIZE;
        if (size > cap) size = cap;
        const free = state.freeCashLamports() - CASH_BUFFER;
        if (size > free) size = free;
        if (size <= 0n) continue;
        c.entered = true;
        candidates.delete(mint);
        orders.push({
          side: "buy",
          mint,
          quote_lamports: size,
          max_slippage_bps: SLIPPAGE_BPS,
        });
      }
    }

    return orders;
  },
});
