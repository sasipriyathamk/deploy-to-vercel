import { describe, expect, it, vi } from "vitest";
import { createAsyncCache } from "@/lib/logic/async-cache";

describe("bounded async cache", () => {
  it("shares concurrent loads and starts freshness at successful completion", async () => {
    let now = 0;
    const cache = createAsyncCache<string, string>(100, 2, () => now);
    let resolve!: (value: string) => void;
    const load = vi.fn(() => new Promise<string>((r) => { resolve = r; }));
    const first = cache("key", load);
    expect(cache("key", load)).toBe(first);
    await Promise.resolve();
    now = 150;
    // Pending work is also shared, even when it lasts longer than the TTL.
    expect(cache("key", load)).toBe(first);
    resolve("ok");
    expect(await first).toBe("ok");
    now = 249;
    expect(await cache("key", load)).toBe("ok");
    expect(load).toHaveBeenCalledTimes(1);
    now = 250;
    expect(await cache("key", async () => "fresh")).toBe("fresh");
  });

  it("retries rejected and synchronously thrown loads", async () => {
    const cache = createAsyncCache<string, number>(100, 2);
    await expect(cache("key", () => { throw new Error("failed"); })).rejects.toThrow("failed");
    await expect(cache("key", async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(await cache("key", async () => 42)).toBe(42);
  });

  it("evicts the least recently used entry and does not renew TTL on hits", async () => {
    let now = 0;
    const cache = createAsyncCache<string, number>(100, 2, () => now);
    await cache("a", async () => 1);
    await cache("b", async () => 2);
    now = 99;
    expect(await cache("a", async () => 9)).toBe(1);
    await cache("c", async () => 3);
    expect(await cache("a", async () => 9)).toBe(1);
    expect(await cache("b", async () => 20)).toBe(20);
    now = 100;
    expect(await cache("a", async () => 10)).toBe(10);
  });

  it("does not delete a replacement when an evicted request fails late", async () => {
    const cache = createAsyncCache<string, string>(100, 1);
    let reject!: (e: Error) => void;
    const old = cache("a", () => new Promise<string>((_, r) => { reject = r; }));
    await Promise.resolve();
    await cache("b", async () => "b");
    await cache("a", async () => "replacement");
    reject(new Error("late error"));
    await expect(old).rejects.toThrow("late error");
    expect(await cache("a", async () => "wrong")).toBe("replacement");
  });
});
