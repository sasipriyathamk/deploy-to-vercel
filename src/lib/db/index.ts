import fs from "node:fs";
import path from "node:path";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import pg from "pg";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";

export type AppDb = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;

export class DatabaseNotConfigured extends Error {
  constructor() {
    super("DATABASE_URL is not set. Add a Postgres connection string before deploying.");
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

function sslConfig(connectionString: string): pg.ConnectionConfig["ssl"] {
  const ca = process.env.DATABASE_CA_CERT?.trim();
  if (ca) return { ca, rejectUnauthorized: true };
  if (/localhost|127\.0\.0\.1/.test(connectionString)) return undefined;
  return { rejectUnauthorized: false };
}

// pg's URL parser treats sslmode=require as verify-full, which rejects managed-Postgres
// CAs (e.g. Aiven) that aren't in Node's trust store. Drop it and use sslConfig() instead.
function stripSslMode(connectionString: string): string {
  return (() => {
    try {
      const url = new URL(connectionString);
      for (const key of ["sslmode", "uselibpqcompat", "channel_binding"]) url.searchParams.delete(key);
      return url.toString();
    } catch {
      return connectionString;
    }
  })();
}

async function openDatabase(): Promise<DatabaseHandle> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    const pool = new pg.Pool({
      connectionString: stripSslMode(databaseUrl),
      // Small pool per serverless instance: Aiven free tier caps connections (~20).
      max: Number(process.env.PG_POOL_MAX || 2),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      allowExitOnIdle: true,
      ssl: sslConfig(databaseUrl),
    });
    const db = drizzlePg(pool, { schema });
    await applyMigrations(db);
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
