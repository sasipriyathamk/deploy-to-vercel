import { researchGate as gate, mark, policy, scoreCard } from "../rules.mjs";
import { readEpisodes, readExposure, writeEpisodes } from "./episode-store.mjs";
import { createObserver } from "./observations.mjs";

const books = ["A", "A0", "C", "I"];
const iso = (ms) => new Date(ms).toISOString();
const positive = (x) => Number.isFinite(x) && x > 0;
function decision(book, check, review) {
  if (
    [
      "Incomplete quote",
      "Safety pending",
      "Thin liquidity",
      "Weak buy flow",
      "Unstable momentum",
    ].includes(check) ||
    (typeof check === "string" && check.startsWith("Score ") && book !== "C")
  )
    return ["Wait", check, "not_requested", null];
  if (typeof check !== "number" && !(book === "C" && /^Score \d+ below entry$/.test(check)))
    return ["Rejected", check, "not_requested", null];
  if (book === "A0") return ["Open", "Mechanical", "disabled", null];
  if (review?.action === "VETO") return ["Rejected", "AI veto", "available", "VETO"];
  if (review?.action === "WAIT") return ["Wait", "AI wait", "available", "WAIT"];
  if (review?.action === "SUPPORT") return ["Open", "AI support", "available", "SUPPORT"];
  if (review?.status === "unavailable" && !review.action)
    return [book === "I" ? "Open" : "Wait", "Model unavailable", "unavailable", null];
  return ["Wait", "Review pending", "pending", null];
}

function evidenceFields(evidence, synthetic) {
  const {
    execution_class,
    out_amount,
    price_impact_pct,
    round_trip_impact_pct,
    jupiter_http_status,
    jupiter_error_code,
  } = evidence;
  return {
    execution_class,
    out_amount,
    price_impact_pct,
    round_trip_impact_pct,
    jupiter_http_status,
    jupiter_error_code,
    is_synthetic_quote: synthetic,
    quote_source: synthetic ? "synthetic_fallback" : "jupiter",
  };
}

async function manage(row, q, at, observe, sol) {
  const position = mark(
    { at: Date.parse(row.entry_at), price: row.entry_price, mc: row.entry_mc, peak: row.peak },
    q,
    at,
  );
  if (position.stale)
    return { ...row, checked_at: iso(at), data_degraded: true, reason: "Missing mark" };
  const next = { ...row, checked_at: iso(at), peak: position.peak };

  const entry = row.entry_evidence;
  // For synthetic buys derive a paper quantity, never claim a live round trip.
  const decimals = entry.decimals;
  const amount = (policy.size / row.entry_price) * 10 ** decimals;
  const tokens = entry.verified
    ? entry.out_amount
    : Number.isInteger(decimals) && positive(amount)
      ? String(BigInt(Math.floor(amount)))
      : null;
  const exit = await observe({
    ...sol,
    mode: position.exit ? "exit" : "mark",
    mint: row.mint,
    decimals,
    tokens,
  });
  if (!position.exit) return { ...next, mark_evidence: exit, reason: exit.execution_class };
  const synthetic = !entry.verified || !exit.verified;
  const exitPrice = exit.verified ? exit.price : q.price;
  const pnl =
    policy.size *
    (((exitPrice / row.entry_price) * (exit.verified ? 1 : 1 - policy.fee)) /
      (entry.verified ? 1 : 1 + policy.fee) -
      1);
  return {
    ...next,
    ...evidenceFields(exit, synthetic),
    round_trip_impact_pct: entry.round_trip_impact_pct,
    status: "Closed",
    reason: position.exit,
    exit_evidence: exit,
    exit_at: iso(at),
    exit_price: exitPrice,
    pnl,
  };
}

