#!/usr/bin/env node
// bidwall-board MCP server (stdio): lets an AI agent ask how far HyperEVM collateral can fall before
// Morpho's USDC lenders lose. Every answer is read live when the tool is called: Hyperliquid's public API and Morpho's contract on HyperEVM.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { snapshot, bookWithin, board, TOKENS, HL, MORPHO, BOARD } from "../src/core.js";

const pkg = { name: "bidwall-board", version: "0.1.0" };
const server = new McpServer(pkg);
const token = z.enum(Object.keys(TOKENS)).default("WHYPE").describe("Collateral on HyperEVM: WHYPE, UBTC or UETH");
const json = (x) => ({ content: [{ type: "text", text: JSON.stringify(x, null, 2) }] });
const pct = (x) => (x === null ? "beyond 90%" : `${x}%`);
const usd = (x) => `$${(x / 1e6).toFixed(2)}M`;

const BOARD_PAGE = "https://psyto.github.io/bidwall-board/";

server.registerTool(
  "sell_now",
  {
    title: "How much can be sold right now within 2%?",
    description:
      "For HyperEVM collateral (WHYPE, UBTC, UETH; all three if none is given), read live: the USD of bids within 2% of mid on the HyperCore spot book, plus the HyperEVM DEX depth KyberSwap quotes within 2% (from the board's latest reading), against the usual depth recorded every minute since 2026-12-19. With size_usd, says whether that sale fits within 2% at once. Use for questions like 'can I sell $1M of WHYPE right now without losing more than 2%?'",
    inputSchema: {
      token: z.enum(Object.keys(TOKENS)).optional().describe("WHYPE, UBTC or UETH; all three if left out"),
      size_usd: z.number().positive().optional().describe("A sale size in US dollars to check against the bids"),
    },
  },
  async ({ token, size_usd }) => {
    const b = await board();
    const out = [];
    for (const t of token ? [token] : Object.keys(TOKENS)) {
      const bk = await bookWithin(TOKENS[t].spot);
      const w = b.rows.find((r) => r.token === t)?.width ?? {};
      const dex = w.latest?.dex2 ?? w.thinnest?.dex2 ?? 0;
      const usual = w.bookMedian ?? null;
      const take = bk.usd + dex;
      out.push({
        token: t, price: bk.mid,
        hypercoreBookUsd: bk.usd, hyperevmDexUsd: dex, dexFrom: w.latest?.at ?? null, takeAtOnceUsd: take,
        usualBookUsd: usual, bookVsUsual: usual ? bk.usd / usual : null,
        ...(size_usd ? { sizeUsd: size_usd, fitsWithin2Pct: size_usd <= take } : {}),
      });
    }
    return json({
      at: new Date().toISOString(), withinPct: 2, books: out,
      units: { "*Usd": "US dollars", price: "US dollars per token", at: "UTC" },
      freshness: { hypercoreBook: "live", hyperevmDex: "daily (latest reading in the board's build)", usualBookUsd: `median of every minute, board built ${b.builtAt}` },
      caveats: [
        "A reading of public data, not advice.",
        "The book is read conservatively at several precisions; the true depth can be a little larger.",
        "Depth now is not depth in a fall: books usually thin when prices drop.",
        "fitsWithin2Pct says the sale is no larger than the bids within 2%; it does not simulate the fill.",
      ],
      sources: { hyperliquid: HL, board: BOARD, page: BOARD_PAGE },
    });
  }
);

