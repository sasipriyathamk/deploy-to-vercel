import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { CalloutsView } from "@/components/callouts-view";
import { getDb } from "@/lib/db/index";
import { groupStat, loadCallouts } from "@/lib/callouts/load";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Callouts" };

export default async function CalloutsPage() {
  const rows = await loadCallouts(await getDb());
  const alive = rows.filter((r) => r.group !== "excluded");
  const stats = {
    candidates: alive.length,
    allowed: alive.filter((r) => r.group === "allowed" || r.group === "strong").length,
    watch: alive.filter((r) => r.group === "watch").length,
    strong: alive.filter((r) => r.group === "strong").length,
    excluded: rows.length - alive.length,
    allowedStat: groupStat(rows.filter((r) => r.allowedAtLock)),
    watchStat: groupStat(rows.filter((r) => r.watchType && !r.relock)),
    strongStat: groupStat(rows.filter((r) => r.allowedAtLock && r.watchType)),
    allStat: groupStat(rows.filter((r) => !r.relock)),
  };
  return (
    <div className="k-page">
      <header className="k-head">
        <div>
          <div className="k-brand"><Link href="/">Keel</Link></div>
          <h1>Callouts</h1>
          <p className="k-sub">Locked tokens that fit the callout filter. Display only: Keel never posts or buys. You post manually (pump.fun forbids bots for callouts).</p>
        </div>
        <AppNav current="callouts" />
      </header>
      <CalloutsView rows={rows} stats={stats} generatedAt={new Date().toISOString()} />
    </div>
  );
}
