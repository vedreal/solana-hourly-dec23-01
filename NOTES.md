# Backtest notes

Data: kit dev bars, 136 hourly bars x 7 symbols (FARTCOIN, JITOSOL, POPCAT, RAY,
SOL, WETH, WIF), all down over the window (-3% to -15%); buy-and-hold full
window about -$844 on $10,000. Final phase is a fresh 72h window, so variants
were judged mainly on rolling 72h cold-start windows (starts every 8h, 9
windows), by median/mean margin over buy-and-hold and win count, not by the
single best in-sample number. Model: decide on close, fill next open, sells
fund buys one bar later, 10bps fee + 5bps slippage, flatten at final close.
Reproduce with `node backtest.mjs <kit>/dataset/bars`.

## What was tried

- Lookbacks 3/6/9/12/18/24h and blends (3+9, 3+6+12, 6+12, 6+18, 4+8+16),
  raw vs volatility-adjusted momentum. Vol-adjusted short blends won; a pure
  24h lookback sat out too much of a 72h window (first trade a day late) and
  lost badly in the one strongly rising window.
- Top 2 / 3 / 4 holdings at 25% each. Top 2 was most robust; top 3/4 diluted
  into weaker names and churned more. Breadth-scaled sizing (more names when
  many scores positive) tested worse (median margin $230 vs $334).
- Rebalance every 3/4/6/8/12h. Every 4h was the sweet spot; 6h+ reacted too
  slowly (median margin went negative for top-3/6h), 3h churned fees.
- Absolute gate on the score: none / -0.2 / 0 / +0.1 / +0.2. A positive gate
  (sit in cash when nothing is trending) is what beats buy-and-hold in falling
  windows; -0.2 won 8/9 windows too but with worse median and deeper drawdown.
- Hourly stop exits (-3%/-5% trailing, -3% 6h return): no improvement, dropped.
- Equal-weight initial basket at bar 0: hurt (buys the downtrend), dropped.
- Hysteresis (keep a held name ranked 3rd while its score > gate-0.4): clear
  improvement, fewer trades (16-28 per 72h), kept.
- Flat-too-long insurance entry (top-1 at bar 24 if score > -0.3): hurt,
  dropped; only a tiny bar-60 min-trades fallback remains in the bot.

## Chosen parameters (middle of a stable plateau, not the argmax)

Lookbacks 3h+9h vol-adjusted, top 2, gate +0.10 (neighbours 0 and +0.2 perform
similarly: median margins $349/$344 vs $357 in the same-bar-fill model),
rebalance every 4h from bar 3, hysteresis keep-rank 3 / score > -0.30, 25%
target per position (max ~75% invested with a hysteresis keeper).

## Results (realistic sell-then-buy-next-bar model, $10,000 start)

72h windows (bot PnL / buy-and-hold): +134/-661, +171/-295, +134/-574,
+206/+412, +90/+10, +20/-98, -35/-483, -26/-410, -15/-285.
Median margin +$384, mean +$340, beats buy-and-hold in 8/9 windows (loses only
the strongly rising window, where it still makes +$206), 16-28 trades per
window (guardrail: >=8), max drawdown <=1.8% (guardrail: <=25%).
Full 136h dev window: +$187, 38 trades, maxDD 1.8%, vs buy-and-hold -$844.

Caveat: the dev window is mostly a downtrend, which flatters a cash-gated
strategy; in a strong broad rally this bot will likely lag buy-and-hold
because at most ~75% is invested and entries wait for confirmation.
