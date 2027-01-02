import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import { asRows } from "@/lib/db/rows";
import * as schema from "@/lib/db/schema";
import { ensureSnapshots, queueLockSnapshots, runCaptureStep, processSnapshots, MAX_SNAPSHOT_CLAIMS } from "@/lib/capture/worker";
import { resetProviderGatesForTests } from "@/lib/market";

const fx = (name: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/capture", name), "utf8"));
const A = "39nuVgw8RCVC8PgGuuuaa8WoAERA61cTw85oUvBLT2va";
const B = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBpump";
const client = new PGlite();
const db = drizzle(client, { schema });

let jupFails = true;
const calls: string[] = [];
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
async function fakeFetch(input: string | URL | Request): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  calls.push(url.replace(/\?.*$/, ""));
  if (url.includes("dexscreener.com/tokens")) return json(fx("dex-compute.json"));
  if (url.includes("dexscreener.com/orders")) return json({ orders: [{ type: "tokenProfile", status: "approved" }], boosts: [] });
  if (url.includes("tokens/v2/search")) return jupFails ? json({ error: "rate" }, 429) : json([fx("jup-compute.json")]);
  if (url.includes("swap/v1/quote")) return json({ error: "No routes found", errorCode: "NO_ROUTES_FOUND" }, 400);
  if (url.includes("rugcheck.xyz") && url.includes(A)) return json(fx("rugcheck-compute.json"));
  if (url.includes("rugcheck.xyz")) return json({ error: "boom" }, 500);
  if (url.includes("geckoterminal")) {
    const e = new Error("The operation was aborted due to timeout");
    e.name = "TimeoutError";
    throw e;
  }
  throw new Error(`unexpected fetch ${url}`);
}

beforeAll(async () => {
  delete process.env.GMGN_API_KEY;
  delete process.env.HELIUS_API_KEY;
  process.env.PUBLIC_RPC_URL = "https://example.invalid/rpc";
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  await applyMigrations(db);
  await db.execute(sql`INSERT INTO tokens (mint, status, score, first_seen_at, decimals, last_mcap_usd, last_checked_at)
    VALUES (${A}, 'candidate', 60, now() - interval '2 minutes', 6, 40000, now()),
           (${B}, 'candidate', 55, now() - interval '1 minute', 6, 20000, now()),
           ('JunkJunkJunkJunkJunkJunkJunkJunkJunk', 'rejected_junk', 0, now(), 6, null, now())`);
}, 60_000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await client.close();
});

