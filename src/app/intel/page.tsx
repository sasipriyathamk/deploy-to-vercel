import { IntelApp } from "@/components/intel/intel-app";
import { getDb } from "@/lib/db/index";
import { loadIntelCards } from "@/lib/intel/load";
import "./intel.css";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel Intel" };
export const viewport = { themeColor: "#07090d", width: "device-width", initialScale: 1, viewportFit: "cover" } as const;

export default async function IntelPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const [{ m }, db] = await Promise.all([searchParams, getDb()]);
  const cards = await loadIntelCards(db);
  // Server render time, so the first paint's "ago" labels match the client's first render.
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  return <IntelApp cards={cards} now={now} open={typeof m === "string" ? m : null} />;
}
