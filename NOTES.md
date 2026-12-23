# Notes — solana-1h-paper-dec23

Competition: `u-bryanphan-solana-1h-bar-paper-fa2d5333` (Solana 1H Bar Paper
Sprint, Dec 23; free entry, top 10 paid, $2.00 USDC pot, closes
2026-12-25T00:00Z). Template `solana-bars-1h`, `bars-forward-72h`, ranked by
`net_pnl`. Final window: the 3 whole UTC days from the deadline
(2026-12-25 → 28) = 72 hourly bars, no warm-up, capital 10,000 USDC,
7 symbols (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF), 25% max weight
per name, max 16 orders/bar, 10 bps fee + 5 bps slippage + constant-product
pool impact, 1-bar latency (decide on bar k, fill at bar k+1 open), long
only. Guardrails: at least 8 trades, max drawdown at most 25%,
`min_distinct_symbols` 0; a paid place additionally requires net PnL
strictly above the house buy-and-hold baseline (equal weight, fully
invested from the first fill). At build time the dev leaderboard already
had 276 submissions (median dev score about −172, top about +1,791), so a
paid place needs a genuinely strong final window, not just compliance.

## Strategy (trend / breakout momentum rotation)

Deliberately a different family from the Dec 22 volatility-targeted
risk-parity entry: no risk-parity weights, no continuous exposure dial.
The book concentrates into the strongest names and rotates.

- **Seed**: equal weight, ~96% gross, first tradable batch (7 buys). No
  history exists on bar 0 and the baseline is invested from its first
  fill, so waiting in cash for a signal starts with a hole; the seed also
  banks 7 trades / 7 distinct symbols immediately.
- **Rotations at bars 6/18/30/42/54** (every 12 bars, none after 54 — a
  later rotation has too few bars left to earn back its churn). Score per
  symbol: momentum over 3/6/12/24 bars blended raw (weight 22×) and
  volatility-normalised (0.7× t-statistic shape), plus 0.5× a 12-bar
  breakout term (close vs prior 12-bar high, vol-scaled, clamped) plus
  0.6× trend efficiency (net 12-bar move / path length). Incumbents get a
  +0.15 score bonus (hysteresis).
- **Book**: top 5 by score at 24/22/20/16/14% by rank (96% gross), rest
  sold to zero. A healthy incumbent inside a band under its rank weight
  is left where it is instead of being rebalanced to the exact weight.
- **Gross gate**: if the equal-weight index 12-bar momentum is below −3%
  and breadth (share above own 12-bar mean) below 35%, the rotation holds
  only the top 2 at 24% each (48% gross). Otherwise gross stays ~96%.
- **Trailing stop** between rotations: close more than max(5%, 4× hourly
  vol, capped 9%) under peak close since entry → sell in full; proceeds
  redeployed next batch into the strongest non-stopped-out name (skipped
  if the gate is defensive or after bar 58). A stopped-out name re-enters
  only via a later rotation.
- **Drawdown guard**, staged, each once: equity −12% from peak sells 55%
  of every position except WETH; −18% sells the rest of those.
- **Trade floor**: at bars 24/42/58, if fewer than 14 fills have landed,
  trim the weakest held name by a third and top the strongest toward 24%
  next batch.
- **Execution**: sells first, buys deferred a batch (sell proceeds never
  fund same-reply buys), 2%-of-equity deadband, bounded retry after a
  rejected fill, `max_slippage_bps` 300, pro-rata buy scaling fixed before
  spending. Deterministic: no clock, randomness, or environment reads.

## Stress-test method

No dev-window bars were used; the actual `main.ts` was replayed end-to-end
over the `agent-fun/bars-replay/v1` stdin/stdout protocol against a
synthetic multi-regime simulator implementing the documented market model
(next-open fills, 10 bps fee, 5 bps slippage, pool impact `M = 1 + a/D`
with D = 2.5M USDC, end-of-window flattening at the last close). Seven
symbols with betas 0.8–1.6 and idiosyncratic hourly vol 0.35–1.3% around a
common market factor, per-symbol persistent drift in the trend/dispersion
regimes, occasional meme jumps; 40 seeded 72-bar paths per regime, 360
paths total, same paths for every variant compared. Baseline on the same
paths: equal-weight buy-and-hold (the house baseline shape). Synthetic
regimes are deliberately stronger than a typical 3-day window (e.g.
bull_persistent is +0.18%/h market drift ≈ +14% over the window before
beta), so absolute PnL levels are not forecasts — only the
bot-vs-baseline shape and guardrail margins carry over.

