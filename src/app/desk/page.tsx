import { locked } from "@/lib/desk/read";
import Desk from "./Desk";
export const preferredRegion = "sin1";
export const dynamic = "force-dynamic";
export const metadata = { title: "Keel Trader Desk" };
export default async function Page() {
  const initial = await locked().catch(() => null);
  return initial ? (
    <Desk initial={initial} />
  ) : (
    <main className="wrap">
      <h1>Keel Trader Desk</h1>Lock data unavailable. Check the database and
      migration 0053.<a href="/desk">Retry</a>
    </main>
  );
}
