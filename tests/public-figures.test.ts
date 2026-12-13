import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { figureWalletLinks, importFigures, loadFigures, setFigureTracking } from "@/lib/figures/store";

it("imports profiles, preserves tracking settings and toggles the tracked-wallets table only", async () => {
  const pg = new PGlite();
  try {
    const db = drizzle(pg, { schema });
    await applyMigrations(db);
    const address = "BqpcUWeA5b3DsAAof73yrYh5M4GVmx6dfwPu8bkjzvoX";
    const figure = { slug: "example", name: "Example", handle: null, socials: [], tokens: [], wallets: [{ address, label: "Linked" }] };
    const batch = { observedAt: "2026-12-08T12:00:00.000Z", directoryCount: 2,
      figures: [figure, { ...figure, slug: "no-wallet", wallets: [] }] };

    expect(await importFigures(db, batch)).toEqual({ profiles: 2, walletsAdded: 1 });
    expect(await loadFigures(db)).toHaveLength(2);
    expect(await figureWalletLinks(db)).toMatchObject([{ address, enabled: false, follow_enabled: false }]);

    await setFigureTracking(db, { address, enabled: true });
    await db.execute(sql`UPDATE wallets SET label = 'My label' WHERE address = ${address}`);
    expect(await importFigures(db, batch)).toEqual({ profiles: 2, walletsAdded: 0 });
    expect(asRows(await db.execute(sql`SELECT label FROM wallets WHERE address = ${address}`))).toEqual([{ label: "My label" }]);
    expect(await figureWalletLinks(db)).toMatchObject([{ address, enabled: true, follow_enabled: false }]);

    await importFigures(db, { ...batch, figures: [{ ...figure, slug: "conflict" }] });
    await setFigureTracking(db, { address, enabled: false });
    await expect(setFigureTracking(db, { address, enabled: true })).rejects.toMatchObject({ status: 409 });
    expect(await figureWalletLinks(db)).toMatchObject([
      { address, enabled: false, follow_enabled: false }, { address, enabled: false, follow_enabled: false },
    ]);
  } finally {
    await pg.close();
  }
});
