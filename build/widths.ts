// Exit widths from one recorder row (one minute). Pure, no I/O.
//
// A row holds, for each spot pair, the USD of bids resting within 1%, 2% and 5% of mid on
// HyperCore (each a lower bound), and for WHYPE, UBTC and UETH a ladder of sale sizes quoted on
// HyperEVM through KyberSwap with the loss of each size against a $100 quote.
//
// Two widths per token:
// - book:     HyperCore spot book within 5%.
// - combined: book within 2% plus the largest DEX size losing at most 2%. Each venue loses at
//             most 2%, so the whole sale does too, which is inside the 5% budget. The ladder
//             doubles in size, so the DEX part is a lower bound of what it would take.

export type Token = "WHYPE" | "UBTC" | "UETH";

export const TOKENS: { token: Token; book: string; spotCoin: string }[] = [
  { token: "WHYPE", book: "HYPE/USDC", spotCoin: "@107" },
  { token: "UBTC", book: "UBTC/USDC", spotCoin: "@142" },
  { token: "UETH", book: "UETH/USDC", spotCoin: "@151" },
];

export type Width = {
  book: number | null; // USD within 5% on the spot book
  book2: number | null; // USD within 2% on the spot book
  dex2: number | null; // largest ladder size losing at most 2%
  combined: number | null; // book2 + dex2
};

export type Minute = { at: string; widths: Record<Token, Width> };

const DEX_LOSS_BPS = 200;

function bookUsd(row: any, name: string, bps: string): number | null {
  const b = row.rows?.find((r: any) => r.name === name && r.market === "spot");
  if (!b || b.complete !== true || (b.errors?.length ?? 0) > 0) return null;
  const w = b.within?.[bps];
  const usd = w ? Number(w.usd) : NaN;
  return Number.isFinite(usd) && usd >= 0 ? usd : null;
}

/**
 * The largest size, walking up the ladder from the $100 reference, whose loss is at most
 * `maxBps`. Stops at the first size that loses more or is missing, so a gap never counts the
 * sizes above it. 0 when even the first size loses more; null when the ladder is unusable.
 */
export function dexWidth(entry: any, maxBps = DEX_LOSS_BPS): number | null {
  if (!entry || entry.complete !== true || !Array.isArray(entry.quotes)) return null;
  const q = entry.quotes;
  if (q.length === 0 || q[0].usdAtMid !== 100 || q[0].lossBps !== 0) return null;
  let best = 0;
  for (let i = 1; i < q.length; i++) {
    const loss = q[i].lossBps;
    const size = q[i].usdAtMid;
    if (typeof loss !== "number" || typeof size !== "number" || !Number.isFinite(loss) || !Number.isFinite(size) || size <= best) break;
    if (loss > maxBps) break;
    best = size;
  }
  return best;
}

export function widthsFromRow(row: any): Minute {
  const widths = {} as Record<Token, Width>;
  for (const t of TOKENS) {
    const book = bookUsd(row, t.book, "500");
    const book2 = bookUsd(row, t.book, "200");
    const dex2 = dexWidth(row.dex?.find((d: any) => d.name === t.token));
    widths[t.token] = {
      book,
      book2,
      dex2,
      combined: book2 !== null && dex2 !== null ? book2 + dex2 : null,
    };
  }
  return { at: String(row.at), widths };
}
