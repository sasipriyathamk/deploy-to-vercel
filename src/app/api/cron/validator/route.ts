import { cronAuthorized, unauthorized, withDb } from "@/lib/http";
import { runValidator } from "@/lib/validator/run";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export const preferredRegion="sin1";
export const maxDuration=180;
export async function GET(request:Request){
  if(!cronAuthorized(request))return unauthorized();
  return withDb(runValidator);
}
