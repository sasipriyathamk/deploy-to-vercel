import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import * as market from "@/lib/market";
import { applyMigrations } from "@/lib/db/migrate";
import { enqueueJob, getToken, type TokenRecord } from "@/lib/db/repo";
import { processQueue, applyRefresh } from "@/lib/pipeline";
import { buildConfidence } from "@/lib/logic/confidence";
import { stampSnapshotReceipt } from "@/lib/logic/market-receipt.mjs";

const pg = new PGlite(), db = drizzle(pg, { schema });
beforeAll(async () => { await applyMigrations(db); }, 120000);
afterAll(async () => { await pg.close(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const seed = async (mint: string, anchor: Date, legacy: "held" | "dumped" | null = null) => {
  await db.execute(sql`INSERT INTO tokens(mint,status,score,first_seen_at,first_seen_price_usd,first_seen_mcap_usd,
    entry_at,entry_price_usd,entry_mcap_usd,first_alert_at,first_alert_price_usd,first_alert_mcap_usd,
    ath_price_usd,ath_mcap_usd,alert_path)
    VALUES(${mint},'watching',50,${anchor},1,20000,${anchor},1,20000,${anchor},1,20000,1,20000,
      ${legacy === null ? null : JSON.stringify({ t15: legacy })}::jsonb)`);
};
function quote(mint: string, at: number, price: number) {
  return stampSnapshotReceipt({
    ...market.emptySnapshot("dexscreener"), baseMint: mint, poolAddress: "fixture-pool",
    capOrigin: "dexscreener.marketCap", priceUsd: price, mcapUsd: price*20000, liqUsd: 9000,
    volH1: 6000, volM5: 900, buysM5: 40, sellsM5: 5, pairCount: 1,
  }, mint, "pool", at);
}
function baseline(t: TokenRecord) {
  return buildConfidence({
    now: t.lastCheckedAt!, firstAlertAt: t.firstAlertAt, firstAlertPriceUsd: t.firstAlertPriceUsd,
    firstAlertMcapUsd: t.firstAlertMcapUsd, lastPriceUsd: t.lastPriceUsd, lastMcapUsd: t.lastMcapUsd,
    athPriceUsd: t.athPriceUsd, athMcapUsd: t.athMcapUsd, liqUsd: t.lastLiqUsd,
    volM5: t.lastVolM5, volH1: t.lastVolH1, t5VolM5: t.t5VolM5,
    topHolderPct: t.topHolderPct, mintRevoked: t.mintRevoked, freezeRevoked: t.freezeRevoked,
    rugcheckNormalised: t.rugcheckNormalised, alertPath: null,
  }).confidence;
}
describe("nominal checkpoint integrity at the actual pipeline writer", () => {
  it("persisted T15/T60 receipt controls score and reason, with no late nominal path mark", async () => {
    const noNetwork = vi.fn(async () => { throw new Error("network forbidden in fixture"); });
    vi.stubGlobal("fetch", noNetwork);
    const mockedMarket = vi.spyOn(market, "loadMarket");
    vi.spyOn(market, "loadRug").mockResolvedValue(null);
    const cases = [
      ["t15",15,1.2,3], ["t15",15,.4,-4], ["t15",17,1.2,0], ["t15",80,.4,0],
      ["t60",60,1.2,3], ["t60",80,.4,0],
    ] as const;
    for (const [stage, minute, price, delta] of cases) {
      const mint = `fixture-${stage}-${minute}-${price}`;
      const at = Date.now()-1000, anchor=new Date(at-minute*60000), target=stage==="t15"?15:60;
      await seed(mint,anchor);
      mockedMarket.mockResolvedValue(quote(mint,at,price));
      const job = stage==="t15"?"recheck_t15":"recheck_t60";
      await enqueueJob(db,job,{mint},new Date(Date.now()-1000));
      const q=await processQueue(db,1,15000,{types:[job],maintenance:false,flush:false});
      expect(q,mint).toMatchObject({done:1,released:0,failed:0});
      const row=(await getToken(db,mint))!;
      const receipt=row.checkpointObservations?.[stage];
      expect(receipt).toMatchObject({
        state:minute===target?"observed":"late", sourceVerified:true,
        anchorAt:anchor.toISOString(), targetAt:new Date(+anchor+target*60000).toISOString(),
        observedAt:new Date(at).toISOString(), basis:"price",
      });
      expect(receipt?.gainPct).toBeCloseTo((price-1)*100);
      expect(row.confidence!-baseline(row)).toBe(delta);
      if (minute===target) {
        expect(row.alertPath?.[stage]).toBe(price>1?"held":"dumped");
        expect(row.confidenceReasons?.join(" ")).toMatch(price>1?new RegExp("Held through "+stage.toUpperCase()):new RegExp("Dumped at "+stage.toUpperCase()));
      } else {
        expect(row.alertPath?.[stage]).toBeUndefined();
        expect(row.confidenceReasons?.join(" ")).not.toMatch(/Held through T(15|60)|Dumped at T(15|60)/);
        expect(row.confidenceReasons?.join(" ")).toContain(`${stage.toUpperCase()} observed late (+${minute-target}m); not nominal evidence`);
      }
      const checks=await pg.query<{payload:{checkpoint:unknown}}>("SELECT payload FROM token_checks WHERE mint=$1 AND stage=$2 LIMIT 2",[mint,stage]);
      expect(checks.rows).toHaveLength(1);
      expect(checks.rows[0]?.payload.checkpoint).toEqual(receipt);
      // This in-memory fixture acknowledges follow-ups from the completed case
      // without executing them using the next case's different mocked quote.
      await db.execute(sql`UPDATE pipeline_jobs SET status='done' WHERE payload->>'mint'=${mint} AND status='pending'`);
    }
    expect(mockedMarket).toHaveBeenCalledTimes(cases.length);
    expect(noNetwork).not.toHaveBeenCalled();
  },120000);
  it("legacy path remains stored but cannot score on an ordinary current-price refresh", async () => {
    const noNetwork = vi.fn(async () => { throw new Error("network forbidden in fixture"); });
    vi.stubGlobal("fetch",noNetwork);
    vi.spyOn(market,"loadRug").mockResolvedValue(null);
    const mint="fixture-legacy-path",at=Date.now()-1000,anchor=new Date(at-80*60000);
    await seed(mint,anchor,"dumped");
    expect(await applyRefresh(db,mint,quote(mint,at,1.2),"trade_recheck")).toBe(true);
    const row=(await getToken(db,mint))!;
    expect(row.alertPath).toEqual({t15:"dumped"});
    expect(row.checkpointObservations).toBeNull();
    expect(row.confidence).toBe(baseline(row));
    expect(row.confidenceReasons?.join(" ")).not.toMatch(/Held through T15|Dumped at T15/);
    expect(row.confidenceReasons?.join(" ")).toContain("T15 checkpoint timing unverified; not scored");
    expect(noNetwork).not.toHaveBeenCalled();
  },120000);
});
