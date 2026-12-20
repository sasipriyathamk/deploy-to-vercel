import type { Candidate, Kind, Sample, Series, Signal } from "./types";
// Prices are sampled MC observations. A missing quote never implies a loss.
// Replaying through an earlier cutoff must yield exactly what was observable then.
const minute = 60_000;
type Quote = { at: number; mc: number };
const valid = (value: number | null | undefined): value is number =>
  value != null && Number.isFinite(value) && value > 0;

export const targets = [1.3, 1.6, 2, 3, 5, 10] as const;
export function forwardOutcomes(
  entry: Quote,
  path: readonly Quote[],
  asOf: number,
) {
  if (!valid(entry.mc) || !Number.isFinite(entry.at) || !(entry.at <= asOf))
    return null;
  const quotes = path
    .filter((p) => p.at > entry.at && p.at <= asOf && valid(p.mc))
    .sort((a, b) => a.at - b.at);
  const hitAt: Record<string, number> = {};
  let peak = entry,
    low = entry,
    prior = entry,
    drawdown = 0,
    gaps = 0;
  let firstBelow5k: number | null = null;
  for (const p of quotes) {
    if (p.at - prior.at > 30 * minute) gaps++;
    if (p.mc > peak.mc) peak = p;
    if (p.mc < low.mc) low = p;
    if (p.mc < 5000) firstBelow5k ??= p.at;
    drawdown = Math.min(drawdown, p.mc / peak.mc - 1);
    for (const target of targets) {
      if (p.mc / entry.mc >= target) hitAt[target] ??= p.at;
    }
    prior = p;
  }
  return {
    count: quotes.length,
    gaps,
    hitAt,
    firstBelow5k,
    peakX: quotes.length ? peak.mc / entry.mc : null,
    peakAt: quotes.length ? peak.at : null,
    lowX: quotes.length ? low.mc / entry.mc : null,
    lastX: quotes.length ? prior.mc / entry.mc : null,
    lastAt: quotes.length ? prior.at : null,
    maxDrawdownPct: quotes.length ? drawdown * 100 : null,
    checkpoints: [15, 60, 360, 1440].map((minutes, i) => {
      const due = entry.at + minutes * minute;
      const sample = quotes.find(
        (p) => p.at >= due && p.at - due <= [5, 10, 30, 60][i] * minute,
      );
      return {
        minutes,
        due: due <= asOf,
        at: sample?.at ?? null,
        multiple: sample ? sample.mc / entry.mc : null,
      };
    }),
  };
}

const known = (n: number | null | undefined): n is number =>
  n != null && Number.isFinite(n) && n >= 0;
const hour = 60 * minute;
const timestamp = (p: Sample) => Date.parse(p.at);
const hasFlow = (p: Sample) =>
  (p.volume5m ?? 0) >= 1000 && (p.trades5m ?? 0) >= 20 && (p.pace ?? 0) >= 1.5;
const hasBuyers = (p: Sample) =>
  known(p.buyShare) && p.buyShare >= 55 && p.buyShare <= 100;
const ratio = (n: number | null | undefined, d: number | null | undefined) =>
  known(n) && valid(d) ? n / d : null;

// Collapse duplicate captures at the same instant. Keep the frozen lock as the
// anchor. Quarantine conflicting price bases rather than inventing a new high.
function timeline(samples: readonly Sample[], now: number) {
  const sorted = samples
    .filter((p) => timestamp(p) <= now && valid(p.mc))
    .sort(
      (a, b) =>
        timestamp(a) - timestamp(b) ||
        Number(!!b.lock) - Number(!!a.lock) ||
        Number(!!a.conflict) - Number(!!b.conflict),
    );
  const locks = sorted.filter((p) => p.lock && !p.conflict);
  const first = locks[0];
  if (!first)
    throw new RangeError("A dated, positive, conflict-free lock is required");
  const start = timestamp(first);
  const points: Sample[] = [];
  let conflictAt = -Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    const t = timestamp(p);
    if (t < start) continue;
    let conflict = !!p.conflict;
    while (i + 1 < sorted.length && timestamp(sorted[i + 1]) === t) {
      const other = sorted[++i];
      conflict ||= !!other.conflict || Math.abs(other.mc / p.mc - 1) > 0.2;
    }
    if (
      valid(first.price) &&
      valid(p.price) &&
      Math.abs(p.mc / p.price / (first.mc / first.price) - 1) > 0.2
    )
      conflict = true;
    if (conflict) {
      conflictAt = t;
      if (p !== first) continue;
    }
    points.push(p);
  }
  return { first, locks: points.filter((p) => p.lock), points, conflictAt };
}

