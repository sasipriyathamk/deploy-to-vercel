import type { MarketSnapshot } from "./funnel";
import { positive, resolveGain, type GainResult } from "./gains";

export type ObservationStage = "t0" | "t5" | "t15" | "t60";
export type ObservationState = "baseline" | "observed" | "late" | "missed" | "unknown" | "duplicate" | "early";
export type CheckpointReceipt = {
  state: ObservationState;
  anchorAt: string | null;
  targetAt: string | null;
  observedAt: string | null;
  recordedAt: string;
  basis: GainResult["basis"];
  /** Set only for a genuine canonical market source receipt; legacy rows stay unknown. */
  sourceVerified?: true;
  /** Descriptive gain at the actual observation clock, not a nominal-horizon imputation. */
  gainPct?: number | null;
};
export type CheckpointReceipts = Partial<Record<ObservationStage, CheckpointReceipt>>;

function clock(value: unknown, now: Date): Date | null {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const date = new Date(value);
  return Number.isFinite(+date) && +date > 0 && +date <= +now ? date : null;
}

/** Basis clocks are independent. An explicit null price clock must not fall back to MC time. */
export function basisClocks(snap: MarketSnapshot, now: Date) {
  return {
    priceAt: positive(snap.priceUsd) == null ? null : clock(snap.priceObservedAt === undefined ? snap.observedAt : snap.priceObservedAt, now),
    mcapAt: positive(snap.mcapUsd) == null ? null : clock(snap.observedAt, now),
  };
}

export function postAnchorQuote(snap: MarketSnapshot, anchorAt: Date, now: Date) {
  const { priceAt, mcapAt } = basisClocks(snap, now);
  const p = priceAt && +priceAt > +anchorAt ? priceAt : null;
  const m = mcapAt && +mcapAt > +anchorAt ? mcapAt : null;
  return { priceAt: p, mcapAt: m, price: p ? positive(snap.priceUsd) : null, mcap: m ? positive(snap.mcapUsd) : null };
}

/** Stage intent remains first-alert-relative; the existing scheduler is untouched.
 * A late source reading is explicitly late, never reconstructed at the target.
 * A missing/early/duplicate quote must not stamp a path mark.
 */
export function checkpointObservation(input: {
  stage: ObservationStage; snap: MarketSnapshot; now: Date; anchorAt: Date | null;
  anchorPrice: number | null; anchorMcap: number | null; prior?: CheckpointReceipts | null;
  sourceVerified?: boolean;
}): { receipt: CheckpointReceipt; gain: number | null; receipts: CheckpointReceipts } {
  const {stage,snap,now,anchorAt,prior}=input;
  const previous = prior ?? {};
  const offsets = {t0:0,t5:5,t15:15,t60:60};
  const target = anchorAt ? new Date(+anchorAt + offsets[stage]*60_000) : null;
  const {priceAt,mcapAt} = basisClocks(snap,now);
  const validPrice=priceAt ? positive(snap.priceUsd) : null;
  const validMcap=mcapAt ? positive(snap.mcapUsd) : null;
  const g=resolveGain({lastPrice:validPrice,entryPrice:input.anchorPrice,lastMcap:validMcap,entryMcap:positive(input.anchorPrice)==null?input.anchorMcap:null});
  const observed = g.basis === "price" ? priceAt : g.basis === "mcap" ? mcapAt : null;
  const latestPrior = Math.max(+(anchorAt ?? 0), ...Object.values(previous).map(r => r?.observedAt ? +new Date(r.observedAt) : 0));
  const state: ObservationState = !anchorAt || !observed || !target ? "unknown"
    : stage === "t0" ? "baseline"
    : +observed <= latestPrior ? "duplicate"
    : +observed < +target ? (+now >= +target ? "missed" : "early")
    : +observed > +target ? "late" : "observed";
  const isActual=state==="observed"||state==="late"||state==="baseline";
  const receipt: CheckpointReceipt = {state,anchorAt:anchorAt?.toISOString()??null,targetAt:target?.toISOString()??null,observedAt:observed?.toISOString()??null,recordedAt:now.toISOString(),basis:g.basis,
    ...(input.sourceVerified&&isActual?{sourceVerified:true as const,gainPct:stage==="t0"?null:g.gainPct}:{}),
  };
  // First evidence of each stage is durable; later retry may fill an invalid slot
  // only with a new accepted reading. Keep raw attempt receipts independently.
  const old=previous[stage];
  const accepted=state==="observed"||state==="late"||state==="baseline";
  const keepOld=old && (old.state==="baseline"||old.state==="observed"||old.state==="late");
  return {receipt, gain: accepted && stage!=="t0" && !keepOld ? g.gainPct:null, receipts: keepOld ? previous : {...previous,[stage]:receipt}};
}