server.registerTool(
  "danger_line",
  {
    title: "How far can it fall before lenders lose?",
    description:
      "For one HyperEVM collateral, read live: the fall at which Morpho liquidations put up more collateral than the bids within 2% take at once (cliffPct), the fall at which USDC lenders start losing if that collateral is not sold yet (lossStartsPct), and fall by fall the collateral put up for sale, the lenders' shortfall if none of it sold, and the days to sell it at today's pace and at the 2025-10-10 crash pace. Also the bids now against usual and the worst day and week since listing. Use for questions like 'how far can HYPE fall before Morpho's USDC lenders lose?'",
    inputSchema: { token, falls: z.array(z.number().min(1).max(90)).optional().describe("Falls in percent for the ladder; default 5, 10, 15, 20, 25, 30, 40, 50") },
  },
  async ({ token, falls }) => {
    const s = await snapshot(token, falls ? { falls: falls.map((f) => f / 100) } : {});
    const summary = `${token} at $${s.price.toFixed(2)}: the bids take ${usd(s.bids.takeAtOnceUsd)} at once (HyperCore book ${usd(s.bids.hypercoreBookUsd)} + HyperEVM DEXes ${usd(s.bids.hyperevmDexUsd)}). Liquidations outgrow that from a ${pct(s.cliffPct)} fall; lenders start losing from a ${pct(s.lossStartsPct)} fall if it is not sold by then. Worst day so far −${s.worstFalls.day.fallPct}% (${s.worstFalls.day.date}), worst week −${s.worstFalls.week.fallPct}% (${s.worstFalls.week.date}). Status: ${s.status}. Read ${s.at} (UTC) from Hyperliquid's and Morpho's public APIs; HyperEVM DEX depth is from the board's daily build. The bids are today's and usually thinner in a real fall. Not advice. Board: ${BOARD_PAGE}`;
    return { content: [{ type: "text", text: summary }, { type: "text", text: JSON.stringify(s, null, 2) }] };
  }
);

server.registerTool(
  "history",
  {
    title: "What the board has recorded",
    description:
      "The board's daily build: for each collateral, the thinnest minute of exit depth so far, the LTV that exit supports at once-a-day, crash-day and measured refill rates, every refill episode after the bids thinned, and every large sale seen. Recorded every minute since 2026-12-19, including KyberSwap's quotes for selling fixed sizes on HyperEVM, which cannot be rebuilt afterwards. The per-minute series is linked, not inlined.",
    inputSchema: {},
  },
  async () => {
    const b = await board();
    return json({
      builtAt: b.builtAt, from: b.from, to: b.to, minutes: b.minutes,
      refill: { refillsPerDay: b.refill?.refillsPerDay, slowest: b.refill?.slowest, episodes: b.refill?.episodes },
      crashDay: b.crashDay, sales: b.sales,
      rows: b.rows.map(({ series, ...r }) => r),
      perMinute: "https://github.com/psyto/bidwall-board/blob/main/data/widths.json",
      units: { "*Usd": "US dollars", from: "UTC", to: "UTC", builtAt: "UTC" },
      caveats: ["Rebuilt once a day; the latest minutes may be up to a day old.", "A reading of public data, not advice."],
      sources: { board: BOARD, page: BOARD_PAGE },
    });
  }
);

server.registerTool(
  "list_markets",
  {
    title: "What is measured",
    description: "The collateral this board covers (HyperCore spot pair, perp, HyperEVM address) and, for each, the Morpho markets on HyperEVM that lend dollars against it, with LLTV and collateral posted, as of the board's latest build.",
    inputSchema: {},
  },
  async () => {
    const b = await board();
    return json({
      builtAt: b.builtAt,
      collateral: Object.entries(TOKENS).map(([t, x]) => {
        const m = b.rows.find((r) => r.token === t)?.morpho ?? {};
        return { token: t, hypercoreSpot: x.spot, perp: x.perp, hyperevmAddress: x.addr, collateralPostedUsd: m.capUsd ?? null, borrowedUsd: m.borrowedUsd ?? null, morphoMarkets: m.markets ?? [] };
      }),
      measured: { exit: "bids within 2% of mid: HyperCore spot book (every minute) + HyperEVM DEXes via KyberSwap quotes at fixed sizes", loans: "every Morpho loan on HyperEVM borrowing a dollar asset against the collateral" },
      units: { "*Usd": "US dollars", lltv: "fraction", builtAt: "UTC" },
      sources: { board: BOARD, morpho: `Morpho on HyperEVM, ${MORPHO}, read on chain`, page: BOARD_PAGE },
    });
  }
);

await server.connect(new StdioServerTransport());
