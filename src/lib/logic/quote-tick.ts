/**
 * One market print may not move a peak, a milestone, or lifecycle state until it is believable.
 *
 * A real runner does 20x–40x over hours, so each poll is a modest step and is taken immediately.
 * A single print that jumps by QUOTE_JUMP_MULTIPLE (or a market cap that dwarfs its own liquidity
 * while also stepping up hard) is held. The next print accepts it only when it lands in the same
 * band. A one-tick spike that the next print does not repeat never becomes the peak.
 *
 * Down moves are accepted immediately: a real dump is not an upward glitch.
 */

/**
 * A single print at least this many times the last accepted reading waits for the next one.
 * 25× is above the real one-poll jumps already in the book (about 15×) and still far below a
 * bad tick like $0.001 → $1. A 30× print is accepted only when the next print repeats it.
 * Candle wicks keep their own 10× cap.
 */
export const QUOTE_JUMP_MULTIPLE = 25;
/** The confirming print must sit within this multiple of the held quote, either way. */
export const QUOTE_CONFIRM_BAND = 2;
/**
 * Market cap this many times the same quote's liquidity is not a tradable print when the market
 * cap also stepped up by QUOTE_LIQ_STEP versus the last accepted reading.
 */
export const QUOTE_LIQ_MULTIPLE = 1_000;
export const QUOTE_LIQ_STEP = 5;

export type QuoteLevel = { price: number | null; mcap: number | null };

