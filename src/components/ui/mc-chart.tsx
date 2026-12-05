import type { ChartPoint } from "@/lib/ui/data";
import { istTime, usd } from "@/lib/ui/format";

/** Server-rendered market-cap area chart from stored score-history snapshots. */
export function McChart({ points, lockAt, lockMc }: { points: ChartPoint[]; lockAt: number | null; lockMc: number | null }) {
  if (points.length < 2) return <div className="chart-empty">Not enough stored snapshots for a chart yet.</div>;
  const W = 960, H = 260, P = { l: 8, r: 64, t: 14, b: 26 };
  const t0 = points[0]!.t, t1 = points[points.length - 1]!.t;
  const vals = points.map((p) => p.mc).concat(lockMc ? [lockMc] : []);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi === lo) { hi *= 1.1; lo *= 0.9; }
  const pad = (hi - lo) * 0.08; hi += pad; lo = Math.max(0, lo - pad);
  const x = (t: number) => P.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.mc).toFixed(1)}`).join("");
  const area = `${line}L${x(t1).toFixed(1)},${H - P.b}L${x(t0).toFixed(1)},${H - P.b}Z`;
  const last = points[points.length - 1]!;
  const up = lockMc ? last.mc >= lockMc : last.mc >= points[0]!.mc;
  const color = up ? "var(--up)" : "var(--down)";
  const peak = points.reduce((a, b) => (b.mc > a.mc ? b : a));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => t0 + f * (t1 - t0));
  const grid = [0, 0.33, 0.66, 1].map((f) => lo + f * (hi - lo));
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Market cap over time">
      <defs>
        <linearGradient id="mcfill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.32" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {grid.map((g) => (
        <g key={g}>
          <line x1={P.l} x2={W - P.r} y1={y(g)} y2={y(g)} className="grid" />
          <text x={W - P.r + 6} y={y(g) + 4} className="axis">{usd(g)}</text>
        </g>
      ))}
      {ticks.map((t, i) => <text key={t} x={x(t)} y={H - 8} className="axis" textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>{istTime(t)}</text>)}
      <path d={area} fill="url(#mcfill)" />
      <path d={line} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      {lockMc && lockMc >= lo && lockMc <= hi ? (
        <g>
          <line x1={P.l} x2={W - P.r} y1={y(lockMc)} y2={y(lockMc)} className="lockline" />
          <text x={P.l + 4} y={y(lockMc) - 5} className="axis lock">lock {usd(lockMc)}</text>
        </g>
      ) : null}
      {lockAt && lockAt >= t0 && lockAt <= t1 ? <line x1={x(lockAt)} x2={x(lockAt)} y1={P.t} y2={H - P.b} className="lockline v" /> : null}
      <circle cx={x(peak.t)} cy={y(peak.mc)} r="4" className="peakdot" />
      <circle cx={x(last.t)} cy={y(last.mc)} r="4" fill={color} />
    </svg>
  );
}
