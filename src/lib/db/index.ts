import { requireNeonUrl } from "../../../db/neon-url.mjs";
import fs from "node:fs";
import path from "node:path";
import { drizzle as drizzleNeon, type NeonDatabase } from "drizzle-orm/neon-serverless";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { Pool } from "@neondatabase/serverless";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";

export type AppDb = NeonDatabase<typeof schema> | PgliteDatabase<typeof schema>;

export class DatabaseNotConfigured extends Error {
  constructor() {
    super("DATABASE_URL is not set. Add a Neon Postgres connection string before deploying.");
    this.name = "DatabaseNotConfigured";
  }
}

type DatabaseHandle = {
  db: AppDb;
  mode: "postgres" | "pglite";
};

const globalState = globalThis as typeof globalThis & {
  __keelDb?: Promise<DatabaseHandle>;
};

async function openDatabase(): Promise<DatabaseHandle> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    const pool = new Pool({
      connectionString: requireNeonUrl(databaseUrl),
      // Home refreshes run several queries in parallel; with max 2 the extras queued and hit the connect timeout.
      max: Number(process.env.PG_POOL_MAX || 6),
      idleTimeoutMillis: 10_000,
      allowExitOnIdle: true,
      connectionTimeoutMillis: 20_000,
    });
    pool.on("error", (error: Error) => console.error("[keel] idle Neon connection", error.message));
    const db = drizzleNeon(pool, { schema });
    // Production runs db/migrate.mjs during the build, before serving requests.
    if (process.env.NODE_ENV !== "production") {
      try {
        await applyMigrations(db);
      } catch (error) {
        await pool.end();
        throw error;
      }
    }
    return { db, mode: "postgres" };
  }

  if (process.env.NODE_ENV === "production" && process.env.ALLOW_PGLITE !== "1") {
    throw new DatabaseNotConfigured();
  }

  const { PGlite } = await import("@electric-sql/pglite");
  const dir = process.env.PGLITE_DIR || path.join(process.cwd(), ".data", "pglite");
  fs.mkdirSync(dir, { recursive: true });
  const client = new PGlite(dir);
  const db = drizzlePglite(client, { schema });
  await applyMigrations(db);
  console.info(`[keel] embedded Postgres at ${dir}. Set DATABASE_URL for Vercel.`);
  return { db, mode: "pglite" };
}

export async function getDatabase(): Promise<DatabaseHandle> {
  if (!globalState.__keelDb) {
    globalState.__keelDb = openDatabase().catch((error) => {
      globalState.__keelDb = undefined;
      throw error;
    });
  }
  return globalState.__keelDb;
}

export async function getDb(): Promise<AppDb> {
  return (await getDatabase()).db;
}
