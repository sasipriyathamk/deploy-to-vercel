/**
 * Server-side FOMO client (unofficial API). Display only. Pure: no imports from the app, so it can be run and tested alone.
 * Privy session minted from a refresh token, access token cached, calls strictly sequential with a gap, 429 backoff,
 * every failure returned as a value (never thrown) so the page can say "FOMO unavailable" and carry on.
 */
export const FOMO_API = "https://prod-api.fomo.family";
const SESSIONS = "https://auth.privy.io/api/v1/sessions";
/** Public Privy app id used by fomo.family in the browser. Not a secret. */
const PRIVY_APP_ID = "cm6h485o300n3zj9yl6vpedq7";
export const SOLANA_NETWORK_ID = 1399811149;

export type FomoFail = "missing_env" | "auth" | "unauthorized" | "rate_limited" | "blocked" | "http_error" | "timeout" | "bad_json";
export type FomoResult = { ok: true; json: unknown } | { ok: false; reason: FomoFail; status?: number };

export type FomoClientDeps = {
  fetchImpl?: typeof fetch;
  /** Current refresh token (env, or a rotated one stored by us). Null when none. */
  refreshSource: () => Promise<string | null>;
  /** Called only when Privy returns a non-empty, different refresh token. Must never log the value. */
  onRotate?: (next: string) => Promise<void>;
  gapMs?: number;
  retryDelayMs?: number;
};

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "error";
  return message.replace(/[A-Za-z0-9_-]{20,}/g, "[redacted]").slice(0, 120);
}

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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class FomoClient {
  private session: string | null = null;
  private expiresAt = 0;
  private inFlight: Promise<string | null> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly gap: number;
  private readonly retryDelay: number;
  private readonly fetchImpl: typeof fetch;
  /** Set when the last mint failed, so a down FOMO does not get a mint per request. */
  private mintFailedAt = 0;
  calls = 0;

  constructor(private readonly deps: FomoClientDeps) {
    this.gap = deps.gapMs ?? 220;
    this.retryDelay = deps.retryDelayMs ?? 900;
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  private async mint(deadline: number): Promise<string | null> {
    const refresh = (await this.deps.refreshSource())?.trim();
    if (!refresh) return null;
    if (Date.now() - this.mintFailedAt < 30_000) return null;
    const left = deadline - Date.now();
    if (left < 800) return null;
    try {
      const response = await this.fetchImpl(SESSIONS, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "privy-app-id": PRIVY_APP_ID,
          "privy-client": "react-auth:2.28.1",
          origin: "https://fomo.family",
          referer: "https://fomo.family/",
        },
        body: JSON.stringify({ refresh_token: refresh }),
        signal: AbortSignal.timeout(Math.min(8_000, left)),
      });
      if (!response.ok) {
        console.warn(`[keel] fomo session mint failed status=${response.status}`);
        this.mintFailedAt = Date.now();
        return null;
      }
      const body = (await response.json()) as { token?: unknown; refresh_token?: unknown };
      if (typeof body.token !== "string" || !body.token) {
        this.mintFailedAt = Date.now();
        return null;
      }
      this.session = body.token;
      this.expiresAt = jwtExp(body.token) || Date.now() + 45 * 60_000;
      const next = typeof body.refresh_token === "string" ? body.refresh_token.trim() : "";
      if (next && next !== refresh && this.deps.onRotate) {
        try {
          await this.deps.onRotate(next);
          console.warn("[keel] fomo refresh token rotated and stored");
        } catch (error) {
          console.warn(`[keel] fomo rotated token NOT stored: ${safeError(error)}`);
        }
      }
      return this.session;
    } catch (error) {
      console.warn(`[keel] fomo session mint error ${safeError(error)}`);
      this.mintFailedAt = Date.now();
      return null;
    }
  }

  private async token(deadline: number, force = false): Promise<string | null> {
    if (force) {
      this.session = null;
      this.expiresAt = 0;
    }
    if (this.session && Date.now() < this.expiresAt - 60_000) return this.session;
    if (!this.inFlight) {
      this.inFlight = this.mint(deadline).finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.chain.then(job, job);
    this.chain = next.then(() => sleep(this.gap), () => sleep(this.gap));
    return next;
  }

  /** GET one path+query. Retries once on 429 (backoff) and once on 401/431 after re-minting. */
  async get(path: string, query: Record<string, string | number | boolean>, deadline: number): Promise<FomoResult> {
    if (!(await this.deps.refreshSource())?.trim()) return { ok: false, reason: "missing_env" };
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
    let remint = false;
    let backoffs = 0;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const token = await this.token(deadline, remint);
      if (!token) return { ok: false, reason: "auth" };
      const result = await this.enqueue(() => this.once(`${path}?${qs}`, token, deadline));
      if (result.ok) return result;
      if (result.reason === "rate_limited" && backoffs < 2) {
        backoffs += 1;
        if (Date.now() + this.retryDelay * backoffs >= deadline) return result;
        await sleep(this.retryDelay * backoffs);
        continue;
      }
      if (result.reason === "unauthorized" && !remint) {
        remint = true;
        continue;
      }
      return result;
    }
    return { ok: false, reason: "http_error" };
  }

  private async once(pathAndQuery: string, token: string, deadline: number): Promise<FomoResult> {
    const left = deadline - Date.now();
    if (left < 400) return { ok: false, reason: "timeout" };
    this.calls += 1;
    try {
      const response = await this.fetchImpl(`${FOMO_API}${pathAndQuery}`, {
        headers: {
          accept: "*/*",
          authorization: `Bearer ${token}`,
          origin: "https://fomo.family",
          referer: "https://fomo.family/",
          "x-supported-chains": String(SOLANA_NETWORK_ID),
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36",
        },
        signal: AbortSignal.timeout(Math.min(8_000, left)),
      });
      const text = await response.text();
      const status = response.status;
      if (status === 401 || status === 431) return { ok: false, reason: "unauthorized", status };
      if (status === 429) return { ok: false, reason: "rate_limited", status };
      const trimmed = text.trimStart();
      if (trimmed.startsWith("<") || status === 403) return { ok: false, reason: "blocked", status };
      if (status < 200 || status >= 300) return { ok: false, reason: "http_error", status };
      try {
        return { ok: true, json: JSON.parse(text) as unknown };
      } catch {
        return { ok: false, reason: "bad_json", status };
      }
    } catch (error) {
      console.warn(`[keel] fomo read error ${safeError(error)}`);
      return { ok: false, reason: "timeout" };
    }
  }
}
