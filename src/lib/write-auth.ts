/**
 * Shared-passcode gate for user write actions (review notes, tracked-wallet add/rename/on-off/remove).
 * The browser sends the passcode in the x-keel-passcode header; the operator Bearer CRON_SECRET also passes.
 * With KEEL_WRITE_PASSCODE unset, writes are refused (fail closed).
 */
import { NextResponse } from "next/server";

export const PASSCODE_HEADER = "x-keel-passcode";

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i += 1) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export type WriteAuth = "ok" | "missing" | "unconfigured";

export function writeAuth(request: Request): WriteAuth {
  const cron = process.env.CRON_SECRET?.trim();
  if (cron && same(request.headers.get("authorization") ?? "", `Bearer ${cron}`)) return "ok";
  const want = process.env.KEEL_WRITE_PASSCODE?.trim();
  if (!want) return "unconfigured";
  const got = request.headers.get(PASSCODE_HEADER)?.trim() ?? "";
  return got && same(got, want) ? "ok" : "missing";
}

/** Null when allowed, else the 401/503 response to return. */
export function writeDenied(request: Request): NextResponse | null {
  const a = writeAuth(request);
  if (a === "ok") return null;
  if (a === "unconfigured") return NextResponse.json({ error: "Writes are off: KEEL_WRITE_PASSCODE is not set." }, { status: 503 });
  return NextResponse.json({ error: "Passcode needed.", passcode: true }, { status: 401 });
}
