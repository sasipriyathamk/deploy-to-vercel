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

export function cronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return process.env.NODE_ENV !== "production";
  return request.headers.get("authorization") === `Bearer ${secret}`;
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