// Single Research writer. Pass a captured candidate, its same-cycle market,
// safety and AI observations. Never call Primary's cycle, counters or journal.
// Serialize observations so portfolio capacity and cooldown survive restarts.
export function createResearchRunner({ query, observe = createObserver(), paused = () => false }) {
  let tail = Promise.resolve();
  async function run({
    candidate: c,
    market,
    risk,
    review,
    sol,
    regime = null,
    dataDegraded = false,
    marksOnly = false,
    entriesOnly = false,
    at,
  }) {
    if (paused()) return [];
    if (
      !["tracked", "sniper_source"].includes(c.source) ||
      !c.mint ||
      typeof c.lockId !== "string" ||
      !/^[1-9]\d+$/.test(c.lockId) ||
      !Number.isSafeInteger(at) ||
      BigInt(at) * 1000n < BigInt(c.lockId) ||
      (market && market.mint !== c.mint) ||
      ![null, "Strong", "Normal", "Weak"].includes(regime)
    )
      throw Error("Invalid Research observation");
    const locked = Number(BigInt(c.lockId) / 1000n);
    const lockedAt = iso(locked).replace("Z", c.lockId.slice(-3).padStart(3, "0") + "Z");
    const checked = iso(at);
    const rows = await readEpisodes(query, c.mint, c.lockId);
    if (rows.some((row) => row.source !== c.source)) throw Error("Research source mismatch");
    const held = c.source === "sniper_source" || c.status === "Review";
    const q = { ...market, mint: c.mint, wallets: c.wallets };
    const check = held ? "Review" : gate(q, risk?.mint === c.mint ? risk : null);
    const exposure = held ? [] : await readExposure(query, c.mint, checked);
    const changes = [];
    let entry;
    for (const portfolio of books) {
      const prior = rows.find((r) => r.portfolio === portfolio);
      if (prior && (new Date(prior.checked_at).getTime() >= at || !["Wait", "Open"].includes(prior.status)))
        continue;
      if (prior?.status === "Open") {
        if (held || entriesOnly) continue;
        changes.push(await manage(prior, q, at, observe, sol));
        continue;
      }
      if (marksOnly) continue;
      const positions = exposure.filter((p) => p.portfolio === portfolio);
      let [status, reason, ai_status, ai_verdict] = held
        ? ["Review", "Provenance review", "not_requested", null]
        : decision(portfolio, check, review);
      if (status === "Rejected" && reason === "Outside 10m–24h window" && q.age < 10) status = "Wait";
      if (!held && (at - locked >= 3600000 || c.attempt > 4)) {
        status = "Rejected";
        reason = "Expired";
      }
      if (status === "Open") {
        if (positions.some((p) => p.mint === c.mint && p.status === "Closed")) {
          status = "Rejected";
          reason = "24h cooldown";
        } else if (
          positions.some((p) => p.mint === c.mint) ||
          positions.filter((p) => p.status === "Open").length >= policy.capacity
        ) {
          status = "Wait";
          reason = "Capacity";
        }
      }
      if (
        status === "Wait" &&
        (q.mc > policy.max || q.age > 1440 || c.attempt >= 4 || at + 300000 >= locked + 3600000)
      )
        status = "Rejected";
      const row = {
        mint: c.mint,
        lock_id: c.lockId,
        locked_at: lockedAt,
        source: c.source,
        portfolio,
        status,
        reason,
        checked_at: checked,
        ai_status,
        ai_verdict,
        regime,
        data_degraded: dataDegraded,
        score_card: gate(q) === "Safety pending" ? scoreCard(q).score : null,
        field_sources: q.field_sources ?? {},
        used_cache: q.used_cache ?? false,
        cache_age_sec: q.cache_age_sec ?? null,
        missing_fields: q.missing_fields ?? [],
        rejection_at: status === "Rejected" ? checked : null,
        is_synthetic_quote: true,
      };
      if (status === "Open") {
        entry ??= await observe({ ...sol, mode: "entry", mint: c.mint });
        Object.assign(row, evidenceFields(entry, !entry.verified), {
          entry_evidence: entry,
          entry_at: checked,
          entry_price: entry.verified ? entry.price : q.price,
          entry_mc: q.mc,
          peak: 1,
        });
      }
      changes.push(row);
    }
    await writeEpisodes(query, changes);
    return readEpisodes(query, c.mint, c.lockId);
  }
  return (input) => {
    const snapshot = structuredClone(input);
    const result = tail.then(() => run(snapshot));
    tail = result.catch(() => {});
    return result;
  };
}
