import { after } from "next/server";
import { cronAuthorized, logCronRejection } from "../../../lib/http";
import { db, run } from "../../../lib/store.mjs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(req) {
  if (!process.env.CRON_SECRET?.trim() || !cronAuthorized(req)) {
    logCronRejection(req, "cycle");
    return new Response(null, { status: 401 });
  }
  if (process.env.VERCEL_ENV !== "production") return new Response(null, { status: 403 });
  const started = Date.now();
  try {
    const memory = process.env.KEEL_RESEARCH_MEMORY === "1";
    const enqueue = (frame) => {
      if (process.env.KEEL_RESEARCH_ENABLED !== "1") return;
      after(async () => {
        try {
          const { scheduleResearch } = await import("../../../lib/research/scheduler.mjs");
          const remaining = Math.min(frame.watchOnly ? 12000 : 30000, 56000 - (Date.now() - started));
          if (remaining < 1000) return;
          await scheduleResearch(frame, {
            enabled: true, memory,
            defer: (task) => task(),
            connect: db,
            timeoutMs: remaining,
          });
        } catch {
          console.warn("Research unavailable");
        }
      });
    };
    const result = await run(db(), null, enqueue);
    // Minute ticks between Primary cycles can only sample. No decision replay.
    if (result.skipped && memory) enqueue({ watchOnly: true });
    return Response.json(result);
  } catch (e) {
    console.error("Keel cycle failed", e.code || "storage or engine");
    return Response.json({ error: "Cycle failed" }, { status: 503 });
  }
}
