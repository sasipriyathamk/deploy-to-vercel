import { RateLimitError, RpcMethodError } from "@/lib/market";

const UNSUPPORTED_TTL_MS = 60_000;
const methodCounts = () => ({
  logicalAttempts: 0, httpAttempts: 0, returned: 0, nullResult: 0, rpcError: 0,
  unsupported: 0, transportOrHttpError: 0, rateLimited: 0, sumMs: 0,
});
const counts = () => ({
  primary: methodCounts(), alias: methodCounts(), aliasSkippedUnsupported: 0,
  rawMissing: 0, rawAlreadyResolved: 0, rawFetched: 0, normalizedTrade: 0,
  normalizedNonTrade: 0, unresolved: 0, watchedReads: 0, watchedReadMs: 0,
  watchedAllowed: 0, watchedDenied: 0,
});
export type ParseRpcMethods = ReturnType<typeof counts>;
type Reader = (onHttpAttempt: () => void) => Promise<unknown>;

export class ParseRpcDiagnostic {
  readonly stats = counts();
  // Only this drain owns endpoint capability evidence; never serialize it.
  readonly #unsupported = new Map<string, number>();

  async watched(read: () => Promise<boolean>): Promise<boolean> {
    this.stats.watchedReads++;
    const start = Date.now();
    try {
      const allowed = await read();
      if (allowed) this.stats.watchedAllowed++;
      else this.stats.watchedDenied++;
      return allowed;
    } finally {
      this.stats.watchedReadMs += Math.max(0, Date.now() - start);
    }
  }

  private async attempt(kind: "primary" | "alias", read: Reader): Promise<unknown> {
    const stat = this.stats[kind];
    const method = kind === "primary" ? "getTransaction" : "getParsedTransaction";
    stat.logicalAttempts++;
    const start = Date.now();
    try {
      const result = await read(() => { stat.httpAttempts++; });
      if (result) stat.returned++;
      else stat.nullResult++;
      return result;
    } catch (error) {
      if (error instanceof RateLimitError) stat.rateLimited++;
      else if (error instanceof RpcMethodError) {
        stat.rpcError++;
        if (error.method === method && error.code === -32601) stat.unsupported++;
      } else stat.transportOrHttpError++;
      throw error;
    } finally {
      stat.sumMs += Math.max(0, Date.now() - start);
    }
  }

  async read(endpoint: string, primary: Reader, alias: Reader): Promise<unknown | null> {
    try {
      const tx = await this.attempt("primary", primary);
      if (tx) return tx;
    } catch (error) {
      if (error instanceof RateLimitError) throw error;
    }
    const expiry = this.#unsupported.get(endpoint);
    if (expiry !== undefined && Date.now() < expiry) {
      this.stats.aliasSkippedUnsupported++;
      return null;
    }
    if (expiry !== undefined) this.#unsupported.delete(endpoint);
    try {
      return await this.attempt("alias", alias);
    } catch (error) {
      if (error instanceof RateLimitError) throw error;
      if (error instanceof RpcMethodError && error.method === "getParsedTransaction" && error.code === -32601) {
        this.#unsupported.set(endpoint, Date.now() + UNSUPPORTED_TTL_MS);
      }
      return null;
    }
  }
}
