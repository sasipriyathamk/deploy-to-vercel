import { withDb } from "@/lib/http";
import { tokenSortOf, walletReview, walletTokens, windowOf } from "@/lib/wallets/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?window=24h|7d|all → per-wallet summary. Add &wallet=ADDR[&page=N] → that wallet's tokens (50 per page). Read-only. */
export async function GET(request: Request) {
  const u = new URL(request.url);
  const win = windowOf(u.searchParams.get("window"));
  const wallet = u.searchParams.get("wallet");
  const page = Math.max(0, Number(u.searchParams.get("page")) || 0);
  return withDb((db) => (wallet ? walletTokens(db, wallet, win, page, 50, tokenSortOf(u.searchParams.get("ts")), u.searchParams.get("td") === "asc" ? "asc" : "desc") : walletReview(db, win)));
}
