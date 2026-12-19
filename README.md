# bidwall board

**What HyperEVM collateral can be sold for, against what lenders allow.** For WHYPE, UBTC and
UETH: the exit measured every minute (HyperCore's spot book plus HyperEVM's DEXes), the
loan-to-value its thinnest minute supports, and the LLTVs of the Morpho markets on HyperEVM that
lend dollars against the same collateral.

Page: https://psyto.github.io/bidwall-board/

## What it shows (first build, 2026-12-19 01:59 to 22:49 UTC, 1,251 minutes)

| Collateral | Posted in Morpho (dollar loans) | Morpho LLTV, largest market | Exit, thinnest minute | LTV, refills once a day | LTV, refills every hour |
|---|---|---|---|---|---|
| WHYPE | $26.88M | 77% | $2.56M | 68.3% (book alone 53.2%) | 87.0% |
| UBTC | $1.94M | 77% | $0.66M | 74.8% | 91.5% |
| UETH | $0.03M | 77% | $0.68M | 92.3% | 94.5% |

For HYPE, whether 77% is too loose turns on how fast the bids come back after a large sale: at
once a day the exit supports 8.7 points less than the largest market allows, at once an hour
10 points more. Nobody has measured that rate on HyperCore; the recorder behind this board is
measuring it. Reading only HyperCore's book would understate the HYPE exit: at its thinnest
minute the DEXes took $2.0M within 2% against the book's $0.56M.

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

Not shown, and why: Morpho's LLTV is a liquidation threshold with its own incentive, this is a
borrow limit (same direction, not one-for-one). Book widths are snapshots and DEX widths are
quotes, not fills. Hedging on the perp book is not counted. The window starts when recording
started.

## Run

```
git clone --recurse-submodules https://github.com/psyto/bidwall-board && cd bidwall-board
npm test                          # Node 24
BIDWALL_BUCKET=... npm run sync   # the recorder's new rows (private bucket) into .rows/
npm run build                     # site/board.json and data/widths.json (adds to what is there)
npm run serve                     # http://localhost:8787
```

Every day at 00:17 UTC, `.github/workflows/rebuild.yml` does the same on GitHub Actions and
deploys the page. It reads the bucket through a role that trusts only this repository's `main`
branch via GitHub's OIDC and can only list and read `rows/`; no AWS keys are stored here.

`data/widths.json` holds every minute's widths (book within 2% and 5%, DEX within 2%), so the
board can be rebuilt from it without the bucket.

## Parts this uses

- [psyto/sellable](https://github.com/psyto/sellable) v0.1.0, `engine/model.ts`, as a git
  submodule at the tag. Two things worked around, each with an issue upstream:
  - the refill rate is fixed at once a day, so the width is scaled by the refill rate before it
    is passed in: [sellable#1](https://github.com/psyto/sellable/issues/1)
  - the engine is TypeScript and Node will not strip types inside `node_modules`, so it is a
    submodule rather than an npm dependency: [sellable#2](https://github.com/psyto/sellable/issues/2)

Data: Hyperliquid's public info API, KyberSwap's public aggregator API, Morpho's public API.

Not advice. Apache-2.0.
