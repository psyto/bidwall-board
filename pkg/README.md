# bidwall-board

How far HyperEVM collateral can fall before Morpho's USDC lenders lose, read live from Hyperliquid's public API and from HyperEVM itself. Use it from your AI agent (MCP) or from code.

```text
> How far can HYPE fall before Morpho's USDC lenders lose?

danger_line WHYPE
WHYPE at $66.11: the bids take $4.11M at once (HyperCore book $2.11M + HyperEVM DEXes $2.00M).
Liquidations outgrow that from a 27% fall; lenders start losing from a 33% fall if it is not sold
by then. Worst day so far −27.7% (2025-10-10), worst week −38.6% (2025-02-25). Status: calm.
```

The text above is real output of the `danger_line` tool, read on 2026-12-20 07:10 UTC. Call the tool again to get the current numbers: they change with the price, the books and the loans. The same numbers are on the board, drawn as one line from today's price: <https://psyto.github.io/bidwall-board/>.

## For AI agents (MCP)

```sh
claude mcp add bidwall -- npx -y bidwall-board
```

The command is the same for any MCP client: `npx -y bidwall-board`, over stdio. There are four tools, and each reads live when called. Every answer carries its units, the UTC time it was read, how fresh each input is, its sources and its caveats.

| Tool | What it answers |
|---|---|
| `sell_now` | How much of WHYPE, UBTC or UETH can be sold right now within 2%: HyperCore's spot book plus HyperEVM's DEXes, against the usual depth. Give `size_usd` to check one sale |
| `danger_line` | The fall at which liquidations outgrow the bids (`cliffPct`), the fall at which lenders start losing (`lossStartsPct`), and fall by fall the collateral put up for sale, the shortfall if none of it sold, and the days to sell it at today's pace and at the 2025-10-10 crash pace |
| `history` | What the board has recorded every minute since 2026-12-19: thinnest minutes, refill episodes, large sales, and the LTV each exit supports |
| `list_markets` | The collateral covered and the Morpho markets on HyperEVM that lend dollars against each, with LLTV and collateral posted |

The tool names are shared with a hosted version in the works, which will add alerts and `submit_feedback`.

## From code

```js
import { snapshot } from "bidwall-board";

const s = await snapshot("WHYPE"); // or "UBTC", "UETH"
s.cliffPct;       // 27: from this fall, liquidations put up more than the bids take at once
s.lossStartsPct;  // 33: from this fall, lenders lose on what has not been sold
s.rows;           // the ladder, fall by fall
```

This is plain ESM with `fetch`, and it runs in Node 20+ and in the browser. The board's page runs this same file. No key is needed.

## How the numbers are made

- **Bids within 2%.** The HyperCore spot book, read the way the board's recorder reads it every minute. Each precision (full, 4, 3 and 2 significant figures) gives a lower bound, and the largest is kept. To that is added the HyperEVM DEX depth that KyberSwap quotes within 2%, from the board's latest reading.
- **Loans.** Every Morpho loan on HyperEVM that borrows a dollar asset against the collateral, read on chain from Morpho's contract (positions by eth_call; the list of accounts from Morpho's logs, rebuilt daily into the board's `morpho.json` and topped up live). A loan is liquidated in full at the price where its debt reaches its market's LLTV.
- **Lenders lose** from the first fall at which loans that are underwater at that price owe more than $100K beyond their collateral. This counts as if none of the collateral had been sold yet.
- **Pace.** Today's pace is the refill rate the board measures from how fast thinned books came back. The crash pace is how fast HYPE's and BTC's perp books came back on 2025-10-10 (3 and 2 refills a day).
- **Worst falls.** From the perp's daily candles since listing.

These numbers are a reading of public data, not advice. The bids are today's, and in a real fall they are usually thinner.

## Used in

- [bidwall-board](https://github.com/psyto/bidwall-board): the board's page imports this module, so the page and this package always show the same numbers.

Apache-2.0.
