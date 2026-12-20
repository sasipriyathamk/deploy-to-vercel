import { after } from "next/server";
import { cronAuthHeaders, cronOrigin } from "@/lib/http";

/**
 * Fire the capture worker as its own function invocation after a pipeline cron, so capture
 * never eats the pipeline's 120s budget. Fire-and-forget; capture has its own lease.
 */
export function kickCapture(request: Request): void {
  if (process.env.CAPTURE_DISABLED === "1") return;
  const secret = process.env.CRON_SECRET?.trim();
  const origin = cronOrigin(request);
  after(async () => {
    try {
      await fetch(`${origin}/api/cron/capture?background=1`, {
        headers: secret ? cronAuthHeaders(secret) : {},
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Next cron run kicks again.
    }
  });
}

/**
 * Fire live prices + OHLCV candle peaks (/api/cron/live) as their own invocation after every pipeline cron.
 * The tick used to run this only when it had < 38s elapsed, so a 47s poll starved candle reads.
 * The live route holds a 150s lease, so overlapping kicks are no-ops.
 */
export function kickLive(request: Request): void {
  const secret = process.env.CRON_SECRET?.trim();
  const origin = cronOrigin(request);
  after(async () => {
    try {
      await fetch(`${origin}/api/cron/live?background=1`, {
        headers: secret ? cronAuthHeaders(secret) : {},
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Next cron run kicks again.
    }
  });
}

/** Fire the Keelo paper trader (/api/cron/keelo) after a pipeline cron. Its lease allows one run per ~4.5 min. */
export function kickKeelo(request: Request): void {
  if (process.env.KEELO_DISABLED === "1") return;
  const secret = process.env.CRON_SECRET?.trim();
  const origin = cronOrigin(request);
  after(async () => {
    try {
      await fetch(`${origin}/api/cron/keelo?background=1`, {
        headers: secret ? cronAuthHeaders(secret) : {},
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Next cron run kicks again.
    }
  });
}

/** Fire /api/cron/wallet-follow as its own invocation after poll (own 60s budget, never blocks main poll). */
export function kickWalletFollow(request: Request): void {
  const secret = process.env.CRON_SECRET?.trim();
  const origin = cronOrigin(request);
  after(async () => {
    try {
      await fetch(`${origin}/api/cron/wallet-follow?background=1`, {
        headers: secret ? cronAuthHeaders(secret) : {},
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Next cron run kicks again.
    }
  });
}

/** Research queue runs on the existing five-minute poll; no new cron schedule. */
export function kickResearch(request:Request):void {
  if(process.env.VERCEL_ENV!=="production" || process.env.RESEARCH_DISABLED==="1")return;
  const secret=process.env.CRON_SECRET?.trim(),origin=cronOrigin(request);
  if(!secret)return;
  after(async()=>{try{await fetch(origin+"/api/cron/unified-research?background=1",{
    headers:cronAuthHeaders(secret),cache:"no-store",signal:AbortSignal.timeout(8000)});
  }catch{/* next poll retries */}});
}
