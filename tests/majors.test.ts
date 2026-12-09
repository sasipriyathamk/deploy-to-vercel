import { describe, expect, it } from "vitest";
import { isMajor, majorSql, MAJOR_MINTS } from "@/lib/logic/majors";
import { planDiscovery } from "@/lib/logic/junk";
import { crossedConfidence } from "@/lib/db/repo";

describe("majors", () => {
  it("rejects listed majors at discovery", () => {
    expect(planDiscovery("3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh")).toEqual({ action: "reject", reason: "major" });
    expect(planDiscovery("4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R")).toEqual({ action: "reject", reason: "major" });
    expect(planDiscovery("So11111111111111111111111111111111111111112").action).toBe("ignore");
    expect(planDiscovery("D1kHD9qpaBs7GAGTKRp3LxxJcAAk5yMMvPsAh5iDpump").action).toBe("track");
  });
  it("matches tokenized stocks and wrapped assets by name, never pump mints", () => {
    expect(isMajor("XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", "Apple xStock", "AAPLx")).toBe(true);
    expect(isMajor("NVDAVuiB7hwd3m5Wa1JuHNovPaPG6BH1QNztbKFxNjv", "NVIDIA Corporation (Backpack Securities)", "NVDA")).toBe(true);
    expect(isMajor("Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw", "Anthropic PreStocks", "ANTHROPIC")).toBe(true);
    expect(isMajor("Abc1111111111111111111111111111111111111111", "Wrapped Ether (Wormhole)", "WETH")).toBe(true);
    expect(isMajor("Abc111111111111111111111111111111111111pump", "Apple xStock", "AAPLx")).toBe(false);
    expect(isMajor("Abc1111111111111111111111111111111111111111", "Fartcoin", "Fartcoin")).toBe(false);
  });
  it("has unique mints and builds SQL", () => {
    expect(new Set(MAJOR_MINTS).size).toBe(MAJOR_MINTS.length);
    expect(majorSql("t")).toContain("t.mint IN (");
  });
});

describe("confidence crossings", () => {
  it("marks 85 and 90 crossings only on the way up", () => {
    expect(crossedConfidence(80, 86)).toBe(85);
    expect(crossedConfidence(84, 91)).toBe(90);
    expect(crossedConfidence(88, 90)).toBe(90);
    expect(crossedConfidence(90, 92)).toBeNull();
    expect(crossedConfidence(86, 88)).toBeNull();
    expect(crossedConfidence(null, 85)).toBe(85);
    expect(crossedConfidence(91, 84)).toBeNull();
  });
});
