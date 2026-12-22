import { cronAuthorized, unauthorized } from "@/lib/http";
import { getDb } from "@/lib/db";
import { enroll, rollingStudy } from "@/lib/buyer-quality/worker";

import { enrollProspective } from "@/lib/buyer-quality/prospective-worker";
import { enrollResearch } from "@/lib/buyer-quality/research";

export const dynamic = "force-dynamic";
export async function GET(request:Request) {
  if (!process.env.CRON_SECRET?.trim() || !cronAuthorized(request)) return unauthorized();
  const db = await getDb();
  const enrolled = await enroll(db, rollingStudy);
  const legacy = await enroll(db, "bq-v1");
  const research = process.env.VERCEL_ENV === "production" ? await enrollResearch(db) : 0;
  const prospective = process.env.VERCEL_ENV === "production" ? await enrollProspective(db) : 0;
  console.info("Buyer Quality enrollment completed", {enrolled, legacy, research, prospective});
  return Response.json({enrolled, legacy, research, prospective});
}

