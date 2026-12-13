import type { Token } from "@/lib/desk/model";
import type { ThesisLog } from "@/lib/fomo/theses";
import { parseOrders } from "@/lib/socials/parse";
const cache = new Map<string, { until: number; result: Promise<unknown> }>();
const next = new Map<string, number>();
async function read(url: string, interval: number) {
  const now = Date.now(),
    host = new URL(url, location.origin).host;
  const hit = cache.get(url);
  if (hit && now < hit.until) return hit.result;
  if ((next.get(host) ?? 0) > now) return null;
  next.set(host, now + interval);
  if (cache.size >= 60) cache.delete(cache.keys().next().value!);
  const result = fetch(url, {
    signal: AbortSignal.timeout(url.startsWith("/") ? 25000 : 4500),
    credentials: "omit",
    redirect: "error",
  })
    .then((res) => {
      if (res.status === 429) next.set(host, Date.now() + 60000);
      return res.ok ? res.json() : null;
    })
    .catch(() => null);
  cache.set(url, { until: now + 60000, result });
  return result;
}
const valid = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x) && x >= 0;
export function jupiter(t: Token, raw: unknown) {
  const p = Array.isArray(raw) ? raw.find((x) => x?.id === t.mint) : null;
  const a = p?.audit,
    patch: Partial<Token> = {};
  if (t.mintOff == null && typeof a?.mintAuthorityDisabled === "boolean")
    patch.mintOff = a.mintAuthorityDisabled;
  if (t.freezeOff == null && typeof a?.freezeAuthorityDisabled === "boolean")
    patch.freezeOff = a.freezeAuthorityDisabled;
  if (
    t.top == null &&
    valid(a?.topHoldersPercentage) &&
    a.topHoldersPercentage <= 100
  )
    patch.top = a.topHoldersPercentage;
  if (
    t.dev == null &&
    valid(a?.devBalancePercentage) &&
    a.devBalancePercentage <= 100
  )
    patch.dev = a.devBalancePercentage;
  if (t.latest.holders == null && valid(p?.holderCount))
    patch.latest = { ...t.latest, holders: p.holderCount };
  return patch;
}
export function windowOf(t: Token, log: ThesisLog & { lockAt: number }) {
  if (!Array.isArray(log.items) || !valid(log.fetchedAt)) return null;
  const early = log.items.filter((p) => p.at <= t.at && p.at > t.at - 21600000);
  if (!early.length && (!log.preLock || log.lockAt !== t.at)) return null;
  const names = early
    .map((p) => p.handle?.trim().toLowerCase())
    .filter((x) => x && x !== "unknown");
  return {
    at: log.fetchedAt,
    source: "cache" as const,
    posts: early.length,
    authors: new Set(names).size,
    capped:
      !log.preLock ||
      log.lockAt !== t.at ||
      log.preLock.more ||
      log.preLock.fetched > early.length,
  };
}
export async function backups(
  t: Token,
  apply: (
    patch: Partial<Token>,
    source: string,
    posts?: { at: number; text: string }[],
  ) => void,
) {
  if (document.hidden) return;
  const tasks: Promise<void>[] = [];
  if (
    [t.top, t.dev, t.latest.holders, t.mintOff, t.freezeOff].some(
      (x) => x == null,
    )
  ) {
    tasks.push(
      read("https://api.jup.ag/tokens/v2/search?query=" + t.mint, 2100).then(
        (raw) => {
          const patch = jupiter(t, raw);
          if (Object.keys(patch).length)
            apply(
              patch,
              "Jupiter · " +
                Object.keys(patch)
                  .map(
                    (k) =>
                      ({
                        mintOff: "mint",
                        freezeOff: "freeze",
                        dev: "dev",
                        top: "top 10",
                        latest: "holders",
                      })[k],
                  )
                  .join(", "),
            );
        },
      ),
    );
  }
  if (t.paidAt == null || t.ctoAt == null) {
    tasks.push(
      read("https://api.dexscreener.com/orders/v1/solana/" + t.mint, 1100).then(
        (raw) => {
          const orders = parseOrders(raw)
            .orders.filter(
              (o) =>
                o.status?.toLowerCase() === "approved" &&
                o.paymentTimestamp != null &&
                o.paymentTimestamp <= Date.now(),
            )
            .sort((a, b) => a.paymentTimestamp! - b.paymentTimestamp!);
          const patch: Partial<Token> = {};
          if (!t.paidAt && orders.length)
            patch.paidAt = orders[0].paymentTimestamp;
          const cto = orders.find(
            (o) => o.type.toLowerCase() === "communitytakeover",
          );
          if (!t.ctoAt && cto) patch.ctoAt = cto.paymentTimestamp;
          if (Object.keys(patch).length) apply(patch, "DEX orders");
        },
      ),
    );
  }
  if (t.fomo?.posts == null || Date.now() - t.fomo.at > 12 * 3600000) {
    tasks.push(
      read("/api/token-fomo/" + t.mint, 2500).then((raw) => {
        const log = raw as ThesisLog & { ok: boolean; lockAt: number };
        const fomo = log?.ok && windowOf(t, log);
        if (fomo)
          apply(
            { fomo },
            "FOMO thesis log",
            log.items
              .slice(0, 3)
              .map((x) => ({ at: x.at, text: x.text.slice(0, 220) })),
          );
      }),
    );
  }
  await Promise.allSettled(tasks);
}
