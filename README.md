# Solana Hourly Momentum Bot

[![badge](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/c/u-anhtan7d123-hourly-solana-trading-3554cf3e) [![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/vedreal/solana-hourly-dec23-01/rank.svg)](https://make.fun/c/u-anhtan7d123-hourly-solana-trading-3554cf3e) [![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/vedreal/solana-hourly-dec23-01/reward.svg)](https://make.fun/c/u-anhtan7d123-hourly-solana-trading-3554cf3e)

Deterministic TypeScript trading bot for the make.fun hourly Solana
bars-replay challenge (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF).

Every 4 hours it scores each symbol by volatility-adjusted momentum over 3h
and 9h lookbacks, holds the top 2 names clearing a positive trend gate at 25%
of equity each, keeps a borderline third name via hysteresis to cut churn, and
sits in cash when nothing is trending. Sells are sent before buys (proceeds
land at the next open). No randomness, clock, or network; order sizing is
bigint quote units.

- `main.ts` - the bot (entrypoint, Node >= 22.18)
- `vendor/makefun-bars.ts` - bars-replay protocol shim from the kit SDK
- `backtest.mjs` - offline backtest on the kit dev bars:
  `node backtest.mjs <kit>/dataset/bars`
- `NOTES.md` - parameter search and honest backtest results

On rolling 72h cold-start windows of the dev data it beat buy-and-hold in 8 of
9 windows (median margin +$384 on $10,000, max drawdown <= 1.8%); see NOTES.md
for the full table and caveats.
