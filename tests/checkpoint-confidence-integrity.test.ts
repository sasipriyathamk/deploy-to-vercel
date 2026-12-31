import { describe, expect, it } from "vitest";
import { buildConfidence, type ConfidenceInput } from "@/lib/logic/confidence";
import { checkpointObservation, type CheckpointReceipt } from "@/lib/logic/observation-clock";
import { emptySnapshot } from "@/lib/market";

const anchor = new Date("2026-12-18T00:00:00Z");
const at = (minutes: number) => new Date(+anchor + minutes * 60_000);
function inputs(price: number, now = at(81)): ConfidenceInput {
  return {
    now, firstAlertAt: anchor, firstAlertPriceUsd: 1, firstAlertMcapUsd: 20_000,
    lastPriceUsd: price, lastMcapUsd: 20_000 * price,
    athPriceUsd: 1, athMcapUsd: 20_000, liqUsd: 9_000,
    volH1: null, volM5: null, t5VolM5: null, mintRevoked: null, freezeRevoked: null,
    topHolderPct: null, rugcheckNormalised: null, alertPath: null,
  };
}
function checkpoint(stage: "t15"|"t60", minute: number, gainPrice: number, verified = true) {
  const snap = {...emptySnapshot("dexscreener"), priceUsd: gainPrice, mcapUsd: gainPrice * 20_000, observedAt: at(minute).toISOString()};
  return checkpointObservation({ stage, snap, now: at(minute+0.5), anchorAt: anchor,
    anchorPrice: 1, anchorMcap: 20_000, sourceVerified: verified });
}

describe("nominal checkpoint confidence evidence", () => {
  it("preserves existing +/-3/4 nominal weights for coherent exact T15 and T60 observations", () => {
    for (const [stage, minute] of [["t15",15],["t60",60]] as const) {
      for (const [price, difference] of [[1.2,3],[0.4,-4]] as const) {
        const input=inputs(price);
        const proof=checkpoint(stage,minute,price);
        expect(proof.receipt).toMatchObject({state:"observed", sourceVerified:true, observedAt:at(minute).toISOString()});
        expect(buildConfidence({...input,checkpointObservations:proof.receipts}).confidence-buildConfidence(input).confidence).toBe(difference);
      }
    }
  });
  it("preserves real 17m and 80m T15 gain as late descriptive evidence, never nominal +/-", () => {
    for (const minute of [17,80]) for (const price of [1.2,0.4]) {
      const proof=checkpoint("t15",minute,price);
      expect(proof.receipt).toMatchObject({state:"late",sourceVerified:true,observedAt:at(minute).toISOString()});
      expect(proof.receipt.gainPct).toBeCloseTo((price-1)*100);
      const input=inputs(price);
      const result=buildConfidence({...input,alertPath:{t15:price>1?"held":"dumped"},checkpointObservations:proof.receipts});
      expect(result.confidence).toBe(buildConfidence(input).confidence);
      expect(result.reasons.join(" ")).not.toMatch(/Held through T15|Dumped at T15/);
      expect(result.reasons).toContain(`T15 observed late (+${minute-15}m); not nominal evidence`);
    }
  });
  it("legacy path, absent canonical proof, mismatched anchor/target/basis and forged clocks stay neutral", () => {
    const input=inputs(1.2);
    const receipt=checkpoint("t15",15,1.2).receipt;
    const bad = [
      undefined, checkpoint("t15",15,1.2,false).receipt,
      {...receipt,anchorAt:at(1).toISOString()}, {...receipt,targetAt:at(16).toISOString()},
      {...receipt,basis:"mcap"}, {...receipt,recordedAt:at(14).toISOString()},
      {...receipt,recordedAt:at(82).toISOString()}, {...receipt,observedAt:at(16).toISOString()},
      {...receipt,gainPct:undefined},
    ] as (CheckpointReceipt|undefined)[];
    for (const invalid of bad) {
      const actual=buildConfidence({...input,alertPath:{t15:"held"},checkpointObservations:invalid?{t15:invalid}:null});
      expect(actual.confidence).toBe(buildConfidence(input).confidence);
      expect(actual.reasons).toContain("T15 checkpoint timing unverified; not scored");
    }
  });
  it("a legacy contradictory mark cannot override a newly proven nominal observation", () => {
    const input = inputs(1.2);
    const proof=checkpoint("t15",15,1.2);
    const actual=buildConfidence({...input,alertPath:{t15:"dumped"},checkpointObservations:proof.receipts});
    expect(actual.confidence-buildConfidence(input).confidence).toBe(3);
  });
  it("latest eligible nominal evidence remains available when a later horizon is late", () => {
    const input=inputs(1.2);
    const t15=checkpoint("t15",15,1.2).receipt, t60=checkpoint("t60",80,0.4).receipt;
    expect(buildConfidence({...input,checkpointObservations:{t15,t60}}).confidence-buildConfidence(input).confidence).toBe(3);
  });
});

describe("additional timing and basis controls", () => {
  it("late T60 and even a one-millisecond late T15 remain descriptive only", () => {
    const input=inputs(1.2);
    const late=checkpoint("t60",80,1.2);
    expect(buildConfidence({...input,checkpointObservations:late.receipts}).confidence).toBe(buildConfidence(input).confidence);
    const nominal=checkpoint("t15",15,1.2).receipt;
    const tiny={...nominal,state:"late" as const,observedAt:new Date(+at(15)+1).toISOString()};
    const result=buildConfidence({...input,checkpointObservations:{t15:tiny}});
    expect(result.confidence).toBe(buildConfidence(input).confidence);
    expect(result.reasons).toContain("T15 observed late (+1ms); not nominal evidence");
  });
  it("an exact verified MC-only anchor contributes unchanged weight, incompatible price basis abstains", () => {
    const input={...inputs(1.2),firstAlertPriceUsd:null,lastPriceUsd:null,athPriceUsd:null};
    const snap={...emptySnapshot("dexscreener"),priceUsd:null,mcapUsd:24000,observedAt:at(15).toISOString()};
    const q=checkpointObservation({stage:"t15",snap,now:at(16),anchorAt:anchor,anchorPrice:null,anchorMcap:20000,sourceVerified:true});
    expect(q.receipt).toMatchObject({state:"observed",basis:"mcap",sourceVerified:true});
    expect(buildConfidence({...input,checkpointObservations:q.receipts}).confidence-buildConfidence(input).confidence).toBe(3);
    expect(buildConfidence({...input,checkpointObservations:{t15:{...q.receipt,basis:"price"}}}).confidence).toBe(buildConfidence(input).confidence);
  });
});
