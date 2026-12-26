import { writeDenied } from "@/lib/write-auth";
import { getDb } from "@/lib/db";
import { input, notes, save } from "@/lib/desk/manual";
import { invalidate } from "@/lib/desk/read";
import { isSolanaAddress } from "@/lib/logic/address";
export const preferredRegion = "sin1";
type Context = { params: Promise<{ mint: string }> };
export async function GET(req: Request, { params }: Context) {
  const denied = writeDenied(req);
  if (denied) return denied;
  const { mint } = await params;
  if (!isSolanaAddress(mint)) return new Response(null, { status: 400 });
  const data = await notes(await getDb(), mint);
  return data
    ? Response.json(data, { headers: { "Cache-Control": "private,no-store" } })
    : new Response(null, { status: 404 });
}
export async function POST(req: Request, { params }: Context) {
  const denied = writeDenied(req);
  if (denied) return denied;
  const { mint } = await params;
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !isSolanaAddress(mint))
    return Response.json(
      { error: "Check scores, editor and reason." },
      { status: 400 },
    );
  const db = await getDb();
  const result = await save(db, mint, parsed.data);
  if (!result)
    return new Response(null, { status: (await notes(db, mint)) ? 409 : 404 });
  invalidate();
  return Response.json(result);
}
