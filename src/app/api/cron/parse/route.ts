import { runK3 } from "@/lib/k3";
import { after } from "next/server";
import { cronAuthorized, unauthorized, withDb } from "@/lib/http";
import { processQueue } from "@/lib/pipeline";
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
    if (!claimedAt) return { route: "parse", skipped: "another parse run is active" };
    try {
      const queue = await processQueue(db, 12, PARSE_RUN_BUDGET_MS);
      if (process.env.KEEL_K3_ENABLED === "1") after(() => runK3(db));
      return { route: "parse", queue };
    } finally {
      await releaseParseLease(db,claimedAt);
    }
  });
}
