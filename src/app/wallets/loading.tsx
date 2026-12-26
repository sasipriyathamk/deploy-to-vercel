import { Shell } from "@/components/ui/shell";

export default function Loading() {
  return (
    <Shell current="wallets">
      <section aria-busy="true" aria-label="Loading wallets">
        <div className="page-h"><h1>Tracked wallets</h1></div>
        <p role="status" className="dim">Loading wallet activity…</p>
      </section>
    </Shell>
  );
}
