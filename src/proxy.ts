import { NextResponse, type NextRequest } from "next/server";
import { issueSession, verifySession, SESSION_COOKIE, SESSION_MAX_AGE_S } from "@/lib/session";

/** Issue/refresh the Keel app-session cookie on page loads (see src/lib/session.ts). */
export async function proxy(request: NextRequest) {
  const res = NextResponse.next();
  const current = request.cookies.get(SESSION_COOKIE)?.value;
  if (current && (await verifySession(current))) {
    const iat = Number(current.split(".")[0]);
    if (Date.now() / 1000 - iat < SESSION_MAX_AGE_S / 2) return res;
  }
  const value = await issueSession();
  if (value) {
    res.cookies.set(SESSION_COOKIE, value, {
      httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/", maxAge: SESSION_MAX_AGE_S,
    });
  }
  return res;
}

export const config = {
  // Pages only: never API routes, Next internals, or static files.
  matcher: ["/((?!api/|_next/|favicon|.*\\.[a-zA-Z0-9]+$).*)"],
};
