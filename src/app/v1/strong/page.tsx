import "../v1.css";
import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { listStrongEntries } from "@/lib/v1/strong-entries";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "sin1";

export const metadata = {
  title: "Pipzo V1 · STRONG entries",
  description: "Snapshot saved the first time each token was rated STRONG by the Pipzo V1 combined read.",
};

const ist = (ms: number | null) =>
  ms == null ? "—" : new Date(ms + 5.5 * 3600_000).toISOString().replace("T", " ").slice(5, 16);
const usd = (v: number | null) =>
  v == null ? "—" : v >= 1_000_000 ? "$" + (v / 1_000_000).toFixed(2) + "M" : v >= 1000 ? "$" + (v / 1000).toFixed(1) + "K" : "$" + v.toFixed(0);
const x = (v: number | null) => (v == null ? "—" : v.toFixed(2) + "x");
const n1 = (v: number | null, suffix = "") => (v == null ? "—" : (Math.round(v * 10) / 10).toString() + suffix);

export default async function StrongEntriesPage() {
  const db = await getDb();
  const rows = await listStrongEntries(db, 500);
  const resolved = rows.filter((r) => r.maxMultiple != null);
  const hit2 = resolved.filter((r) => r.hit2).length;
  const died = resolved.filter((r) => r.died).length;

  return (
    <main style={{ padding: "16px", maxWidth: 1400, margin: "0 auto", color: "#e6e6e6" }}>
      <p style={{ marginBottom: 8 }}>
        <Link href="/v1">← Pipzo V1</Link>
      </p>
      <h1 style={{ fontSize: 22, margin: "0 0 6px" }}>STRONG entries</h1>
      <p style={{ opacity: 0.8, margin: "0 0 12px" }}>
        One row per token, saved the first time the V1 combined read rated it STRONG. Checked every minute by the
        Pipzo cron. Outcomes update after entry. Probabilities only, not financial advice.
      </p>
      <p style={{ margin: "0 0 12px" }}>
        {rows.length} entries · {hit2} hit 2x · {died} died ·{" "}
        <a href="/api/v1/strong.csv">Download CSV</a>
      </p>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
          <thead>
            <tr>
              {["STRONG at (IST)", "Token", "Score", "Entry MC", "True age", "Run state", "Legs", "DD ATH", "Conf", "Smart", "KOL", "Holders", "Wallets", "Max after", "2x", "Died", "Last MC"].map((h) => (
                <th key={h} style={{ textAlign: "left", padding: "6px 8px", borderBottom: "1px solid #333", whiteSpace: "nowrap" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>{ist(r.strongAt)}</td>
                <td style={{ padding: "6px 8px" }}><Link href={"/v1/" + r.mint}>{r.symbol ?? r.mint.slice(0, 6)}</Link></td>
                <td style={{ padding: "6px 8px" }}>{r.score ?? "—"}</td>
                <td style={{ padding: "6px 8px" }}>{usd(r.entryMcap)}</td>
                <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>{n1(r.trueAgeHours, "h")}</td>
                <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>{r.phase ?? "—"}</td>
                <td style={{ padding: "6px 8px" }}>{r.legs ?? "—"}</td>
                <td style={{ padding: "6px 8px" }}>{n1(r.ddAth, "%")}</td>
                <td style={{ padding: "6px 8px" }}>{r.confidence ?? "—"}</td>
                <td style={{ padding: "6px 8px" }}>{r.smart ?? "—"}</td>
                <td style={{ padding: "6px 8px" }}>{r.kol ?? "—"}</td>
                <td style={{ padding: "6px 8px" }}>{r.holders ?? "—"}</td>
                <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>{r.pushingWallets ?? "—"}</td>
                <td style={{ padding: "6px 8px" }}>{x(r.maxMultiple)}</td>
                <td style={{ padding: "6px 8px" }}>{r.hit2 ? "yes" : "no"}</td>
                <td style={{ padding: "6px 8px" }}>{r.died ? "yes" : "no"}</td>
                <td style={{ padding: "6px 8px" }}>{usd(r.lastMcap)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={17} style={{ padding: 12, opacity: 0.7 }}>No STRONG entries saved yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </main>
  );
}
