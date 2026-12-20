// How fast HyperCore's spot bids come back after they thin out. Pure, no I/O.
//
// An episode starts at a minute whose book width (within 2%) is under `thin` × the baseline,
// the median of the previous `baselineMinutes` (at least `minBaseline` minutes of data). It ends
// at the first later minute back at `back` × that same baseline. Time to come back is counted
// from the start. A gap of more than `maxGapMinutes` in the data, or the end of the data, before
// the book is back leaves the episode open ("censored"): the time so far is a lower bound.
//
// What it measures: bids that went away and came back. In the first recordings the price did not
// move while the depth fell, so these were quotes pulled, not a sale eating the book. Whether
// bids come back as fast after a liquidation sells into them is not measured here.

export type Point = { t: number; w: number }; // minutes since epoch, USD width

export type Episode = {
  start: number; // minutes since epoch
  baseline: number;
  low: number;
  minutesToHalf: number | null; // first minute back at 50% of baseline (null: not yet)
  minutesBack: number; // to `back` × baseline, or so far if censored
  censored: boolean;
};

export type Opts = { thin: number; back: number; baselineMinutes: number; minBaseline: number; maxGapMinutes: number };
export const DEFAULT_OPTS: Opts = { thin: 0.5, back: 0.9, baselineMinutes: 360, minBaseline: 120, maxGapMinutes: 5 };

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function episodes(points: Point[], o: Opts = DEFAULT_OPTS): Episode[] {
  const s = [...points].sort((a, b) => a.t - b.t);
  const out: Episode[] = [];
  let lo = 0; // first index inside the baseline window
  let i = 0;
  while (i < s.length) {
    const { t, w } = s[i];
    while (s[lo].t < t - o.baselineMinutes) lo++;
    const prev = s.slice(lo, i).map((p) => p.w);
    if (prev.length < o.minBaseline) { i++; continue; }
    const base = median(prev);
    if (w >= o.thin * base) { i++; continue; }
    let low = w;
    let half: number | null = null;
    let j = i + 1;
    let censored = true;
    let end = t;
    for (; j < s.length; j++) {
      if (s[j].t - s[j - 1].t > o.maxGapMinutes) break; // open: data missing before it came back
      end = s[j].t;
      if (half === null && s[j].w >= 0.5 * base) half = s[j].t - t;
      if (s[j].w >= o.back * base) { censored = false; break; }
      low = Math.min(low, s[j].w);
    }
    out.push({ start: t, baseline: base, low, minutesToHalf: half, minutesBack: end - t, censored });
    i = censored ? j : j + 1;
  }
  return out;
}

/**
 * Refills a day if the bids come back as slowly as in the slowest episode, open ones counted
 * with the time so far (which makes the estimate an upper bound for them; see `censored`).
 * Several books thinned in the same minute, so one maker likely quotes several of them: the
 * slowest episode over all books is used for every book. Capped at `cap` (24, the most bidwall's
 * risk settings accept until refills after a sale are measured). Null with no episode at all.
 */
export function refillsPerDay(all: Episode[], cap = 24): { refills: number; slowest: Episode } | null {
  if (!all.length) return null;
  const slowest = all.reduce((a, e) => (e.minutesBack > a.minutesBack ? e : a));
  const minutes = Math.max(1, slowest.minutesBack);
  return { refills: Math.min(cap, 1440 / minutes), slowest };
}
