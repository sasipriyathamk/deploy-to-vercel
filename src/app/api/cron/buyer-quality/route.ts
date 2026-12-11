import { cronAuthorized, unauthorized } from "@/lib/http";
import { getDb } from "@/lib/db";
import { enroll } from "@/lib/buyer-quality/worker";

export const dynamic = "force-dynamic";
export async function GET(request:Request) {
  if (!process.env.CRON_SECRET?.trim() || !cronAuthorized(request)) return unauthorized();
  const revision="bq-v1";
  const enrolled=await enroll(await getDb(),revision);
  console.info("Buyer Quality enrollment completed", {enrolled});
  return Response.json({enrolled});
}
