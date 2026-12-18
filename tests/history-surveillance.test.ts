import { it, expect, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { applyMigrations } from "@/lib/db/migrate";
import { purgeCandidates } from "@/lib/purge/sub5k";
import { reviveCandidates } from "@/lib/db/repo";
import * as schema from "@/lib/db/schema";
const client = new PGlite();
const db = drizzle(client, { schema });
afterAll(() => client.close());

it("creates an archive view without requiring imported records and excludes historical imports from periodic revive", async () => {
  await applyMigrations(db);
  await client.exec(`
    INSERT INTO tokens(mint,symbol,status,archive_reason,archived_at)
    VALUES ('historic','HIST','archived','Keel historical import 2026-12-18',now()),
           ('ordinary','NORMAL','archived','stale',now());
    INSERT INTO keel_archive.evidence(origin,kind,mint,body)
    VALUES ('archive-test','conf80_locks','historic',
      '{"locked_at":"2026-12-08T00:00:00Z","entry_confidence":88,"entry_mcap_usd":28000}'::jsonb);
    INSERT INTO conf80_locks(mint,symbol,locked_at,entry_confidence,entry_mcap_usd)
    VALUES ('ordinary','NORMAL',now(),85,30000);
  `);
  expect(await reviveCandidates(db, 50)).toEqual(["ordinary"]);
  await client.exec("update tokens set first_seen_at=now()-interval '2 days',last_mcap_usd=2000,last_checked_at=now()");
  expect(await purgeCandidates(db, 50)).toEqual(["ordinary"]);
  const result = await client.query("select origin,mint,entry_confidence from keel_archive.lock_proof order by mint");
  expect(result.rows).toEqual([
    { origin: "archive-test", mint: "historic", entry_confidence: 88 },
    { origin: "current", mint: "ordinary", entry_confidence: 85 },
  ]);
}, 30000);
