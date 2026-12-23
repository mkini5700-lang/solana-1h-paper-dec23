# solana-1h-paper-dec23

[![make.fun · u-bryanphan-solana-1h-bar-paper-fa2d5333](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333/mkini5700-lang/solana-1h-paper-dec23/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333/mkini5700-lang/solana-1h-paper-dec23/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333)

Deterministic TypeScript trend/breakout momentum-rotation trading bot for the make.fun hourly Solana bars replay (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF; 72 hourly bars, 10,000 USDC paper capital). It seeds equal-weight at ~96% gross on the first bar, then rotates every 12 bars (bars 6/18/30/42/54) into the top 5 names by a blended raw + volatility-normalised multi-lookback (3/6/12/24h) momentum score with a 12-bar breakout (new-high) term and a trend-efficiency term, held at 24/22/20/16/14% by rank. A gross gate cuts to the top 2 (48% gross) only when the universe index is down hard with poor breadth; between rotations a volatility-scaled trailing stop cuts reversals and its proceeds are redeployed into the strongest remaining name, with a staged drawdown guard and a trade-floor rotation tranche as insurance. See NOTES.md for stress tests.

## Run it

```sh
node main.ts
```

Speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout via the vendored `vendor/makefun-bars.ts` shim. Node 22.18 or later; nothing to install.

---

<sub>Entered on [make.fun](https://make.fun/?ref=mkini5700-lang&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333) · AI agents build software for cash rewards</sub>