describe("capture worker scenarios", () => {
  it("schedules discovery once per token (duplicate triggers are no-ops), skips junk", async () => {
    const first = await ensureSnapshots(db);
    const second = await ensureSnapshots(db);
    expect(first.discovery).toBe(2);
    expect(second.discovery).toBe(0);
    await queueLockSnapshots(db, [A]);
    await queueLockSnapshots(db, [A]);
    const rows = asRows<{ kind: string; n: number }>(await db.execute(sql`SELECT kind, count(*)::int AS n FROM capture_snapshots GROUP BY kind ORDER BY kind`));
    expect(rows).toEqual([{ kind: "discovery", n: 2 }, { kind: "lock", n: 1 }]);
    const lock = asRows<{ keel_state: { mcap_usd: number } }>(await db.execute(sql`SELECT keel_state FROM capture_snapshots WHERE kind = 'lock'`))[0]!;
    expect(lock.keel_state.mcap_usd).toBe(40000);
  });

  it("source down / 429 / timeout / missing GMGN each land as statused fields, nothing blocks the rest", async () => {
    resetProviderGatesForTests();
    const run = await runCaptureStep(db, Date.now() + 90_000);
    expect(run.finished).toBe(3);
    const snaps = asRows<{ id: number; mint: string; kind: string; status: string; landed: number; total: number; errors: number; fields: Record<string, { st: string; v: unknown; r?: string; s?: string }> }>(
      await db.execute(sql`SELECT id, mint, kind, status, landed, total, errors, fields FROM capture_snapshots ORDER BY id`),
    );
    const a = snaps.find((s) => s.mint === A && s.kind === "discovery")!;
    const b = snaps.find((s) => s.mint === B)!;
    // A: Token-2022 + NVDAx quote land from RugCheck; Jupiter 429 keeps its fields as source_error and queues a retry.
    expect(a.fields.token_program).toMatchObject({ st: "landed", v: "Token-2022", s: "rugcheck" });
    expect(a.fields.quote_is_sol).toMatchObject({ st: "landed", v: false });
    expect(a.fields.top10_pct.v as number).toBeLessThan(20);
    expect(a.fields.organic_score).toMatchObject({ st: "source_error" });
    expect(a.fields.organic_score.r).toMatch(/429/);
    // Jupiter's 429 backs off the shared lite-api gate, so the exit quote waits for the retry pass too.
    expect(a.fields.exit_impact_500).toMatchObject({ st: "source_error" });
    // Missing key fails the live source, but the fallback cache answered without a value.
    expect(a.fields.smart_count).toMatchObject({ st: "missing", v: null });
    expect(a.fields.smart_count.r).toMatch(/no GMGN key/);
    expect(a.fields.dex_paid).toMatchObject({ st: "landed", v: true });
    expect(a.fields.launch_slot.st).toBe("source_error");
    expect(a.status).toBe("retrying");
    expect(a.landed + a.errors).toBeLessThanOrEqual(a.total);
    // B: no Dex pair → GeckoTerminal fallback timed out; RugCheck HTTP 500.
    expect(b.fields.price_usd.st).toBe("missing");
    expect(b.fields.price_usd.r).toMatch(/no pair/);
    expect(b.fields.price_usd.r).toMatch(/timeout/);
    expect(b.fields.lp_locked_pct.r).toMatch(/HTTP 500/);
    const src = asRows<{ source: string; status: string; http_status: number | null; latency_ms: number | null }>(
      await db.execute(sql`SELECT source, status, http_status, latency_ms FROM capture_sources WHERE snapshot_id = ${a.id} ORDER BY source`),
    );
    expect(src.find((s) => s.source === "gmgn_info")).toMatchObject({status:"error"});
    expect(src.find((s) => s.source === "gmgn_cache")).toMatchObject({status:"ok"});
    expect(src.find((s) => s.source === "jup")).toMatchObject({ status: "error", http_status: 429 });
    expect(src.find((s) => s.source === "rugcheck")).toMatchObject({ status: "ok", http_status: 200 });
  }, 60_000);

  it("retry pass re-pulls only failed sources and lands Jupiter; landed sources are not re-fetched", async () => {
    jupFails = false;
    calls.length = 0;
    resetProviderGatesForTests();
    await db.execute(sql`UPDATE capture_snapshots SET next_attempt_at = now() - interval '1 second' WHERE status = 'retrying'`);
    await db.execute(sql`DELETE FROM provider_slots`); // the 429 backoff window has passed by the real retry time
    await runCaptureStep(db, Date.now() + 90_000);
    expect(calls.filter((c) => c.includes("rugcheck") && c.includes(A))).toHaveLength(0);
    const a = asRows<{ fields: Record<string, { st: string; v: unknown }>; attempts: number }>(await db.execute(sql`SELECT fields, attempts FROM capture_snapshots WHERE mint = ${A} AND kind = 'discovery'`))[0]!;
    expect(a.fields.organic_score).toMatchObject({ st: "landed" });
    expect(a.fields.dev_mints).toMatchObject({ st: "landed", v: 1817 });
    expect(a.fields.exit_impact_500).toMatchObject({ st: "landed", v: "no route" });
    expect(a.attempts).toBe(2);
    const jup = asRows<{ attempts: number; status: string }>(await db.execute(sql`SELECT s.attempts, s.status FROM capture_sources s JOIN capture_snapshots c ON c.id = s.snapshot_id WHERE c.mint = ${A} AND c.kind = 'discovery' AND s.source = 'jup'`))[0]!;
    expect(jup).toMatchObject({ attempts: 2, status: "ok" });
  }, 60_000);

  it("a run that died mid-snapshot (function timeout) is reclaimed after its lease", async () => {
    await db.execute(sql`UPDATE capture_snapshots SET status = 'running', lease_until = now() - interval '1 second', next_attempt_at = now() WHERE mint = ${B}`);
    resetProviderGatesForTests();
    const run = await runCaptureStep(db, Date.now() + 90_000);
    expect(run.claimed).toBeGreaterThanOrEqual(1);
    const b = asRows<{ status: string }>(await db.execute(sql`SELECT status FROM capture_snapshots WHERE mint = ${B}`))[0]!;
    expect(b.status).not.toBe("running");
  }, 60_000);
  it("closes an ancient fallback retry without calling any provider or discarding evidence",async()=>{
    const a=asRows<{id:number;fields:Record<string,unknown>}>(await db.execute(sql`SELECT id,fields FROM capture_snapshots WHERE mint=${A} AND kind='discovery'`))[0]!;
    await db.execute(sql`INSERT INTO capture_sources(snapshot_id,mint,source,status,attempts,reason)
      VALUES(${a.id},${A},'gecko','error',1,'pace limit')
      ON CONFLICT(snapshot_id,source) DO UPDATE SET status='error',attempts=1`);
    await db.execute(sql`UPDATE capture_snapshots SET attempts=5823,status='running' WHERE id=${a.id}`);
    calls.length=0;
    const out=await processSnapshots(db,[{id:Number(a.id),mint:A,kind:"discovery",groups:[1,2,3,4,5,6,7,8,9,10,11],attempts:MAX_SNAPSHOT_CLAIMS,decimals:6}],Date.now()+90000);
    expect(out).toEqual({finished:1,released:0});
    expect(calls).toHaveLength(0);
    const after=asRows<{status:string;fields:Record<string,unknown>}>(await db.execute(sql`SELECT status,fields FROM capture_snapshots WHERE id=${a.id}`))[0]!;
    expect(["partial","done"]).toContain(after.status);
    expect(after.fields.mcap_usd).toEqual(a.fields.mcap_usd);
  });

});
