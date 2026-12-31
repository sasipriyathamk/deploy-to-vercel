import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { it, expect } from "vitest";
import * as schema from "@/lib/db/schema";
import { isWatchedAddress, watchedAddressSet } from "@/lib/db/repo";

it("keyed membership matches full set, including enable changes without cache", async () => {
  const pg = new PGlite();
  try {
    await pg.exec("CREATE TABLE wallets(address text PRIMARY KEY, enabled boolean NOT NULL); INSERT INTO wallets VALUES ('yes',true),('no',false)");
    const db = drizzle(pg, {schema});
    for (const address of ["yes", "no", "missing"])
      expect(await isWatchedAddress(db, address)).toBe((await watchedAddressSet(db)).has(address));
    await pg.exec("UPDATE wallets SET enabled=NOT enabled");
    for (const address of ["yes", "no", "missing"])
      expect(await isWatchedAddress(db, address)).toBe((await watchedAddressSet(db)).has(address));
  } finally { await pg.close(); }
}, 30000);
