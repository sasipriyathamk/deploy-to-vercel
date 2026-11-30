import { withDb } from "@/lib/http";
import { writeDenied } from "@/lib/write-auth";
import { addTrackedWallets, listTrackedWallets, patchTrackedWallet, removeTrackedWallet } from "@/lib/wallets/manage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return withDb((db) => listTrackedWallets(db));
}

export async function POST(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  const body = await readJson(request);
  return withDb((db) => addTrackedWallets(db, body));
}

export async function PATCH(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  const body = await readJson(request);
  return withDb((db) => patchTrackedWallet(db, body));
}

export async function DELETE(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get("address");
  const body = fromQuery ? { address: fromQuery } : await readJson(request);
  return withDb((db) => removeTrackedWallet(db, body.address));
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
