import type { HistoryRow } from "./analytics";

type Predicate = (row: HistoryRow) => boolean | null;
type Pattern = { id: string; name: string; hypothesis: string; evidence: string; evaluate?: Predicate };
const finite = (x: number | null): x is number => x !== null && Number.isFinite(x);
const ratio = (r: HistoryRow) => finite(r.entryMc) && r.entryMc > 0 && finite(r.entryLiquidity) && r.entryLiquidity >= 0 ? r.entryLiquidity / r.entryMc : null;

// Proposed research registry: identifiers are stable. Criteria are exploratory, not score changes.
export const PATTERNS: readonly Pattern[] = [
  { id: "P01", name: "Market-cap sweet spot", hypothesis: "$20K–$80K lock entry cohort", evidence: "Frozen entry MC; compare with all qualifying locks.", evaluate: r => finite(r.entryMc) ? r.entryMc >= 20_000 && r.entryMc <= 80_000 : null },
  { id: "P02", name: "Dual-wallet signal", hypothesis: "Specific wallet pair buying before the lock", evidence: "Needs timestamped wallet-pair joins across archives and single-wallet control cohorts." },
  { id: "P03", name: "Sniper expansion", hypothesis: "Early sniper discovery followed by expansion or collapse", evidence: "Needs first-buy wallet, buy MC and matched price timeline." },
  { id: "P04", name: "Delayed runner", hypothesis: "A wallet discovery that reaches 2× only later", evidence: "Needs wallet attribution and elapsed time from discovery, not merely lock time." },
  { id: "P05", name: "Wallet confluence", hypothesis: "Multiple independent tracked-wallet buys before lock", evidence: "Needs deduplicated pre-lock wallet counts and independence evidence." },
  { id: "P06", name: "Confidence trap", hypothesis: "Confidence ≥90 at lock does not guarantee 2×", evidence: "Frozen confidence cohort; unconfirmed milestones are not losses.", evaluate: r => finite(r.confidence) ? r.confidence >= 90 : null },
  { id: "P07", name: "Liquidity strength", hypothesis: "Entry liquidity / market cap between 25% and 40%", evidence: "Frozen entry liquidity and MC, inclusive bounds.", evaluate: r => { const x = ratio(r); return x === null ? null : x >= 0.25 && x <= 0.4; } },
  { id: "P08", name: "Clean momentum", hypothesis: "Momentum ≥70 with bundled supply below 25%", evidence: "Needs timestamp-aligned momentum and bundler snapshots." },
  { id: "P09", name: "Early expansion", hypothesis: "Expansion in the first 15 minutes", evidence: "Needs consistent 15-minute checkpoints and quote coverage." },
  { id: "P10", name: "Smart-money cluster", hypothesis: "Three to five independent smart-money buyers before entry", evidence: "Needs time-aligned wallet identities and count at lock." },
  { id: "P11", name: "Developer behaviour", hypothesis: "Creator initial purchases and subsequent supply distribution", evidence: "Needs creator/deployer trade and supply snapshots at entry." },
  { id: "P12", name: "Thesis intelligence", hypothesis: "PumpFomo author capital and prior thesis outcomes", evidence: "Needs thesis timestamps, author history and pre-lock attribution." },
  { id: "P13", name: "Deepnets intelligence", hypothesis: "Pre-lock Deepnets classification versus outcomes", evidence: "Only reviews recorded at or before lock qualify; after-lock research is retrospective.", evaluate: r => r.reviewTiming === "At/before lock" && !!r.reviewStatus ? true : null },
  { id: "P14", name: "Social confirmation", hypothesis: "Independent narrative confirmation before entry", evidence: "Needs pre-lock mention timestamps, independent sources and narrative linkage." },
  { id: "P15", name: "Exit intelligence", hypothesis: "Wallet selling before and after lock versus later price action", evidence: "Needs parsed sell history, token balances and timestamped exit context." },
];

export function patternOf(id: unknown) { return PATTERNS.find(p => p.id === id); }
export function matchesPattern(row: HistoryRow, id: unknown) {
  return row.eligible && patternOf(id)?.evaluate?.(row) === true;
}

export function patternStats(rows: readonly HistoryRow[], pattern: Pattern) {
  const eligible = rows.filter(r => r.eligible);
  const evaluated = pattern.evaluate ? eligible.map(r => ({ row: r, match: pattern.evaluate!(r) })) : [];
  const known = evaluated.filter(e => e.match !== null).length;
  const matched = evaluated.filter(e => e.match === true).map(e => e.row);
  const milestones = matched.filter(r => r.milestoneKnown);
  const peaks = matched.filter(r => finite(r.peakPct));
  return { eligible: eligible.length, known, matched: matched.length, milestoneKnown: milestones.length,
    hit2x: milestones.filter(r => r.recordedDouble).length, peakKnown: peaks.length,
    hit3x: peaks.filter(r => r.peakPct! >= 200).length, hit5x: peaks.filter(r => r.peakPct! >= 400).length,
    status: !pattern.evaluate ? "Needs evidence" : known === 0 ? "No coverage" : "Exploratory" };
}
