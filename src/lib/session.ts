/**
 * Lightweight Keel app session. Keel has no user login, so page loads (via src/proxy.ts) get an
 * HttpOnly, SameSite=Strict cookie holding an HMAC-signed issue time. Write/raw endpoints accept a
 * request only with a valid cookie from a same-origin fetch, or the operator Bearer CRON_SECRET.
 * Web Crypto only, so it runs in the proxy and in route handlers alike.
 */
export const SESSION_COOKIE = "keel_s";
export const SESSION_MAX_AGE_S = 7 * 24 * 3600;

function secret(): string | null {
  return process.env.KEEL_SESSION_SECRET?.trim() || process.env.CRON_SECRET?.trim() || null;
}

const enc = new TextEncoder();
async function hmac(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
  let out = "";
  for (const b of sig) out += b.toString(16).padStart(2, "0");
  return out;
}

export async function issueSession(now = Date.now()): Promise<string | null> {
  const key = secret();
  if (!key) return null;
  const iat = String(Math.floor(now / 1000));
  return `${iat}.${await hmac(key, `keel:${iat}`)}`;
}

export async function verifySession(value: string | undefined | null, now = Date.now()): Promise<boolean> {
  const key = secret();
  if (!key) return process.env.NODE_ENV !== "production";
  if (!value) return false;
  const [iat, sig] = value.split(".");
  const t = Number(iat);
  if (!iat || !sig || !Number.isFinite(t)) return false;
  const age = now / 1000 - t;
  if (age < -60 || age > SESSION_MAX_AGE_S) return false;
  const want = await hmac(key, `keel:${iat}`);
  if (want.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i += 1) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

function cookieValue(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

/** Same-origin browser request carrying a valid Keel session, or the operator bearer. */
export async function appSessionAuthorized(request: Request): Promise<boolean> {
  const cron = process.env.CRON_SECRET?.trim();
  if (cron && request.headers.get("authorization") === `Bearer ${cron}`) return true;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return false;
  return verifySession(cookieValue(request, SESSION_COOKIE));
}
