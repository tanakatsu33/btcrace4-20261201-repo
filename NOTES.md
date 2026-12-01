# Tuning notes

All figures come from the local grader (`makefun grade-local`, process driver) on the
1,440-bar dev window of `btc-race-4h-20261201-1000`.

| Step | Change | Net PnL (USDC) | Trades |
|---|---|---:|---:|
| 1 | Original draft (pullback entries) | -28.63 | 178 |
| 2 | Breakout entries, wider stop | +9.58 | 59 |
| 3 | `paceBars` 12 | +11.87 | 71 |
| 4 | Looser entries: breakout over 20 bars, `minRangeBps` 28 | +8.41 | 86 |
| 5 | Exit round: `maxHold` 40, target 60 bps, trailing arm 30 bps | +3.75 | 97 |
| 6 | Final: four lots (`maxLots` 4) | +2.36 | 111 |

Final dev grade (step 6): net PnL +2.362958 USDC, 111 trades, win rate 50%, max
drawdown 0.79%, fees 8.96 USDC, 0 rejected orders.

Final settings: breakout over 20 bars, `minRangeBps` 28, `trendBps` 4, `entryGap` 3,
`paceBars` 12, `stopBps` 90, `targetBps` 60, trailing arm 30 / gap 12 bps, `maxHold` 40,
four lots of 200 USDC.

## Why the final version is not the most profitable one

Step 3 earned the most on dev (+11.87 USDC), but only 71 trades over 1,440 bars, about
11.8 per 240 bars. The race ranks only bots with at least 20 filled trades in its 240
bars. The final version makes 111 trades, about 18.5 per 240 bars. That gives the best
chance of clearing the 20-trade bar while keeping a positive dev grade. It gives up some
dev profit to get the higher trade count.

## Caveats

- The edge is thin. +2.36 USDC on 111 trades is about 0.02 USDC per trade, against 8.96
  USDC of fees. At 2x fees the same run grades -6.61 USDC.
- Even 18.5 trades per 240 bars is still below 20 on average, so clearing the bar
  depends on the race window having enough volatility.
- These settings were tuned on the dev window. The race window is unseen data, and
  results there may differ, including a loss.
