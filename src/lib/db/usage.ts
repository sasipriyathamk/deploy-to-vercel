import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";

/** Neon Free plan storage cap. Neon counts 1 GB as 10^9 bytes. */
export const STORAGE_CAP_BYTES = 1_000_000_000;
/** Neon Free plan compute cap for the current billing period. */
export const COMPUTE_CAP_HOURS = 100;
export const USAGE_CACHE_MS = 10 * 60 * 1000;
const ERROR_CACHE_MS = 30_000;
const NEON_API = "https://console.neon.tech/api/v2";

export type ComputeHint = "add_key" | "unavailable";
export type DbErrorKind = "quota" | "suspended" | "compute_limit" | "down";
export type UsageLevel = "ok" | "amber" | "red";

export type StorageUsage = { bytes: number; capBytes: number; percent: number };
export type ComputeUsage = { hours: number; capHours: number; percent: number; periodStart?: string };

export type DbUsagePayload = {
  storage: StorageUsage | null;
  compute: ComputeUsage | null;
  computeHint: ComputeHint | null;
  dbError: DbErrorKind | null;
  highestPercent: number | null;
  level: UsageLevel;
  asOf: string;
};

export function percentOf(used: number, cap: number): number {
  if (!(cap > 0) || !Number.isFinite(used) || used < 0) return 0;
  return (used / cap) * 100;
}

export function highestPercent(storage: StorageUsage | null, compute: ComputeUsage | null): number | null {
  const values = [storage?.percent, compute?.percent].filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return values.length ? Math.max(...values) : null;
}

export function usageLevel(highest: number | null, dbError: DbErrorKind | null): UsageLevel {
  if (dbError === "quota" || dbError === "suspended" || dbError === "compute_limit") return "red";
  if (highest == null) return "ok";
  if (highest >= 90) return "red";
  if (highest >= 75) return "amber";
  return "ok";
}

export function classifyDbError(message: string): DbErrorKind {
  const text = message.toLowerCase();
  if (/comput(?:e)?[\s_-]*limit|compute time quota|compute[_\s-]*hours? quota|cu[_\s-]*hours?/.test(text)) return "compute_limit";
  if (/suspend/.test(text)) return "suspended";
  if (/quota|exceeded the (?:storage|plan|resource) limit|plan limit|storage limit/.test(text)) return "quota";
  return "down";
}

export function endpointIdFromHost(host: string): string | null {
  const first = host.split(".")[0]?.toLowerCase() ?? "";
  const base = first.replace(/-pooler$/, "");
  return base.startsWith("ep-") && base.length > 3 ? base : null;
}

export function hostFromConnectionString(connectionString: string): string | null {
  try {
    const parsed = new URL(connectionString);
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

export function hostFromEnv(env: NodeJS.Dict<string> = process.env): string | null {
  for (const key of ["DATABASE_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL", "POSTGRES_URL_NON_POOLING", "POSTGRES_URL_NO_SSL", "POSTGRES_PRISMA_URL"]) {
    const value = env[key]?.trim();
    if (!value) continue;
    const host = hostFromConnectionString(value);
    if (host) return host;
  }
  for (const key of ["PGHOST_UNPOOLED", "POSTGRES_HOST", "PGHOST"]) {
    const host = env[key]?.trim();
    if (host) return host;
  }
  return null;
}

function buildPayload(parts: {
  storage: StorageUsage | null;
  compute: ComputeUsage | null;
  computeHint: ComputeHint | null;
  dbError: DbErrorKind | null;
}): DbUsagePayload {
  const highest = highestPercent(parts.storage, parts.compute);
  return {
    ...parts,
    highestPercent: highest,
    level: usageLevel(highest, parts.dbError),
    asOf: new Date().toISOString(),
  };
}

type CacheEntry = { expiresAt: number; value: DbUsagePayload };
const globalState = globalThis as typeof globalThis & {
  __keelDbUsage?: CacheEntry;
  __keelDbUsageInflight?: Promise<DbUsagePayload>;
  __keelNeonProjectId?: string;
};

export function clearUsageCache() {
  globalState.__keelDbUsage = undefined;
  globalState.__keelDbUsageInflight = undefined;
}

async function readStorage(): Promise<{ storage: StorageUsage | null; dbError: DbErrorKind | null }> {
  try {
    const db = await getDb();
    const rows = asRows<{ size: string | number }>(await db.execute(sql`SELECT pg_database_size(current_database()) AS size`));
    const bytes = asNumber(rows[0]?.size);
    if (bytes == null) return { storage: null, dbError: "down" };
    return {
      storage: { bytes, capBytes: STORAGE_CAP_BYTES, percent: percentOf(bytes, STORAGE_CAP_BYTES) },
      dbError: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { storage: null, dbError: classifyDbError(message) };
  }
}

async function neonGet(path: string, key: string): Promise<{ ok: boolean; status: number; json: unknown }> {
  const response = await fetch(`${NEON_API}${path}`, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    cache: "no-store",
  });
  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { ok: response.ok, status: response.status, json };
}

function paginationCursor(json: unknown): string | undefined {
  if (!json || typeof json !== "object") return undefined;
  const body = json as { next_cursor?: unknown; pagination?: { cursor?: unknown } };
  const cursor = body.pagination?.cursor ?? body.next_cursor;
  return typeof cursor === "string" && cursor ? cursor : undefined;
}

async function projectIdFromEndpoints(key: string, host: string | null, endpointId: string | null): Promise<string | null> {
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) query.set("cursor", cursor);
    const listed = await neonGet(`/projects?${query}`, key);
    if (!listed.ok) return null;
    const projects = (listed.json as { projects?: { id?: string }[] } | null)?.projects ?? [];
    for (const project of projects) {
      if (!project.id) continue;
      const endpoints = await neonGet(`/projects/${encodeURIComponent(project.id)}/endpoints`, key);
      if (!endpoints.ok) continue;
      const items = (endpoints.json as { endpoints?: { id?: string; host?: string }[] } | null)?.endpoints ?? [];
      for (const endpoint of items) {
        if (endpointId && endpoint.id === endpointId) return project.id;
        if (host && endpoint.host && (endpoint.host === host || host.startsWith(`${endpoint.id}.`) || host.startsWith(`${endpoint.id}-pooler.`))) {
          return project.id;
        }
      }
    }
    cursor = paginationCursor(listed.json);
    if (!cursor || projects.length === 0) break;
  }
  return null;
}

