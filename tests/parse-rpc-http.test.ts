import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/lib/db/schema";
import { getParsedTransaction, RateLimitError, resetProviderGatesForTests } from "@/lib/market";
import { ParseRpcDiagnostic } from "@/lib/logic/parse-rpc-diagnostic";
const endpoint = "https://fixture.invalid/?api-key=not-a-real-key";
let pg: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;
beforeEach(async () => {
  resetProviderGatesForTests();
  pg = new PGlite();
  db = drizzle(pg, {schema});
  await pg.exec("CREATE TABLE provider_calls (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,provider text NOT NULL,status integer,created_at timestamptz NOT NULL DEFAULT now()); CREATE TABLE provider_slots(provider text PRIMARY KEY,next_at timestamptz NOT NULL DEFAULT now(),backoff_until timestamptz)");
});
afterEach(async () => { vi.unstubAllGlobals(); await pg.close(); });

it("actual success-body integer error only: callback counted at fetch and stripped from init", async () => {
  const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify({error:{code:-32601,message:"method not found"}}), {status:200}));
  vi.stubGlobal("fetch", fetch);
  const d = new ParseRpcDiagnostic(), primary = async () => null;
  const alias = (attempt: () => void) => getParsedTransaction(db, "fixture", endpoint, attempt);
  await d.read(endpoint, primary, alias); await d.read(endpoint, primary, alias);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[1]).not.toHaveProperty("onHttpAttempt");
  expect(d.stats.alias).toMatchObject({ logicalAttempts:1, httpAttempts:1, rpcError:1, unsupported:1 });
  expect(d.stats.aliasSkippedUnsupported).toBe(1);
  expect((await pg.query("SELECT status FROM provider_calls")).rows).toEqual([{status:200}]);
  expect(JSON.stringify(d)).not.toContain(endpoint);
});

it("string error, unsuccessful HTTP, and rejected local admission never cache unsupported", async () => {
  const fetch = vi.fn()
    .mockImplementationOnce(async () => new Response(JSON.stringify({error:{code:"-32601",message:"method not found"}}), {status:200}))
    .mockImplementationOnce(async () => new Response(JSON.stringify({error:{code:-32601,message:"method not found"}}), {status:404}))
    .mockImplementationOnce(async () => new Response(JSON.stringify({result:{ok:true}}), {status:200}));
  vi.stubGlobal("fetch", fetch);
  const d = new ParseRpcDiagnostic(), primary = async () => null;
  const alias = (attempt: () => void) => getParsedTransaction(db, "fixture", endpoint, attempt);
  await expect(d.read(endpoint, primary, alias)).resolves.toBeNull();
  await expect(d.read(endpoint, primary, alias)).resolves.toBeNull();
  await pg.exec("UPDATE provider_slots SET next_at=now()+interval '30 seconds'");
  await expect(d.read(endpoint, primary, alias)).rejects.toBeInstanceOf(RateLimitError);
  await pg.exec("UPDATE provider_slots SET next_at=now()");
  await expect(d.read(endpoint, primary, alias)).resolves.toEqual({ok:true});
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(d.stats.alias).toMatchObject({ logicalAttempts:4, httpAttempts:3, unsupported:0, rpcError:1, transportOrHttpError:1, rateLimited:1, returned:1 });
  expect(d.stats.aliasSkippedUnsupported).toBe(0);
  expect((await pg.query("SELECT status FROM provider_calls ORDER BY id")).rows).toEqual([{status:200},{status:404},{status:200}]);
});
