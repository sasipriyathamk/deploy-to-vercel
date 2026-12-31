import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import { updateToken, persistMarketCheck } from "@/lib/db/repo";
import * as schema from "@/lib/db/schema";
import { sweepProAlerts } from "@/lib/pro-alerts/sweep";
import { listProAlerts, loadProAlert } from "@/lib/pro-alerts/store";

const client = new PGlite();
const db = drizzle(client, { schema });
const at = (minute: number) => new Date(Date.UTC(2024, 11, 9, 0, minute));
beforeAll(async () => { await applyMigrations(db); });
afterAll(async () => { await client.close(); });

async function capture(mint: string, minute: number, conf: number, mcap: number) {
  await db.execute(sql`INSERT INTO capture_snapshots (mint, kind, created_at, completed_at, status, fields, keel_state)
    VALUES (${mint}, 'trigger', ${at(minute)}, ${at(minute)}, 'complete',
      ${JSON.stringify({ mcap_usd: { v: mcap }, liq_usd: { v: 16000 }, bundler_pct: { v: 1.3 } })}::jsonb,
      ${JSON.stringify({ confidence: conf, gmgn: { safety: 70, momentum: 83 }, total_holders: 2098 })}::jsonb)`);
}

describe("PRO Suggested Alerts", () => {
  it("backfills archived triggers, includes exactly 90 and excludes pre-alert highs, and preserves the baseline and peak", async () => {
    await db.execute(sql`INSERT INTO tokens (mint, status, confidence, last_checked_at, last_mcap_usd, ath_at, ath_mcap_usd, price_at)
      VALUES ('archived', 'archived', 82, ${at(60)}, 4000, ${at(4)}, 900000, ${at(60)}),
        ('exactly90', 'candidate', 90, ${at(5)}, 16000, NULL, NULL, NULL)`);
    await capture("archived", 10, 89, 18000);
    await capture("archived", 20, 93, 67000);
    await capture("archived", 30, 96, 116000);
    await capture("archived", 50, 82, 200000);
    await sweepProAlerts(db);
    let alert = await loadProAlert(db, "archived");
    expect(alert).toMatchObject({ source: "capture", label: "Trigger", confidence: 93, entryAt: at(20).getTime(),
      entryMcap: 67000, peakMcap: 200000, latestMcap: 4000, metrics: { safety: 70, momentum: 83, holders: null, liq: 16000, bundler: 1.3 } });
    expect(alert?.peakMultiple).toBeCloseTo(200000 / 67000);
    expect(alert?.latestMultiple).toBeCloseTo(4000 / 67000);
    expect(await loadProAlert(db, "exactly90")).toMatchObject({ confidence: 90 });
    await db.execute(sql`DELETE FROM capture_snapshots WHERE mint = 'archived'`);
    const rerun = await sweepProAlerts(db);
    expect(rerun.changed).toBe(0);
    alert = await loadProAlert(db, "archived");
    expect(alert).toMatchObject({ entryMcap: 67000, peakMcap: 200000, latestMcap: 4000 });
  });

  it("retains a published >90 reading after a dip and finds older backfill evidence", async () => {
    await db.execute(sql`INSERT INTO tokens (mint, confidence) VALUES ('temporary', 87)`);
    await updateToken(db, "temporary", { confidence: 94, lastCheckedAt: at(25), lastMcapUsd: 50000 });
    await persistMarketCheck(db, "temporary", { confidence: 82, lastCheckedAt: at(40), lastMcapUsd: 25000 }, {
      mint: "temporary", checkedAt: at(40), stage: "test", flags: null, passed: true, payload: { snap: { mcapUsd: 25000 } },
    });
    await sweepProAlerts(db);
    expect(await loadProAlert(db, "temporary")).toMatchObject({ source: "published", confidence: 94, entryMcap: 50000, latestMultiple: 0.5 });
    await db.execute(sql`INSERT INTO token_score_history (mint, observed_at, confidence, mcap_usd, source)
      VALUES ('temporary', ${at(12)}, 91, 20000, 'watch')`);
    await sweepProAlerts(db);
    expect(await loadProAlert(db, "temporary")).toMatchObject({ source: "score_history", confidence: 91, entryMcap: 20000, peakMultiple: 2.5, latestMultiple: 1.25 });
    const { alerts, nextOffset } = await listProAlerts(db, 1, 0);
    expect(alerts).toHaveLength(1);
    expect(nextOffset).toBe(1);
  });

  it("backfills lock + Intel references and withholds multiples without an anchored market cap", async () => {
    await db.execute(sql`INSERT INTO tokens (mint, confidence) VALUES ('locked', 84), ('intel', 70), ('wallet', 77)`);
    await db.execute(sql`INSERT INTO conf80_locks (mint, locked_at, entry_confidence, entry_mcap_usd)
      VALUES ('locked', ${at(2)}, 92, NULL)`);
    await db.execute(sql`INSERT INTO intel_entries (mint, entry_at, snapshot, entry_mcap_usd)
      VALUES ('intel', ${at(4)}, '{"conf":95,"smart":2,"chg1h":12}', 50000)`);
    await db.execute(sql`INSERT INTO wallet_follow_tokens (mint, wallet, market_at, confidence, current_mcap_usd)
      VALUES ('wallet', 'w', ${at(3)}, 94, 31000)`);
    await db.execute(sql`INSERT INTO token_score_history (mint, observed_at, confidence, mcap_usd, source)
      VALUES ('locked', ${at(23)}, 83, 140000, 'watch')`);
    for (let i = 0; i < 7; i++) await sweepProAlerts(db, 1);
    expect(await loadProAlert(db, "locked")).toMatchObject({ source: "lock", confidence: 92, entryMcap: null, peakMcap: 140000, peakMultiple: null });
    expect(await loadProAlert(db, "intel")).toMatchObject({ source: "intel", confidence: 95, entryMcap: 50000, metrics: { smart: 2, chgH1: 12 } });
    expect(await loadProAlert(db, "wallet")).toMatchObject({ source: "wallet_follow", confidence: 94, entryMcap: 31000 });
  });
});

