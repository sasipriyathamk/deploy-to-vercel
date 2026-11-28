import { withDb } from "@/lib/http";
import { listWallets, renameSmartWallet } from "@/lib/gmgn/wallet-scan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return withDb((db) => listWallets(db));
}

export async function PATCH(request: Request) {
  const body = await readJson(request);
  return withDb((db) => renameSmartWallet(db, body));
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
