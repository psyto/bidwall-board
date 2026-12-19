import { test } from "node:test";
import assert from "node:assert/strict";
import { dexWidth, widthsFromRow } from "../build/widths.ts";
import { buildRow, lend, type MorphoMarket } from "../build/board.ts";
import type { Bar } from "../lib/sellable/engine/model.ts";

const q = (usdAtMid: number, lossBps: number) => ({ usdAtMid, lossBps });
const ladder = (...quotes: any[]) => ({ name: "WHYPE", complete: true, quotes });

test("dexWidth walks up from the $100 reference and stops at the first size over budget", () => {
  assert.equal(dexWidth(ladder(q(100, 0), q(250_000, 10), q(500_000, 150), q(1_000_000, 250), q(2_000_000, 100))), 500_000);
  assert.equal(dexWidth(ladder(q(100, 0), q(250_000, 201))), 0);
  assert.equal(dexWidth(ladder(q(100, 0), q(250_000, 200))), 250_000);
});

test("dexWidth refuses an unusable ladder and never counts past a gap", () => {
  assert.equal(dexWidth({ ...ladder(q(100, 0), q(250_000, 1)), complete: false }), null);
  assert.equal(dexWidth(ladder(q(250_000, 0))), null);
  assert.equal(dexWidth(ladder()), null);
  assert.equal(dexWidth(undefined), null);
  // a missing size (out of order) or a non-number loss ends the walk
  assert.equal(dexWidth(ladder(q(100, 0), q(500_000, 1), q(250_000, 1))), 500_000);
  assert.equal(dexWidth(ladder(q(100, 0), q(250_000, 1), { usdAtMid: 500_000, lossBps: null }, q(1_000_000, 1))), 250_000);
});

const book = (name: string, within: Record<string, string>, extra: any = {}) => ({
  name,
  market: "spot",
  complete: true,
  errors: [],
  within: Object.fromEntries(Object.entries(within).map(([k, usd]) => [k, { usd }])),
  ...extra,
});

test("widthsFromRow: combined = book within 2% + DEX within 2%; a bad book or ladder gives null", () => {
  const row = {
    at: "2026-12-19T10:00:00.000Z",
    rows: [
      book("HYPE/USDC", { "200": "1000", "500": "3000" }),
      book("UBTC/USDC", { "200": "10", "500": "20" }, { complete: false }),
      book("UETH/USDC", { "200": "5", "500": "6" }, { errors: ["x"] }),
      book("HYPE", { "200": "999999", "500": "999999" }, { market: "perp" }),
    ],
    dex: [ladder(q(100, 0), q(250_000, 50)), { ...ladder(q(100, 0)), name: "UBTC" }],
  };
  const w = widthsFromRow(row).widths;
  assert.deepEqual(w.WHYPE, { book: 3000, book2: 1000, dex2: 250_000, combined: 251_000 });
  assert.equal(w.UBTC.book, null);
  assert.equal(w.UBTC.combined, null);
  assert.equal(w.UETH.book, null);
  assert.equal(w.UETH.dex2, null);
});

// Flat-ish synthetic prices: 5-minute bars over a week and a year of daily bars.
function bars(n: number, step: number, wiggle: number): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const c = 100 * (1 + wiggle * Math.sin(i * 1.7));
    out.push([i * step, c, c * 1.01, c * 0.97, c, 1e6]);
  }
  return out;
}
const b5 = bars(2016, 300, 0.002);
const d1 = bars(366, 86400, 0.03);

test("refilling k times a day equals a k times wider exit once a day", () => {
  const a = lend(10e6, 1e6, 24, b5, d1);
  const b = lend(10e6, 24e6, 1, b5, d1);
  assert.equal(a.ltv, b.ltv);
  assert.ok(a.ltv > lend(10e6, 1e6, 1, b5, d1).ltv);
});

test("buildRow counts only dollar loans against this token, and the gap uses the largest market", () => {
  const m = (coll: string, loan: string, lltv: string, usd: number): MorphoMarket => ({
    marketId: coll + loan + lltv,
    lltv,
    collateralAsset: { symbol: "x", address: coll },
    loanAsset: { symbol: loan, address: "0x1" },
    state: { collateralAssetsUsd: usd, borrowAssetsUsd: usd / 2 },
  });
  const W = "0x5555555555555555555555555555555555555555";
  const markets = [
    m(W, "USDC", "770000000000000000", 10e6),
    m(W, "USD₮0", "625000000000000000", 5e6),
    m(W, "WHYPE", "980000000000000000", 50e6), // not a dollar loan
    m("0x9fdbda0a5e284c32744d2f17ee5c74b284993463", "USDC", "860000000000000000", 7e6), // other token
  ];
  const minute = (at: string, combined: number) => ({
    at,
    widths: {
      WHYPE: { book: combined, book2: combined / 2, dex2: combined / 2, combined },
      UBTC: { book: null, book2: null, dex2: null, combined: null },
      UETH: { book: null, book2: null, dex2: null, combined: null },
    },
  });
  const r = buildRow("WHYPE", [minute("2026-12-19T02:00", 3e6), minute("2026-12-19T01:00", 1e6), minute("2026-12-19T03:00", 2e6)], markets, b5, d1);
  assert.equal(r.morpho.capUsd, 15e6);
  assert.deepEqual(r.morpho.largest, { loan: "USDC", lltv: 0.77, collateralUsd: 10e6 });
  assert.equal(r.width.thinnest!.combined, 1e6);
  assert.equal(r.width.latest!.at, "2026-12-19T03:00");
  assert.equal(r.width.median, 2e6);
  assert.equal(r.ltv!.thinnest[0].ltv, lend(15e6, 1e6, 1, b5, d1).ltv);
  assert.equal(r.gap, r.ltv!.thinnest[0].ltv - 0.77);
  assert.deepEqual(r.series.map((s) => s[0]), ["2026-12-19T01:00", "2026-12-19T02:00", "2026-12-19T03:00"]);
});

test("no markets or no widths: no LTV and no gap", () => {
  const r = buildRow("UETH", [], [], b5, d1);
  assert.equal(r.ltv, null);
  assert.equal(r.gap, null);
});
