import type { LifePublic } from "@/lib/logic/lifecycle";

export function LifePills({ life, compact = false }: { life: LifePublic | null | undefined; compact?: boolean }) {
  if (!life) return null;
  return (
    <div className={`k-life ${compact ? "compact" : ""}`}>
      <span className={`k-lpil arch-${life.archetype}`}>{life.archetypeLabel}</span>
      <span className={`k-lpil stage-${life.lifecycleStage}`}>{life.stageLabel}</span>
      {life.volWakeup && <span className="k-lpil wake">Vol wake-up</span>}
    </div>
  );
}

export function LifeThesis({ life }: { life: LifePublic | null | undefined }) {
  if (!life?.thesis) return null;
  return <p className="k-thesis">{life.thesis}</p>;
}
