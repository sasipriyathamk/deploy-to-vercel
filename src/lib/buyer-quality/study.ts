import { buyerQuality, type RankReading } from "./score";

type Lock = {
  mint: string; at: number; marketCap: number; confidence: number | null;
  id: string; relock: boolean; live: boolean; source: string;
};
type Evidence = RankReading & {
  id: string; mint: string; source: string; receivedAt: number; momentum: number | null;
};
type Cohort = { start: number; source: string; revision: string };

// Input is one normalized provider series per source. Only compare readings
// whose receipt can be proved at lock time.
function freezeLock(lock: Lock, ranks: readonly Evidence[]) {
  const rows = ranks.filter(r => r.mint === lock.mint && r.source === lock.source
    && r.id && r.at <= r.receivedAt && r.receivedAt <= lock.at && r.at >= lock.at - 50*60000)
    .sort((a,b) => b.at - a.at || a.receivedAt - b.receivedAt);
  const latest = rows[0];
  const quality = buyerQuality(rows,lock.at,15);
  const prior = rows.find(r => r.at === quality?.prior?.at);
  const conflict = rows.some(r => {
    const other = r.at === latest.at ? latest : r.at === prior?.at ? prior : undefined;
    return other && (["holders","smart","buy","swaps","bots","bundlers","top10","momentum"] as const)
      .some(k => r[k] !== other[k]);
  });
  const reason = conflict ? "conflict" : !quality ? "missing" : quality.stale ? "stale" : null;
  const momentum = reason ? null : latest.momentum;
  const B = momentum == null || !(momentum >= 0 && momentum <= 100) ? null : momentum >= 95;
  const score = reason ? null : quality?.score ?? null;
  const growth = quality?.factors[0].value;
  const smart = quality?.factors[1].value;
  const decisions = Object.freeze({
    A: lock.confidence == null || !(lock.confidence >= 0 && lock.confidence <= 100)
      ? null : lock.confidence >= 90,
    B,
    C: B !== true ? B : growth == null || smart == null ? null : growth > 0 && smart >= 0,
    D: B === null ? null : B && lock.marketCap <= 50000,
    E: score === null ? null : score >= 40,
  });
  return Object.freeze({ lock:Object.freeze({...lock}), reason, decisions, score, momentum,
    evidence:Object.freeze(rows.filter(r => r.at === latest.at || r.at === prior?.at)
      .map(r => Object.freeze({...r}))) });
}

// Offline preview only. An active study needs durable, atomic enrollment.
export function previewStudy(cohort: Cohort, locks: readonly Lock[], ranks: readonly Evidence[]) {
  if (!cohort.revision || !cohort.source || !Number.isFinite(cohort.start)) throw Error("Missing cohort metadata");
  const enrolled = new Map<string, ReturnType<typeof freezeLock>>();
  const excluded: string[] = [];
  for (const lock of [...locks].sort((a,b) => a.at-b.at || a.id.localeCompare(b.id))) {
    if (!lock.live || lock.relock || !lock.mint || !lock.id || lock.source !== cohort.source ||
      !Number.isFinite(lock.at) || lock.at < cohort.start || enrolled.has(lock.mint)) continue;
    if (!(lock.marketCap >= 5000 && lock.marketCap <= 600000)) {
      excluded.push(lock.id);
      continue;
    }
    enrolled.set(lock.mint,freezeLock(lock,ranks));
    if (enrolled.size === 200) break;
  }
  return Object.freeze({ ...cohort, excluded:Object.freeze(excluded), locks:Object.freeze([...enrolled.values()]) });
}

export const qualityMinutes = [5, 15, 30, 60] as const;
export type QualityLock = Lock;
export type QualityReceipt = Evidence;

// Entry decisions remain immutable. Each follow-up gets its own observation
// window and requires a new reading after entry, available by the checkpoint.
export function followQuality(lock: Lock, ranks: readonly Evidence[], now: number) {
  return qualityMinutes.map(minutes => {
    const at = lock.at + minutes * 60_000;
    if (at > now) return {minutes, status:"Pending", score:null};
    const frozen = freezeLock({...lock, at}, ranks);
    const current = frozen.evidence[0];
    if (!current || current.at <= lock.at)
      return {minutes, status:"No new rank", score:null};
    const quality = buyerQuality(frozen.evidence, at, 15);
    const status = frozen.reason ?? (frozen.score != null ? "Complete"
      : !quality?.prior ? "No baseline" : quality.factors.filter(f=>f.points==null).map(f=>f.label).join(", "));
    return {minutes, status, score:frozen.score};
  });
}
