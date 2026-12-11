import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/chankeel/tools/route";

const serverKey = "msk_testonly_server_key";
const browserKey = "msk_testonly_browser_key";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function call(body: unknown, headers: Record<string, string> = {}) {
  return POST(new Request("http://localhost/api/chankeel/tools", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  }));
}

describe("MadeOnSol tools proxy", () => {
  it("returns a clear error when the server key is missing and does not call MadeOnSol", async () => {
    vi.stubEnv("MADEONSOL_API_KEY", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await call({ endpoint: "GET /me", params: {} }, { authorization: `Bearer ${browserKey}` });
    expect(response.status).toBe(503);
    const payload = await response.json();
    expect(payload).toEqual({ error: "MadeOnSol API key is not configured on the server." });
    const text = JSON.stringify(payload);
    expect(text).not.toContain(browserKey);
    expect(text).not.toContain("msk_");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a blank or too-short server key as missing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const value of ["   ", "short", "Bearer   "]) {
      vi.stubEnv("MADEONSOL_API_KEY", value);
      const response = await call({ endpoint: "GET /me", params: {} }, { authorization: `Bearer ${browserKey}` });
      expect(response.status).toBe(503);
      const text = JSON.stringify(await response.json());
      expect(text).toContain("not configured on the server");
      expect(text).not.toContain(browserKey);
      if (value.trim()) expect(text).not.toContain(value.trim());
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("calls MadeOnSol with only the server key and redacts that key from the response", async () => {
    vi.stubEnv("MADEONSOL_API_KEY", `Bearer ${serverKey}`);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({
      quota: 1,
      echoed: serverKey,
      ignored: browserKey,
    }), { status: 200, headers: { "retry-after": "2" } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await call({ endpoint: "GET /me", params: {} }, { authorization: `Bearer ${browserKey}` });
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://madeonsol.com/api/v1/me");
    if (!init) throw new Error("MadeOnSol request was missing init.");
    const sent = new Headers(init.headers);
    expect(sent.get("authorization")).toBe(`Bearer ${serverKey}`);
    expect(JSON.stringify(init.headers)).not.toContain(browserKey);

    const payload = await response.json();
    expect(payload.upstreamStatus).toBe(200);
    expect(payload.retryAfter).toBe("2");
    expect(payload.data).toEqual({ quota: 1, echoed: "[redacted]", ignored: browserKey });
    expect(JSON.stringify(payload)).not.toContain(serverKey);
  });

  it("still rejects cross-site requests before using the server key", async () => {
    vi.stubEnv("MADEONSOL_API_KEY", serverKey);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await call({ endpoint: "GET /me", params: {} }, { "sec-fetch-site": "cross-site" });
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
