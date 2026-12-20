// The board: for each collateral, the LTV its exit supports next to the LLTVs Morpho lenders on
// HyperEVM use. Pure, no I/O. The LTV is Sellable's lending model (lib/sellable, tag v0.1.0,
// engine/model.ts), fed by HyperCore's spot book and HyperEVM DEX quotes instead of Solana pools.

import { lendingLtv, DEFAULT_PARAMS, type Bar } from "../lib/sellable/engine/model.ts";
import { TOKENS, type Minute, type Token } from "./widths.ts";

export type MorphoMarket = {
  marketId: string;
  lltv: string; // 18 decimals
  collateralAsset: { symbol: string; address: string } | null;
  loanAsset: { symbol: string; address: string } | null;
  state: { collateralAssetsUsd: number | null; borrowAssetsUsd: number | null } | null;
};

/** Loan assets counted as dollars. A market lending HYPE against HYPE is not a dollar loan. */
export const STABLES = new Set(["USDC", "USDH", "USDHL", "USDe", "USD₮0", "USDT0", "rUSDC", "beatUSD", "USH", "USR"]);

export type Candle = { t: number; o: string; h: string; l: string; c: string; v: string };

export function toBars(candles: Candle[]): Bar[] {
  return candles.map((k) => {
    const c = Number(k.c);
    return [Math.floor(k.t / 1000), Number(k.o), Number(k.h), Number(k.l), c, Number(k.v) * c];
  });
}

export type Lend = { refills: number; width: number; ltv: number; days: number; ltvVol: number; ltvCrash: number; sigmaDaily: number; crash: number };

/**
 * Sellable's LTV for a cap of `capUsd` sold through `widthUsd`, refilled `refills` times a day.
 * v0.1.0 assumes one refill a day; selling through a width refilled k times a day takes as long
 * as selling through k times the width once a day, so the width passed in is scaled.
 * Workaround until psyto/sellable takes refillsPerDay as a parameter (see README).
 * The Solana-only hard stops (mint/freeze authority, holder share) do not apply to these tokens
 * and are passed as clear.
 */
