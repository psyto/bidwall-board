// bidwall-board core: how far a HyperEVM collateral can fall before Morpho's USDC lenders lose,
// read live from Hyperliquid's info API and from HyperEVM itself (Morpho's contract, through a public
// RPC), plus the board's daily build (exit widths, refill rates, and the list of Morpho borrowers). Plain ESM with fetch: the same file runs in the board's page and in Node.
// No keys, no server of ours.

export const HL = "https://api.hyperliquid.xyz/info";
export const BOARD = "https://psyto.github.io/bidwall-board/board.json";
/** Morpho on HyperEVM, read on chain. Morpho's API is not used: its terms bar extracting a substantial
 *  part of its database. */
export const MORPHO = "0x68e37dE8d93d3496ae143F2E900490f6280C57cD";
/** Public HyperEVM RPCs that serve logs over long ranges, batches and browsers; tried in order. */
export const EVM_RPCS = ["https://rpc.purroofgroup.com", "https://rpc.hyperlend.finance"];
/** Markets and their borrowers, rebuilt daily from Morpho's logs (build/morpho.ts). */
export const MORPHO_INDEX = "https://psyto.github.io/bidwall-board/morpho.json";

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

// ---- Morpho on HyperEVM, from the chain ----

const T_CREATE = "0xac4b2400f169220b0c0afdde7a0b32e775ba727ea1cb30b35f935cdaab8683ac"; // CreateMarket(bytes32,(address,address,address,address,uint256))
const T_BORROW = "0x570954540bed6b1304a87dfe815a5eda4a648f7097a16240dcd85c9b5fd42a43"; // Borrow(bytes32,address,address,address,uint256,uint256): onBehalf is topic 2
const T_COLLATERAL = "0xa3b9472a1399e17e123f3c2e6586c23e504184d504de59cdaa2b375e880c6184"; // SupplyCollateral(bytes32,address,address,uint256): onBehalf is topic 3
const SEL = { position: "0x93c52062", market: "0x5c60e39a", decimals: "0x313ce567", symbol: "0x95d89b41" };
const LOG_SPAN = 100_000;
const word = (h, i) => BigInt("0x" + h.slice(2 + i * 64, 2 + (i + 1) * 64));
const addrAt = (h, i) => "0x" + h.slice(2 + i * 64 + 24, 2 + (i + 1) * 64);
const str = (h) => (h && h.length >= 130 ? new TextDecoder().decode(Uint8Array.from(h.slice(130, 130 + Number(word(h, 1)) * 2).match(/../g) ?? [], (b) => parseInt(b, 16))) : "");

/** JSON-RPC to HyperEVM: one request or a batch, trying each public RPC in turn. */
export async function evm(body, fetchImpl = fetch) {
  let last;
  for (const url of EVM_RPCS) {
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const j = await r.json();
        if (Array.isArray(body) ? Array.isArray(j) : !j.error) return Array.isArray(j) ? j.sort((a, b) => a.id - b.id).map((x) => x.result ?? null) : j.result;
        last = new Error(`${new URL(url).host}: ${j.error?.message ?? r.status}`);
      } catch (e) { last = e; }
      await new Promise((g) => setTimeout(g, 500 * (i + 1)));
    }
  }
  throw last;
}
const rpc = (method, params, f) => evm({ jsonrpc: "2.0", id: 1, method, params }, f);
async function ethCalls(list, f) {
  const out = [];
  for (let i = 0; i < list.length; i += 100) out.push(...(await evm(list.slice(i, i + 100).map(([to, data], k) => ({ jsonrpc: "2.0", id: k, method: "eth_call", params: [{ to, data }, "latest"] })), f)));
  return out;
}

/**
 * Morpho markets against the covered collateral with a dollar loan asset, and every account that has
 * posted collateral or borrowed in them, from CreateMarket, SupplyCollateral and Borrow logs after
 * `ix.to` up to `to`, added to `ix`.
 * The daily build runs it from Morpho's deployment; a live reading runs it for the blocks since.
 */
