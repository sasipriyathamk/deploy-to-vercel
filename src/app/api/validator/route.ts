import { withDb } from "@/lib/http";
import { validationLog } from "@/lib/validator/read";
export const dynamic="force-dynamic";
export const preferredRegion="sin1";
export async function GET(request:Request){
  return withDb(db=>validationLog(db,new URL(request.url).searchParams.get("run")??undefined));
}
