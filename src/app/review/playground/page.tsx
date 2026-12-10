import { PlaygroundApp } from "@/components/playground/playground-app";
import { Shell } from "@/components/ui/shell";
import { getDb } from "@/lib/db/index";
import { loadPlayground } from "@/lib/playground/load";
import { istTime } from "@/lib/ui/format";
import "./playground.css";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Playground" };

export default async function PlaygroundPage() {
  const db = await getDb();
  const data = await loadPlayground(db);
  return (
    <Shell current="review" updatedAt={`${istTime(data.loadedAt)} IST`}>
      <PlaygroundApp data={data} />
    </Shell>
  );
}
