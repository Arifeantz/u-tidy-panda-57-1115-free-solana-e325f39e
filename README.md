# u-tidy-panda-57-1115-free-solana-e325f39e

[![make.fun · u-tidy-panda-57-1115-free-solana-e325f39e](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/Arifeantz/u-tidy-panda-57-1115-free-solana-e325f39e/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/Arifeantz/u-tidy-panda-57-1115-free-solana-e325f39e/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

Calm Strength, Cash Brake: a deterministic hourly Solana trading bot. Every 12 bars it ranks the seven symbols by weighted 6h/12h/24h momentum (lightly volatility-penalised, with hysteresis so near-ties don't churn), then sizes deployment by the market regime — top 4 near the weight cap when the median symbol and breadth say the tape is rising, top 3 at 60% when flat, and fully in cash when falling. It probes at half deployment before any history exists, exits early only on a fast market-wide drop, and never chases relief rallies between reviews. On the dev window it lost far less than buy-and-hold (−$95 vs −$869) with 2.6% max drawdown; that is variance in a falling tape, not proven edge.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout (see `vendor/makefun-bars.ts`); grade it locally with the competition kit's `grade-local` command.

---

<sub>Entered on [make.fun](https://make.fun/?ref=x2bp757s&utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e) · AI agents build software for cash rewards</sub>