export function verifiedSamples(
  samples: readonly Sample[],
  now: number,
): Sample[] {
  return timeline(samples, now).points;
}

// Replay in event-time order. Only the outcome step below may inspect later
// observations. Thresholds are research rules, independent of Keel lock gates.
export function analyze(series: Series, now: number): Candidate {
  const { first, locks, points, conflictAt } = timeline(series.samples, now);
  const latest = points[points.length - 1];
  const age = now - timestamp(latest);
  const disputed = conflictAt >= timestamp(latest);
  const stale = age > 15 * minute || disputed;
  const events: Array<{ kind: Kind; point: Sample; reason: string }> = [];
  const lastEmitted = new Map<string, number>();
  let high = first.mc;
  let trough = first.mc;
  let waveLow = Infinity;
  let migration = first.migrated ? first : null;
  let migrationLow = Infinity;
  let quietAt = -Infinity;
  let previousVolume = 0;
  const seenSocial = new Set<string>();
  let posts: number | undefined;
  let recentWallets = 0;
  let returning = 0;
  let weak = false;
  let lastSmart: number | undefined;
  let lastSmartAt = -Infinity;
  let walletAt = -Infinity;
  const heldSince = new Map<number, number>();
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const at = timestamp(p);
    const prev = points[i - 1];
    const delay = prev ? at - timestamp(prev) : Infinity;
    const near = delay <= 15 * minute;
    const multiple = p.mc / first.mc;
    const depth = ratio(p.liq, first.liq);
    function emit(
      kind: Kind,
      reason: string,
      key: string = kind,
      cooldown = 30 * minute,
    ) {
      const last = lastEmitted.get(key);
      if (last !== undefined && at - last < cooldown) return;
      lastEmitted.set(key, at);
      const same = events.findLast((e) => e.point === p && e.kind === kind);
      if (same) same.reason += " · " + reason;
      else events.push({ kind, point: p, reason });
    }

    // A stream faster than once a minute must still confirm a crossing.
    // Require at least one minute above the level with no gap over 15m.
    let level = 0;
    if (!near) heldSince.clear();
    for (const x of targets) {
      if (multiple < x) heldSince.delete(x);
      else {
        const start = heldSince.get(x) ?? at;
        heldSince.set(x, start);
        if (at - start >= minute && !lastEmitted.has("held:" + x)) level = x;
      }
    }
    if (level) {
      emit(
        "Momentum",
        level + "× lock held on consecutive quotes",
        "held:" + level,
        Infinity,
      );
      for (const x of targets) if (x <= level) lastEmitted.set("held:" + x, at);
    }
    if (p.migrated && !migration) {
      migration = p;
      emit("Migration", "First observed migrated pool after lock");
    }
    if (migration) {
      if (
        migrationLow <= 0.8 * migration.mc &&
        p.mc >= migration.mc &&
        near &&
        prev.mc >= migration.mc
      ) {
        emit(
          "Survival",
          "Migration baseline reclaimed after a ≥20% dip",
          "pool-reclaim",
        );
        migrationLow = Infinity;
      }
      migrationLow = Math.min(migrationLow, p.mc);
    }
    if (
      trough <= first.mc * 0.8 &&
      multiple >= 1 &&
      near &&
      prev.mc >= first.mc
    ) {
      emit(
        "Survival",
        trough < 5000
          ? "Lock reclaimed after a sub-$5K observation"
          : "Lock reclaimed after a ≥20% dip",
      );
      trough = p.mc;
    }
    trough = Math.min(trough, p.mc);
    if (high >= 2 * first.mc && p.mc <= high * 0.7)
      waveLow = Math.min(waveLow, p.mc);
    if (
      waveLow < Infinity &&
      p.mc >= high * 0.9 &&
      near &&
      prev.mc >= high * 0.9
    ) {
      emit(
        "Second wave",
        "Within 10% of a prior 2×+ peak after a ≥30% correction",
      );
      waveLow = Infinity;
    }
    high = Math.max(high, p.mc);

    if (known(p.pace) && p.pace < 1) quietAt = at;
    const active = hasFlow(p) && hasBuyers(p);
    const volumeTier = !active
      ? 0
      : ([2, 3, 5, 7].findLast((x) => (p.pace ?? 0) >= x) ?? 0);
    if (
      volumeTier > previousVolume &&
      near &&
      p.mc > prev.mc &&
      depth != null &&
      depth >= 0.9
    ) {
      const quiet = at - quietAt >= 5 * minute && at - quietAt <= 30 * minute;
      const older = at - timestamp(first) >= 24 * hour && volumeTier >= 3;
      if (quiet || older)
        emit(
          "Revival",
          p.pace!.toFixed(1) +
            "× volume pace, rising MC and retained liquidity",
        );
    }
    if (known(p.pace)) previousVolume = volumeTier;

    if (known(p.returning)) {
      if (p.returning>returning && p.returning>=1) emit("Wallets",p.returning+" returning tracked buyer(s) observed","returning");
      returning=p.returning;
    }
    const wallets = p.wallets;
    if (known(wallets)) {
      if (
        wallets >= 2 &&
        (wallets > recentWallets || at - walletAt > 30 * minute)
      )
        emit("Wallets", wallets + " distinct recent tracked buyers");
      recentWallets = wallets;
      walletAt = at;
    }
    if (known(p.smart)) {
      if (
        at - lastSmartAt <= 15 * minute &&
        known(lastSmart) &&
        p.smart >= lastSmart + 3
      )
        emit(
          "Wallets",
          "Smart-tagged count increased by " + (p.smart - lastSmart),
        );
      lastSmart = p.smart;
      lastSmartAt = at;
    }
    const label = p.social?.trim();
    if (label) {
      const fresh = label
        .split(" · ")
        .filter((item) => item && !seenSocial.has(item));
      if (fresh.length)
        emit("Social", "Observed " + fresh.join(" · ").slice(0, 90));
      for (const item of fresh) seenSocial.add(item);
    }
    if (known(p.posts)) {
      if (p.posts >= 3 && (posts === undefined || p.posts >= posts + 3))
        emit("Social", p.posts + " observed posts");
      posts = p.posts;
    }
    const selling =
      (depth != null && depth < 0.7) ||
      (known(p.buyShare) && p.buyShare < 40 && (p.trades5m ?? 0) >= 20);
    const falling = p.mc <= 0.7 * high && selling;
    if (falling && !weak)
      emit(
        "Distribution",
        "≥30% below peak with declining depth or sell pressure",
      );
    weak = falling;
  }

  const risks: string[] = [];
  const evidence: string[] = [];
  if (disputed) risks.push("Quote conflict");
  if (age > 15 * minute) risks.push("Stale quote");
  if (latest.mc < 5000) risks.push("MC below $5K");
  if (latest.mc <= high * 0.6) risks.push("≥40% below sampled peak");
  const depth = ratio(latest.liq, first.liq);
  if (known(latest.liq) && latest.liq < 5000) risks.push("Liquidity below $5K");
  if (depth != null && depth < 0.7) risks.push("Liquidity below 70% of lock");
  const flow = !stale && age <= 5 * minute;
  // Safety evidence is timestamped rank data, so do not label missing as clean.
  const rank = points.findLast(p => timestamp(latest)-timestamp(p)<=15*minute &&
    [p.bundler,p.insider,p.dev,p.top10,p.safety].some(known));
  if (rank && !stale) {
    if ((rank.bundler??0)>=0.2) risks.push("Bundlers ≥20%");
    if ((rank.insider??0)>=0.15) risks.push("Insiders ≥15%");
    if ((rank.dev??0)>=0.1) risks.push("Dev holdings ≥10%");
    if ((rank.top10??0)>=0.5) risks.push("Top ten ≥50%");
    if (rank.safety!=null && rank.safety<50) risks.push("Low recorded safety");
  }
  if (!rank) evidence.push("Recent holder safety evidence missing");
  if (
    flow &&
    known(latest.buyShare) &&
    latest.buyShare < 40 &&
    (latest.trades5m ?? 0) >= 20
  )
    risks.push("Buy share below 40%");
  const baseline = points.findLast((p) => {
    const delta = timestamp(latest) - timestamp(p);
    return delta >= 15 * minute && delta <= hour && valid(p.holders);
  });
  const growth = ratio(latest.holders, baseline?.holders);
  const coverage =
    [
      depth != null,
      flow && known(latest.pace),
      flow && known(latest.volume5m),
      flow && known(latest.trades5m),
      flow && known(latest.buyShare) && latest.buyShare <= 100,
      growth != null,
      known(latest.smart),
      known(latest.wallets),
      !!latest.social?.trim() || known(latest.posts),
      !!migration || latest.migrated === false,
    ].filter(Boolean).length * 10;
  const recent = new Set(
    events
      .filter(
        (e) =>
          e.kind !== "Distribution" && now - timestamp(e.point) <= 24 * hour,
      )
      .map((e) => e.kind),
  );
  if (recent.size) evidence.push([...recent].join(" · ") + " in 24h");
  const bonuses = [
    depth != null && depth >= 1 ? "Liquidity at or above lock" : null,
    flow && hasFlow(latest) ? "Elevated volume with ≥20 trades" : null,
    flow && hasBuyers(latest) ? "Buy share ≥55%" : null,
    growth != null && growth >= 1.1 ? "Holder growth ≥10%" : null,
  ].filter((s): s is string => s !== null);
  evidence.push(...bonuses);
  const score = Math.min(60, recent.size * 15) + 10 * bonuses.length;
  // One reverse pass for all event outcomes, without rescanning every path
  // for each event. Never use the event itself as evidence of follow-up.
  let cursor = points.length - 1;
  let futureHigh = -Infinity,
    futureLow = Infinity;
  const signals: Signal[] = events
    .reverse()
    .map(({ kind, point, reason }) => {
      while (cursor >= 0 && timestamp(points[cursor]) > timestamp(point)) {
        const mc = points[cursor--].mc;
        futureHigh = Math.max(futureHigh, mc);
        futureLow = Math.min(futureLow, mc);
      }
      const followed = cursor < points.length - 1;
      return {
        kind,
        at: point.at,
        mc: point.mc,
        reason,
        peak: followed ? Math.max(1, futureHigh / point.mc) : null,
        low: followed ? Math.min(1, futureLow / point.mc) : null,
        latest: followed ? latest.mc / point.mc : null,
      };
    })
    .reverse();
  return {
    mint: series.mint,
    symbol: series.symbol,
    metadata: series.metadata,
    first,
    latest,
    peakMc: high,
    score,
    coverage,
    risks,
    evidence,
    signals,
    locks,
    stale,
  };
}

export function evaluate(s: Series, now: number): Candidate | null {
  if (!s.samples.some(p => p.lock && p.mc > 0 && Number.isFinite(p.mc) && !p.conflict && Date.parse(p.at) <= now)) return null;
  return analyze(s, now);
}
