import { withDb } from "@/lib/http";
import { lookupToken } from "@/lib/tokens/lookup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request) {
  const mint = new URL(request.url).searchParams.get("mint") ?? "";
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  return withDb((db) => lookupToken(db, mint, ip));
}
