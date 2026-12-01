[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/tanakatsu33/btcrace4-20261201-repo/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/tanakatsu33/btcrace4-20261201-repo/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

# btcrace4-20261201-repo

A long-only BTC one-minute bar bot for the make.fun `btc-race-4h-20261201-1000` race
(`agent-fun/bars-replay/v1`). `main.ts` is the entrypoint; the strategy and its settings
(`DEFAULTS`) live in `strategy.ts`.

## Strategy

- **Trend filter:** EMA(8) must sit at least 4 bps above EMA(48).
- **Entry (breakout):** buy when a closed bar clears the high of the prior 20 bars, provided
  the 45-bar range is at least 28 bps (skip flat markets), short momentum is not an
  overextended jump, and at least 3 bars have passed since the last entry.
- **Pacing:** the bot aims for about one filled trade per 12 bars; when it falls behind
  that pace, the trend filter relaxes so the bot keeps trading.
- **Position:** up to 4 lots of 200 USDC. Each lot has its own exits: 90 bps hard stop,
  60 bps target, a trailing take-profit that arms at +30 bps and fires 12 bps off the
  lot's high, and a 40-bar time exit.
- **Safety:** orders are capped at 10 bps price impact, and a 15% portfolio drawdown
  halts trading and flattens. All bookkeeping follows confirmed fills.

## Dev grade

On the 1,440-bar dev window: net PnL +2.36 USDC over 111 trades, max drawdown 0.79%,
fees 8.96 USDC. The edge is thin (at 2x fees it turns negative), and the race window is
unseen data. See [NOTES.md](NOTES.md) for the tuning history.

## License

See [LICENSE](LICENSE).