export async function resolveNeonProjectId(key: string, env: NodeJS.Dict<string> = process.env): Promise<string | null> {
  const fromEnv = env.NEON_PROJECT_ID?.trim();
  if (fromEnv) return fromEnv;
  if (globalState.__keelNeonProjectId) return globalState.__keelNeonProjectId;
  const host = hostFromEnv(env);
  const endpointId = host ? endpointIdFromHost(host) : null;
  if (!host && !endpointId) return null;
  const projectId = await projectIdFromEndpoints(key, host, endpointId);
  if (projectId) globalState.__keelNeonProjectId = projectId;
  return projectId;
}

/**
 * Free-plan compute usage lives on GET /projects/{id} (`compute_time_seconds` for
 * the current billing period). `/consumption_history/v2/projects` returns 403 on Free.
 */
async function readCompute(key: string): Promise<{ compute: ComputeUsage | null; computeHint: ComputeHint | null }> {
  try {
    const projectId = await resolveNeonProjectId(key);
    if (!projectId) return { compute: null, computeHint: "unavailable" };
    const result = await neonGet(`/projects/${encodeURIComponent(projectId)}`, key);
    if (!result.ok) return { compute: null, computeHint: "unavailable" };
    const project = (result.json as { project?: { compute_time_seconds?: unknown; consumption_period_start?: unknown } } | null)?.project;
    const seconds = asNumber(project?.compute_time_seconds);
    if (seconds == null) return { compute: null, computeHint: "unavailable" };
    const periodStart = typeof project?.consumption_period_start === "string" ? project.consumption_period_start : undefined;
    return {
      compute: {
        hours: seconds / 3600,
        capHours: COMPUTE_CAP_HOURS,
        percent: percentOf(seconds / 3600, COMPUTE_CAP_HOURS),
        periodStart,
      },
      computeHint: null,
    };
  } catch {
    return { compute: null, computeHint: "unavailable" };
  }
}

async function measureUsage(): Promise<DbUsagePayload> {
  const key = process.env.NEON_API_KEY?.trim();
  const storagePart = await readStorage();
  if (!key) {
    return buildPayload({
      storage: storagePart.storage,
      compute: null,
      computeHint: "add_key",
      dbError: storagePart.dbError,
    });
  }
  const computePart = await readCompute(key);
  return buildPayload({
    storage: storagePart.storage,
    compute: computePart.compute,
    computeHint: computePart.computeHint,
    dbError: storagePart.dbError,
  });
}

export async function getDbUsage(): Promise<DbUsagePayload> {
  const cached = globalState.__keelDbUsage;
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  if (globalState.__keelDbUsageInflight) return globalState.__keelDbUsageInflight;
  const inflight = measureUsage()
    .then((value) => {
      const ttl = value.dbError || (value.computeHint === "unavailable" && !value.storage) ? ERROR_CACHE_MS : USAGE_CACHE_MS;
      globalState.__keelDbUsage = { value, expiresAt: Date.now() + ttl };
      return value;
    })
    .finally(() => {
      globalState.__keelDbUsageInflight = undefined;
    });
  globalState.__keelDbUsageInflight = inflight;
  return inflight;
}
