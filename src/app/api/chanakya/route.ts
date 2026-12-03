import { readChanakya, readChanakyaSnapshots } from "@/lib/db/chanakya";
import { withDb } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const mint = params.get("mint");
  if (mint && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
    return Response.json({ error: "Invalid Solana mint." }, { status: 400 });
  }
  return withDb(db => mint
    ? readChanakyaSnapshots(db, mint, params.get("before"))
    : readChanakya(db, params));
}
