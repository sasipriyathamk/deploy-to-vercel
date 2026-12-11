"use client";

import { useState } from "react";
import type { loadBuyerQuality } from "@/lib/buyer-quality/read";
import styles from "./buyer-quality-card.module.css";

type Data = Awaited<ReturnType<typeof loadBuyerQuality>>;
const time = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short",
  hour: "numeric", minute: "2-digit", hourCycle: "h23",
});

export function BuyerQualityCard({ data }: { data: Data | null }) {
  const [selected, setSelected] = useState("");
  const score = selected ? data?.history.find((row) => String(row?.at) === selected) : data?.latest;
  return (
    <section className={`card ${styles.card}`} aria-labelledby="buyer-quality-title">
      <div className={styles.header}>
        <h2 id="buyer-quality-title">Buyer quality</h2>
        {data?.history.length ? (
          <select aria-label="Buyer quality observation" value={selected} onChange={(event) => setSelected(event.target.value)}>
            <option value="">Latest</option>
            {data.history.map((row) => row && <option key={row.at} value={row.at}>{time.format(row.at)} IST</option>)}
          </select>
        ) : null}
      </div>
      {score ? (
        <>
          <div className={styles.score} aria-live="polite">
            {score.score == null ? <strong>Collecting</strong> : <><strong>{score.score}</strong><span>/ 60</span></>}
            <small>{score.coverage} of 6 inputs{score.stale ? " · Stale" : selected ? " · Historical" : ""}</small>
          </div>
          <p className="dim">{time.format(score.at)} IST · Aggregate rank evidence</p>
          {score.prior?.holders != null && score.current.holders != null ? (
            <p>Holders moved from {score.prior.holders.toLocaleString("en-IN")} to {score.current.holders.toLocaleString("en-IN")} over {Math.round((score.at - score.prior.at) / 60_000)} minutes.</p>
          ) : null}
          {score.warnings.length ? <p className={styles.warning}>{score.warnings.join(" · ")}</p> : null}
          {score.participation != null && score.distribution != null ? (
            <div className={styles.bars}>
              <label>Participation <span>{score.participation}/30</span><meter min={0} max={30} value={score.participation} /></label>
              <label>Distribution <span>{score.distribution}/30</span><meter min={0} max={30} value={score.distribution} /></label>
            </div>
          ) : null}
          <details className={styles.evidence}>
            <summary>Why this score?</summary>
            {score.prior ? <p className="dim">Baseline {time.format(score.prior.at)} IST</p> : null}
            <dl>
              {score.factors.map((factor) => (
                <div key={factor.label}>
                  <dt>{factor.label}</dt>
                  <dd>{factor.points == null || factor.value == null ? "Unavailable" : `${(factor.value * 100).toFixed(1)}% · ${factor.points}/10`}</dd>
                </div>
              ))}
            </dl>
          </details>
        </>
      ) : <p className="dim">{data ? "No rank readings captured yet." : "Buyer quality is temporarily unavailable."}</p>}
    </section>
  );
}
