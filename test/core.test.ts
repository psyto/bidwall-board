import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ladder } from "../pkg/src/core.js";

test("the page serves the same core.js the npm package ships", () => {
  assert.equal(readFileSync("site/core.js", "utf8"), readFileSync("pkg/src/core.js", "utf8"), "run: npm run core");
});

test("ladder: the cliff is the first fall whose liquidations outgrow the bids, losses start where loans go underwater", () => {
  // Two loans at price 100: 10 tokens owing 700 at LLTV 0.77 (liquidated at 90.9), 50 tokens owing 2500 at 0.625 (at 80).
  const ls = [
    { tokens: 10, debt: 700, lltv: 0.77, liqPx: 700 / (10 * 0.77) },
    { tokens: 50, debt: 2500, lltv: 0.625, liqPx: 2500 / (50 * 0.625) },
  ];
  const r = ladder(ls, 100, 2000, { today: 10, crash: 2 }, [0.1, 0.2]);
  assert.equal(r.rows[0].forSaleUsd, 10 * 90); // only the first loan at −10%
  assert.equal(r.rows[0].daysToSellTodayPace, 0); // 900 < 2000: at once
  assert.equal(r.rows[1].forSaleUsd, 60 * 80); // both at −20%
  assert.equal(r.rows[1].daysToSellCrashPace, 4800 / (2000 * 2));
  assert.equal(r.cliffPct, 20);
  assert.equal(r.lossStartsPct, null); // shortfall never passes $100K on loans this small
  const big = ladder(ls.map((x) => ({ ...x, tokens: x.tokens * 1e4, debt: x.debt * 1e4 })), 100, 2e7, {});
  // 100k tokens owing 7M go underwater below 70; the shortfall passes 100K once 7M − 100k × price > 100K: below 69, a 31% fall.
  assert.equal(big.lossStartsPct, 31);
});