export function lend(capUsd: number, widthUsd: number, refills: number, bars5m: Bar[], daily: Bar[]): Lend {
  const r = lendingLtv(
    {
      pools: [],
      bars5m,
      cohort: [daily],
      mintAuthority: false,
      freezeAuthority: false,
      top10Share: 0,
      routerExitUsd: widthUsd * refills,
    },
    capUsd,
    DEFAULT_PARAMS
  );
  return { refills, width: widthUsd, ltv: r.ltv, days: r.days, ltvVol: r.ltvVol, ltvCrash: r.ltvCrash, sigmaDaily: r.sigmaDaily, crash: r.crash };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export type Row = {
  token: Token;
  book: string;
  morpho: {
    capUsd: number; // collateral posted in dollar-loan markets
    borrowedUsd: number;
    markets: { loan: string; lltv: number; collateralUsd: number }[];
    largest: { loan: string; lltv: number; collateralUsd: number } | null;
  };
  minutes: number; // minutes with a usable combined width
  width: {
    latest: { at: string; combined: number; book: number | null; dex2: number; book2: number } | null;
    thinnest: { at: string; combined: number; book: number | null; dex2: number; book2: number } | null;
    median: number | null;
    bookMedian: number | null; // HyperCore's book within 2% alone, median minute (for "thinner than usual" on the page)
    bookThinnest: number | null; // the 5% book alone, thinnest minute
  };
  ltv: {
    thinnest: Lend[]; // combined width at its thinnest minute, refills 1 and 24
    latest: Lend[];
    bookOnlyThinnest: Lend[]; // the spot book alone (what a contract reading only HyperCore sees)
    measured: Lend | null; // combined width at its thinnest minute, at the measured refill rate
    crashDay: Lend | null; // the same, at the refill rate of the 2025-10-10 crash (CRASH_DAY)
  } | null;
  gap: number | null; // ltv.thinnest at 1 refill a day minus the largest market's LLTV
  gapMeasured: number | null; // the same at the measured refill rate
  series: [string, number][]; // combined width per minute, for the chart
};

/**
 * How fast books came back on the 2025-10-10 crash: 90% of the pre-crash depth within 2% took 7.7 h on
 * HYPE's perp book and 11.5 h on BTC's (Hyperliquid's own S3 archive holds perp books only; spot books are sold by Tardis and 0xArchive, not used yet).
 * Rounded down to whole refills a day. No figure for ETH yet.
 */
export const CRASH_DAY = { date: "2025-10-10", hoursBack: { WHYPE: 7.7, UBTC: 11.5 }, refills: { WHYPE: 3, UBTC: 2 } as Partial<Record<Token, number>> };

export function buildRow(
  token: Token,
  minutes: Minute[],
  markets: MorphoMarket[],
  bars5m: Bar[],
  daily: Bar[],
  measuredRefills: number | null = null
): Row {
  const t = TOKENS.find((x) => x.token === token)!;
  const addr = (s: string) => s.toLowerCase();
  const tokenAddr = {
    WHYPE: "0x5555555555555555555555555555555555555555",
    UBTC: "0x9fdbda0a5e284c32744d2f17ee5c74b284993463",
    UETH: "0xbe6727b535545c67d5caa73dea54865b92cf7907",
  }[token];
  const mine = markets
    .filter((m) => m.collateralAsset && addr(m.collateralAsset.address) === tokenAddr)
    .filter((m) => m.loanAsset && STABLES.has(m.loanAsset.symbol))
    .map((m) => ({
      loan: m.loanAsset!.symbol,
      lltv: Number(BigInt(m.lltv) / 10n ** 12n) / 1e6,
      collateralUsd: m.state?.collateralAssetsUsd ?? 0,
      borrowedUsd: m.state?.borrowAssetsUsd ?? 0,
    }))
    .filter((m) => m.collateralUsd > 0)
    .sort((a, b) => b.collateralUsd - a.collateralUsd);
  const capUsd = mine.reduce((s, m) => s + m.collateralUsd, 0);
  const borrowedUsd = mine.reduce((s, m) => s + m.borrowedUsd, 0);
  const strip = ({ loan, lltv, collateralUsd }: (typeof mine)[number]) => ({ loan, lltv, collateralUsd });

  const usable = minutes
    .map((m) => ({ at: m.at, ...m.widths[token] }))
    .filter((w) => w.combined !== null && w.dex2 !== null && w.book2 !== null) as {
    at: string;
    combined: number;
    book: number | null;
    dex2: number;
    book2: number;
  }[];
  usable.sort((a, b) => a.at.localeCompare(b.at));
  const latest = usable.at(-1) ?? null;
  const thinnest = usable.reduce<(typeof usable)[number] | null>((lo, w) => (lo === null || w.combined < lo.combined ? w : lo), null);
  const books = minutes.map((m) => m.widths[token].book).filter((x): x is number => x !== null);
  const bookThinnest = books.length ? Math.min(...books) : null;

  const pick = (w: { at: string; combined: number; book: number | null; dex2: number; book2: number } | null) =>
    w && { at: w.at, combined: w.combined, book: w.book, dex2: w.dex2, book2: w.book2 };

  const ok = capUsd > 0 && thinnest !== null && latest !== null && bookThinnest !== null && bars5m.length >= 12 && daily.length >= 30;
  const ltv = ok
    ? {
        thinnest: [1, 24].map((k) => lend(capUsd, thinnest!.combined, k, bars5m, daily)),
        latest: [1, 24].map((k) => lend(capUsd, latest!.combined, k, bars5m, daily)),
        bookOnlyThinnest: [1, 24].map((k) => lend(capUsd, bookThinnest!, k, bars5m, daily)),
        measured: measuredRefills === null ? null : lend(capUsd, thinnest!.combined, measuredRefills, bars5m, daily),
        crashDay: CRASH_DAY.refills[token] === undefined ? null : lend(capUsd, thinnest!.combined, CRASH_DAY.refills[token]!, bars5m, daily),
      }
    : null;
  const largest = mine.length ? strip(mine[0]) : null;

  return {
    token,
    book: t.book,
    morpho: { capUsd, borrowedUsd, markets: mine.map(strip), largest },
    minutes: usable.length,
    width: {
      latest: pick(latest),
      thinnest: pick(thinnest),
      median: usable.length ? median(usable.map((w) => w.combined)) : null,
      bookMedian: usable.length ? median(usable.map((w) => w.book2)) : null,
      bookThinnest,
    },
    ltv,
    gap: ltv && largest ? ltv.thinnest[0].ltv - largest.lltv : null,
    gapMeasured: ltv?.measured && largest ? ltv.measured.ltv - largest.lltv : null,
    series: usable.map((w) => [w.at, Math.round(w.combined)]),
  };
}
