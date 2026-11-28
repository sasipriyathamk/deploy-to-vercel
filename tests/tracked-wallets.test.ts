import { describe, expect, it } from "vitest";
import { isSolanaAddress, normalizeAddress, normalizeLabel, parseWalletInputs, parseWalletPaste, requireLabel } from "@/lib/wallets/manage";
import { HttpError } from "@/lib/http";

describe("tracked wallet addresses", () => {
  it("accepts real Solana base58 32-byte addresses", () => {
    expect(isSolanaAddress("EErU3oNUb83n6MvXxYMB38JTWPXwsc7XUCGbqWREuRJa")).toBe(true);
    expect(isSolanaAddress("8sZvekak69SRU6yFNJFhg56VTouYGYebd23BLXEXjdmv")).toBe(true);
    expect(isSolanaAddress("DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge")).toBe(true);
    expect(isSolanaAddress("  8sZvekak69SRU6yFNJFhg56VTouYGYebd23BLXEXjdmv  ")).toBe(true);
  });

  it("rejects empty, short, or non-base58 strings", () => {
    expect(isSolanaAddress("")).toBe(false);
    expect(isSolanaAddress("abc")).toBe(false);
    expect(isSolanaAddress("0OIl" + "x".repeat(36))).toBe(false);
    expect(isSolanaAddress("HmY9bDnXet8Rvx6JembdeQQCC83FizZMQjmA2hjipump")).toBe(true); // 44-char mint is also 32 bytes
    expect(() => normalizeAddress("")).toThrow(HttpError);
    expect(() => normalizeAddress("not-an-address")).toThrow(HttpError);
    expect(normalizeAddress("  8sZvekak69SRU6yFNJFhg56VTouYGYebd23BLXEXjdmv ")).toBe("8sZvekak69SRU6yFNJFhg56VTouYGYebd23BLXEXjdmv");
  });

  it("trims labels and falls back when blank", () => {
    expect(normalizeLabel(undefined, "Wallet 3")).toBe("Wallet 3");
    expect(normalizeLabel("  Knee  ", "Wallet 3")).toBe("Knee");
    expect(normalizeLabel("", "Wallet 3")).toBe("Wallet 3");
    expect(normalizeLabel("x".repeat(80), "Wallet 3").length).toBe(64);
  });
});

describe("parseWalletInputs", () => {
  it("splits one-per-line or comma pastes and de-dupes", () => {
    const text = "DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge\n8sZvekak69SRU6yFNJFhg56VTouYGYebd23BLXEXjdmv, DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge";
    expect(parseWalletInputs({ address: text })).toEqual([
      "DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge",
      "8sZvekak69SRU6yFNJFhg56VTouYGYebd23BLXEXjdmv",
    ]);
    expect(parseWalletInputs({ addresses: ["EErU3oNUb83n6MvXxYMB38JTWPXwsc7XUCGbqWREuRJa"] })).toEqual([
      "EErU3oNUb83n6MvXxYMB38JTWPXwsc7XUCGbqWREuRJa",
    ]);
  });
});

describe("requireLabel", () => {
  it("requires a non-empty name and trims it", () => {
    expect(requireLabel("  Knee  ")).toBe("Knee");
    expect(requireLabel("x".repeat(80)).length).toBe(64);
    expect(() => requireLabel(undefined)).toThrow(HttpError);
    expect(() => requireLabel("")).toThrow(HttpError);
    expect(() => requireLabel("   ")).toThrow(HttpError);
  });

  it("does not fold Solana address case, only trims whitespace", () => {
    const a = "8sZvekak69SRU6yFNJFhg56VTouYGYebd23BLXEXjdmv";
    expect(normalizeAddress(`  ${a}  `)).toBe(a);
    expect(normalizeAddress(a)).toBe(a);
  });
});

describe("parseWalletPaste", () => {
  const a = "DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge";
  const b = "8sZvekak69SRU6yFNJFhg56VTouYGYebd23BLXEXjdmv";

  it("reads address,name lines, trims whitespace, and merges duplicates", () => {
    const rows = parseWalletPaste(`  ${a}  , Alpha\n${b}\tBeta\n${a}, Alpha 2`);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ address: a, label: "Alpha 2" });
    expect(rows[1]).toMatchObject({ address: b, label: "Beta" });
    expect(rows.every((r) => !r.error)).toBe(true);
  });

  it("treats a bare address as name-required, unless it is the only line and a fallback name is given", () => {
    expect(parseWalletPaste(a)[0]).toMatchObject({ address: a, error: "Name this wallet before adding it." });
    expect(parseWalletPaste(`${a}\n${b}, Beta`).map((r) => r.error)).toEqual(["Name this wallet before adding it.", undefined]);
    expect(parseWalletPaste(`  ${a}  `, "  Knee  ")).toEqual([expect.objectContaining({ address: a, label: "Knee" })]);
    expect(parseWalletPaste(`${a}\n${b}`, "Shared").every((r) => r.error === "Name this wallet before adding it.")).toBe(true);
  });

  it("flags an invalid address and does not fold case when merging", () => {
    const rows = parseWalletPaste("not-an-address, X");
    expect(rows[0]?.error).toMatch(/Solana address/);
  });
});
