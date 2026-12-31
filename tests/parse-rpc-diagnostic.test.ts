import { afterEach, describe, expect, it, vi } from "vitest";
import { ParseRpcDiagnostic } from "@/lib/logic/parse-rpc-diagnostic";
import { RateLimitError, RpcMethodError } from "@/lib/market";

const read = (value: unknown) => vi.fn(async (attempt: () => void) => {
  attempt(); return value;
});
const fail = (error: Error, admitted = true) => vi.fn(async (attempt: () => void) => {
  if (admitted) attempt(); throw error;
});
const unsupported = () => new RpcMethodError("getParsedTransaction", -32601, "method unavailable");
afterEach(() => vi.restoreAllMocks());

describe("parser RPC endpoint-local diagnostics", () => {
  it("returns a primary payload exactly, including truthy malformed values", async () => {
    const d = new ParseRpcDiagnostic(), alias = read({ fallback: true }), tx = {};
    expect(await d.read("private-endpoint", read(tx), alias)).toBe(tx);
    expect(alias).not.toHaveBeenCalled();
    expect(d.stats.primary).toMatchObject({ logicalAttempts: 1, httpAttempts: 1, returned: 1 });
    expect(JSON.stringify(d)).not.toContain("private-endpoint");
  });
  it.each([new Error("transport"), new Error("unsupported transaction version"), new RpcMethodError("getTransaction", -32601, "method")])(
    "keeps fallback for primary error %s", async error => {
      const d = new ParseRpcDiagnostic(), tx = { fallback: true };
      expect(await d.read("A", fail(error), read(tx))).toBe(tx);
      expect(d.stats.alias.returned).toBe(1);
    },
  );
  it("skips only confirmed alias -32601 for same endpoint, resets on TTL or new drain", async () => {
    let now = 100000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const d = new ParseRpcDiagnostic(), primary = read(null), alias = fail(unsupported());
    expect(await d.read("A", primary, alias)).toBeNull();
    expect(await d.read("A", primary, alias)).toBeNull();
    expect(primary).toHaveBeenCalledTimes(2); expect(alias).toHaveBeenCalledTimes(1);
    expect(d.stats.aliasSkippedUnsupported).toBe(1);
    await d.read("B", primary, alias);
    expect(alias).toHaveBeenCalledTimes(2);
    await new ParseRpcDiagnostic().read("A", primary, alias);
    expect(alias).toHaveBeenCalledTimes(3);
    now += 60_000;
    await d.read("A", primary, alias);
    expect(alias).toHaveBeenCalledTimes(4);
    expect(d.stats.alias).toMatchObject({ logicalAttempts: 3, httpAttempts: 3, rpcError: 3, unsupported: 3 });
  });
  it.each([new Error("RPC HTTP 500"), new Error("-32601"), new RpcMethodError("getParsedTransaction", null, "-32601"), new RpcMethodError("getTransaction", -32601, "wrong method")])(
    "never caches ambiguous failure %s", async error => {
      const d = new ParseRpcDiagnostic(), alias = fail(error);
      await d.read("A", read(null), alias); await d.read("A", read(null), alias);
      expect(alias).toHaveBeenCalledTimes(2);
      expect(d.stats.aliasSkippedUnsupported).toBe(0);
    },
  );
  it("does not cache alias null; keeps admission and logical attempt separate", async () => {
    const d = new ParseRpcDiagnostic(), alias = read(null);
    await d.read("A", read(null), alias); await d.read("A", read(null), alias);
    const throttle = new RateLimitError("rpc", 3000);
    await expect(d.read("A", fail(throttle, false), alias)).rejects.toBe(throttle);
    expect(alias).toHaveBeenCalledTimes(2);
    expect(d.stats.primary).toMatchObject({ logicalAttempts: 3, httpAttempts: 2, rateLimited: 1 });
    await expect(d.read("A", read(null), fail(throttle))).rejects.toBe(throttle);
    expect(d.stats.alias).toMatchObject({ logicalAttempts: 3, httpAttempts: 3, rateLimited: 1 });
  });
  it("counts live watched decisions without caching", async () => {
    const d = new ParseRpcDiagnostic(), watched = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(d.watched(watched)).resolves.toBe(true);
    await expect(d.watched(watched)).resolves.toBe(false);
    expect(watched).toHaveBeenCalledTimes(2);
    expect(d.stats).toMatchObject({ watchedReads: 2, watchedAllowed: 1, watchedDenied: 1 });
  });
});
