import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { it, expect } from "vitest";
import * as schema from "@/lib/db/schema";
import { isWatchedAddress, watchedAddressSet } from "@/lib/db/repo";

it("keyed membership matches full set, including enable changes without cache", async () => {
  const pg = new PGlite();
  try {
    await pg.exec("CREATE TABLE wallets(address text PRIMARY KEY, enabled boolean NOT NULL,poll_tier text NOT NULL DEFAULT 'primary'); INSERT INTO wallets(address,enabled) VALUES ('yes',true),('no',false)");
    const db = drizzle(pg, {schema});
    for (const address of ["yes", "no", "missing"])
      expect(await isWatchedAddress(db, address)).toBe((await watchedAddressSet(db)).has(address));
    await pg.exec("UPDATE wallets SET enabled=NOT enabled");
    for (const address of ["yes", "no", "missing"])
      expect(await isWatchedAddress(db, address)).toBe((await watchedAddressSet(db)).has(address));
    await pg.exec("UPDATE wallets SET enabled=true,poll_tier='reserve' WHERE address='yes'");
    expect(await isWatchedAddress(db,"yes")).toBe(true); // already captured historical job
    expect((await watchedAddressSet(db)).has("yes")).toBe(false); // no new webhook collection
  } finally { await pg.close(); }
}, 30000);