export function positiveQuote(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

function ratio(prev: number | null, next: number | null): number | null {
  if (prev == null || next == null || !(prev > 0) || !(next > 0)) return null;
  return next / prev;
}

/** True when this print must not move peaks until a later print agrees. */
export function quoteNeedsConfirm(accepted: QuoteLevel, next: QuoteLevel, liqUsd?: number | null): boolean {
  const priceJump = ratio(positiveQuote(accepted.price), positiveQuote(next.price));
  const mcapJump = ratio(positiveQuote(accepted.mcap), positiveQuote(next.mcap));
  if ((priceJump != null && priceJump >= QUOTE_JUMP_MULTIPLE) || (mcapJump != null && mcapJump >= QUOTE_JUMP_MULTIPLE)) {
    return true;
  }
  const liq = positiveQuote(liqUsd);
  const mcap = positiveQuote(next.mcap);
  const step = ratio(positiveQuote(accepted.mcap), mcap);
  return liq != null && mcap != null && step != null && mcap / liq >= QUOTE_LIQ_MULTIPLE && step >= QUOTE_LIQ_STEP;
}

/** True when `next` is the same quote as the held jump (every side the hold recorded). */
export function quoteConfirmsHold(hold: QuoteLevel, next: QuoteLevel): boolean {
  let checked = 0;
  for (const key of ["mcap", "price"] as const) {
    const held = positiveQuote(hold[key]);
    if (held == null) continue;
    const value = positiveQuote(next[key]);
    if (value == null) return false;
    const span = value / held;
    if (span > QUOTE_CONFIRM_BAND || span < 1 / QUOTE_CONFIRM_BAND) return false;
    checked += 1;
  }
  return checked > 0;
}

export type SettledQuote = {
  price: number | null;
  mcap: number | null;
  holdPrice: number | null;
  holdMcap: number | null;
  /** When the held quote was observed. A later print is required before that hold can be accepted. */
  holdAt: number | null;
  /** The incoming quote is the one to publish, including a jump the previous hold already matched. */
  acceptedNext: boolean;
};

/**
 * Publish `next` immediately when it is not an upward absurdity versus the last accepted quote.
 * Otherwise keep the accepted quote and remember `next` until a later print agrees with it.
 * The same cached snapshot (same `nextAt` as the hold) is not a second reading.
 */
export function settleQuote(input: {
  price: number | null;
  mcap: number | null;
  holdPrice: number | null;
  holdMcap: number | null;
  holdAt?: number | null;
  nextPrice: number | null;
  nextMcap: number | null;
  nextAt?: number | null;
  liqUsd?: number | null;
}): SettledQuote {
  const accepted: QuoteLevel = { price: positiveQuote(input.price), mcap: positiveQuote(input.mcap) };
  const hold: QuoteLevel = { price: positiveQuote(input.holdPrice), mcap: positiveQuote(input.holdMcap) };
  const next: QuoteLevel = { price: positiveQuote(input.nextPrice), mcap: positiveQuote(input.nextMcap) };
  const keep = (holdAt: number | null, acceptedNext: boolean, price = accepted.price, mcap = accepted.mcap, holdPrice = hold.price, holdMcap = hold.mcap): SettledQuote =>
    ({ price, mcap, holdPrice, holdMcap, holdAt, acceptedNext });
  if (next.price == null && next.mcap == null) return keep(input.holdAt ?? null, false);
  const hasBaseline = accepted.price != null || accepted.mcap != null;
  if (!hasBaseline || !quoteNeedsConfirm(accepted, next, input.liqUsd)) {
    return keep(null, true, next.price ?? accepted.price, next.mcap ?? accepted.mcap, null, null);
  }
  const holdExists = hold.price != null || hold.mcap != null;
  const timed = input.holdAt != null || input.nextAt != null;
  const later = !timed || (input.nextAt != null && input.holdAt != null && input.nextAt > input.holdAt);
  if (holdExists && quoteConfirmsHold(hold, next)) {
    if (later) return keep(null, true, next.price ?? accepted.price, next.mcap ?? accepted.mcap, null, null);
    return keep(input.holdAt ?? null, false);
  }
  return keep(input.nextAt ?? Date.now(), false, accepted.price, accepted.mcap, next.price, next.mcap);
}

export function previousPositive(values: ReadonlyArray<number | null | undefined>, index: number): number | null {
  for (let i = index - 1; i >= 0; i--) {
    const value = positiveQuote(values[i]);
    if (value != null) return value;
  }
  return null;
}

export function nextPositive(values: ReadonlyArray<number | null | undefined>, index: number): number | null {
  for (let i = index + 1; i < values.length; i++) {
    const value = positiveQuote(values[i]);
    if (value != null) return value;
  }
  return null;
}

/**
 * True at indexes whose market cap is an upward jump that the following print repeats.
 * A jump with no following print is not confirmed yet.
 */
export function quoteConfirmedFlags(mcaps: ReadonlyArray<number | null | undefined>): boolean[] {
  return mcaps.map((mcap, index) => {
    const value = positiveQuote(mcap);
    const prev = previousPositive(mcaps, index);
    if (value == null || !quoteNeedsConfirm({ price: null, mcap: prev }, { price: null, mcap: value })) return false;
    const next = nextPositive(mcaps, index);
    return next != null && quoteConfirmsHold({ price: null, mcap: value }, { price: null, mcap: next });
  });
}

/** Market cap to use for peaks and lifecycle. An unconfirmed jump keeps the previous accepted reading. */
export function holdUnconfirmedMcap(prev: number | null | undefined, next: number | null | undefined, confirmed: boolean): number | null {
  if (next == null || !Number.isFinite(next)) return null;
  if (!(next > 0)) return next;
  if (confirmed) return next;
  const baseline = positiveQuote(prev);
  if (baseline == null) return next;
  if (!quoteNeedsConfirm({ price: null, mcap: baseline }, { price: null, mcap: next })) return next;
  return baseline;
}

/** Series with unconfirmed jumps replaced by the last accepted market cap. */
export function acceptedMcapSeries(values: ReadonlyArray<number | null | undefined>): (number | null)[] {
  const flags = quoteConfirmedFlags(values);
  const out: (number | null)[] = [];
  for (let i = 0; i < values.length; i++) {
    const prev = previousPositive(out, i);
    out.push(holdUnconfirmedMcap(prev, values[i], flags[i] === true));
  }
  return out;
}

/**
 * A stored peak that is just an unconfirmed sample already in `samples` (same band, neighbors
 * disagree) is replaced by the highest accepted sample. A peak the samples never printed — a
 * candle high the polls missed — is left alone.
 */
export function peakWithoutSpike(stored: number | null, samples: ReadonlyArray<number | null | undefined>): number | null {
  if (stored == null || !(stored > 0)) return stored;
  const accepted = acceptedMcapSeries(samples);
  let confirmed: number | null = null;
  for (const value of accepted) {
    if (value != null && value > 0 && (confirmed == null || value > confirmed)) confirmed = value;
  }
  if (confirmed == null) return stored;
  const flags = quoteConfirmedFlags(samples);
  const echoed = samples.some((value, index) => {
    const sample = positiveQuote(value);
    if (sample == null || flags[index]) return false;
    const prev = previousPositive(samples, index);
    if (!quoteNeedsConfirm({ price: null, mcap: prev }, { price: null, mcap: sample })) return false;
    return quoteConfirmsHold({ price: null, mcap: stored }, { price: null, mcap: sample });
  });
  if (!echoed || stored <= confirmed * QUOTE_JUMP_MULTIPLE) return stored;
  return confirmed;
}
