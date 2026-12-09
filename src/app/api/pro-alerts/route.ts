import { HttpError, withDbCached } from "@/lib/http";
import { listProAlerts } from "@/lib/pro-alerts/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return withDbCached((db) => {
    const limit = Number(query.get("limit") ?? 40);
    const offset = Number(query.get("offset") ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) {
      throw new HttpError(400, "Use a limit between 1 and 100 and an offset between 0 and 100000.");
    }
    return listProAlerts(db, limit, offset);
  });
}
