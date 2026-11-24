import { withDb } from "@/lib/http";
import { listWallets } from "@/lib/gmgn/wallet-scan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return withDb((db) => listWallets(db));
}
