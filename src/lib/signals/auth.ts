import { timingSafeEqual } from "node:crypto";

/** Optional bearer auth for agent endpoints: open when KEEL_SIGNALS_TOKEN is unset. */
export function signalsAuthorized(request: Request): boolean {
  const token = process.env.KEEL_SIGNALS_TOKEN?.trim();
  if (!token) return true;
  const got = Buffer.from(request.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${token}`);
  return got.length === want.length && timingSafeEqual(got, want);
}
