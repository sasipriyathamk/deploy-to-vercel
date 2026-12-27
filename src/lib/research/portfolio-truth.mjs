import { policy } from "../rules.mjs";

// Committed is ticket cost, including unpriced positions. Never infer starting equity.
export function portfolioTruth(state, now) {
  const positions = state.open ?? [];
  const realized = Number.isFinite(state.net) && state.at > 0 ? state.net : null;
  const fresh = positions.filter(p => !p.stale && Number.isFinite(p.pnl) &&
    p.checked > 0 && now >= p.checked && now - p.checked <= 300000);
  const missing = positions.length - fresh.length;
  const unrealized = missing ? null : fresh.reduce((sum,p) => sum+p.pnl,0);
  return {
    realized, unrealized, missing,
    open: positions.length, committed: positions.length * policy.size,
    marked: realized == null || missing ? null : realized + unrealized,
    following: state.postTrack?.length ?? 0,
  };
}
