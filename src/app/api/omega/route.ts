import { pageOf } from "@/lib/omega/board";
import { getDb } from "@/lib/db";
import { loadOmega } from "@/lib/omega/read";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    return Response.json(
      pageOf(await loadOmega(await getDb()), new URL(request.url).searchParams),
      {
        headers: { "Cache-Control": "public, max-age=0, s-maxage=10" },
      },
    );
  } catch {
    return new Response(null, { status: 503 });
  }
}
