import { Shell } from "@/components/ui/shell";
import { getDb } from "@/lib/db";
import { loadOmega } from "@/lib/omega/read";
import { Desk } from "./omega/desk";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Omega Score" };
export default async function Home() {
  const data = await getDb()
    .then((db) => loadOmega(db))
    .catch(() => null);
  return (
    <Shell current="omega">
      <Desk initial={data} />
    </Shell>
  );
}
