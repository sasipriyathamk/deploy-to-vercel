import { withDb } from "@/lib/http";
import { listWalletFollow, type WfView } from "@/lib/walletFollow/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VIEWS: WfView[] = ["passed", "survivors", "candidates", "archived", "rejected", "all"];

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const view = (VIEWS.includes(q.get("view") as WfView) ? q.get("view") : "passed") as WfView;
  const limit = Number(q.get("limit") ?? 200) || 200;
  return withDb(async (db) => {
    const out = await listWalletFollow(db, view, limit);
    return { ...out, wallets: out.wallets.map((w) => ({ address: w.address, label: w.label, lastScanAt: w.last_scan_at, lastResult: w.last_result })) };
  });
}
