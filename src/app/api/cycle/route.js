import { after } from "next/server";
import { db, run } from "../../../lib/store.mjs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== "Bearer " + secret)
    return new Response(null, { status: 401 });
  if (process.env.VERCEL_ENV !== "production") return new Response(null, { status: 403 });
  const started = Date.now();
  try {
    return Response.json(
      await run(db(), null, (frame) => {
        if (process.env.KEEL_RESEARCH_ENABLED !== "1") return;
        after(async () => {
          try {
            const { scheduleResearch } = await import("../../../lib/research/scheduler.mjs");
            const remaining = Math.min(30000, 56000 - (Date.now() - started));
            if (remaining < 1000) return;
            await scheduleResearch(frame, {
              enabled: true,
              defer: (task) => task(),
              connect: db,
              timeoutMs: remaining,
            });
          } catch {
            console.warn("Research unavailable");
          }
        });
      }),
    );
  } catch (e) {
    console.error("Keel cycle failed", e.code || "storage or engine");
    return Response.json({ error: "Cycle failed" }, { status: 503 });
  }
}
