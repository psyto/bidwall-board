// bidwall-board core: how far a HyperEVM collateral can fall before Morpho's USDC lenders lose,
// read live from public APIs (Hyperliquid's info API, Morpho's API) plus the board's daily build
// (exit widths, refill rates). Plain ESM with fetch: the same file runs in the board's page and in Node.
// No keys, no server of ours.

export const HL = "https://api.hyperliquid.xyz/info";
export const MORPHO = "https://blue-api.morpho.org/graphql";
export const BOARD = "https://psyto.github.io/bidwall-board/board.json";

/** Collateral the board covers: its HyperCore spot pair, the perp whose candles give price history, its HyperEVM address. */
export const TOKENS = {
  WHYPE: { spot: "@107", perp: "HYPE", addr: "0x5555555555555555555555555555555555555555" },
  UBTC: { spot: "@142", perp: "BTC", addr: "0x9fdbda0a5e284c32744d2f17ee5c74b284993463" },
  UETH: { spot: "@151", perp: "ETH", addr: "0xbe6727b535545c67d5caa73dea54865b92cf7907" },
};
/** Dollar loan assets counted as USDC-like. */
export const STABLES = new Set(["USDC", "USDH", "USDHL", "USDe", "USD₮0", "USDT0", "rUSDC", "beatUSD", "USH", "USR"]);
/** A fall counts as "lenders lose" once loans that are underwater at that price owe more than this. */
export const LOSS_FLOOR_USD = 100_000;

async function post(url, body, fetchImpl = fetch) {
  const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  const j = await r.json();
  if (j?.errors) throw new Error(`${new URL(url).host}: ${j.errors[0]?.message ?? "error"}`);
  return j;
}

const stepOf = (px, sig) => (sig ? 10 ** (Math.floor(Math.log10(px)) - sig + 1) : 0);

/**
 * USD of bids within `loss` of mid on a HyperCore book, read conservatively as the board's recorder does:
 * each precision (full, 4, 3, 2 significant figures) gives a lower bound, the largest is kept; a bucket
 * counts only if its price minus one step is at or above the floor, valued at that lower price.
 */
export async function bookWithin(spotCoin, loss = 0.02, fetchImpl = fetch) {
  const full = await post(HL, { type: "l2Book", coin: spotCoin }, fetchImpl);
  const mid = (+full.levels[0][0].px + +full.levels[1][0].px) / 2;
  let usd = 0;
  for (const sig of [null, 4, 3, 2]) {
    const bk = sig ? await post(HL, { type: "l2Book", coin: spotCoin, nSigFigs: sig }, fetchImpl) : full;
    const [bids, asks] = bk.levels;
    const ub = (+bids[0].px + stepOf(+bids[0].px, sig) + +asks[0].px + stepOf(+asks[0].px, sig)) / 2;
    const floor = (1 - loss) * Math.max(mid, ub);
    let u = 0;
    for (const l of bids) {
      const lo = +l.px - stepOf(+l.px, sig);
      if (lo >= floor) u += lo * +l.sz;
    }
    usd = Math.max(usd, u);
  }
  return { mid, usd, at: new Date(full.time ?? Date.now()).toISOString() };
}

/** Every Morpho loan on HyperEVM that borrows a dollar asset against `addr`, with the price it is liquidated at. */
export async function loans(addr, fetchImpl = fetch) {
  const m = await post(MORPHO, { query: `{ markets(first: 1000, where: {chainId_in: [999]}) { items { marketId lltv collateralAsset { address decimals } loanAsset { symbol } } } }` }, fetchImpl);
  const mk = m.data.markets.items.filter((x) => x.collateralAsset?.address?.toLowerCase() === addr.toLowerCase() && STABLES.has(x.loanAsset?.symbol));
  const meta = Object.fromEntries(mk.map((x) => [x.marketId, { lltv: x.lltv / 1e18, dec: x.collateralAsset.decimals ?? 18 }]));
  const keys = Object.keys(meta);
  const out = [];
  if (!keys.length) return out;
  for (let skip = 0; skip <= 10_000; skip += 500) {
    const p = await post(MORPHO, { query: `{ marketPositions(first: 500, skip: ${skip}, where: { chainId_in: [999], marketUniqueKey_in: ${JSON.stringify(keys)}, borrowShares_gte: 1 }) { pageInfo { countTotal } items { market { marketId } state { borrowAssetsUsd collateral } } } }` }, fetchImpl);
    for (const x of p.data.marketPositions.items) {
      const mm = meta[x.market.marketId];
      if (!(x.state?.collateral > 0) || !mm) continue;
      const tokens = x.state.collateral / 10 ** mm.dec, debt = x.state.borrowAssetsUsd ?? 0;
      // Liquidated once the price falls to debt / (tokens × LLTV).
      out.push({ tokens, debt, lltv: mm.lltv, liqPx: debt / (tokens * mm.lltv) });
    }
    if (skip + 500 >= p.data.marketPositions.pageInfo.countTotal) break;
  }
  return out;
}

