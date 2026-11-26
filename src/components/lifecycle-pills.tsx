import type { LifePublic } from "@/lib/logic/lifecycle";
import type { AlertStatus } from "@/lib/tokens/view";

export function AlertBadge({ status }: { status: AlertStatus }) {
  const label = status === "locked" ? "Locked" : status === "alerted" ? "Alerted" : "Watching";
  return <span className={`k-lpil alert-${status}`}>{label}</span>;
}

export function LifePills({ life, compact = false, status }: { life: LifePublic | null | undefined; compact?: boolean; status?: AlertStatus }) {
  if (!life && !status) return null;
  return (
    <div className={`k-life ${compact ? "compact" : ""}`}>
      {status ? <AlertBadge status={status} /> : null}
      {life ? <span className={`k-lpil arch-${life.archetype}`}>{life.archetypeLabel}</span> : null}
      {life ? <span className={`k-lpil stage-${life.lifecycleStage}`}>{life.stageLabel}</span> : null}
    </div>
  );
}

export function LifeThesis({ life }: { life: LifePublic | null | undefined }) {
  const text = life?.cardThesis || life?.thesis;
  if (!text) return null;
  return <p className="k-thesis">{text}</p>;
}