it("uses a successful ownership observation, never the last attempted refresh", async () => {
  const {tokenMetrics}=await import("@/lib/pro-alerts/readings");
  for (const age of [0, 300000]) {
    const g = JSON.stringify({at:Date.now()-age,holderCount:370,insiderRate:0,top10Rate:0.3307});
    const result = await db.execute(sql`SELECT ${tokenMetrics} AS metrics FROM
      (SELECT ${g}::jsonb gmgn, now() gmgn_at, 1801 total_holders,
       100 last_liq_usd, 1 last_price_change_h1, 500 last_mcap_usd, 50 last_vol_h1) t`);
    expect(result.rows[0].metrics).toMatchObject(age===0
      ? {holders:370,insiders:0,top10:33.07}
      : {holders:null,insiders:null,top10:null});
  }
});

it("keeps exact qualification and exposes the selective capture/check indexes to the backlog planner", async () => {
  const { proEvidence } = await import("@/lib/pro-alerts/evidence");
  await db.execute(sql`INSERT INTO tokens(mint,confidence) VALUES ('edge-capture',89),('edge-check',89),('edge-no',89)`);
  await db.execute(sql`INSERT INTO capture_snapshots(mint,kind,created_at,status,keel_state,decision,fields)
    SELECT 'phase1d-no-' || n, 'trigger', '2025-01-01', 'complete', '{"confidence":89}', '{}', '{}'
    FROM generate_series(1,5000) n`);
  await db.execute(sql`INSERT INTO token_checks(mint,checked_at,stage,payload)
    SELECT 'edge-no','2025-01-01','test','{"confidence": 89}' FROM generate_series(1,5000)`);
  await db.execute(sql`INSERT INTO capture_snapshots(mint,kind,created_at,status,keel_state,decision,fields) VALUES
    ('edge-capture','trigger','2025-01-01','complete','{"confidence":"90"}','{}','{}'),
    ('edge-no','trigger','2025-01-01','complete','{"confidence":89}','{"confidence":100}','{}'),
    ('edge-no','trigger','2025-01-01','complete','{"confidence":90.5}','{}','{}'),
    ('edge-no','trigger','2025-01-01','complete','{"confidence":101}','{}','{}'),
    ('edge-no','trigger','2100-01-01','complete','{"confidence":100}','{}','{}'),
    ('edge-capture','trigger','2025-01-02','complete','{"confidence":"invalid"}','{"confidence":100}','{}')`);
  await db.execute(sql`INSERT INTO token_checks(mint,checked_at,stage,payload) VALUES
    ('edge-check','2025-01-01','test','{"token":{"confidence":"90"},"snap":{"mcapUsd":20000}}'),
    ('edge-no','2025-01-01','test','{"confidence":89,"token":{"confidence":100}}'),
    ('edge-no','2025-01-01','test','{"snap":{"confidence":90.5}}'),
    ('edge-no','2100-01-01','test','{"confidence":100}'),
    ('edge-check','2025-01-02','test','{"confidence":"invalid","snap":{"confidence":100}}')`);
  await db.execute(sql`ANALYZE capture_snapshots`);
  await db.execute(sql`ANALYZE token_checks`);
  const evidence = await proEvidence(db);
  const matches = await db.execute(sql`SELECT mint,confidence,source FROM (${evidence}) o WHERE mint LIKE 'edge-%' ORDER BY mint,at`);
  expect(matches.rows).toEqual([
    {mint:"edge-capture",confidence:90,source:"capture"},
    {mint:"edge-capture",confidence:100,source:"capture"},
    {mint:"edge-check",confidence:90,source:"market_check"},
    {mint:"edge-check",confidence:100,source:"market_check"},
  ]);
  const plan = await db.execute(sql`EXPLAIN (FORMAT JSON)
    SELECT o.mint FROM (${evidence}) o LEFT JOIN pro_suggested_alerts a ON a.mint=o.mint
    WHERE a.mint IS NULL OR (o.at,o.rank,o.ref) < (a.entry_at,a.rank,a.ref)
      OR (o.at,o.rank,o.ref) = (a.entry_at,a.rank,a.ref) AND a.entry_mcap IS NULL AND o.mcap IS NOT NULL
    GROUP BY o.mint ORDER BY min(o.at),o.mint LIMIT 300`);
  expect(JSON.stringify(plan.rows)).toContain("pro_capture_qualifying_idx");
  expect(JSON.stringify(plan.rows)).toContain("pro_market_check_qualifying_idx");
});

