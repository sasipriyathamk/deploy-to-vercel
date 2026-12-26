import { Shell } from "@/components/ui/shell";

export default function Loading() {
  return (
    <Shell current="figures">
      <section aria-busy="true" aria-label="Loading public figures">
        <div className="page-h"><h1>Public Figures</h1></div>
        <p role="status" className="dim">Loading public figures…</p>
      </section>
    </Shell>
  );
}
