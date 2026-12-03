import { signedPct } from "@/lib/format";

type Baseline = "tracked entry" | "Conf80 lock" | "Intel alert";

export function TokenReturn({ value, baseline, peak, className, children }: {
  value: number | null;
  baseline: Baseline;
  peak?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <span className={className} title={`${peak ? "Peak gain" : "Gain"} since ${baseline}`}>
      {signedPct(value)}{children}
    </span>
  );
}
