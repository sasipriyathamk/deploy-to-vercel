import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import { readChanakya } from "@/lib/db/chanakya";
import DeepnetsPanel from "../deepnets-panel";
import { HistoryPanel } from "../history-panel";
import { TokenOverview } from "./token-overview";
import "../chanakya.css";

export const dynamic = "force-dynamic";

export default async function TokenPage({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) notFound();

  const { tokens: [token] } = await readChanakya(await getDb(), new URLSearchParams(), mint);
  if (!token) notFound();

  return <div className="ck">
    <div className="ck-wrap">
      <header className="ck-header"><Link href="/chanakya">← Back to Chanakya</Link></header>
      <TokenOverview token={token} />
      <DeepnetsPanel mint={mint} />
      <section className="ck-panel" aria-label="Snapshot history"><HistoryPanel token={token} /></section>
    </div>
  </div>;
}
