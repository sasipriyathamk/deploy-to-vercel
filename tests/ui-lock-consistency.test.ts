import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { isVisibleLock, loadCounts, loadList, loadReview, reviewStats, statsEligible } from "@/lib/ui/data";
import { filterFresh, freshStats, loadFresh, migratedLabel } from "@/lib/ui/fresh";
import { matchesEntryBand } from "@/lib/ui/entry-bands";
import { walletReview, walletTokens } from "@/lib/wallets/review";

it("reconciles retained and discovery-visible lock cohorts, sticky milestones, wallet lock outcomes and migration evidence", async () => {
  const client = new PGlite();
  try {
    const db = drizzle(client, { schema });
    await applyMigrations(db);
    await client.exec(`
      INSERT INTO wallets(address,label,enabled) VALUES ('wallet','Wallet',true);
      INSERT INTO tokens(mint,symbol,first_seen_at,first_seen_mcap_usd,last_mcap_usd,price_at,confidence,graduated,pair_created_at)
      VALUES
        ('A','Won then fell',now(),10000,3000,now(),75,true,now()-interval '2 hours'),
        ('B','Hidden loss',now(),10000,4000,now(),90,false,null),
        ('C','Visible open',now(),10000,21000,now(),65,true,now()),
        ('D','Log only',now(),10000,35000000,now(),95,true,now()),
        ('E','Re-lock',now(),10000,30000,now(),92,false,null),
        ('F','Lower entry',now(),10000,15000,now(),90,false,null);
      INSERT INTO conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd,cur_mcap_usd,peak_mcap_usd,hit_2x_at,pre_graduation,relock)
      VALUES
        ('A',now()-interval '1 hour',85,20000,3000,100000,now()-interval '30 minutes',true,false),
        ('B',now()-interval '1 hour',90,20000,4000,25000,null,true,false),
        ('C',now()-interval '1 hour',90,20000,20000,30000,null,true,false),
        ('D',now()-interval '1 hour',95,17000000,35000000,35000000,now(),false,false),
        ('E',now()-interval '1 hour',87,20000,30000,80000,null,false,true),
        ('F',now()-interval '1 hour',87,10000,15000,30000,null,false,false);
      INSERT INTO raw_events(signature,wallet,mint,side,err,ingested_at)
      SELECT 'sig'||mint,'wallet',mint,'buy',false,now() FROM tokens;
    `);
    const all = await loadReview(db, true);
    const visible = await loadReview(db);
    expect(all).toHaveLength(6);
    expect(visible.map(r => r.mint).sort()).toEqual(all.filter(isVisibleLock).map(r => r.mint).sort());
    expect((await loadCounts(db, 0)).locked).toBe(visible.length);
    expect((await loadList(db, "locked", 0, "", "any", 1)).total).toBe(visible.length);
    expect((await loadList(db, "locked", 0, "", "any", 1, "11-25")).items.map(r => r.mint).sort()).toEqual(visible.filter(r => matchesEntryBand(r.lock?.entry, "11-25")).map(r => r.mint).sort());
    expect(matchesEntryBand(600000, "200-600")).toBe(true);
    expect(matchesEntryBand(600000, "over600")).toBe(false);
    expect(matchesEntryBand(15000000, "over600")).toBe(true);
    expect(matchesEntryBand(15000001, "over15m")).toBe(true);
    expect(matchesEntryBand(25000, "11-25")).toBe(false);
    expect(matchesEntryBand(25000, "25-50")).toBe(true);
    expect(all.filter(statsEligible).map(r => r.mint).sort()).toEqual(["A", "B", "C"]);
    expect(reviewStats(all)).toMatchObject({ locks: 3, win: 1, loss: 1, open: 1, winRate: 0.5, hit3x: 1, hit4x: 1, hit5x: 1, hit10x: 0 });
    expect(reviewStats(visible)).toMatchObject({ locks: 1, win: 0, loss: 0, open: 1, winRate: null });
    const { fresh, post } = await loadFresh(db);
    expect(fresh.length + post.length).toBe(all.length);
    expect(freshStats(fresh)).toMatchObject({ n: 3, hit2x: 1, loss: 1, open: 1, migrated: 2 });
    expect(freshStats(post).n).toBe(0);
    expect(filterFresh(fresh, "all", 0, false, "loss").map(r => r.mint)).toEqual(["B"]);
    expect(filterFresh(fresh, "migrated", 0, false, "all").map(r => r.mint).sort()).toEqual(["A", "C"]);
    const a = fresh.find(r => r.mint === "A")!;
    expect(a.nowX).toBeCloseTo(.15);
    expect(a.peakX).toBe(5);
    expect(migratedLabel(a.migratedAt, a.lockAt, a.migrated)).toBe("migrated · time unknown");
    expect(migratedLabel(31000, 1000, true)).toBe("<1 min after lock");
    const wallet = await walletReview(db, "all", true);
    expect(wallet.wallets.find(w => w.address === "wallet")).toMatchObject({ tokens: 6, eligibleLocks: 3, lockWins: 1, lockLosses: 1 });
    const wVisible = await walletReview(db, "all");
    expect(wVisible.wallets.find(w => w.address === "wallet")).toMatchObject({ tokens: 4, eligibleLocks: 1, lockWins: 0 });
    const detail = await walletTokens(db, "wallet", "all", 0, 50, "time", "desc", true);
    const wA = detail.tokens.find(r => r.mint === "A")!;
    expect(wA).toMatchObject({ refKind: "lock", refMcap: 20000, conf: 85, peakX: 5, lockOutcome: "win" });
    expect(wA.nowX).toBeCloseTo(a.nowX!);
  } finally { await client.close(); }
}, 30000);
