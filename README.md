# PoolBacktest — honest DEX strategy backtests on Solana

**One line:** test trading rules on real Solana pool history from CoinGecko onchain data, with fees, slippage, drawdown and liquidity printed next to every return — including pools that later died.

- **Live app:** https://masboyalexandria.github.io/poolbacktest/
- **Demo video:** https://youtu.be/Mh5Q3QQo-3c

![PoolBacktest equity curve vs buy & hold](docs/equity-curve.png)

## Why this exists
Long-tail Solana pools are where retail traders actually get hurt: thin liquidity, violent drawdowns, and backtests that quietly drop dead pools and ignore slippage. PoolBacktest is built around the opposite discipline:

- **No lookahead.** Signals evaluate on a candle's close and fill at the *next* candle's open.
- **Costs are assumptions you can see and change.** Pool fee (bps) and slippage (bps) apply to every fill and are totalled in the result.
- **Risk sits next to return.** Max drawdown, pool reserve (liquidity), pool age, gap/zero-volume flags and drawdown-from-high are shown before you celebrate any percentage.
- **Survivorship is flagged, not hidden.** CoinGecko onchain history retains pools that later died; the data-quality report calls out gaps and dead stretches instead of silently truncating them.
- **Reproducible.** One click exports a decision log (inputs, assumptions, trades, data-quality report) as JSON.

## How CoinGecko API is used
CoinGecko onchain data is the product's core, not decoration:

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/trending_pools` | First-screen pool discovery with liquidity, volume, price change |
| `GET /onchain/search/pools?query=` | Pool search by token name or address |
| `GET /onchain/networks/solana/pools/{address}/ohlcv/{day,hour}` | Historical candles the backtest engine runs on (base-token USD price, volume) |

Pool metadata (reserve USD, FDV, 24h volume, creation time) drives the risk card and the slippage guidance. Data is attributed to CoinGecko in the UI footer and on every export. An optional CoinGecko demo/Analyst key can be added via the `x-cg-demo-api-key` header for higher limits (see `.env.example`); the public tier works out of the box.

## How Solana is used
The entire universe is Solana DEX pools (Raydium, Orca, Meteora, PumpSwap and others as indexed by CoinGecko onchain). Strategies are evaluated against Solana pool OHLCV and Solana pool liquidity; pool addresses link back to the Solana ecosystem. The tool is read-only research — it never asks for a wallet or signs anything.

## Run it
No build step, no dependencies.

```bash
# any static server works, e.g.
npx serve .
# or
python3 -m http.server 8000
```

Then open the page: trending pools load immediately and a backtest auto-runs on an established Raydium pool so the first screen shows a real result.

## Tests
The engine (`backtest.js`) is pure and covered by Node's built-in test runner:

```bash
node --test test/backtest.test.mjs
```

10 tests cover SMA math, drawdown, no-lookahead fill timing, fee/slippage accounting, open-position marking, both strategies, buy-&-hold benchmarking, input validation and the data-quality report.

## Strategies included
- **SMA crossover** (fast/slow configurable)
- **Dip buyer** — enter after a configurable drawdown from a rolling high; exit on take-profit or stop-loss
- **Buy & hold** benchmark with the same entry costs, always shown

## Honesty notes
- One pool's history is not a market. A surviving pool overstates typical long-tail outcomes; the UI says so.
- OHLCV fills at candle opens approximate real AMM execution; raise slippage for thin pools.
- This is a research tool, not financial advice.

## Built for
CoinGecko × Superteam **Long Tail** hackathon — Trading & Financial Markets track. Built during the hackathon window (from 1 Dec 2026).

Data by [CoinGecko](https://www.coingecko.com/en/api).
