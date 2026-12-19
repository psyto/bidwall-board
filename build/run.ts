// Builds site/board.json and data/widths.json.
//   node build/run.ts ROWS_DIR
// ROWS_DIR: the recorder's rows (any depth of folders of *.json), e.g. from `npm run sync`.
// Minutes already in data/widths.json are kept, so ROWS_DIR need only hold the new days.
// Fetches Morpho's public API and Hyperliquid's public candles.

import { readdirSync, readFileSync, writeFileSync, mkdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { widthsFromRow, TOKENS, type Minute } from "./widths.ts";
import { buildRow, toBars, type MorphoMarket, type Candle } from "./board.ts";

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

async function morpho(): Promise<MorphoMarket[]> {
  const q = "{ markets(first: 1000, where: {chainId_in: [999]}) { items { marketId lltv collateralAsset { symbol address } loanAsset { symbol address } state { borrowAssetsUsd collateralAssetsUsd } } } }";
  const d = await post("https://blue-api.morpho.org/graphql", { query: q });
  if (d.errors) throw new Error(JSON.stringify(d.errors));
  return d.data.markets.items;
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

const markets = await morpho();
const rows = [];
for (const t of TOKENS) {
  const bars5m = toBars(await candles(t.spotCoin, "5m", 7));
  const daily = toBars(await candles(t.spotCoin, "1d", 366));
  rows.push(buildRow(t.token, minutes, markets, bars5m, daily));
}

const board = {
  builtAt: new Date().toISOString(),
  from: minutes[0]?.at ?? null,
  to: minutes.at(-1)?.at ?? null,
  minutes: minutes.length,
  sellable: "v0.1.0",
  params: { loss: 0.05, alpha: 0.01, c: 2, bookLossWithinCombined: 0.02, dexLossWithinCombined: 0.02 },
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
