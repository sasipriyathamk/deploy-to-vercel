// Local, point-in-time replay. Nothing here imports the scheduler or a provider.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gate, mark, policy, scoreCard } from "../../src/lib/rules.mjs";

const hash = createHash("sha256")
  .update(readFileSync(new URL("../../src/lib/rules.mjs", import.meta.url)))
  .digest("hex");
if (hash !== "f535f54e3fda25d5cc202225761f59748edd00119200d687991d66eab93c89bb")
  throw Error("Policy drift from 5fe90ba. Version the replay before comparing.");
const minute = 60_000;
const time = (x) => Number.isSafeInteger(x) && x > 0;
const ordered = (a, b) => a.at - b.at;
function valid(x, e, at, ttl) {
  return (
    x &&
    x.mint === e.mint &&
    x.pool === e.pool &&
    !!e.pool &&
    time(x.observed) &&
    x.observed <= x.received &&
    time(x.received) &&
    x.received <= at &&
    at - x.observed <= ttl
  );
}
function owners(risk, pool) {
  const excluded = risk.verifiedPools;
  if (!Array.isArray(excluded) || !excluded.includes(pool) || !Array.isArray(risk.topHolders))
    return null;
  const totals = new Map();
  for (const { owner, pct } of risk.topHolders) {
    if (!owner || !Number.isFinite(pct) || pct < 0 || pct > 100) return null;
    if (!excluded.includes(owner)) totals.set(owner, (totals.get(owner) || 0) + pct);
  }
  if (risk.topHolders.reduce((sum, v) => sum + v.pct, 0) > 100.000001) return null;
  return [...totals].map(([owner, pct]) => ({ owner, pct })).sort((a, b) => b.pct - a.pct);
}
export function variant({ floor = 12000, revival = false, tries = 4, scoring = true } = {}) {
  if (
    ![6000, 8000, 12000].includes(floor) ||
    ![2, 4].includes(tries) ||
    typeof scoring !== "boolean" ||
    typeof revival !== "boolean"
  )
    throw Error("Invalid experiment");
  return scoring ? { floor, revival, tries } : { floor, revival, tries, scoring };
}
export function assess(e, check, arm, experiment) {
  const { at, primary, backup, risk } = check;
  let q = valid(primary, e, at, 120000) ? primary : null;
  if (
    arm === "B" &&
    gate(q || {}) === "Incomplete quote" &&
    valid(backup, e, at, 120000) &&
    gate(backup) !== "Incomplete quote"
  )
    q = backup;
  if (!q) return { at, reason: "No contemporaneous quote" };
  if (
    arm === "B" &&
    (q.volume < 0 ||
      !Number.isInteger(q.buys) ||
      q.buys < 0 ||
      !Number.isInteger(q.sells) ||
      q.sells < 0)
  )
    return { at, reason: "Incomplete quote" };
  const facts = {
    ...q,
    wallets:
      time(check.walletsAt) &&
      BigInt(check.walletsAt) * 1000n <= BigInt(e.lockId) &&
      BigInt(e.lockId) - BigInt(check.walletsAt) * 1000n <= 600000000n &&
      Number.isInteger(check.freshWallets) &&
      check.freshWallets >= 0
        ? check.freshWallets
        : 0,
  };
  const result = { at, source: q === primary ? "primary" : "backup" };
  result.mc = q.mc;
  // Normalize only the two overridden comparisons on a private copy. The depth
  // score starts at $20k, so qualifying sub-$12k pools get no extra points.
  if (arm === "B" && experiment) {
    const { floor, revival } = variant(experiment);
    if (facts.liq >= floor && facts.liq < policy.depth) facts.liq = policy.depth;
    if (revival && facts.age > 1440 && Number.isFinite(facts.age)) {
      if (!(facts.buys >= 12 && facts.buys > facts.sells && facts.volume >= 5000))
        return { ...result, reason: "Weak buy flow" };
      facts.age = 1440;
    }
  }
  const first = gate(facts);
  if (first !== "Safety pending") return { ...result, reason: first };
  if (!valid(risk, e, at, 600000) || !Array.isArray(risk.topHolders))
    return { ...result, reason: "No contemporaneous safety" };
  const topHolders = arm === "B" ? owners(risk, e.pool) : risk.topHolders;
  if (!topHolders || topHolders.length < 10)
    return { ...result, reason: "Insufficient ownership evidence" };
  const verdict = gate(facts, { ...risk, topHolders });
  // Frozen gate returns this exact rejection only after all hard checks pass.
  if (
    arm === "B" &&
    experiment?.scoring === false &&
    verdict === "Score " + scoreCard(facts).score + " below entry"
  )
    return { ...result, reason: "Hard checks passed", score: scoreCard(facts).score };
  return typeof verdict === "number"
    ? { ...result, reason: "Eligible", score: verdict }
    : { ...result, reason: verdict };
}

