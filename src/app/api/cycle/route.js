import { db, run } from "../../../lib/store.mjs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== "Bearer " + secret)
    return new Response(null, { status: 401 });
  if (process.env.VERCEL_ENV !== "production")
    return new Response(null, { status: 403 });
  try {
    return Response.json(await run(db()));
  } catch (e) {
    console.error("Keel cycle failed", e.code || "storage or engine");
    return Response.json({ error: "Cycle failed" }, { status: 503 });
  }
}
