import { runK3 } from "@/lib/k3";
import { after } from "next/server";
import { cronAuthorized, unauthorized, withDb } from "@/lib/http";
import { processQueue, newQueueTiming, type QueueRun } from "@/lib/pipeline";
import { tryParseLease, releaseParseLease } from "@/lib/logic/parse-lease";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 240;

const PARSE_RUN_BUDGET_MS = 200_000;

/** Dedicated queue drain (parse_rpc backlog included). Uses the shared Helius gate. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return withDb(async (db) => {
    const claimedAt=await tryParseLease(db);
    if (!claimedAt) {
      console.info("[keel] parse_run", JSON.stringify({ outcome: "lease_busy" }));
      return { route: "parse", skipped: "another parse run is active" };
    }
    const timing = newQueueTiming();
    const started = Date.now();
    let queue: QueueRun | undefined;
    let outcome = "error";
    try {
      queue = await processQueue(db, 12, PARSE_RUN_BUDGET_MS, { timing });
      if (process.env.KEEL_K3_ENABLED === "1") after(() => runK3(db));
      outcome = "returned";
      return { route: "parse", queue };
    } finally {
      try { await releaseParseLease(db,claimedAt); }
      catch (error) { outcome = "lease_release_error"; throw error; }
      finally {
        // Bounded aggregate receipt: no signature, wallet, mint, or error payload.
        console.info("[keel] parse_run", JSON.stringify({ outcome, wallMs: Math.max(0, Date.now() - started), timing,
          claimed: queue?.claimed, done: queue?.done, released: queue?.released, failed: queue?.failed, pending: queue?.pending,
          parseRpc: queue?.byType.parse_rpc, parse: queue?.byType.parse, overdueT60: queue?.byType.recheck_t60 }));
      }
    }
  });
}
