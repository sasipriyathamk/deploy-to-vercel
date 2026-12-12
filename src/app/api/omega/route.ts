import { getDb } from "@/lib/db";
import { loadOmega } from "@/lib/omega/read";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    return Response.json(await loadOmega(await getDb()), {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=10" },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
