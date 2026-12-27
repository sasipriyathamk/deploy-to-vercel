// Display helpers shared by the /agent Positions books and the Replay runner study.
// Pure functions only: no DB access, no trading rules.

export const FILL_WINDOW_MS = 10 * 60000;
export const SMOKE_MINT = "9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC";

const positive = n => Number.isFinite(Number(n)) && Number(n) > 0;

// One status per runner row, using the same 10-minute fill window as runnerReport.
export function runnerStatus(row, now = Date.now()) {
  if (!row) return "pending";
  if (row.closed) return "closed";
  if (positive(row.entry)) return "open";
  const at = Date.parse(row.signal_at);
  return Number.isFinite(at) && at <= now - FILL_WINDOW_MS ? "missing" : "pending";
}

// Counts derived from the rows actually rendered, so the header can never disagree
// with the list. Cohort totals (signals) come from SQL and may exceed the rendered
// rows when the list is capped at the latest 40 signals per book.
export function runnerCounts(rows, now = Date.now()) {
  const list = Array.isArray(rows) ? rows.filter(r => r && r.mint !== SMOKE_MINT) : [];
  const counts = { listed: list.length, open: 0, closed: 0, pending: 0, missing: 0 };
  for (const row of list) counts[runnerStatus(row, now)]++;
  counts.filled = counts.open + counts.closed;
  const total = Number(list[0]?.signals);
  counts.signals = Number.isFinite(total) && total >= counts.listed ? total : counts.listed;
  counts.capped = counts.signals > counts.listed;
  return counts;
}

// Last MC on the entry's own supply basis: entry MC scaled by the price move.
// Diamond and rank/memory samples imply ~4% different supplies for the same token,
// so a raw cross-provider MC made "Last MC / Entry MC" disagree with "Last gain".
export function alignedLastMc(entryMc, entry, latest, sampledMc) {
  if (positive(entryMc) && positive(entry) && positive(latest)) return Number(entryMc) * Number(latest) / Number(entry);
  return positive(sampledMc) ? Number(sampledMc) : null;
}

// Primary marked P&L check: realized (closed) + unrealized (open) = marked total.
export function reconcilePortfolio(realized, openPnls) {
  const open = Array.isArray(openPnls) ? openPnls : [];
  if (!Number.isFinite(realized) || open.some(p => !Number.isFinite(p))) return { realized, unrealized: null, marked: null };
  const unrealized = open.reduce((sum, p) => sum + p, 0);
  return { realized, unrealized, marked: realized + unrealized };
}
