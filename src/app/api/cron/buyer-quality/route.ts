import { cronAuthorized, unauthorized } from "@/lib/http";
import { getDb } from "@/lib/db";
import { enroll } from "@/lib/buyer-quality/worker";

export const dynamic = "force-dynamic";
export async function GET(request:Request) {
  if (!process.env.CRON_SECRET?.trim() || !cronAuthorized(request)) return unauthorized();
  const revision=process.env.KEEL_BQ_REVISION;
  if (!revision || process.env.KEEL_BQ_WORKER !== "1" || process.env.KEEL_BQ_JOURNAL !== "1"
      || process.env.KEEL_BQ_ENROLL !== "1") return Response.json({disabled:true});
  const enrolled=await enroll(await getDb(),revision);
  console.info("Buyer Quality enrollment completed", {enrolled});
  return Response.json({enrolled});
}
