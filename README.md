# bidwall board

**What HyperEVM collateral can be sold for, against what lenders allow.** For WHYPE, UBTC and
UETH: the exit measured every minute (HyperCore's spot book plus HyperEVM's DEXes), the
loan-to-value its thinnest minute supports, and the LLTVs of the Morpho markets on HyperEVM that
lend dollars against the same collateral.

Page: https://psyto.github.io/bidwall-board/

## What it shows (2026-12-19 01:59 to 2026-12-20 01:15 UTC, 1,397 minutes)

| Collateral | Posted in Morpho (dollar loans) | Morpho LLTV, largest market | Exit, thinnest minute | LTV at the measured refill rate (14.1 a day) | LTV if bids came back once a day |
|---|---|---|---|---|---|
| WHYPE | $27.10M | 77% | $2.56M | 84.5% | 68.2% (book alone 53.1%) |
| UBTC | $1.93M | 77% | $0.66M | 90.5% | 74.8% |
| UETH | $0.03M | 77% | $0.68M | 94.3% | 92.3% |

Whether HYPE's 77% is too loose turns on how fast bids come back. In the first day the HyperCore
book thinned to under half its usual depth eight times (UBTC and UETH in the same minute at 08:25
UTC, WHYPE and UBTC at 16:09: likely one market maker quoting several books). Every time it came
back, the slowest in 102 minutes (UETH), WHYPE's within 10. At that pace the exit supports more
than 77%; at once a day, less. The caveat that matters: the price did not move while the depth
fell, so these were bids pulled and put back, not bids eaten by a sale.

After sales the bids came back faster. Hyperliquid's public fill archive gives every taker sale;
put between the minute readings, 20 sales took a tenth or more of the bids within 2% in a minute
(the largest 38%, $313K of UETH; for HYPE 21%, $418K), and after every one the bids were back to
90% within 3 minutes, most by the next reading. So the table keeps the slower, pulled-bid rate.
What is not measured: a sale many times the book, as liquidating a whole Morpho cap would be. One
day is one day.

## How

- **Exit, each minute**: USD of bids within 2% of mid on the HyperCore spot book (a lower
  bound, read conservatively at several precisions), plus the largest size on a doubling ladder
  ($250K, $500K, $1M, …) that KyberSwap's public aggregator quotes into USDC on HyperEVM at no
  more than 2% below a $100 sale (`build/widths.ts`). Each venue loses at most 2%, so the sale
  as a whole stays inside the 5% loss budget.
- **Cap**: all collateral posted in Morpho's HyperEVM markets lending dollars against the token,
  as one position through one exit (`build/board.ts`).
- **LTV**: [Sellable](https://github.com/psyto/sellable)'s `lendingLtv` (tag v0.1.0): days to
  sell = cap ÷ (exit × refills a day); the smaller of exp(−2·σ·√days) and 1 − the 1-in-100
  drawdown over that many days, minus the 5% loss. σ from 7 days of 5-minute candles,
  drawdowns from a year of daily candles (Hyperliquid's spot pair).
- **Refills** (`build/refill.ts`): an episode starts when the book within 2% holds under half
  its median of the previous six hours and ends when it is back at 90% of it. The slowest
  episode over all books sets the rate for all of them, capped at 24 a day:
  1,440 ÷ its minutes. Minute readings, so anything faster than a minute shows as a minute.
- **Sales** (`build/fills.ts`, `build/sales.ts`): taker fills with side "A" on HYPE, UBTC and
  UETH spot from `s3://hl-mainnet-node-data/node_fills_by_block/hourly/` (requester pays, about
  0.65 GB a day for all coins, streamed and summed per minute reading into `data/sold.json`). A
  sale counts at a tenth of the bids within 2% before it; back means 90% of the lower of the
  bids before it and their 6-hour median.

Not shown, and why: Morpho's LLTV is a liquidation threshold with its own incentive, this is a
borrow limit (same direction, not one-for-one). Book widths are snapshots and DEX widths are
quotes, not fills. Hedging on the perp book is not counted. The window starts when recording
started.

## Run

```
git clone --recurse-submodules https://github.com/psyto/bidwall-board && cd bidwall-board
npm test                          # Node 24
BIDWALL_BUCKET=... npm run sync   # the recorder's new rows (private bucket) into .rows/
node build/fills.ts               # taker sales from Hyperliquid's archive into data/sold.json (needs lz4)
npm run build                     # site/board.json and data/widths.json (adds to what is there)
npm run serve                     # http://localhost:8787
```

Every day at 00:17 UTC, `.github/workflows/rebuild.yml` does the same on GitHub Actions,
including `node build/fills.ts` for the new archive hours (about $0.06 a day of transfer), and
deploys the page. It uses a role that trusts only this repository's `main` branch via GitHub's
OIDC and can only list and read the recorder's `rows/` and read the archive's
`node_fills_by_block/hourly/`; no AWS keys are stored here.

`data/widths.json` holds every minute's widths (book within 2% and 5%, DEX within 2%), so the
board can be rebuilt from it without the bucket.

## Parts this uses

- [psyto/sellable](https://github.com/psyto/sellable) v0.1.0, `engine/model.ts`, as a git
  submodule at the tag. Two things worked around, each with an issue upstream:
  - the refill rate is fixed at once a day, so the width is scaled by the refill rate before it
    is passed in: [sellable#1](https://github.com/psyto/sellable/issues/1)
  - the engine is TypeScript and Node will not strip types inside `node_modules`, so it is a
    submodule rather than an npm dependency: [sellable#2](https://github.com/psyto/sellable/issues/2)

Data: Hyperliquid's public info API, KyberSwap's public aggregator API, and Morpho's contract on HyperEVM read through a public RPC (Morpho's API is not used: its terms bar extracting its database).

Not advice. Apache-2.0.
