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
// rows when the list is capped at the latest 100 signals per book.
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

export function signalTrail(row, now) {
  const e = row.evidence ?? {};
  const status = runnerStatus(row, now);
  const events = [{at:row.signal_at,label:"Signal",source:e.source}];
  if (e.fillQuoteAttemptedAt) events.push({at:e.fillQuoteAttemptedAt,label:"Follow-up requested"});
  if (status==="pending" || status==="missing") {
    events.push({at:Date.parse(row.signal_at)+FILL_WINDOW_MS,
      label:status==="pending" ? "Fill deadline" : "No fill recorded by deadline"});
  } else {
    events.push({at:row.filled,label:"Paper entry",source:row.fill_source});
    if (row.closed) events.push({at:row.closed,label:"2× close"});
    if (row.marked && Date.parse(row.marked)!==Date.parse(row.filled)) events.push({at:row.marked,label:"Latest observation",source:row.mark_source});
  }
  return events.sort((a,b)=>new Date(a.at)-new Date(b.at));
}

export function comparison(primary, rows, now) {
  const median = values => {
    const a = values.filter(x => Number.isFinite(x) && x > 0).sort((a,b)=>a-b);
    const i = Math.floor(a.length/2);
    return !a.length ? null : a.length%2 ? a[i] : (a[i-1]+a[i])/2;
  };
  function summarize(name, items) {
    const open = items.filter(x=>!x.closed);
    const known = items.filter(x=>Number.isFinite(x.peak) && x.peak>0);
    const fresh = open.filter(x=>!x.stale && Number.isFinite(x.mark) && x.mark>0);
    return {name,open:open.length,closed:items.length-open.length,
      hits:known.filter(x=>x.peak>=2).length,n:known.length,
      peak:median(known.map(x=>x.peak)),mark:median(fresh.map(x=>x.mark)),
      stale:open.length-fresh.length};
  }
  const main = (primary.open??[]).map(x=>({peak:x.peak,mark:x.price>0?x.last/x.price:null,
    stale:x.stale || !(x.checked>0 && x.checked<=now && now-x.checked<=300000)}));
  const result = [summarize("Primary", main.concat((primary.closed??[]).map(x=>({closed:true,peak:x.peak}))))];
  if (!Array.isArray(rows)) return result;
  const fills = rows.filter(r=>r.mint!==SMOKE_MINT && positive(r.entry)).map(r=>{
    const age = Date.parse(r.signal_at)-Number(r.id)/1000;
    return {source:r.source, closed:r.closed, peak:r.peak/r.entry, mark:r.latest/r.entry,
      stale:r.stale || !(Date.parse(r.marked)>=now-FILL_WINDOW_MS && Date.parse(r.marked)<=now),
      age:r.id && Number.isFinite(age) && age>=0 ? age : null};
  });
  const runner = fills.filter(x=>x.source==="tracked");
  result.push(summarize("Runner",runner),
    summarize("Fresh ≤75m",runner.filter(x=>x.age!=null && x.age<=4500000)),
    summarize("Aged >75m",runner.filter(x=>x.age>4500000)));
  if (runner.some(x=>x.age==null)) result.push(summarize("Age unknown",runner.filter(x=>x.age==null)));
  result.push(summarize("Sniper",fills.filter(x=>x.source==="sniper_source")));
  return result;
}
