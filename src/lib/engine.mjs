import { candidateQuotes } from "./agent-coverage.mjs";
import { createHash } from "node:crypto";
import { gate, marketChecks, ownershipTop10, primaryMark, trackPostTarget, policy, primaryObserve, initial } from "./rules.mjs";
import { providers, providerCode } from "./providers.mjs";
export function seal(snapshot) {
  return createHash("sha256").update(snapshot).digest("hex");
}
export const failOpenReason = "Model unavailable (fail-open)";
export function aiFailOpen(env = process.env) {
  return env.KEEL_AI_FAIL_OPEN === "1" || env.KEEL_AI_FAIL_OPEN === "true";
}
function waitLimit({ facts: q, reason }) {
  if (reason === "Below entry band") return 2;
  if (q.quoteCode || q.missing_fields.length ||
      !["dexscreener", "geckoterminal"].includes(q.field_sources.liq)) return 4;
  return q.liq < 5000 ? 2 : q.liq >= 10000 ? 8 : 4;
}
export async function cycle(
  previous,
  now,
  intake,
  make = providers,
  onAiUsage = null,
) {
  const s = structuredClone({ ...initial(), ...previous });
  const safetyReports = new Map();
  const issues = [],
    log = [],
    day = new Date(now).toISOString().slice(0, 10);
  const warn = (stage, e) =>
    issues.push(
      stage +
        " · " +
        (/^HTTP \d{3}$/.test(e?.message) ? e.message : e ? providerCode(e) : "unavailable"),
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
  const full = !s.discovery || now - s.discovery >= 300000;
  s.mode = full ? "Discovery" : "Position check";
  // Prioritize management even on a broken discovery or model service.
  // Booked 2x winners still inside the post-2x window share the same quote request.
  const postTrack = (Array.isArray(s.postTrack) ? s.postTrack : []).filter(
    (x) => now - x.checked < primaryObserve.postTrackMs,
  );
  const prices = await api
    .quotes([...new Set([...s.open.map((a) => a.mint), ...postTrack.map((x) => x.mint)])])
    .catch((e) => {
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
  const bookedTargets = [];
  s.open = s.open
    .map((a) => primaryMark(a, prices[a.mint], now))
    .filter((a) => {
      if (a.stale) warn("Quote " + a.symbol);
      if (!a.exit) return true;
      s.closed = [a, ...s.closed].slice(0, 24);
      s.net += a.pnl;
      s.count++;
      if (a.exit === "Target") bookedTargets.push(a);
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
  // Post-2x tracking: follow booked Target exits for up to 7 days (max 24 winners).
  // Observation only: booked pnl, net and count are untouched.
  const key = (x) => x.digest || x.mint + ":" + x.checked;
  const followed = postTrack.map((x) => trackPostTarget(x, prices[x.mint], now));
  const fresh = bookedTargets.map((a) =>
    trackPostTarget(
      { ...a, postPeak: a.peak, postPeakAt: now, postLast: a.last, postLastRatio: a.last / a.price, postChecked: now },
      null,
      now,
    ),
  );
  s.postTrack = [...fresh, ...followed].slice(0, primaryObserve.postTrackMax);
  const postByKey = new Map(s.postTrack.map((x) => [key(x), x]));
  s.closed = s.closed.map((c) => {
    const t = c.exit === "Target" ? postByKey.get(key(c)) : null;
    return t
      ? { ...c, postPeak: t.postPeak, postPeakAt: t.postPeakAt, postLast: t.postLast, postLastRatio: t.postLastRatio, postChecked: t.postChecked }
      : c;
  });
  if (full) {
    s.discovery = now;
    // Only a committed lock can enter. Ignore any legacy profile retry state.
    delete s.waiting;
    const batch = await intake().catch((e) => {
      warn("Lock intake", e);
      return { rows: [], stats: null };
    });
    s.intake = batch.stats;
    const list = batch.rows;
    s.scanned = list.length;
    const diagnostics = {};
    const quotes = await api.quotes(list.map((x) => x.mint), diagnostics).catch((e) => {
      warn("Market", e);
      for (const c of list) diagnostics[c.mint] = providerCode(e);
      return {};
    });
    const covered = await candidateQuotes(list, quotes, diagnostics, api, now);
    let checks = 0,
      reviewed = false;
    for (const c of list) {
      const quote = covered.get(c.mint);
      const q = { ...quote, ...c, symbol: c.symbol || quote?.symbol };
      if (q.missing_fields.length === 9) q.quoteCode = diagnostics[c.mint] || "NO_PAIR";
      else if (q.missing_fields.length) q.quoteCode = "MISSING_" + q.missing_fields.join("_").toUpperCase();
      else if (q.age < 0) q.quoteCode = "FUTURE_POOL";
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
      // A known disqualifier can explain a partial quote, never authorize entry.
      const knownFailure = q.initial_quote_code && q.missing_fields.length
        ? marketChecks(q).slice(0,3).find((x,i) => Number.isFinite([q.mc,q.liq,q.age][i]) && !x.pass)
        : null;
      if (knownFailure) delete q.quoteCode; // retain missing_fields separately
      const pre = knownFailure?.reason ?? gate(q);
      if (pre !== "Safety pending") {
        event(q.mc > policy.max ? "Skip" : "Wait", q, pre);
        continue;
      }
      if (
        (primaryObserve.capacity != null && s.open.length >= primaryObserve.capacity) ||
        // Uncapped observe-first: a held token whose quote vanished can stay stale forever
        // (no TTL), so it must not block new entries. It still logs its Quote warning.
        (primaryObserve.capacity != null && s.open.some((a) => a.stale)) ||
        log.some((x) => x.kind === "Exit")
      ) {
        event(
          "Wait",
          q,
          primaryObserve.capacity != null && s.open.length >= primaryObserve.capacity
            ? "All positions filled"
            : primaryObserve.capacity != null && s.open.some((a) => a.stale)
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
      if (risk?.mint === q.mint) {
        safetyReports.set(q.mint, risk);
        q.rug = risk.score_normalised;
        const ownership = ownershipTop10(risk);
        q.ownershipTop10 = ownership.pct;
        q.ownershipSource = ownership.source;
      }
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
      const routesLog=[];
      const thesis = await api
        .think({ ...q, score, rug: risk.score_normalised }, {routesLog,cooldowns:s.aiCooldowns??={}})
        .catch((e) => {
          warn("Model", e);
          return null;
        });
      q.routesLog=routesLog;
      s.lastReview={at:now,symbol:q.symbol,routesLog};
      if (!["SUPPORT","WAIT","VETO"].includes(thesis?.action)) {
        warn("No valid thesis");
        q.aiStatus="unavailable";
        // KEEL_AI_FAIL_OPEN mirrors Research portfolio I: a candidate that already
        // passed every market, safety and 80/85 score gate opens mechanically when
        // the model returns no valid verdict. An explicit WAIT or VETO is still respected.
        if (!aiFailOpen()) {
          event("Wait", q, "Model unavailable");
          continue;
        }
        const snapshot = JSON.stringify({
          policy,
          at: now,
          q,
          score,
          creator: risk.creator,
          rug: risk.score_normalised,
          thesis: thesis ?? null,
          aiStatus: "unavailable",
        });
        const digest = seal(snapshot);
        event("Open", q, failOpenReason, { digest, snapshot, aiStatus: "unavailable" });
        s.open.push({
          ...q,
          at: now,
          checked: now,
          last: q.price,
          peak: 1,
          score,
          digest,
          action: "FAIL_OPEN",
          reason: failOpenReason,
          risk: "Mechanical entry · AI review unavailable",
          model: thesis?.model ?? "unavailable",
          aiStatus: "unavailable",
          pnl: policy.size * ((1 - policy.fee) / (1 + policy.fee) - 1),
        });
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
      event(thesis.action === "SUPPORT" ? "Open" : thesis.action === "VETO" ? "Veto" : "Wait", q, thesis.reason, {
        digest,
        snapshot,
      });
      if (thesis.action === "SUPPORT")
        s.open.push({
          ...q,
          at: now,
          checked: now,
          last: q.price,
          peak: 1,
          score,
          digest,
          action: thesis.action, reason: thesis.reason, risk: thesis.risk, model: thesis.model,
          pnl: policy.size * ((1 - policy.fee) / (1 + policy.fee) - 1),
        });
    }
    for (const x of log) {
      if (x.kind !== "Wait") continue;
      x.maxAttempts = waitLimit(x);
      const next = now + (x.facts.attempt < 4 ? 5 : 10) * 60000;
      x.retry = x.reason !== "Daily review limit" && x.facts.attempt < x.maxAttempts
        && next < x.facts.firstSeen + 90 * 60000;
      if (x.retry) x.nextCheck = next;
    }
    s.scan = log
      .filter((x) => x.kind !== "Exit")
      .map(({ snapshot, ...x }) => x.kind === "Wait" && !x.retry ? {...x,kind:"Expired"} : x);
  }
  // Show only current-cycle health warnings (never carry discovery warnings into position checks).
  delete s.lastScanIssues;
  s.issues = [...new Set(issues)];
  s.events = [...log, ...s.events].slice(0, 40);
  return { state: s, log, safetyReports };
}
