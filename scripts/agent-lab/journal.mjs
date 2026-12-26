// Import a local JSON export only. Require an exact episode or entry digest.
export function withJournal(input, cycles) {
  const copy = structuredClone(input);
  const keys = new Map(copy.episodes.map((e) => [e.mint + ":" + e.lockId, e]));
  const opened = new Map();
  const unmatched = [];
  for (const cycle of cycles)
    for (const d of cycle.decisions) {
      if (d.kind === "Open" && d.digest && d.facts?.lockId)
        opened.set(d.digest, keys.get(d.mint + ":" + d.facts.lockId));
    }
  const seen = new Set();
  for (const cycle of cycles)
    for (const d of cycle.decisions) {
      const e = d.kind === "Exit" ? opened.get(d.entry) : keys.get(d.mint + ":" + d.facts?.lockId);
      if (!e || e.mint !== d.mint) {
        unmatched.push({ at: d.at, mint: d.mint, kind: d.kind });
        continue;
      }
      const key = [e.mint, e.lockId, d.at, d.kind].join(":");
      if (seen.has(key)) continue;
      seen.add(key);
      (e.recorded ??= []).push({
        at: d.at,
        loggedAt: Date.parse(cycle.ran_at),
        kind: d.kind,
        reason: d.reason,
        pnl: d.pnl,
        retry: d.retry,
        price: d.facts?.price,
        pair: d.facts?.pair,
      });
      // Never treat facts.safety or a model verdict as a full historical risk report.
      // Never backfill a lock pool from a later decision.
      if (!e.checks && d.facts) e.checks = [];
      if (d.facts) {
        const { pair, price, mc, liq, age, volume, buys, sells, change, hour, wallets } = d.facts;
        const received = Date.parse(cycle.ran_at);
        if (!Number.isFinite(received) || received < d.at) continue;
        const existing = e.checks.find((c) => c.at === received);
        if (existing) {
          if (d.reason === "Model unavailable") existing.aiStatus = "unavailable";
          continue;
        }
        e.checks.push({
          at: received,
          aiStatus:
            d.facts.aiStatus ?? (d.reason === "Model unavailable" ? "unavailable" : undefined),
          freshWallets: wallets,
          walletsAt: d.facts.walletsAt,
          primary: {
            mint: d.mint,
            pool: pair,
            observed: d.at,
            received,
            price,
            mc,
            liq,
            age,
            volume,
            buys,
            sells,
            change,
            hour,
          },
        });
      }
    }
  return { copy, unmatched };
}
