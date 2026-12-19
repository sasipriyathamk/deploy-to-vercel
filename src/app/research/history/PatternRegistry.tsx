import Link from "next/link";
import { PATTERNS, patternStats } from "@/lib/history/patterns";
import type { HistoryRow } from "@/lib/history/analytics";
import s from "./history.module.css";

export default function PatternRegistry({ rows, selected }: { rows: HistoryRow[]; selected: string }) {
  return <section className={s.panel} id="patterns">
    <header className={s.sectionHead}><div><h2>P01–P15 research patterns</h2>
      <p>Proposed hypotheses; research labels only. No changes to confidence, locks or execution. Coverage and outcomes use the qualifying first-lock cohort.</p></div>
      {selected && <Link prefetch={false} className={s.secondary} href="/research/history#patterns">Clear pattern</Link>}
    </header>
    <div className={s.patternGrid}>
      {PATTERNS.filter(p => p.evaluate).map(p => {
        const m = patternStats(rows, p);
        return <article key={p.id} className={s.patternCard} data-selected={selected === p.id}>
          <div className={s.patternHead}><strong>{p.id} · {p.name}</strong><span className={`${s.badge} ${m.status === "Exploratory" ? s.clean : s.caution}`}>{m.status}</span></div>
          <p>{p.hypothesis}</p>
          {p.evaluate ? <>
            <small className={s.muted}>Coverage: {m.known} / {m.eligible} qualifying · {m.matched} matched</small>
            <div className={s.patternMetrics}><div><small>Recorded 2×</small><b>{m.milestoneKnown ? `${m.hit2x}/${m.milestoneKnown}` : "—"}</b></div>
              <div><small>Peak ≥3×</small><b>{m.peakKnown ? `${m.hit3x}/${m.peakKnown}` : "—"}</b></div>
              <div><small>Peak ≥5×</small><b>{m.peakKnown ? `${m.hit5x}/${m.peakKnown}` : "—"}</b></div></div>
            <Link prefetch={false} className={s.secondary} href={`/research/history?pattern=${p.id}#first-lock-evidence`}>Inspect matched locks</Link>
          </> : <small className={s.muted}>Not evaluated · no reliable cohort count yet</small>}
          <small className={s.helper}>{p.evidence}</small>
        </article>;
      })}
    </div>
    <details><summary>11 additional patterns · evidence required</summary><div className={s.patternGrid}>{PATTERNS.filter(p => !p.evaluate).map(p => <article className={s.patternCard} key={p.id}><div className={s.patternHead}><strong>{p.id} · {p.name}</strong><span className={s.badge}>Needs evidence</span></div><p>{p.hypothesis}</p><small className={s.helper}>{p.evidence}</small></article>)}</div></details>
    <p className={s.helper}>The 2× denominator is supported milestone records, while 3×/5× use available stored peak MC evidence. Monitoring duration and coverage vary. Missing observations are not failures; none of these hypotheses is established as predictive.</p>
  </section>;
}
