import { getDb } from "@/lib/db";
import { allLocks, enrich } from "@/lib/desk/read";
import { detail } from "@/lib/desk/detail";
import { isSolanaAddress } from "@/lib/logic/address";
export const preferredRegion = "sin1";
export async function GET(
  _: Request,
  { params }: { params: Promise<{ mint: string }> },
) {
  const { mint } = await params;
  if (!isSolanaAddress(mint)) return new Response(null, { status: 400 });
  const lock = (await allLocks()).find((t) => t.mint === mint);
  if (!lock) return new Response(null, { status: 404 });
  const db = await getDb();
  const [t] = await enrich(db, [lock], Date.now());
  if (!t) return new Response(null, { status: 404 });
  return Response.json(await detail(db, t), {
    headers: { "Cache-Control": "private,max-age=18" },
  });
}
