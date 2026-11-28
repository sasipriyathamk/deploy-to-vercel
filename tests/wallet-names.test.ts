import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { listWallets, renameSmartWallet } from "@/lib/gmgn/wallet-scan";
import { overlayWalletLabels, type WalletLists } from "@/lib/gmgn/wallets";
import { HttpError } from "@/lib/http";
import { addTrackedWallet, patchTrackedWallet } from "@/lib/wallets/manage";

const A = "EErU3oNUb83n6MvXxYMB38JTWPXwsc7XUCGbqWREuRJa";
const B = "8sZvekak69SRU6yFNJFhg56VTouYGYebd23BLXEXjdmv";

describe("wallet names", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  beforeAll(async () => { await applyMigrations(db); }, 30_000);
  afterAll(async () => { await client.close(); });

  it("rejects a new tracked wallet without a name and does not insert it", async () => {
    await expect(addTrackedWallet(db, { address: A, label: "  " })).rejects.toMatchObject({ status: 400 });
    const rows = asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM wallets WHERE address = ${A}`));
    expect(Number(rows[0]?.n)).toBe(0);
  });

  it("on a duplicate add, returns the existing wallet so the name can be edited", async () => {
    await db.execute(sql`INSERT INTO wallets (address, label, enabled, last_signature, last_polled_at)
      VALUES (${A}, 'Alpha', true, 'sig-tip', now() - interval '5 minutes')`);
    const polled = asRows<{ last_polled_at: string; last_signature: string }>(
      await db.execute(sql`SELECT last_polled_at, last_signature FROM wallets WHERE address = ${A}`),
    )[0];
    try {
      await addTrackedWallet(db, { address: `  ${A}  `, label: "Beta" });
      throw new Error("expected 409");
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      const err = error as HttpError;
      expect(err.status).toBe(409);
      expect(err.extra?.existing).toBe(true);
      expect((err.extra?.wallet as { label: string }).label).toBe("Alpha");
    }
    const after = asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM wallets WHERE address = ${A}`));
    expect(Number(after[0]?.n)).toBe(1);

    const patched = await patchTrackedWallet(db, { address: A, label: "  Beta  " });
    expect(patched.wallet?.label).toBe("Beta");
    const poll = asRows<{ last_polled_at: string; last_signature: string }>(
      await db.execute(sql`SELECT last_polled_at, last_signature FROM wallets WHERE address = ${A}`),
    )[0];
    expect(String(poll.last_signature)).toBe("sig-tip");
    expect(new Date(poll.last_polled_at).toISOString()).toBe(new Date(polled.last_polled_at).toISOString());
  });

  it("updates Multi Intel stored labels when a tracked wallet is renamed", async () => {
    const mint = "Name1111111111111111111111111111111111111pump";
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score) VALUES (${mint}, 'NAME', 'watching', 50)`);
    await db.execute(sql`
      INSERT INTO multi_intel (mint, wallet_count, wallets, reached_at, last_buy_at, notified_count)
      VALUES (
        ${mint}, 2,
        ${JSON.stringify([{ address: A, label: "Alpha", firstBuyAt: null }, { address: B, label: "Other", firstBuyAt: null }])}::jsonb,
        now(), now(), 2
      )`);
    await patchTrackedWallet(db, { address: A, label: "Renamed" });
    const row = asRows<{ wallets: unknown }>(await db.execute(sql`SELECT wallets FROM multi_intel WHERE mint = ${mint}`))[0];
    const wallets = (typeof row.wallets === "string" ? JSON.parse(row.wallets) : row.wallets) as { address: string; label: string }[];
    expect(wallets.find((w) => w.address === A)?.label).toBe("Renamed");
    expect(wallets.find((w) => w.address === B)?.label).toBe("Other");
  });

  it("stores a custom smart/KOL/BC name that scans cannot overwrite, and shows it on token lists", async () => {
    await db.execute(sql`INSERT INTO smart_wallets (address, name, twitter, source, labels, winrate_30d)
      VALUES (${B}, 'GMGN Name', 'kolacct', 'kol', ARRAY['kol'], 0.6)`);
    await renameSmartWallet(db, { address: B, name: "  My KOL  " });
    const listed = await listWallets(db);
    expect(listed.wallets.find((w) => w.address === B)?.name).toBe("My KOL");
    await db.execute(sql`UPDATE smart_wallets SET name = 'GMGN overwrite' WHERE address = ${B}`);
    expect((await listWallets(db)).wallets.find((w) => w.address === B)?.name).toBe("My KOL");

    const lists: WalletLists = {
      mint: "token",
      source: "gmgn_token_top_holders",
      cached: true,
      fetchedAt: null,
      smart: [],
      kol: [{ address: B, name: "GMGN overwrite", winRate: null }],
    };
    const overlaid = await overlayWalletLabels(db, lists);
    expect(overlaid.kol[0]?.name).toBe("My KOL");
  });

  it("pre-marks existing Multi Intel counts so a deploy does not flood ntfy", async () => {
    const mint = "Premark11111111111111111111111111111111111pump";
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd)
      VALUES (${mint}, 'PRE', 'watching', 50, 75, 20000)`);
    await db.execute(sql`
      INSERT INTO multi_intel (mint, wallet_count, wallets, reached_at, last_buy_at, notified_count)
      VALUES (${mint}, 4, '[]'::jsonb, now(), now(), 0)`);
    await db.execute(sql`
      INSERT INTO keel_notifications (mint, kind, notified_at, status, sent_at)
      SELECT m.mint, 'multi:' || gs.n::text, now(), 'sent', now()
      FROM multi_intel m
      CROSS JOIN LATERAL generate_series(2, m.wallet_count) AS gs(n)
      WHERE m.wallet_count >= 2
      ON CONFLICT (mint, kind) DO NOTHING`);
    process.env.NTFY_TOPIC = "test-topic";
    const { flushMultiIntelAlerts } = await import("@/lib/multi-intel");
    const fetcher = (async () => new Response("ok", { status: 200 })) as typeof fetch;
    const result = await flushMultiIntelAlerts(db, { fetcher });
    expect(result.sent).toBe(0);
    expect(result.claimed).toBe(0);
    delete process.env.NTFY_TOPIC;
  });
});
