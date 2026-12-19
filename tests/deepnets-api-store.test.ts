import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import * as schema from "@/lib/db/schema";
import { reserveDeepnetsRead, saveDeepnetsResult, loadDeepnetsApiReports, markDeepnetsFailed } from "@/lib/deepnets-api/store";

describe("Deepnets persistent spending limits", () => {
  it("reserves once, reuses successful results, preserves failures and caps daily requests", async () => {
    const pg = new PGlite();
    try {
      await pg.exec(readFileSync("db/migrations/0060_deepnets_api.sql", "utf8"));
      const db = drizzle(pg, { schema });
      const first = await reserveDeepnetsRead(db, "mint", "token-safety");
      expect(first.kind).toBe("reserved");
      if (first.kind !== "reserved") throw new Error("reservation failed");
      expect((await reserveDeepnetsRead(db, "mint", "token-safety")).kind).toBe("cooldown");
      await saveDeepnetsResult(db, first.id, "token-safety", { status: "clean" });
      expect((await reserveDeepnetsRead(db, "mint", "token-safety")).kind).toBe("cached");
      expect((await loadDeepnetsApiReports(db, "mint"))[0]?.payload).toEqual({ status: "clean" });
      const failed = await reserveDeepnetsRead(db, "mint", "social-research");
      if (failed.kind !== "reserved") throw new Error("reservation failed");
      await markDeepnetsFailed(db, failed.id, "unknown settlement");
      expect((await reserveDeepnetsRead(db, "mint", "social-research")).kind).toBe("cooldown");
      await pg.exec("INSERT INTO deepnets_api_attempts(mint,endpoint) SELECT 'other-' || i, 'token-safety' FROM generate_series(1,98) i");
      expect((await reserveDeepnetsRead(db, "mint", "holder-graph")).kind).toBe("budget");
    } finally { await pg.close(); }
  });
});