it("preserves every scoped evidence row and the original winner order with historical noise", async () => {
  const {proEvidence, proEvidenceOrder} = await import("@/lib/pro-alerts/evidence");
  await db.execute(sql`INSERT INTO capture_snapshots(mint,kind,created_at,status,keel_state,decision,fields)
    SELECT 'unrelated-history-' || (n % 1000), 'trigger', '2025-01-01'::timestamptz + n * interval '1 second', 'complete',
      jsonb_build_object('confidence', CASE WHEN n%2=0 THEN 90 ELSE 89 END), '{}', '{}'
    FROM generate_series(1,50000) n`);
  await db.execute(sql`INSERT INTO tokens(mint,confidence) SELECT 'unrelated-history-' || n, 89 FROM generate_series(0,999) n`);
  await db.execute(sql`INSERT INTO token_checks(mint,checked_at,stage,payload)
    SELECT 'unrelated-history-'  || (n % 1000), '2025-01-01'::timestamptz + n * interval '1 second', 'test',
      jsonb_build_object('confidence', CASE WHEN n%2=0 THEN 100 ELSE 89 END, 'snap', jsonb_build_object('mcapUsd', 12000))
    FROM generate_series(1,50000) n`);
  // Archived, retained, refreshed, invalid, future, wallet, published, lock, score and check evidence
  // are already represented by the preceding fixtures. Add same-clock source ordering and
  // a retained missing-MC baseline repaired by an exact source/ref match.
  await db.execute(sql`INSERT INTO tokens(mint,confidence,last_checked_at,last_mcap_usd)
    VALUES('scope-tie',90,${at(2)},20000)`);
  await db.execute(sql`INSERT INTO wallet_follow_tokens(mint,wallet,market_at,confidence,current_mcap_usd,sv_checked_at,sv_confidence,sv_mcap_usd)
    VALUES ('scope-tie','w',${at(2)},95,22000,${at(2)},99,25000)`);
  await db.execute(sql`INSERT INTO pro_suggested_alerts(mint,entry_at,confidence,source,rank,ref,entry_mcap,snapshot)
    VALUES('scope-tie',${at(2)},95,'wallet_follow',7,0,NULL,'{}')`);
  const mints=["archived","exactly90","temporary","locked","intel","wallet","edge-capture","edge-check","edge-no","scope-tie"];
  const arr=sql`ARRAY[${sql.join(mints.map(m=>sql`${m}::text`),sql`, `)}]`;
  const original=await proEvidence(db), scoped=await proEvidence(db,mints);
  const oldRows=sql`SELECT * FROM (${original}) o WHERE o.mint=ANY(${arr})`;
  const newRows=sql`SELECT * FROM (${scoped}) o`;
  const diff=await db.execute(sql`SELECT count(*)::int n FROM (
    ((${oldRows}) EXCEPT ALL (${newRows})) UNION ALL ((${newRows}) EXCEPT ALL (${oldRows}))
  ) d`);
  expect(diff.rows[0]).toEqual({n:0});
  const oldEntry=await db.execute(sql`SELECT w.mint,entry.* FROM (SELECT unnest(${arr}) mint) w
    CROSS JOIN LATERAL (SELECT at,confidence,source,rank,ref,mcap,snapshot,symbol,name FROM (${original}) o WHERE o.mint=w.mint ORDER BY ${proEvidenceOrder} LIMIT 1) entry
    ORDER BY w.mint`);
  const newEntry=await db.execute(sql`SELECT DISTINCT ON(o.mint) o.mint,at,confidence,source,rank,ref,mcap,snapshot,symbol,name
    FROM (${scoped}) o ORDER BY o.mint,${proEvidenceOrder}`);
  expect(newEntry.rows).toEqual(oldEntry.rows);
  expect(newEntry.rows.find(row=>row.mint==="scope-tie")).toMatchObject({source:"wallet_follow",mcap:22000});
  expect((await db.execute(sql`SELECT count(*)::int n FROM (${await proEvidence(db,[])}) o`)).rows[0]).toEqual({n:0});
}, 120_000);

