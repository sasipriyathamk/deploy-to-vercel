import type { OutcomeBar, PeakBin, ScatterPoint, TimeSplit } from "@/lib/playground/model";
import { usd } from "@/lib/ui/format";

function BarChart({ title, caption, bars }: { title: string; caption: string; bars: { label: string; n: number; suspect?: boolean }[] }) {
  const max = Math.max(1, ...bars.map((b) => b.n));
  const W = 640;
  const H = 168;
  const gap = 8;
  const bw = (W - 16) / bars.length - gap;
  return (
    <figure className="pg-chart">
      <figcaption>
        <b>{title}</b>
        <span>{caption}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}. ${caption}`}>
        {bars.map((b, i) => {
          const h = Math.max(2, (b.n / max) * (H - 36));
          const x = 8 + i * (bw + gap);
          const y = H - 22 - h;
          return (
            <g key={b.label}>
              <rect x={x} y={y} width={bw} height={h} rx="5" className={b.suspect ? "pg-bar bad" : "pg-bar"} />
              <text x={x + bw / 2} y={y - 4} textAnchor="middle" className="pg-bar-n">{b.n}</text>
              <text x={x + bw / 2} y={H - 6} textAnchor="middle" className="pg-bar-l">{b.label}</text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

export function PeakChart({ bins }: { bins: PeakBin[] }) {
  const suspect = bins.find((b) => b.suspect)?.n ?? 0;
  return (
    <BarChart
      title="Peak multiple"
      caption={suspect ? `${suspect} above 100x, marked suspect and kept out of medians.` : "How far locks ran from the frozen entry."}
      bars={bins.map((b) => ({ label: b.label, n: b.n, suspect: b.suspect }))}
    />
  );
}

export function TimeChart({ bars, caption }: { bars: TimeSplit[]; caption: string }) {
  const max = Math.max(1, ...bars.map((b) => b.chasing + b.other));
  const W = 640;
  const H = 168;
  const gap = 28;
  const bw = 54;
  const left = 36;
  return (
    <figure className="pg-chart">
      <figcaption>
        <b>Time to peak</b>
        <span>{caption}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Time to peak. ${caption}`}>
        {bars.map((b, i) => {
          const x = left + i * (bw * 2 + gap);
          const hc = Math.max(b.chasing ? 3 : 0, (b.chasing / max) * (H - 40));
          const ho = Math.max(b.other ? 3 : 0, (b.other / max) * (H - 40));
          return (
            <g key={b.id}>
              <rect x={x} y={H - 24 - hc} width={bw} height={hc} rx="5" className="pg-bar chase" />
              <rect x={x + bw + 6} y={H - 24 - ho} width={bw} height={ho} rx="5" className="pg-bar calm" />
              <text x={x + bw / 2} y={H - 28 - hc} textAnchor="middle" className="pg-bar-n">{b.chasing}</text>
              <text x={x + bw + 6 + bw / 2} y={H - 28 - ho} textAnchor="middle" className="pg-bar-n">{b.other}</text>
              <text x={x + bw + 3} y={H - 6} textAnchor="middle" className="pg-bar-l">{b.label}</text>
            </g>
          );
        })}
      </svg>
      <p className="pg-legend"><i className="chase" /> Chasing (momentum ≥ 89) <i className="calm" /> Holding up or watching</p>
    </figure>
  );
}

export function OutcomeChart({ title, rows }: { title: string; rows: OutcomeBar[] }) {
  const max = Math.max(1, ...rows.map((r) => r.win + r.open + r.loss));
  return (
    <figure className="pg-chart">
      <figcaption>
        <b>{title}</b>
        <span>Suspect peaks are left out of these bars.</span>
      </figcaption>
      <div className="pg-stack" role="img" aria-label={title}>
        {rows.map((r) => {
          const n = r.win + r.open + r.loss;
          const w = (part: number) => `${(part / max) * 100}%`;
          return (
            <div key={r.id} className="pg-stack-row">
              <span>{r.label}</span>
              <span className="pg-stack-bar" title={`${r.win} hit 2x, ${r.open} open, ${r.loss} lost`}>
                <i className="win" style={{ width: w(r.win) }} />
                <i className="open" style={{ width: w(r.open) }} />
                <i className="loss" style={{ width: w(r.loss) }} />
              </span>
              <b>{n}</b>
            </div>
          );
        })}
      </div>
      <p className="pg-legend"><i className="win" /> Hit 2x <i className="open" /> Open <i className="loss" /> Lost</p>
    </figure>
  );
}

export function Scatter({ points }: { points: ScatterPoint[] }) {
  const clean = points.filter((p) => !p.suspect && p.mc > 0 && p.peak > 0);
  const W = 640;
  const H = 220;
  const pad = { l: 36, r: 12, t: 16, b: 28 };
  if (clean.length < 2) {
    return (
      <figure className="pg-chart">
        <figcaption><b>Lock MC vs peak</b><span>Not enough priced locks for a scatter.</span></figcaption>
      </figure>
    );
  }
  const xs = clean.map((p) => Math.log10(p.mc));
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const spanX = Math.max(0.2, maxX - minX);
  const yOf = (peak: number) => {
    const y = Math.min(Math.log10(Math.max(peak, 0.05)), Math.log10(40));
    const lo = Math.log10(0.05);
    const hi = Math.log10(40);
    return pad.t + (1 - (y - lo) / (hi - lo)) * (H - pad.t - pad.b);
  };
  const xOf = (mc: number) => pad.l + ((Math.log10(mc) - minX) / spanX) * (W - pad.l - pad.r);
  const suspects = points.filter((p) => p.suspect);
  return (
    <figure className="pg-chart">
      <figcaption>
        <b>Lock MC vs peak</b>
        <span>{clean.length} locks. Vertical axis stops at 40x. {suspects.length ? `${suspects.length} suspect ticks sit on the top edge.` : "No suspect ticks."}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Scatter of lock market cap against peak multiple">
        {[0.15, 1, 2, 5, 10].map((g) => (
          <g key={g}>
            <line x1={pad.l} x2={W - pad.r} y1={yOf(g)} y2={yOf(g)} className="pg-grid" />
            <text x={4} y={yOf(g) + 3} className="pg-bar-l">{g}x</text>
          </g>
        ))}
        {clean.map((p) => (
          <circle key={p.mint} cx={xOf(p.mc)} cy={yOf(p.peak)} r="4.5" className={`pg-dot ${p.outcome}`}>
            <title>{`${p.symbol} lock ${usd(p.mc)} peak ${p.peak.toFixed(2)}x`}</title>
          </circle>
        ))}
        {suspects.map((p) => (
          <rect key={p.mint} x={xOf(p.mc) - 4} y={pad.t} width="8" height="8" className="pg-dot bad" transform={`rotate(45 ${xOf(p.mc)} ${pad.t + 4})`}>
            <title>{`${p.symbol} suspect ${p.peak.toFixed(0)}x`}</title>
          </rect>
        ))}
        <text x={pad.l} y={H - 6} className="pg-bar-l">{usd(10 ** minX)}</text>
        <text x={W - pad.r} y={H - 6} textAnchor="end" className="pg-bar-l">{usd(10 ** maxX)}</text>
      </svg>
    </figure>
  );
}
