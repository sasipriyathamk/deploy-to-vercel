import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyDbError,
  clearUsageCache,
  endpointIdFromHost,
  highestPercent,
  hostFromConnectionString,
  hostFromEnv,
  percentOf,
  usageLevel,
  type ComputeUsage,
  type StorageUsage,
} from "@/lib/db/usage";

afterEach(() => {
  clearUsageCache();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("db usage math and thresholds", () => {
  it("computes percents against the 1 GB and 100 CU-hour caps", () => {
    expect(percentOf(265_000_000, 1_000_000_000)).toBeCloseTo(26.5, 5);
    expect(percentOf(80, 100)).toBe(80);
    expect(percentOf(-1, 100)).toBe(0);
    expect(percentOf(10, 0)).toBe(0);
  });

  it("uses the higher of storage and compute for the banner level", () => {
    const storage: StorageUsage = { bytes: 265_000_000, capBytes: 1_000_000_000, percent: 26.5 };
    const compute: ComputeUsage = { hours: 80, capHours: 100, percent: 80 };
    expect(highestPercent(storage, compute)).toBe(80);
    expect(usageLevel(80, null)).toBe("amber");
    expect(usageLevel(74.9, null)).toBe("ok");
    expect(usageLevel(75, null)).toBe("amber");
    expect(usageLevel(89.9, null)).toBe("amber");
    expect(usageLevel(90, null)).toBe("red");
    expect(usageLevel(26, null)).toBe("ok");
  });

  it("forces a red banner on quota, suspended, or compute-limit errors even when percents are low", () => {
    expect(usageLevel(10, "quota")).toBe("red");
    expect(usageLevel(10, "suspended")).toBe("red");
    expect(usageLevel(10, "compute_limit")).toBe("red");
    expect(usageLevel(10, "down")).toBe("ok");
  });
});

describe("classifyDbError", () => {
  it("detects Neon quota, suspended, and compute-limit messages", () => {
    expect(classifyDbError("Your account has exceeded the compute time quota")).toBe("compute_limit");
    expect(classifyDbError("compute-limit reached for this project")).toBe("compute_limit");
    expect(classifyDbError("The project is currently suspended")).toBe("suspended");
    expect(classifyDbError("endpoint is suspended due to plan limits")).toBe("suspended");
    expect(classifyDbError("exceeded the storage limit on the Free plan")).toBe("quota");
    expect(classifyDbError("quota exceeded")).toBe("quota");
  });

  it("treats generic connectivity failures as down, not a quota alarm", () => {
    expect(classifyDbError("connect ECONNREFUSED 127.0.0.1:5432")).toBe("down");
    expect(classifyDbError("timeout expired")).toBe("down");
    expect(classifyDbError("password authentication failed")).toBe("down");
  });
});

describe("project lookup from the database host", () => {
  it("strips the pooler suffix from a Neon endpoint host", () => {
    expect(endpointIdFromHost("ep-cool-darkness-a1b2c3d4.us-east-1.aws.neon.tech")).toBe("ep-cool-darkness-a1b2c3d4");
    expect(endpointIdFromHost("ep-cool-darkness-a1b2c3d4-pooler.us-east-1.aws.neon.tech")).toBe("ep-cool-darkness-a1b2c3d4");
    expect(endpointIdFromHost("localhost")).toBeNull();
  });

  it("reads the host from a connection string without leaking it", () => {
    expect(hostFromConnectionString("postgres://keel:secret@ep-abc-123-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require")).toBe(
      "ep-abc-123-pooler.us-east-1.aws.neon.tech",
    );
    expect(hostFromConnectionString("not a url")).toBeNull();
  });

  it("prefers DATABASE_URL, then unpooled hosts", () => {
    expect(hostFromEnv({
      DATABASE_URL: "postgres://u:p@ep-one-pooler.region.aws.neon.tech/db",
      PGHOST: "ep-two.region.aws.neon.tech",
    })).toBe("ep-one-pooler.region.aws.neon.tech");
    expect(hostFromEnv({ PGHOST: "ep-two.region.aws.neon.tech" })).toBe("ep-two.region.aws.neon.tech");
    expect(hostFromEnv({})).toBeNull();
  });
});
