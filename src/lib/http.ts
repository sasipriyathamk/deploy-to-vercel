import { after, NextResponse } from "next/server";
import { DatabaseNotConfigured, getDb, type AppDb } from "@/lib/db/index";

export class HttpError extends Error {
  readonly status: number;
  readonly extra?: Record<string, unknown>;

  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.extra = extra;
  }
}

export async function withDb(run: (db: AppDb) => Promise<unknown>): Promise<NextResponse> {
  try {
    const db = await getDb();
    return NextResponse.json(await run(db));
  } catch (error) {
    if (error instanceof HttpError) {
      return NextResponse.json({ error: error.message, ...(error.extra ?? {}) }, { status: error.status });
    }
    if (error instanceof DatabaseNotConfigured) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    console.error(error);
    return NextResponse.json({ error: "Something went wrong." }, { status: 500 });
  }
}

/** Public read APIs: let the CDN serve repeats for a minute so visitors don't re-run heavy queries on the database. */
export async function withDbCached(run: (db: AppDb) => Promise<unknown>, seconds = 60): Promise<NextResponse> {
  const response = await withDb(run);
  if (response.ok) response.headers.set("Cache-Control", `public, s-maxage=${seconds}, stale-while-revalidate=${seconds * 5}`);
  return response;
}

/** Header our server-side kicks send so chained crons stay authorized without looking like Vercel Cron. */
export const CRON_KICK_HEADER = "x-keel-cron-kick";

export function cronAuthHeaders(secret: string): Record<string, string> {
  return { authorization: `Bearer ${secret}`, [CRON_KICK_HEADER]: secret };
}

/** Prefer the public production host. Vercel Cron request.url is often the
 *  unique deployment URL, which has Deployment Protection and 302s chained kicks. */
export function cronOrigin(request: Request): string {
  const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (prod) return prod.startsWith("http") ? prod.replace(/\/$/, "") : `https://${prod}`;
  return new URL(request.url).origin;
}


function hasBearerCronSecret(request: Request, secret: string): boolean {
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

/** Vercel Cron sends user-agent vercel-cron/1.0 and x-vercel-cron-schedule. Do not trust UA alone. */
function isVercelCron(request: Request): boolean {
  const ua = request.headers.get("user-agent") ?? "";
  return ua.includes("vercel-cron") || Boolean(request.headers.get("x-vercel-cron-schedule"));
}

function isInternalCronKick(request: Request, secret: string): boolean {
  return request.headers.get(CRON_KICK_HEADER) === secret;
}

/**
 * Cron routes accept Vercel Cron (Bearer CRON_SECRET, which Vercel sends automatically)
 * or an internal kick that also presents the secret in x-keel-cron-kick.
 * Bearer alone is not enough: external schedulers (cron-job.org) already have that header.
 * Returns 401 before any DB or lock work when this is false.
 */
export function cronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return process.env.NODE_ENV !== "production";
  if (!hasBearerCronSecret(request, secret)) return false;
  return isVercelCron(request) || isInternalCronKick(request, secret);
}

/** Bounded caller categories only. Never log credentials or arbitrary user agent strings. */
export function logCronRejection(request: Request, route: "poll" | "cycle"): void {
  const ua = (request.headers.get("user-agent") ?? "").toLowerCase();
  const caller = ua.includes("vercel-cron") ? "vercel-cron" : ua.includes("cron-job.org") ? "cron-job.org" : ua.includes("keel-pipeline-schedule") ? "github-pipeline" : "other";
  console.warn("[keel] cron unauthorized", { route, caller, hasAuthorization: request.headers.has("authorization"), hasKickHeader: request.headers.has(CRON_KICK_HEADER), hasScheduleHeader: request.headers.has("x-vercel-cron-schedule") });
}

export function webhookAuthorized(request: Request): boolean {
  const secret = process.env.HELIUS_WEBHOOK_SECRET?.trim();
  if (!secret) return true;
  const header = request.headers.get("authorization");
  const secretParam = new URL(request.url).searchParams.get("secret");
  return header === `Bearer ${secret}` || secretParam === secret;
}

export function unauthorized(): NextResponse {
  return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
}

/**
 * External schedulers (cron-job.org free tier) cap requests at 30s, shorter than a cron drain.
 * With `?background=1` the route answers 202 right away and runs the same work after the
 * response, inside the function's maxDuration. Without it, behaviour is unchanged.
 */
export function runCronMaybeInBackground(
  request: Request,
  run: (db: AppDb) => Promise<unknown>,
): Promise<NextResponse> | NextResponse {
  if (new URL(request.url).searchParams.get("background") !== "1") return withDb(run);
  after(async () => {
    try {
      await run(await getDb());
    } catch (error) {
      console.error("[keel] background cron failed", error instanceof Error ? error.message.slice(0, 200) : "error");
    }
  });
  return NextResponse.json({ accepted: true }, { status: 202 });
}