/** The worst falls since listing on the perp's daily candles: one day (from the previous close) and one week (from the 7-day high). */
export async function worstFalls(perpCoin, fetchImpl = fetch) {
  const c = await post(HL, { type: "candleSnapshot", req: { coin: perpCoin, interval: "1d", startTime: Date.UTC(2024, 10, 1), endTime: Date.now() } }, fetchImpl);
  const d = c.map((x) => ({ t: x.t, h: +x.h, l: +x.l, c: +x.c }));
  let w = { v: 0, t: 0 }, day = { v: 0, t: 0 };
  for (let i = 1; i < d.length; i++) {
    const hi = Math.max(...d.slice(Math.max(0, i - 7), i).map((x) => x.h));
    if (1 - d[i].l / hi > w.v) w = { v: 1 - d[i].l / hi, t: d[i].t };
    if (1 - d[i].l / d[i - 1].c > day.v) day = { v: 1 - d[i].l / d[i - 1].c, t: d[i].t };
  }
  const f = (x) => ({ fallPct: +(x.v * 100).toFixed(1), date: new Date(x.t).toISOString().slice(0, 10) });
  return { day: f(day), week: f(w), since: d.length ? new Date(d[0].t).toISOString().slice(0, 10) : null };
}

export async function board(url = BOARD, fetchImpl = fetch) {
  const r = await fetchImpl(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(`board.json answered ${r.status}`);
  return r.json();
}

/**
 * Pure: given loans, a price and what the bids take at a time, the WHYPE put up for sale at each fall,
 * the fall where that first exceeds the bids (the cliff) and the fall where lenders start losing.
 */
export function ladder(ls, price, take, refills = {}, falls = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5]) {
  const forSale = (d) => ls.filter((x) => x.liqPx >= price * (1 - d)).reduce((a, x) => a + x.tokens, 0) * price * (1 - d);
  const shortfall = (d) => ls.reduce((a, x) => a + Math.max(0, x.debt - x.tokens * price * (1 - d)), 0);
  const time = (usd, k) => (k ? (usd <= take ? 0 : usd / (take * k)) : null);
  let cliff = null, lossAt = null;
  for (let i = 1; i <= 90; i++) {
    if (cliff === null && forSale(i / 100) > take) cliff = i;
    if (lossAt === null && shortfall(i / 100) > LOSS_FLOOR_USD) lossAt = i;
  }
  return {
    cliffPct: cliff,
    forSaleAtCliffUsd: cliff === null ? null : forSale(cliff / 100),
    lossStartsPct: lossAt,
    alreadyLiquidatableUsd: forSale(0),
    rows: falls.map((d) => {
      const s = forSale(d);
      return { fallPct: Math.round(d * 100), price: price * (1 - d), forSaleUsd: s, shortfallUsd: shortfall(d), daysToSellTodayPace: time(s, refills.today), daysToSellCrashPace: time(s, refills.crash) };
    }),
  };
}

/** Everything the board shows live for one collateral. `b` is board.json, fetched if not given. */
export async function snapshot(token = "WHYPE", { b = null, fetchImpl = fetch, falls } = {}) {
  const t = TOKENS[token];
  if (!t) throw new Error(`unknown token ${token}; one of ${Object.keys(TOKENS).join(", ")}`);
  b ??= await board(BOARD, fetchImpl);
  const row = b.rows.find((r) => r.token === token);
  const [book, ls, worst] = await Promise.all([bookWithin(t.spot, 0.02, fetchImpl), loans(t.addr, fetchImpl), worstFalls(t.perp, fetchImpl)]);
  const dex = row?.width?.latest?.dex2 ?? row?.width?.thinnest?.dex2 ?? 0;
  const take = book.usd + dex;
  const refills = { today: b.refill?.refillsPerDay ?? null, crash: b.crashDay?.refills?.[token] ?? null };
  const lad = ladder(ls, book.mid, take, refills, falls);
  const usualBook = row?.width?.bookMedian ?? null;
  const ratio = usualBook ? book.usd / usualBook : null;
  const warn = (ratio !== null && ratio < 0.5) || (lad.cliffPct !== null && lad.cliffPct <= 10) || lad.alreadyLiquidatableUsd > 10_000;
  return {
    token, at: new Date().toISOString(), price: book.mid,
    bids: { hypercoreBookUsd: book.usd, hyperevmDexUsd: dex, dexFrom: row?.width?.latest?.at ?? null, takeAtOnceUsd: take, withinPct: 2, usualBookUsd: usualBook, bookVsUsual: ratio },
    loans: { count: ls.length, debtUsd: ls.reduce((a, x) => a + x.debt, 0), collateralUsd: ls.reduce((a, x) => a + x.tokens, 0) * book.mid },
    refillsPerDay: refills,
    ...lad,
    worstFalls: worst,
    status: warn ? "warning" : "calm",
    units: { "*Usd": "US dollars", "*Pct": "percent fall in the collateral's price from now", price: "US dollars per token", "daysTo*": "days", at: "UTC" },
    freshness: { price: "live", hypercoreBook: "live", loans: "live", hyperevmDex: `daily, last read ${row?.width?.latest?.at ?? "unknown"}`, refillsPerDay: `daily, board built ${b.builtAt}` },
    caveats: [
      "A reading of public data, not advice.",
      "The bids are today's; in a real fall they are usually thinner, so the cliff and loss lines are optimistic.",
      "A loan is counted as liquidated in full at the price where its debt reaches its market's LLTV.",
      "lossStartsPct counts as if nothing had been sold by then: the worst case for that fall.",
      "The crash pace comes from perp books on 2025-10-10; spot books were not measured.",
    ],
    sources: { hyperliquid: HL, morpho: MORPHO, board: BOARD, boardBuiltAt: b.builtAt, page: "https://psyto.github.io/bidwall-board/" },
  };
}
