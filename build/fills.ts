// Taker sales on HYPE, UBTC and UETH spot from Hyperliquid's public fill archive, summed per
// minute reading into data/sold.json.
//   node build/fills.ts
// Needs AWS credentials (the bucket is requester-pays: whoever reads it pays for the transfer,
// about 0.65 GB a day of compressed fills, all coins (651 MB on 2026-12-19)) and the `lz4` command.
// s3://hl-mainnet-node-data/node_fills_by_block/hourly/<YYYYMMDD>/<hour>.lz4: one JSON line per
// block, `events` = [address, fill] pairs. A trade appears once per side; the taker's fill has
// `crossed: true`, and its `side` "A" means the taker sold. Each hour is read once: the hours
// done are kept in data/sold.json, and an hour is read only when the minute readings already
// reach past its end, so no sale is left without the reading after it.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { TOKENS, type Minute, type Token } from "./widths.ts";
import { assign, type Sold } from "./sales.ts";

const BUCKET = "s3://hl-mainnet-node-data/node_fills_by_block/hourly";
const COIN: Record<string, Token> = Object.fromEntries(TOKENS.map((t) => [t.spotCoin, t.token]));

type File = { hours: string[]; sold: Sold };

const minutes: Minute[] = JSON.parse(readFileSync("data/widths.json", "utf8"));
const file: File = existsSync("data/sold.json") ? JSON.parse(readFileSync("data/sold.json", "utf8")) : { hours: [], sold: {} };
const done = new Set(file.hours);
const first = Date.parse(minutes[0].at);
const last = Date.parse(minutes.at(-1)!.at);

/** Archive hours (YYYYMMDD/H) whose blocks all fall between the first and last reading. */
function hoursToRead(): string[] {
  const out: string[] = [];
  const start = Math.floor(first / 3_600_000) * 3_600_000;
  for (let h = start; h + 3_600_000 + 5 * 60_000 <= last; h += 3_600_000) {
    const d = new Date(h);
    const key = `${d.toISOString().slice(0, 10).replaceAll("-", "")}/${d.getUTCHours()}`;
    if (!done.has(key)) out.push(key);
  }
  return out;
}

/** One archive hour, streamed: `aws s3 cp - | lz4 -dc`, line by line, never all in memory. */
async function read(key: string): Promise<[number, Token, number][]> {
  const cp = spawn("aws", ["s3", "cp", `${BUCKET}/${key}.lz4`, "-", "--request-payer", "requester", "--only-show-errors"], { stdio: ["ignore", "pipe", "pipe"] });
  const lz = spawn("lz4", ["-dc"], { stdio: ["pipe", "pipe", "pipe"] });
  cp.stdout.pipe(lz.stdin);
  let err = "";
  cp.stderr.on("data", (d) => (err += d));
  lz.stderr.on("data", (d) => (err += d));
  const exited = (p: ReturnType<typeof spawn>) => new Promise<number>((r) => p.on("close", (c) => r(c ?? 1)));
  const codes = Promise.all([exited(cp), exited(lz)]);
  const sales: [number, Token, number][] = [];
  const seen = new Set<number>();
  for await (const line of createInterface({ input: lz.stdout, crlfDelay: Infinity })) {
    if (!line) continue;
    const b = JSON.parse(line);
    for (const [, f] of b.events ?? []) {
      const tok = COIN[f.coin];
      if (!tok || f.crossed !== true || f.side !== "A" || seen.has(f.tid)) continue;
      seen.add(f.tid);
      const usd = Number(f.px) * Number(f.sz);
      if (Number.isFinite(usd) && usd > 0) sales.push([f.time, tok, usd]);
    }
  }
  const [a, z] = await codes;
  if (a !== 0 || z !== 0) throw new Error(`aws ${a}, lz4 ${z}: ${err.trim()}`);
  return sales;
}

const todo = hoursToRead();
for (const key of todo) {
  let sales: [number, Token, number][];
  try {
    sales = await read(key);
  } catch (e) {
    console.log(`${key}: not read (${(e as Error).message.split("\n")[0]}); tried again next run`);
    continue;
  }
  for (const [at, row] of Object.entries(assign(minutes, sales))) {
    const into = (file.sold[at] ??= {});
    for (const [tok, usd] of Object.entries(row) as [Token, number][]) into[tok] = Math.round(((into[tok] ?? 0) + usd) * 100) / 100;
  }
  file.hours.push(key);
  console.log(`${key}: ${sales.length} sales`);
}
file.hours.sort();
writeFileSync("data/sold.json", JSON.stringify(file));
console.log(`${todo.length} hours tried, ${file.hours.length} read in all`);
