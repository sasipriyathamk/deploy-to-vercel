import { cronAuthorized, unauthorized } from "@/lib/http";
import { getDb } from "@/lib/db";
import { enroll, rollingStudy } from "@/lib/buyer-quality/worker";

export const dynamic = "force-dynamic";
export async function GET(request:Request) {
  if (!process.env.CRON_SECRET?.trim() || !cronAuthorized(request)) return unauthorized();
  const db = await getDb();
  const enrolled = await enroll(db, rollingStudy);
  const legacy = await enroll(db, "bq-v1");
  console.info("Buyer Quality enrollment completed", {enrolled, legacy});
  return Response.json({enrolled, legacy});
}
