import { getDb } from "@/lib/db";
import { loadOmega } from "@/lib/omega/read";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    return Response.json(await loadOmega(await getDb()), {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=45, stale-while-revalidate=120" },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
