/**
 * Minimal FOMO client (unofficial API), thesis log only. Privy session minted from FOMO_PRIVY_REFRESH_TOKEN,
 * calls strictly sequential with a small gap, 429 backoff, every failure returned as a value. No fallbacks.
 */
const FOMO_API = "https://prod-api.fomo.family";
const SESSIONS = "https://auth.privy.io/api/v1/sessions";
/** Public Privy app id used by fomo.family in the browser. Not a secret. */
const PRIVY_APP_ID = "cm6h485o300n3zj9yl6vpedq7";
const SOLANA_NETWORK_ID = 1399811149;
const GAP_MS = 250;

export type FomoFail = "missing_env" | "auth" | "unauthorized" | "rate_limited" | "blocked" | "http_error" | "timeout" | "bad_json";
export type FomoResult = { ok: true; json: unknown } | { ok: false; reason: FomoFail };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function jwtExp(jwt: string): number {
  try {
    const part = jwt.split(".")[1];
    if (!part) return 0;
    const json = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as { exp?: number };
    return typeof json.exp === "number" ? json.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

let session: { token: string; exp: number } | null = null;
let mintFailedAt = 0;
let chain: Promise<unknown> = Promise.resolve();

async function mint(): Promise<string | null> {
  const refresh = process.env.FOMO_PRIVY_REFRESH_TOKEN?.trim();
  if (!refresh) return null;
  if (Date.now() - mintFailedAt < 30_000) return null;
  try {
    const res = await fetch(SESSIONS, {
      method: "POST",
      headers: { "content-type": "application/json", "privy-app-id": PRIVY_APP_ID, "privy-client": "react-auth:2.28.1", origin: "https://fomo.family", referer: "https://fomo.family/" },
      body: JSON.stringify({ refresh_token: refresh }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) { mintFailedAt = Date.now(); console.warn(`[keel] fomo session mint status=${res.status}`); return null; }
    const body = (await res.json()) as { token?: unknown };
    if (typeof body.token !== "string" || !body.token) { mintFailedAt = Date.now(); return null; }
    session = { token: body.token, exp: jwtExp(body.token) || Date.now() + 45 * 60_000 };
    return session.token;
  } catch {
    mintFailedAt = Date.now();
    return null;
  }
}

async function bearer(force: boolean): Promise<string | null> {
  if (force) session = null;
  if (session && Date.now() < session.exp - 60_000) return session.token;
  return mint();
}

async function once(pathAndQuery: string, token: string, deadline: number): Promise<FomoResult> {
  const left = deadline - Date.now();
  if (left < 400) return { ok: false, reason: "timeout" };
  try {
    const res = await fetch(`${FOMO_API}${pathAndQuery}`, {
      headers: {
        accept: "*/*", authorization: `Bearer ${token}`, origin: "https://fomo.family", referer: "https://fomo.family/",
        "x-supported-chains": String(SOLANA_NETWORK_ID),
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36",
      },
      signal: AbortSignal.timeout(Math.min(8_000, left)),
    });
    const text = await res.text();
    if (res.status === 401 || res.status === 431) return { ok: false, reason: "unauthorized" };
    if (res.status === 429) return { ok: false, reason: "rate_limited" };
    if (text.trimStart().startsWith("<") || res.status === 403) return { ok: false, reason: "blocked" };
    if (res.status < 200 || res.status >= 300) return { ok: false, reason: "http_error" };
    try { return { ok: true, json: JSON.parse(text) as unknown }; } catch { return { ok: false, reason: "bad_json" }; }
  } catch {
    return { ok: false, reason: "timeout" };
  }
}

/** GET one path+query through a single sequential queue. Retries on 429 (backoff) and once on 401/431 after re-minting. */
export function fomoGet(path: string, query: Record<string, string | number>, deadline: number): Promise<FomoResult> {
  const run = async (): Promise<FomoResult> => {
    if (!process.env.FOMO_PRIVY_REFRESH_TOKEN?.trim()) return { ok: false, reason: "missing_env" };
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
    let remint = false;
    let backoffs = 0;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const token = await bearer(remint);
      if (!token) return { ok: false, reason: "auth" };
      const r = await once(`${path}?${qs}`, token, deadline);
      if (r.ok) { await sleep(GAP_MS); return r; }
      if (r.reason === "rate_limited" && backoffs < 2) {
        backoffs += 1;
        if (Date.now() + 900 * backoffs >= deadline) return r;
        await sleep(900 * backoffs);
        continue;
      }
      if (r.reason === "unauthorized" && !remint) { remint = true; continue; }
      return r;
    }
    return { ok: false, reason: "http_error" };
  };
  const next = chain.then(run, run);
  chain = next.then(() => undefined, () => undefined);
  return next;
}

export { SOLANA_NETWORK_ID };
