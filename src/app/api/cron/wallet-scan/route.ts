import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runWalletScan } from "@/lib/gmgn/wallet-scan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return runCronMaybeInBackground(request, (db) => runWalletScan(db));
}
