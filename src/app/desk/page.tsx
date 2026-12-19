import { DESK_PAGE_SIZE } from "@/lib/desk/page-size";
import { locked } from "@/lib/desk/read";
import Desk from "./Desk";
import { Shell } from "@/components/ui/shell";
export const preferredRegion = "sin1";
export const dynamic = "force-dynamic";
export const metadata = { title: "Keel Trader Desk" };
export default async function Page() {
  const initial = await locked(0, DESK_PAGE_SIZE).catch(() => null);
  return (
    <Shell current="desk">
      {initial ? <Desk initial={initial} /> : <div className="page-h">
        <h1>Keel Trader Desk</h1><p>Lock data unavailable. Check the database and migration 0053.</p><a href="/desk">Retry</a>
      </div>}
    </Shell>
  );
}
