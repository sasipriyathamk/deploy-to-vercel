import { pageOf } from "@/lib/omega/board";
import { Shell } from "@/components/ui/shell";
import { getDb } from "@/lib/db";
import { loadOmega } from "@/lib/omega/read";
import { Desk } from "./desk";
export const dynamic = "force-dynamic";
export const metadata = { title: "Omega Score · Keel" };
export default async function Page() {
  const data = await getDb()
    .then((db) => loadOmega(db))
    .catch(() => null);
  return (
    <Shell current="omega">
      <Desk initial={data ? pageOf(data) : null} />
    </Shell>
  );
}
