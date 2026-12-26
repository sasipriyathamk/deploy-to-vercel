import { importFigures, figuresImportSchema, setFigureTracking, trackingSchema } from "@/lib/figures/store";
import { HttpError, withDb } from "@/lib/http";
import { writeDenied } from "@/lib/write-auth";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  return withDb(async (db) => {
    const payload = figuresImportSchema.safeParse(await request.json().catch(() => null));
    if (!payload.success) throw new HttpError(400, "Invalid public figures batch.");
    return importFigures(db, payload.data);
  });
}

export async function PATCH(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  return withDb(async (db) => {
    const input = trackingSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new HttpError(400, "Invalid wallet tracking request.");
    return setFigureTracking(db, input.data);
  });
}
