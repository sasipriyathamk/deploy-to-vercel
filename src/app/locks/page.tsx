import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { LocksTable } from "@/components/locks-table";
import { getDb } from "@/lib/db/index";
import { SM_BUCKETS_ASKED, SM_BUCKETS_WIDE, bucketStats, loadLockTable, type BucketStat } from "@/lib/conf80/locks-table";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Locked tokens" };

const pct = (n: number | null) => (n == null ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(0)}%`);

function Buckets({ title, stats }: { title: string; stats: BucketStat[] }) {
  return (
    <table className="k-cap-table k-locks-buckets">
      <thead><tr><th>{title}</th>{stats.map((b) => <th key={b.label}>{b.label}</th>)}</tr></thead>
      <tbody>
        <tr><td>Locks</td>{stats.map((b) => <td key={b.label}>{b.n}</td>)}</tr>
        <tr><td>Median peak gain</td>{stats.map((b) => <td key={b.label}>{pct(b.medianPeak)}</td>)}</tr>
        <tr><td>Avg peak gain</td>{stats.map((b) => <td key={b.label}>{pct(b.avgPeak)}</td>)}</tr>
        <tr><td>Median gain now</td>{stats.map((b) => <td key={b.label}>{pct(b.medianNow)}</td>)}</tr>
      </tbody>
    </table>
  );
}

export default async function LocksPage() {
  const db = await getDb();
  const rows = await loadLockTable(db);
  const unknown = rows.filter((r) => r.smart == null).length;
  return (
    <div className="k-page">
      <header className="k-head">
        <div>
          <div className="k-brand"><Link href="/">Keel</Link></div>
          <h1>Locked tokens</h1>
          <p className="k-sub">Every Conf80 lock since the 11:07 AM IST fresh start ({rows.length}). Gains are measured from the lock. Tap a header to sort.</p>
        </div>
        <AppNav current="locks" />
      </header>
      <section className="k-locks-summary">
        <p className="k-dim">
          Smart money = GMGN smart-degen holder count (the &quot;SM&quot; tag), taken at lock when captured, otherwise the current value (marked *).
          {unknown ? ` ${unknown} lock${unknown === 1 ? " has" : "s have"} no smart-money data.` : ""}
        </p>
        <Buckets title="Smart money" stats={bucketStats(rows, SM_BUCKETS_ASKED)} />
        <Buckets title="Smart money (wider)" stats={bucketStats(rows, SM_BUCKETS_WIDE)} />
      </section>
      <LocksTable rows={rows} />
    </div>
  );
}
