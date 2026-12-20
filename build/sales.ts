// What a sale does to the bids, and how fast they come back. Pure, no I/O.
//
// Sales come from Hyperliquid's public fill archive (build/fills.ts): a taker fill with side "A"
// is a sale. Each sale is put between the two minute readings around it, so for every reading k
// the USD sold since reading k−1 is known. A sale "counts" when it was at least `minShare` of the
// bids within 2% at reading k−1. It is back when a later reading holds `back` × the reference
// again: the lower of the bids at reading k−1 and their median over the `baselineMinutes` before,
// so a sale just after a brief peak is measured against the usual depth, not the peak.
// Minutes are counted from reading k−1, so "back at reading k" means within about a minute.
//
// Minute readings cannot see inside the minute: bids eaten and replaced within it look untouched.
// So a sale that "did not dent the book" may have been met by new bids within seconds, which is
// what refill means here; the reading says only that it happened within the minute.

import { TOKENS, type Minute, type Token } from "./widths.ts";

/** Per reading `at`, USD sold by takers since the reading before. */
export type Sold = Record<string, Partial<Record<Token, number>>>;

/** Trades as [ms, token, usd] (sales only), assigned to the reading that follows them. */
export function assign(minutes: Minute[], sales: [number, Token, number][]): Sold {
  const ts = minutes.map((m) => Date.parse(m.at));
  const out: Sold = {};
  for (const [t, tok, usd] of sales) {
    // first reading at or after t; a sale before the first reading or after the last has none
    let lo = 0, hi = ts.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ts[mid] < t) lo = mid + 1; else hi = mid; }
    if (lo === 0 || lo === ts.length) continue;
    const at = minutes[lo].at;
    const row = (out[at] ??= {});
    row[tok] = (row[tok] ?? 0) + usd;
  }
  return out;
}

export type SaleEvent = {
  at: string; // the reading just after the sale
  sold: number;
  before: number; // bids within 2% at the reading before
  usual: number; // their median over the baseline window before (before itself if none)
  reference: number; // min(before, usual): what "back" is measured against
  after: number; // at the reading after
  low: number; // lowest until back (or the end)
  share: number; // sold / before
  minutesBack: number | null; // from the reading before to the first reading back; null if never
  censored: boolean; // data ended or had a gap before it was back
};

export type SaleOpts = { minShare: number; back: number; maxGapMinutes: number; baselineMinutes: number };
export const SALE_OPTS: SaleOpts = { minShare: 0.1, back: 0.9, maxGapMinutes: 5, baselineMinutes: 360 };

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function saleEvents(minutes: Minute[], sold: Sold, token: Token, o: SaleOpts = SALE_OPTS): SaleEvent[] {
  const out: SaleEvent[] = [];
  const t = (k: number) => Date.parse(minutes[k].at) / 60_000;
  const w = (k: number) => minutes[k].widths[token].book2;
  for (let k = 1; k < minutes.length; k++) {
    const s = sold[minutes[k].at]?.[token] ?? 0;
    const before = w(k - 1);
    const after = w(k);
    if (before === null || after === null || before <= 0 || s < o.minShare * before) continue;
    if (t(k) - t(k - 1) > o.maxGapMinutes) continue; // a gap: the sale's "before" is not just before
    const window: number[] = [];
    for (let j = k - 1; j >= 0 && t(j) >= t(k - 1) - o.baselineMinutes; j--) { const v = w(j); if (v !== null) window.push(v); }
    const usual = median(window);
    const reference = Math.min(before, usual);
    let low = after;
    let back: number | null = null;
    let censored = true;
    for (let j = k; j < minutes.length; j++) {
      if (j > k && t(j) - t(j - 1) > o.maxGapMinutes) break;
      const v = w(j);
      if (v === null) break;
      if (v >= o.back * reference) { back = t(j) - t(k - 1); censored = false; break; }
      low = Math.min(low, v);
    }
    out.push({ at: minutes[k].at, sold: s, before, usual, reference, after, low, share: s / before, minutesBack: back, censored });
  }
  return out;
}

export const ALL_TOKENS: Token[] = TOKENS.map((x) => x.token);
