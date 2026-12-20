import { test } from "node:test";
import assert from "node:assert/strict";
import { episodes, refillsPerDay, type Point } from "../build/refill.ts";

// 200 minutes at $1M, then the given widths minute by minute.
const series = (...tail: number[]): Point[] => [
  ...Array.from({ length: 200 }, (_, t) => ({ t, w: 1e6 })),
  ...tail.map((w, k) => ({ t: 200 + k, w })),
];

test("a thin stretch is one episode, timed from its start to 90% of the baseline", () => {
  const e = episodes(series(300e3, 200e3, 600e3, 800e3, 950e3, 1e6));
  assert.equal(e.length, 1);
  assert.deepEqual(e[0], { start: 200, baseline: 1e6, low: 200e3, minutesToHalf: 2, minutesBack: 4, censored: false });
});

test("a dip that stays above half the baseline is not an episode", () => {
  assert.equal(episodes(series(510e3, 600e3, 1e6)).length, 0);
});

test("no episode before there is enough history for a baseline", () => {
  const s: Point[] = [{ t: 0, w: 1e6 }, { t: 1, w: 1 }, { t: 2, w: 1e6 }];
  assert.equal(episodes(s).length, 0);
});

test("data ending, or a gap, before the book is back leaves the episode open", () => {
  const atEnd = episodes(series(100e3, 200e3, 300e3));
  assert.equal(atEnd.length, 1);
  assert.equal(atEnd[0].censored, true);
  assert.equal(atEnd[0].minutesBack, 2);
  const s = series(100e3, 200e3);
  s.push({ t: 230, w: 1e6 }); // 28 minutes missing
  const gap = episodes(s);
  assert.equal(gap[0].censored, true);
  assert.equal(gap[0].minutesBack, 1);
});

test("two separate thin stretches are two episodes", () => {
  assert.equal(episodes(series(100e3, 1e6, 1e6, 100e3, 1e6)).length, 2);
});

test("refills a day come from the slowest episode over all books, capped at 24", () => {
  const fast = episodes(series(100e3, 1e6))[0]; // 1 minute
  const slow = { ...fast, minutesBack: 120 };
  assert.equal(refillsPerDay([fast, slow])!.refills, 12);
  assert.equal(refillsPerDay([slow])!.slowest, slow);
  assert.equal(refillsPerDay([fast])!.refills, 24);
  assert.equal(refillsPerDay([]), null);
});