A first version (rotations every 8 bars, equal-weight top 4, purely
vol-normalised momentum, 4%/3×-vol trail, no redeployment) was
stress-tested the same way and rewritten: it picked low-beta names and
starved the memes that drive the baseline, churned ~30–35 trades, and let
stop proceeds sit in cash. On identical paths (30/regime, 8 regimes) the
variant ladder was: rotate-6 beat-B&H 0.49, rotate-8 0.52, rotate-10
0.55, rotate-12 0.59; top-5 rank weights 0.61 (unclean) / 0.58 with the
clean 24/22/20/16/14 weights and the flat/sparse regime included;
no-gross-gate 0.55 and wide-trail 0.56 both lost to the shipped gate/trail;
raw-momentum weight 10 and 40 both lost to 22; stronger hysteresis (0.35)
was a wash (0.58 vs 0.59). The shipped bot is that rewrite.

## Results (median USDC PnL on 10,000, 40 paths per regime)

| Regime | Bot | Buy-and-hold | Margin med | Margin P90 | Beat B&H | Trades med/min | Worst max DD |
|---|---|---|---|---|---|---|---|
| Bull persistent | +1,591 | +1,494 | −110 | +303 | 17/40 | 27 / 21 | 6.2% |
| Bear persistent | −985 | −1,416 | +449 | +1,141 | 39/40 | 33 / 25 | 18.3% |
| Chop (iid, no persistence) | +164 | +101 | −14 | +292 | 19/40 | 30 / 23 | 9.0% |
| Dispersion, flat market | +97 | −1 | −16 | +549 | 19/40 | 30 / 23 | 17.2% |
| Crash mid-window | −241 | −516 | +237 | +589 | 27/40 | 31 / 26 | 12.5% |
| V-recovery | +1,359 | +1,168 | +224 | +820 | 26/40 | 29 / 21 | 10.0% |
| Pump then fade | −193 | −940 | +773 | +1,121 | 38/40 | 32 / 24 | 14.3% |
| Flat / sparse bars | −42 | −19 | −25 | +41 | 14/40 | 24 / 17 | 4.4% |
| Volatile up | +616 | +925 | −178 | +258 | 12/40 | 32 / 27 | 15.5% |

Overall beat-buy-and-hold rate: 211/360 = 0.59 across equally weighted
regimes. Edge cases: dead-flat identical prices → PnL −54 (fees), 15
trades, 7 distinct, max DD 0.5%, vs B&H −41; straight −0.8%/h crash → bot
−1,654 vs B&H −4,368, 33 trades, max DD 16.5%; straight +0.8%/h rally →
bot +7,235 vs B&H +7,527, 18 trades (concentration + 96% gross trails a
fully invested equal book in a uniform rally, as expected). Determinism:
two protocol replays of the same path produced identical PnL/trades/DD.
No rejected fills at the median in any regime; no crashes, no protocol
errors.

## Guardrail margins

Across all 360 synthetic paths plus the three edge cases: minimum trades
15 (dead-flat; 17 across the regime paths) against a guardrail of ≥ 8
(roughly 2× margin, including the sparse-bars regime), worst max drawdown
18.3% against ≤ 25%, distinct symbols 7 in every path against ≥ 0, gross
targeted 48–96% with a 24% per-name cap under the 25% harness cap.

## Caveats (honest read)

The edge is distribution shape, not a guaranteed median: the bot wins
clearly against buy-and-hold in falling, crashing and pump-fade windows
(median margin +237 to +773, beat rate 27–38/40) and in V-recoveries, is
roughly a coin flip in chop/dispersion (median margin −14/−16 with a fat
right tail, P90 margin +292/+549), and trails in strong or volatile
rallies (beat 12–17/40, median margin −110/−178) because a 96%-gross
concentrated book with rotation churn cannot outrun a fully invested
equal-weight book when everything rips together, and in flat/sparse tapes
it just pays fees (−25 median margin). Synthetic regimes exaggerate
drift, assume Gaussian returns with fixed betas/vols and a single pool
depth, and the persistent-drift regimes flatter a momentum strategy by
construction — the iid chop regime, where momentum has no edge, is the
honest counterweight and there the bot is median −14 vs baseline with a
credible tail. No dev-window backtest was run, so parameters are plateau
choices from the synthetic sweep, not fitted optima. Realistic claim:
comfortable guardrail compliance and a good chance of beating the
baseline if the Dec 25–28 window falls, whipsaws, or disperses; in a
strong straight-line rally it will likely finish below the baseline and
not qualify. With 276+ dev submissions and only 10 paid places, a payout
remains mostly luck even conditional on beating the baseline.
