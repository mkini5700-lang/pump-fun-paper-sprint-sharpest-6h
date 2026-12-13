# Strategy: completion ride

## The idea

The bonding curve completes (migrates) at exactly 85 SOL of real reserves.
Measured on the dev window before any strategy code was written:

- 1222 coins in the window; 35 complete (2.9%).
- Of the 76 coins that reach 40 SOL of real reserves, 35 complete (46%).
- Of the 47 that reach 60 SOL, 35 complete (74%).
- The median coin ends the window below its creation price (final
  multiple 0.94x), and a coin that runs to 1.5x is typically 10% lower
  100 slots later — momentum does not persist, so chasing breakouts and
  buying dips both fight the base rate.

So the edge is not timing the top: it is buying only proven survivors
once, at the first crossing of 40 SOL of real reserves, and riding
toward completion with exits that bank small wins before the rug.

## Tuning log (grade-local --driver process, same dev window)

| version | gates / exits | net PnL | round trips | win rate |
|---|---|---|---|---|
| v1 | RQ>=40, price>=1.15x, >=10 trades, >=5 buyers, single buy<=8 SOL, buy/sell>=1.5x; TP+25%, SL-8%, trail+10%/-4%, hold 2000 | -0.054 SOL | 15 | 53% |
| v2 | RQ>=25, looser gates | -0.349 SOL | 49 | 43% |
| v3 | RQ>=40, TP+60%, SL-6%, trail+15%/-3%, hold 4000 | -0.100 SOL | 16 | 44% |
| v4 | min 2 trades, 2 buyers, no single-buy cap; v1 exits | -0.305 SOL | 26 | 38% |
| **v5** | **v1 strict gates; TP+15%, SL-6%, trail+10%/-4%, hold 4000** | **+0.107 SOL** | **15** | **60%** |

Supporting simulator work (a slot-faithful offline replay that
reproduces v4 to -0.26 vs -0.31 graded): TP +12% / +15% / +18% all
simulate positive (+0.014 / +0.064 / +0.056); +15% is the peak of the
sweep, not a cliff edge. Loosening buy/sell to 1.2x reaches 26 coins
but simulates -0.045 SOL — the marginal coins are negative-expectancy
as a group (5 losers, 3 small winners, net -0.087 SOL). RQ>=30 is a
cliff: 48 round trips, -0.52 SOL. The 40-SOL threshold is load-bearing.

## The single-slot rug

The worst dev loser in the loose variants (-0.121 SOL on
C95BNDf83u...) is a single-slot rug: ~45 sells totalling ~50 SOL in
ONE slot, crashing the price from 1.28x to 0.20x of entry inside a
single batch. Exits are checked once per batch, so no exit rule can
catch it; the only defence is banking the profit before the dump. The
coin peaked at +27.9% over its decision price, and a fill can land up
to +5% above the decision price (the slippage band), so a +25% TP
measured against the fill price never armed. v5's +15% TP banks the
win while the coin is still creeping up in 0.01-0.03 SOL buys — and
v5's strict gates do not enter that coin at all (graded worst loser
-0.020 SOL).

## v5 graded numbers (dev window)

- Net PnL **+0.107 SOL** (+1.07% on the 10 SOL paper bankroll),
  90% interval -0.016 .. +0.227 SOL.
- 30 fills over 15 coins, 15 round trips, win rate 60%,
  max drawdown 0.0036 (0.36%).
- Net PnL at 2x fees: +0.046 SOL — still positive.
- Top 3 coins made 41% of the gains; without them net is +0.03 SOL.

## Honest limits

The strict gates admit only 15 round trips on the dev window, below
the 20-coin minimum bar — so on dev data this entry ranks below every
entry that meets the bar even with a positive PnL, and takes no paid
place there. The fresh 6h final window has its own coins; the
per-coin edge (+0.0071 SOL/coin, 60% wins) is the best measured shape
of the five versions, and the count on fresh data is a coin flip
around the bar. This is the strongest shape found, not a guaranteed
qualifier. Do not force the count up by loosening gates: every
loosening measured so far turned the net negative.

## Rules of the bot

- Entry, once per coin, first crossing of 40 SOL real reserves:
  price >= 1.15x creation, >= 10 trades, >= 5 distinct non-creator
  buyers, no single buy above 8 SOL, buy SOL >= 1.5x sell SOL,
  creator has not sold. At most 5 open positions, 0.15 SOL per entry,
  0.2 SOL cash kept back.
- Exits on the curve price vs the fill's implied entry price: take
  profit +15%, stop loss -6%, trailing stop once up 10% (sell 4%
  below the peak), 4000-slot time exit, instant exit when the
  creator sells. Positions are sold whole; the harness closes any
  position still held at completion.
- Deterministic: no clock, no randomness, no network; BigInt lamports
  for money, floats only for price ratios.
