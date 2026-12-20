import { test } from "node:test";
import assert from "node:assert/strict";
import { assign, saleEvents } from "../build/sales.ts";
import type { Minute } from "../build/widths.ts";

const at = (min: number) => new Date(Date.UTC(2026, 11, 19, 0, min, 50)).toISOString();
const ms = (min: number, sec: number) => Date.UTC(2026, 11, 19, 0, min, sec);
const minutes = (...book2: (number | null)[]): Minute[] =>
  book2.map((w, i) => ({
    at: at(i),
    widths: {
      WHYPE: { book: w, book2: w, dex2: 0, combined: w },
      UBTC: { book: null, book2: null, dex2: null, combined: null },
      UETH: { book: null, book2: null, dex2: null, combined: null },
    },
  }));

test("assign puts each sale on the reading after it, and drops those outside the readings", () => {
  const m = minutes(1, 1, 1);
  const s = assign(m, [
    [ms(0, 51), "WHYPE", 10], // after reading 0 -> reading 1
    [ms(1, 50), "WHYPE", 5], // exactly at reading 1 -> reading 1
    [ms(1, 51), "UBTC", 7], // -> reading 2
    [ms(0, 10), "WHYPE", 99], // before the first reading
    [ms(2, 51), "WHYPE", 99], // after the last
  ]);
  assert.deepEqual(s, { [at(1)]: { WHYPE: 15 }, [at(2)]: { UBTC: 7 } });
});

test("a sale of at least 10% of the bids before is an event; back when 90% of them return", () => {
  const m = minutes(1000, 700, 850, 950, 1000);
  const e = saleEvents(m, { [at(1)]: { WHYPE: 300 } }, "WHYPE");
  assert.equal(e.length, 1);
  assert.deepEqual(e[0], { at: at(1), sold: 300, before: 1000, usual: 1000, reference: 1000, after: 700, low: 700, share: 0.3, minutesBack: 3, censored: false });
});

test("a book not dented by the next reading is back within a minute; small sales are not events", () => {
  const m = minutes(1000, 1200, 1000);
  assert.equal(saleEvents(m, { [at(1)]: { WHYPE: 300 } }, "WHYPE")[0].minutesBack, 1);
  assert.equal(saleEvents(m, { [at(1)]: { WHYPE: 99 } }, "WHYPE").length, 0);
});

test("never back before the data ends, or a missing reading, leaves the event open", () => {
  const open = saleEvents(minutes(1000, 500, 600), { [at(1)]: { WHYPE: 300 } }, "WHYPE")[0];
  assert.equal(open.censored, true);
  assert.equal(open.minutesBack, null);
  assert.equal(open.low, 500);
  const gap = saleEvents(minutes(1000, 500, null, 1000), { [at(1)]: { WHYPE: 300 } }, "WHYPE")[0];
  assert.equal(gap.censored, true);
});

test("after a brief peak, back means back to the usual depth, not to the peak", () => {
  // usual 1000, a one-minute peak of 1500, a sale, then the book settles at 950
  const m = minutes(1000, 1000, 1000, 1500, 900, 950, 950);
  const e = saleEvents(m, { [at(4)]: { WHYPE: 400 } }, "WHYPE")[0];
  assert.equal(e.before, 1500);
  assert.equal(e.usual, 1000);
  assert.equal(e.reference, 1000);
  assert.equal(e.minutesBack, 1); // 900 is already 90% of 1000
});
