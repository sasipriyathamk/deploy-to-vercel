import { createHash } from "node:crypto";
import { gate, mark, policy, initial } from "./rules.mjs";
import { providers } from "./providers.mjs";
export function seal(snapshot) {
  return createHash("sha256").update(snapshot).digest("hex");
}
const NON_RETRYABLE_WAIT_REASONS = new Set([
  "Daily review limit",
  "Below entry band",
  "Incomplete quote",
]);
export async function cycle(
  previous,
  now,
  wallets,
  make = providers,
  onAiUsage = null,
) {
  const s = structuredClone(previous?.open ? previous : initial());
  const issues = [],
    log = [],
    day = new Date(now).toISOString().slice(0, 10);
  const warn = (stage, e) =>
    issues.push(
      stage +
        " · " +
        (/^HTTP \d{3}$/.test(e?.message) ? e.message : "unavailable"),
    );
  const api = make(warn, onAiUsage);
  const event = (kind, q, reason, extra = {}) =>
    log.push({
      at: now,
      kind,
      mint: q.mint,
      symbol: q.symbol || q.mint.slice(0, 6),
      reason,
      ...(kind === "Exit" ? {} : { facts: q }),
      ...extra,
    });
  if (s.day !== day) Object.assign(s, { day, used: 0 });
  s.at = now;
  const full = !s.discovery || now - s.discovery >= 600000;
  s.mode = full ? "Discovery" : "Position check";
  // Prioritize management even on a broken discovery or model service.
  const prices = await api.quotes(s.open.map((a) => a.mint)).catch((e) => {
    warn("Positions", e);
    return {};
  });
  if (api.backup)
    await Promise.all(
      s.open
        .filter((a) => !prices[a.mint])
        .map(async (a) => {
          try {
            prices[a.mint] = await api.backup(a.mint);
          } catch (e) {
            warn("Backup quote", e);
          }
        }),
    );
  s.open = s.open
    .map((a) => mark(a, prices[a.mint], now))
    .filter((a) => {
      if (a.stale) warn("Quote " + a.symbol);
      if (!a.exit) return true;
      s.closed = [a, ...s.closed].slice(0, 24);
      s.net += a.pnl;
      s.count++;
      event("Exit", a, a.exit, {
        pnl: a.pnl,
        entry: a.digest,
        openedAt: a.at,
        peak: a.peak,
        entryPrice: a.price,
        exitPrice: a.last,
      });
      return false;
    });
  if (full) {
    s.discovery = now;
    const fresh = await api.discover(wallets).catch((e) => {
      warn("Discovery", e);
      return [];
    });
    // Fresh candidates come first so retries never crowd them out;
    // up to 6 eligible retries fill remaining slots up to 18.
    const queued = (s.waiting || []).filter((x) => now - x.firstSeen < 3600000);
    const list = [
      ...new Map([...fresh, ...queued].map((x) => [x.mint, x])).values(),
    ].slice(0, 18);
    s.scanned = list.length;
    if (!list.length) warn("No candidates");
    const quotes = await api.quotes(list.map((x) => x.mint)).catch((e) => {
      warn("Market", e);
      return {};
    });
    let checks = 0,
      reviewed = false;
    for (const c of list) {
      const prev = queued.find((x) => x.mint === c.mint);
      const q = {
        ...quotes[c.mint],
        ...c,
        firstSeen: prev?.firstSeen || now,
        origin: prev?.origin || (c.wallets ? "Wallet buy" : "DEX profile"),
        attempt: (prev?.attempt || 0) + 1,
      };
      if (s.open.some((a) => a.mint === c.mint)) {
        event("Held", q, "Already in positions");
        continue;
      }
      if (
        s.closed.some((a) => a.mint === c.mint && now - a.checked < 86400000)
      ) {
        event("Skip", q, "24h cooldown");
        continue;
      }
      const pre = gate(q);
      if (pre !== "Safety pending") {
        event(q.age > 1440 || q.mc > policy.max ? "Skip" : "Wait", q, pre);
        continue;
      }
      if (
        s.open.length >= policy.capacity ||
        s.open.some((a) => a.stale) ||
        log.some((x) => x.kind === "Exit")
      ) {
        event(
          "Wait",
          q,
          s.open.length >= policy.capacity
            ? "All positions filled"
            : s.open.some((a) => a.stale)
              ? "Missing position price"
              : "Exit this cycle",
        );
        continue;
      }
      if (checks >= 2 || reviewed || s.used >= 12) {
        event("Wait", q, s.used >= 12 ? "Daily review limit" : "Next scan");
        continue;
      }
      checks++;
      const risk = await api.safety(q.mint).catch((e) => {
        warn("RugCheck", e);
        return null;
      });
      const score = gate(q, risk?.mint === q.mint ? risk : null);
      q.safety =
        typeof score === "number" || String(score).startsWith("Score ")
          ? "Passed"
          : score;
      if (risk?.mint === q.mint) q.rug = risk.score_normalised;
      if (typeof score !== "number") {
        if (score === "Safety pending") warn("Safety missing");
        event(
          score === "Safety pending" || score.startsWith("Score ")
            ? "Wait"
            : "Skip",
          q,
          score,
        );
        continue;
      }
      reviewed = true;
      const thesis = await api
        .think({ ...q, score, rug: risk.score_normalised })
        .catch((e) => {
          warn("Model", e);
          return null;
        });
      if (!thesis) {
        warn("No valid thesis");
        event("Wait", q, "Model unavailable");
        continue;
      }
      // Increment daily AI review cap only after a valid model response.
      s.used++;
      const snapshot = JSON.stringify({
        policy,
        at: now,
        q,
        score,
        creator: risk.creator,
        rug: risk.score_normalised,
        thesis,
      });
      const digest = seal(snapshot);
      event(thesis.allow ? "Open" : "Veto", q, thesis.reason, {
        digest,
        snapshot,
      });
      if (thesis.allow)
        s.open.push({
          ...q,
          at: now,
          checked: now,
          last: q.price,
          peak: 1,
          score,
          digest,
          ...thesis,
          pnl: policy.size * ((1 - policy.fee) / (1 + policy.fee) - 1),
        });
    }
    const pending = log
      .filter(
        (x) =>
          x.kind === "Wait" &&
          x.facts.attempt < 4 &&
          !NON_RETRYABLE_WAIT_REASONS.has(x.reason),
      )
      .sort(
        (a, b) =>
          Number(!!b.facts.safety) - Number(!!a.facts.safety) ||
          Number(!!b.facts.price) - Number(!!a.facts.price),
      )
      .slice(0, 6);
    s.waiting = pending.map((x) => {
      x.retry = true;
      const { mint, firstSeen, origin, attempt } = x.facts;
      return { mint, firstSeen, origin, attempt, wallets: 0 };
    });
    s.scan = log
      .filter((x) => x.kind !== "Exit")
      .map(({ snapshot, ...x }) => x);
  }
  // Show only current-cycle health warnings (never carry discovery warnings into position checks).
  delete s.lastScanIssues;
  s.issues = [...new Set(issues)];
  s.events = [...log, ...s.events].slice(0, 40);
  return { state: s, log };
}
