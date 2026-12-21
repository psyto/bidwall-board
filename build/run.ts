// Builds site/board.json and data/widths.json.
//   node build/run.ts ROWS_DIR
// ROWS_DIR: the recorder's rows (any depth of folders of *.json), e.g. from `npm run sync`.
// Minutes already in data/widths.json are kept, so ROWS_DIR need only hold the new days.
// Reads Morpho's markets on HyperEVM from the chain (core.js, with site/morpho.json from build/morpho.ts)
// and Hyperliquid's public candles. Morpho's API is not used: its terms bar extracting its database.

import { readdirSync, readFileSync, writeFileSync, mkdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { widthsFromRow, TOKENS, type Minute } from "./widths.ts";
import { buildRow, toBars, CRASH_DAY, type MorphoMarket, type Candle } from "./board.ts";
import { episodes, refillsPerDay, DEFAULT_OPTS } from "./refill.ts";
import { saleEvents, SALE_OPTS, type Sold } from "./sales.ts";
import { morphoMarkets, TOKENS as CORE_TOKENS } from "../pkg/src/core.js";

const UA = { "user-agent": "bidwall-board" };

function* files(dir: string): Generator<string> {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (f.endsWith(".json")) yield p;
  }
}

async function post(url: string, body: unknown): Promise<any> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...UA }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

/** Covered Morpho markets in the shape board.ts takes; collateral valued at Hyperliquid's perp mid. */
async function morpho(): Promise<MorphoMarket[]> {
  const ix = JSON.parse(readFileSync("site/morpho.json", "utf8"));
  const mids = await post("https://api.hyperliquid.xyz/info", { type: "allMids" });
  const ms = await morphoMarkets(fetch, ix);
  return ms.map((m: any) => {
    const t = (CORE_TOKENS as any)[m.collateral];
    return {
      marketId: m.marketId,
      lltv: BigInt(Math.round(m.lltv * 1e6)) * 10n ** 12n + "",
      collateralAsset: { symbol: m.collateral, address: t.addr },
      loanAsset: { symbol: m.loan, address: "" },
      state: { collateralAssetsUsd: m.collateralTokens * Number(mids[t.perp]), borrowAssetsUsd: m.borrowedUsd },
    };
  });
}

async function candles(coin: string, interval: "5m" | "1d", days: number): Promise<Candle[]> {
  const end = Date.now();
  const c: Candle[] = await post("https://api.hyperliquid.xyz/info", {
    type: "candleSnapshot",
    req: { coin, interval, startTime: end - days * 86_400_000, endTime: end },
  });
  return c.slice(0, -1); // the last candle is unfinished
}

const dir = process.argv[2];
if (!dir) throw new Error("usage: node build/run.ts ROWS_DIR");

const byMinute = new Map<string, Minute>();
if (existsSync("data/widths.json")) {
  for (const m of JSON.parse(readFileSync("data/widths.json", "utf8")) as Minute[]) byMinute.set(m.at.slice(0, 16), m);
}
const before = byMinute.size;
for (const f of files(dir)) {
  const row = JSON.parse(readFileSync(f, "utf8"));
  const m = widthsFromRow(row);
  const key = m.at.slice(0, 16); // one per minute; a duplicate run of the same minute is dropped
  if (!byMinute.has(key)) byMinute.set(key, m);
}
console.log(`${before} minutes kept, ${byMinute.size - before} new`);
const minutes = [...byMinute.values()].sort((a, b) => a.at.localeCompare(b.at));

const toMin = (at: string) => Date.parse(at) / 60_000;
const eps = Object.fromEntries(
  TOKENS.map((t) => [
    t.token,
    episodes(minutes.filter((m) => m.widths[t.token].book2 !== null).map((m) => ({ t: toMin(m.at), w: m.widths[t.token].book2! }))),
  ])
);
const refill = refillsPerDay(Object.values(eps).flat());
const iso = (min: number) => new Date(min * 60_000).toISOString();

// Sales from the fill archive (build/fills.ts), if it has been read.
const soldFile: { hours: string[]; sold: Sold } | null = existsSync("data/sold.json") ? JSON.parse(readFileSync("data/sold.json", "utf8")) : null;
const sales = soldFile && {
  method: SALE_OPTS,
  hours: soldFile.hours.length,
  firstHour: soldFile.hours[0] ?? null,
  lastHour: soldFile.hours.at(-1) ?? null,
  events: Object.fromEntries(TOKENS.map((t) => [t.token, saleEvents(minutes, soldFile.sold, t.token)])),
};

const markets = await morpho();
const rows = [];
for (const t of TOKENS) {
  const bars5m = toBars(await candles(t.spotCoin, "5m", 7));
  const daily = toBars(await candles(t.spotCoin, "1d", 366));
  rows.push(buildRow(t.token, minutes, markets, bars5m, daily, refill?.refills ?? null));
}

const board = {
  builtAt: new Date().toISOString(),
  from: minutes[0]?.at ?? null,
  to: minutes.at(-1)?.at ?? null,
  minutes: minutes.length,
  sellable: "v0.1.0",
  params: { loss: 0.05, alpha: 0.01, c: 2, bookLossWithinCombined: 0.02, dexLossWithinCombined: 0.02 },
  refill: {
    method: DEFAULT_OPTS,
    refillsPerDay: refill?.refills ?? null,
    slowest: refill ? { ...refill.slowest, start: iso(refill.slowest.start), token: Object.keys(eps).find((k) => eps[k].includes(refill.slowest)) } : null,
    episodes: Object.fromEntries(Object.entries(eps).map(([k, es]) => [k, es.map((e) => ({ ...e, start: iso(e.start) }))])),
  },
  crashDay: CRASH_DAY,
  sales,
  rows,
};
mkdirSync("site", { recursive: true });
mkdirSync("data", { recursive: true });
writeFileSync("site/board.json", JSON.stringify(board));
writeFileSync("data/widths.json", JSON.stringify(minutes));
for (const r of rows) {
  const l = r.ltv;
  console.log(
    `${r.token.padEnd(6)} cap $${(r.morpho.capUsd / 1e6).toFixed(2)}M  largest ${r.morpho.largest ? (r.morpho.largest.lltv * 100).toFixed(1) + "%" : "-"}  ` +
      `thinnest $${((r.width.thinnest?.combined ?? 0) / 1e6).toFixed(2)}M  ` +
      (l ? `LTV ${(l.thinnest[0].ltv * 100).toFixed(1)}% / ${(l.thinnest[1].ltv * 100).toFixed(1)}%  book only ${(l.bookOnlyThinnest[0].ltv * 100).toFixed(1)}%` : "no LTV")
  );
}
console.log(`${minutes.length} minutes, ${board.from} to ${board.to}`);
if (sales) for (const [k, es] of Object.entries(sales.events)) {
  const open = es.filter((e) => e.censored).length;
  const slow = Math.max(0, ...es.filter((e) => !e.censored).map((e) => e.minutesBack!));
  const big = Math.max(0, ...es.map((e) => e.share));
  console.log(`${k}: ${es.length} sales >= ${SALE_OPTS.minShare * 100}% of the bids, largest ${(big * 100).toFixed(0)}%, slowest back ${slow} min, ${open} open`);
}
if (refill) console.log(`refills ${refill.refills.toFixed(1)}/day from the slowest episode, ${refill.slowest.minutesBack.toFixed(0)} min${refill.slowest.censored ? " (still open)" : ""}; LTV at that rate: ${rows.map((r) => `${r.token} ${r.ltv?.measured ? (r.ltv.measured.ltv * 100).toFixed(1) + "%" : "-"}`).join(", ")}`);