export async function morphoIndex(ix, to, fetchImpl = fetch) {
  const covered = new Set(Object.values(TOKENS).map((t) => t.addr.toLowerCase()));
  const fresh = [];
  for (let b = ix.to + 1; b <= to; b += LOG_SPAN) {
    const e = Math.min(to, b + LOG_SPAN - 1);
    const logs = await rpc("eth_getLogs", [{ address: MORPHO, fromBlock: "0x" + b.toString(16), toBlock: "0x" + e.toString(16), topics: [[T_CREATE, T_BORROW, T_COLLATERAL]] }], fetchImpl);
    for (const l of logs) {
      const id = l.topics[1];
      if (l.topics[0] === T_CREATE) {
        const loan = addrAt(l.data, 0), collateral = addrAt(l.data, 1);
        if (covered.has(collateral.toLowerCase())) { ix.markets[id] = { loan, collateral, lltv: Number(word(l.data, 4)) / 1e18 }; fresh.push(id); }
      } else if (ix.markets[id]) {
        const who = "0x" + l.topics[l.topics[0] === T_BORROW ? 2 : 3].slice(26);
        (ix.accounts[id] ??= []).includes(who) || ix.accounts[id].push(who);
      }
    }
  }
  ix.to = to;
  // symbols and decimals of new markets' tokens; markets lending a non-dollar asset are dropped
  if (fresh.length) {
    const toks = [...new Set(fresh.flatMap((id) => [ix.markets[id].loan, ix.markets[id].collateral]))];
    const r = await ethCalls(toks.flatMap((t) => [[t, SEL.symbol], [t, SEL.decimals]]), fetchImpl);
    const meta = Object.fromEntries(toks.map((t, i) => [t, { symbol: str(r[2 * i]), dec: r[2 * i + 1] ? Number(word(r[2 * i + 1], 0)) : 18 }]));
    for (const id of fresh) {
      const m = ix.markets[id];
      Object.assign(m, { loanSymbol: meta[m.loan].symbol, loanDec: meta[m.loan].dec, colDec: meta[m.collateral].dec });
      if (!STABLES.has(m.loanSymbol)) { delete ix.markets[id]; delete ix.accounts[id]; }
    }
  }
  return ix;
}

/** Each covered market now: its totals and every account's position, read with eth_call. */
async function positions(ix, ids, fetchImpl) {
  const mk = await ethCalls(ids.map((id) => [MORPHO, SEL.market + id.slice(2)]), fetchImpl);
  const out = [];
  for (const [k, id] of ids.entries()) {
    if (!mk[k]) continue;
    const m = ix.markets[id], who = ix.accounts[id] ?? [], tba = word(mk[k], 2), tbs = word(mk[k], 3);
    const pos = await ethCalls(who.map((w) => [MORPHO, SEL.position + id.slice(2) + w.slice(2).padStart(64, "0")]), fetchImpl);
    const each = pos.filter(Boolean).map((p) => {
      const shares = word(p, 1), col = word(p, 2);
      // debt rounds up with Morpho's virtual assets (1) and shares (1e6), as SharesMathLib.toAssetsUp
      const debt = shares === 0n ? 0 : Number((shares * (tba + 1n) + tbs + 1_000_000n - 1n) / (tbs + 1_000_000n)) / 10 ** m.loanDec;
      return { tokens: Number(col) / 10 ** m.colDec, debt };
    });
    out.push({ id, m, borrowedUsd: Number(tba) / 10 ** m.loanDec, each });
  }
  return out;
}
async function freshIndex(ix, fetchImpl) {
  ix ??= await (await fetchImpl(MORPHO_INDEX)).json();
  const head = Number(await rpc("eth_blockNumber", [], fetchImpl));
  if (head > ix.to) await morphoIndex(ix, head, fetchImpl); // accounts since the daily build
  return ix;
}

/** Every Morpho loan on HyperEVM that borrows a dollar asset against `addr`, with the price it is liquidated at. */
export async function loans(addr, fetchImpl = fetch, ix = null) {
  ix = await freshIndex(ix, fetchImpl);
  const ids = Object.keys(ix.markets).filter((id) => ix.markets[id].collateral.toLowerCase() === addr.toLowerCase());
  const out = [];
  for (const { m, each } of await positions(ix, ids, fetchImpl))
    for (const { tokens, debt } of each)
      // Liquidated once the price falls to debt / (tokens × LLTV).
      if (tokens > 0 && debt > 0) out.push({ tokens, debt, lltv: m.lltv, liqPx: debt / (tokens * m.lltv) });
  return out;
}

/** Covered markets with their totals, in the shape the daily build uses: collateral posted (tokens) and
 *  dollars lent, per market. */
export async function morphoMarkets(fetchImpl = fetch, ix = null) {
  ix = await freshIndex(ix, fetchImpl);
  const sym = Object.fromEntries(Object.entries(TOKENS).map(([k, t]) => [t.addr.toLowerCase(), k]));
  return (await positions(ix, Object.keys(ix.markets), fetchImpl)).map(({ id, m, borrowedUsd, each }) => ({
    marketId: id, lltv: m.lltv, collateral: sym[m.collateral.toLowerCase()], loan: m.loanSymbol,
    collateralTokens: each.reduce((a, x) => a + x.tokens, 0), borrowedUsd,
  }));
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
    sources: { hyperliquid: HL, morpho: `HyperEVM ${MORPHO} (${EVM_RPCS[0]})`, board: BOARD, boardBuiltAt: b.builtAt, page: "https://psyto.github.io/bidwall-board/" },
  };
}
