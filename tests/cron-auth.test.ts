import { afterEach, describe, expect, it, vi } from "vitest";
import { cronAuthHeaders, cronAuthorized, CRON_KICK_HEADER } from "@/lib/http";

afterEach(() => {
  vi.unstubAllEnvs();
});

function req(headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/cron/poll", { headers });
}

describe("cronAuthorized", () => {
  it("rejects a request with no Authorization header in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", "keel-cron-secret");
    expect(cronAuthorized(req())).toBe(false);
  });

  it("rejects Bearer CRON_SECRET alone, so cron-job.org cannot use the known header", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", "keel-cron-secret");
    expect(cronAuthorized(req({ authorization: "Bearer keel-cron-secret" }))).toBe(false);
  });

  it("accepts Vercel Cron: Bearer CRON_SECRET plus vercel-cron user-agent", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", "keel-cron-secret");
    expect(cronAuthorized(req({
      authorization: "Bearer keel-cron-secret",
      "user-agent": "vercel-cron/1.0",
    }))).toBe(true);
  });

  it("accepts Vercel Cron: Bearer CRON_SECRET plus x-vercel-cron-schedule", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", "keel-cron-secret");
    expect(cronAuthorized(req({
      authorization: "Bearer keel-cron-secret",
      "x-vercel-cron-schedule": "2,12,22,32,42,52 * * * *",
    }))).toBe(true);
  });

  it("accepts an internal kick that passes the secret in x-keel-cron-kick", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", "keel-cron-secret");
    expect(cronAuthorized(req(cronAuthHeaders("keel-cron-secret")))).toBe(true);
    expect(CRON_KICK_HEADER).toBe("x-keel-cron-kick");
  });

  it("rejects a Vercel-looking request that has the wrong bearer token", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", "keel-cron-secret");
    expect(cronAuthorized(req({
      authorization: "Bearer wrong",
      "user-agent": "vercel-cron/1.0",
    }))).toBe(false);
  });
});
