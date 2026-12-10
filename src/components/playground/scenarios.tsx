import type { ReactNode } from "react";
import { cohortOf, hoursText, type Cohort, type MigrationStory, type PlayToken, type Scenario } from "@/lib/playground/model";
import { xs } from "@/lib/ui/format";

function cell(v: number | null, kind: "h" | "n" | "x" = "n"): string {
  if (v == null) return "—";
  if (kind === "h") return hoursText(v);
  if (kind === "x") return xs(v);
  return Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(1);
}

function CohortTable({ ran, missed }: { ran: Cohort; missed: Cohort }) {
  const rows: { label: string; a: string; b: string }[] = [
    { label: "Locks", a: String(ran.n), b: String(missed.n) },
    { label: "Lock → migration", a: cell(ran.medHoursMig, "h"), b: cell(missed.medHoursMig, "h") },
    { label: "Lock → peak", a: cell(ran.medHoursPeak, "h"), b: cell(missed.medHoursPeak, "h") },
    { label: "Momentum at lock", a: cell(ran.medMom), b: cell(missed.medMom) },
    { label: "Smart at lock", a: cell(ran.medSmartLock), b: cell(missed.medSmartLock) },
    { label: "Smart at migration", a: cell(ran.medSmartMig), b: cell(missed.medSmartMig) },
    { label: "Smart at peak", a: cell(ran.medSmartPeak), b: cell(missed.medSmartPeak) },
    { label: "MC at migration", a: cell(ran.medMcX, "x"), b: cell(missed.medMcX, "x") },
    { label: "Liquidity vs lock", a: cell(ran.medLiqX, "x"), b: cell(missed.medLiqX, "x") },
    { label: "Holders vs lock", a: cell(ran.medHoldersX, "x"), b: cell(missed.medHoldersX, "x") },
    { label: "Tokens with wallet names", a: String(ran.named), b: String(missed.named) },
  ];
  return (
    <table className="tbl pg-cohort">
      <thead>
        <tr><th>During the move</th><th>Reached 2x</th><th>Did not reach 2x</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}><td>{r.label}</td><td className="num">{r.a}</td><td className="num">{r.b}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

export function ScenarioBoard({
  items,
  story,
  tokens,
  active,
  open,
  onPick,
  onOpen,
  renderOpen,
}: {
  items: Scenario[];
  story: MigrationStory;
  tokens: Map<string, PlayToken>;
  active: string;
  open: string | null;
  onPick: (id: Scenario["id"]) => void;
  onOpen: (mint: string) => void;
  renderOpen: (token: PlayToken) => ReactNode;
}) {
  const current = items.find((s) => s.id === active) ?? items[0]!;
  const list = current.mints.flatMap((mint) => {
    const token = tokens.get(mint);
    return token ? [token] : [];
  });
  const named = current.id === "curve-migrated" ? cohortOf(list).named : list.filter((t) => t.wallets.length).length;
  return (
    <div className="pg-scenarios">
      <div className="pg-scene-grid" role="tablist" aria-label="Scenarios">
        {items.map((s) => (
          <button key={s.id} type="button" role="tab" aria-selected={s.id === current.id} className={s.id === current.id ? "on" : ""} onClick={() => onPick(s.id)}>
            <b>{s.count}</b>
            <span>{s.title}</span>
            <small>{s.base ? `${Math.round((s.count / s.base) * 100)}% of ${s.base}` : "none in view"}</small>
          </button>
        ))}
      </div>
      <article className="card pad pg-scene">
        <h2>{current.title}</h2>
        <p>{current.lede}</p>
        <div className="pg-hits">
          <span><b>{current.x15}</b> 1.5x</span>
          <span><b>{current.x2}</b> 2x</span>
          <span><b>{current.x3}</b> 3x</span>
          <span><b>{current.x5}</b> 5x</span>
          <span><b>{current.win}</b> wins</span>
          <span><b>{current.open}</b> open</span>
          <span><b>{current.loss}</b> lost</span>
          <span><b>{named}</b> with wallet names</span>
        </div>
        {current.id === "curve-migrated" ? (
          <>
            <p className="pg-story">{story.text}</p>
            <CohortTable ran={story.ran} missed={story.missed} />
            <p className="dim">Medians use locks whose clock and snapshot actually stored that field. A blank cell means it was not stored often enough to take a median. Suspect peaks above 100x are left out of the 2x group.</p>
          </>
        ) : (
          <p className="dim">{list.length} tokens in this scenario under the current filters. Open one to see the path, the wallet names Keel stored, and your notes.</p>
        )}
        <ul className="pg-scene-list">
          {list.map((t) => (
            <li key={t.mint}>
              <button type="button" className={open === t.mint ? "on" : ""} aria-expanded={open === t.mint} onClick={() => onOpen(t.mint)}>
                <b>{t.symbol}</b>
                <span>{t.mig === "pre" ? (t.migrated ? `migrated ${hoursText(t.hoursToMig)}` : "on curve") : "post-migration"}</span>
                <span>{xs(t.peakX)} peak · {hoursText(t.hoursToPeak)}</span>
                <span>{t.wallets.length ? `${t.wallets.length} wallets` : "no wallet names"}</span>
                {t.suspect ? <span className="pg-suspect">suspect</span> : null}
              </button>
              {open === t.mint ? renderOpen(t) : null}
            </li>
          ))}
          {list.length === 0 ? <li className="dim">Nothing in this scenario for the current filters.</li> : null}
        </ul>
      </article>
    </div>
  );
}
