#!/usr/bin/env node
// bidwall-board MCP server (stdio): lets an AI agent ask how far HyperEVM collateral can fall before
// Morpho's USDC lenders lose. Every answer is read live from public APIs when the tool is called.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { snapshot, bookWithin, board, TOKENS } from "../src/core.js";

const pkg = { name: "bidwall-board", version: "0.1.0" };
const server = new McpServer(pkg);
const token = z.enum(Object.keys(TOKENS)).default("WHYPE").describe("Collateral on HyperEVM: WHYPE, UBTC or UETH");
const json = (x) => ({ content: [{ type: "text", text: JSON.stringify(x, null, 2) }] });
const pct = (x) => (x === null ? "beyond 90%" : `${x}%`);
const usd = (x) => `$${(x / 1e6).toFixed(2)}M`;

server.registerTool(
  "danger_line",
  {
    title: "How far can it fall before lenders lose?",
    description:
      "For one HyperEVM collateral, read live: the fall at which Morpho liquidations put up more collateral than the bids within 2% take at once (cliffPct), the fall at which USDC lenders start losing if that collateral is not sold yet (lossStartsPct), the bids now against usual, and the worst day and week since listing. Use for questions like 'how safe is lending USDC against WHYPE on Morpho right now?'",
    inputSchema: { token },
  },
  async ({ token }) => {
    const s = await snapshot(token);
    const summary = `${token} at $${s.price.toFixed(2)}: the bids take ${usd(s.bids.takeAtOnceUsd)} at once (HyperCore book ${usd(s.bids.hypercoreBookUsd)} + HyperEVM DEXes ${usd(s.bids.hyperevmDexUsd)}). Liquidations outgrow that from a ${pct(s.cliffPct)} fall; lenders start losing from a ${pct(s.lossStartsPct)} fall if it is not sold by then. Worst day so far −${s.worstFalls.day.fallPct}% (${s.worstFalls.day.date}), worst week −${s.worstFalls.week.fallPct}% (${s.worstFalls.week.date}). Status: ${s.status}. Read ${s.at} (UTC) from Hyperliquid's and Morpho's public APIs; HyperEVM DEX depth is from the board's daily build. The bids are today's and usually thinner in a real fall. Not advice. Board: https://psyto.github.io/bidwall-board/`;
    const { rows, ...rest } = s;
    return { content: [{ type: "text", text: summary }, { type: "text", text: JSON.stringify(rest, null, 2) }] };
  }
);

server.registerTool(
  "liquidation_ladder",
  {
    title: "What each fall puts up for sale",
    description:
      "For one HyperEVM collateral, read live: for each fall in its price, the dollars of collateral Morpho liquidations would put up for sale, the shortfall lenders would carry if none of it were sold, and the days to sell it at today's refill pace and at the 2025-10-10 crash pace.",
    inputSchema: { token, falls: z.array(z.number().min(1).max(90)).optional().describe("Falls in percent, default 5, 10, 15, 20, 25, 30, 40, 50") },
  },
  async ({ token, falls }) => {
    const s = await snapshot(token, falls ? { falls: falls.map((f) => f / 100) } : {});
    return json({ token, at: s.at, price: s.price, takeAtOnceUsd: s.bids.takeAtOnceUsd, cliffPct: s.cliffPct, lossStartsPct: s.lossStartsPct, refillsPerDay: s.refillsPerDay, rows: s.rows, units: s.units, freshness: s.freshness, caveats: s.caveats, sources: s.sources });
  }
);

server.registerTool(
  "exit_depth_now",
  {
    title: "Bids within 2% right now",
    description: "USD of bids within 2% of mid on the HyperCore spot book for WHYPE, UBTC and UETH, read now, against the usual (median) depth the board has recorded every minute.",
    inputSchema: {},
  },
  async () => {
    const b = await board();
    const out = [];
    for (const [t, x] of Object.entries(TOKENS)) {
      const bk = await bookWithin(x.spot);
      const usual = b.rows.find((r) => r.token === t)?.width?.bookMedian ?? null;
      out.push({ token: t, mid: bk.mid, bidsWithin2PctUsd: bk.usd, usualUsd: usual, vsUsual: usual ? bk.usd / usual : null });
    }
    return json({ at: new Date().toISOString(), books: out });
  }
);

server.registerTool(
  "board_history",
  {
    title: "What the board has recorded",
    description:
      "The board's daily build: for each collateral, Morpho's markets and LLTVs, the thinnest minute of exit depth so far, the LTV that exit supports at once-a-day, crash-day and measured refill rates, plus every refill episode and every large sale seen. Recorded every minute since 2026-12-19, with KyberSwap's quotes for selling fixed sizes on HyperEVM, which cannot be rebuilt afterwards.",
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
    });
  }
);

await server.connect(new StdioServerTransport());