it("completes all selected historical mints across refresh chunks without losing cursor progress", async()=>{
  const {proEvidence}=await import("@/lib/pro-alerts/evidence");
  const evidence=await proEvidence(db);
  const expected=await db.execute(sql`SELECT o.mint FROM (${evidence}) o
    LEFT JOIN pro_suggested_alerts a ON a.mint=o.mint
    WHERE a.mint IS NULL OR (o.at,o.rank,o.ref)<(a.entry_at,a.rank,a.ref)
      OR (o.at,o.rank,o.ref)=(a.entry_at,a.rank,a.ref) AND a.entry_mcap IS NULL AND o.mcap IS NOT NULL
    GROUP BY o.mint ORDER BY min(o.at),o.mint LIMIT 60`);
  expect(expected.rows).toHaveLength(60);
  const result=await sweepProAlerts(db,60);
  expect(result.discovered).toBe(60);
  const selected=expected.rows.map(row=>String(row.mint));
  const arr=sql`ARRAY[${sql.join(selected.map(m=>sql`${m}::text`), sql`, `)}]`;
  const saved=await db.execute(sql`SELECT count(*)::int n FROM pro_suggested_alerts WHERE mint=ANY(${arr})`);
  expect(saved.rows[0]).toEqual({n:60});
},120_000);