function simulate(e, decision, slipBps) {
  // Only later independent marks may fill. No threshold-price fills or interpolated candles.
  const ticks = (e.marks || [])
    .filter(
      (x) =>
        valid(x, e, x.received, 120000) &&
        x.observed > decision &&
        [x.price, x.mc, x.liq].every(Number.isFinite) &&
        x.price > 0 &&
        x.mc > 0 &&
        x.liq >= 0,
    )
    .sort((a, b) => a.received - b.received);
  const entry = ticks[0];
  if (!entry || entry.received - decision > 120000) return { status: "No entry mark" };
  const start = { at: entry.received, price: entry.price, mc: entry.mc, peak: 1 };
  const result = { entered: start.at, status: "Unresolved", high: 0, low: 0, horizons: {} };
  let triggered,
    previous = entry.observed,
    nextTick = entry.received + 2 * minute;
  for (const x of ticks.slice(1)) {
    if (x.observed <= previous || x.received <= entry.received) continue;
    previous = x.observed;
    const ratio = x.price / start.price;
    for (const n of [15, 60, 360, 1440]) {
      const late = x.received - start.at - n * minute;
      if (late >= 0 && late <= 2 * minute) result.horizons[n] ??= ratio - 1;
    }
    if (result.exited || x.received < nextTick) continue;
    nextTick = x.received + 2 * minute;
    result.high = Math.max(result.high, ratio - 1);
    result.low = Math.min(result.low, ratio - 1);
    if (triggered) {
      if (x.observed <= triggered) continue;
      result.exited = x.received;
      const slip = slipBps / 10000;
      result.net =
        policy.size *
        ((ratio * (1 - policy.fee) * (1 - slip)) / ((1 + policy.fee) * (1 + slip)) - 1);
      result.status = "Closed";
    } else {
      const next = mark(start, x, x.received);
      start.peak = next.peak;
      if (next.exit) {
        nextTick = x.received;
        result.trigger = next.exit;
        result.status = "Exit pending";
        triggered = result.triggeredAt = x.received;
      }
    }
  }
  return result;
}
function stats(rows) {
  const wins = rows.filter((x) => x.status === "Closed").sort((a, b) => a.exited - b.exited);
  const amounts = wins.map((x) => x.net);
  let cash = 1000,
    peak = cash,
    dd = 0;
  for (const n of amounts) {
    cash += n;
    peak = Math.max(peak, cash);
    dd = Math.max(dd, peak - cash);
  }
  const sorted = amounts.toSorted((a, b) => a - b),
    mid = Math.floor(sorted.length / 2);
  const unresolved = rows.filter((x) => x.entered && !x.exited).length;
  return {
    episodes: rows.length,
    closed: wins.length,
    unresolved,
    missingEntry: rows.filter((x) => x.status === "No entry mark").length,
    netUSD: wins.length ? cash - 1000 : null,
    expectancyUSD: wins.length ? (cash - 1000) / wins.length : null,
    medianUSD: wins.length ? (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 : null,
    realizedDrawdownUSD: wins.length ? dd : null,
    worstUnresolvedDebitUSD: unresolved * policy.size,
  };
}
export function replay(input, opts = {}) {
  return cohort(input, opts, "tracked");
}
export function sniperReport(input, slipBps = 100) {
  const source = "sniper_source";
  const report = cohort(
    { ...input, episodes: input.episodes.filter((e) => e.source === source) },
    { slipBps },
    source,
  );
  return {
    source,
    slipBps,
    ...report.B,
    insufficientSample:
      new Set(report.rows.filter((r) => r.B.status === "Closed").map((r) => r.id.split(":")[0]))
        .size < 20,
  };
}
function cohort(input, { slipBps = 0, experiment } = {}, source) {
  if (!Number.isInteger(slipBps) || slipBps < 0 || slipBps >= 10000)
    throw Error("Invalid slippage");
  const ids = new Set();
  const rows = input.episodes.map((e) => {
    if (
      typeof e.mint !== "string" ||
      !e.mint ||
      typeof e.lockId !== "string" ||
      !/^\d+$/.test(e.lockId)
    )
      throw Error("Invalid lock");
    const id = e.mint + ":" + e.lockId;
    if (ids.has(id)) throw Error("Duplicate episode");
    ids.add(id);
    const start = Number((BigInt(e.lockId) + 999n) / 1000n);
    if (!time(start) || BigInt(e.lockId) > 8640000000000000000n) throw Error("Invalid time");
    const row = {
      id,
      symbol: e.symbol,
      protocol: e.protocol || "unknown",
      source: e.source,
      A: e.recorded?.filter((x) => time(x.at) && x.at >= start).toSorted(ordered) || [],
    };
    for (const arm of ["A0", "B"]) {
      const checks = [];
      if (e.source !== source || (source === "sniper_source" && arm !== "B")) {
        row[arm] = { status: "Review", checks };
        continue;
      }
      for (const c of (e.checks || []).toSorted(ordered)) {
        if (
          !time(c.at) ||
          c.at < start ||
          c.at >= start + 60 * minute ||
          c.at - checks.at(-1)?.at < 10 * minute
        )
          continue;
        const mode = arm === "B" && experiment ? variant(experiment) : null;
        if (
          mode &&
          checks.at(-1)?.reason === "Weak buy flow" &&
          (checks.length >= mode.tries || c.at - start > 40 * minute)
        )
          break;
        const v = assess(e, c, arm, mode);
        if (arm === "B" && c.aiStatus === "unavailable") v.aiStatus = "unavailable";
        checks.push(v);
        if (
          v.score ||
          checks.length >= 4 ||
          [
            "Above cap · log only",
            "Below entry band",
            "Ownership risk or unknown",
            "Contract risk or unknown",
            "Insider concentration",
            "Insider supply unknown",
            "Outside 10m–24h window",
          ].includes(v.reason)
        )
          break;
      }
      const last = checks.at(-1);
      row[arm] = { checks, status: last?.reason || "Missing assessment" };
      if (last?.score)
        Object.assign(row[arm], simulate(e, last.at, slipBps), {
          decision: last.at,
          ...(last.aiStatus ? { aiStatus: last.aiStatus } : {}),
        });
      else if (last) row[arm].counterfactual = simulate(e, last.at, slipBps);
    }
    return row;
  });
  const report = {
    dataset: input.dataset,
    policy: hash,
    slipBps,
    mode: "Indicative only · no route fills",
    rows,
    A: {
      recordedEpisodes: rows.filter((r) => r.A.length).length,
      missing: rows.filter((r) => !r.A.length).length,
    },
  };
  const events = rows.flatMap((r) => r.A);
  const recorded = events.filter((x) => x.kind === "Exit" && Number.isFinite(x.pnl));
  Object.assign(report.A, {
    events: events.length,
    opens: events.filter((x) => x.kind === "Open").length,
    exitsWithPnl: recorded.length,
    recordedNetUSD: recorded.length ? recorded.reduce((n, x) => n + x.pnl, 0) : null,
  });
  for (const arm of ["A0", "B"]) {
    const active = [];
    const candidates = rows
      .filter((x) => x[arm].decision)
      .sort((a, b) => a[arm].decision - b[arm].decision || a.id.localeCompare(b.id));
    for (const row of candidates) {
      const r = row[arm];
      // Pending reservations consume capacity until filled or timed out, even when a later quote never arrives.
      const held = active.filter((x) => x[arm].entered || x[arm].decision + 120000 >= r.decision);
      const open = held.filter((x) => !x[arm].exited || x[arm].exited >= r.decision);
      const mint = row.id.split(":")[0];
      const same = held.filter((x) => x.id.split(":")[0] === mint);
      if (
        open.length >= policy.capacity ||
        same.some((x) => !x[arm].exited || x[arm].exited + 86400000 > r.decision)
      ) {
        row[arm] = { checks: r.checks, status: "Capacity or cooldown", counterfactual: r };
      } else active.push(row);
    }
    const included = rows.filter((r) => r.source === source);
    const arms = included.map((r) => r[arm]);
    report[arm] = {
      ...stats(arms),
      rejected: stats(arms.flatMap((r) => (r.counterfactual ? [r.counterfactual] : []))),
      byProtocol: Object.fromEntries(
        Object.entries(Object.groupBy(included, (r) => r.protocol)).map(([k, v]) => [
          k,
          stats(v.map((x) => x[arm])),
        ]),
      ),
    };
  }
  const paired = rows.filter((r) => r.A0.status === "Closed" && r.B.status === "Closed");
  report.comparison = {
    standard: rows.filter((r) => r.source === "tracked").length,
    held: rows.filter((r) => r.source !== "tracked").length,
    pairedClosed: paired.length,
    meanPairedDeltaUSD: paired.length
      ? paired.reduce((n, r) => n + r.B.net - r.A0.net, 0) / paired.length
      : null,
    onlyA0Entered: rows.filter((r) => r.A0.entered && !r.B.entered).length,
    onlyBEntered: rows.filter((r) => r.B.entered && !r.A0.entered).length,
    status:
      "Research only. Review censoring, unmatched entries and independent holdout before interpreting.",
  };
  return report;
}

export function compare(input, slipBps = 100) {
  const results = [];
  for (const floor of [6000, 8000, 12000])
    for (const revival of [false, true])
      for (const tries of [2, 4])
        for (const scoring of [true, false]) {
          const experiment = { floor, revival, tries, scoring };
          const d = replay(input, { slipBps, experiment });
          const subset = d.rows.filter(
            (r) => r.protocol.toLowerCase() === "pumpswap" && r.B.checks[0]?.mc < 50000,
          );
          results.push({
            ...experiment,
            slipBps,
            overall: d.B,
            smallPumpSwap: stats(subset.map((r) => r.B)),
          });
        }
  return results;
}
