import pg from "pg";
import { describe, expect, it } from "vitest";
import { postgresConfig } from "../db/postgres-config.mjs";

describe("Postgres connection trust", () => {
  it.each(["require", "prefer", "verify-ca", "verify-full"])("retains custom CA with sslmode=%s", (mode) => {
    const options = postgresConfig(`postgres://app:p%40ss@db.example/db?application_name=keel&sslmode=${mode}`, "line1\\nline2");
    const client = new pg.Client(options);
    expect(client.ssl).toMatchObject({ ca: "line1\nline2", rejectUnauthorized: true });
    expect(options).toMatchObject({ application_name: "keel", password: "p@ss" });
  });
  it("uses verified TLS for remote hosts even when localhost appears in credentials", () => {
    expect(postgresConfig("postgres://localhost@db.example/db", "").ssl).toMatchObject({ rejectUnauthorized: true });
  });
  it("preserves a loopback connection without TLS", () => {
    expect(postgresConfig("postgres://127.0.0.1/db?sslmode=disable", "").ssl).toBe(false);
  });
});
