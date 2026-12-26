import { researchStatus } from "../../lib/research/runtime.mjs";
import "./style.css";
export const metadata = { title: "Keel · Paper agent" };
import { scanStateSql, scanState } from "../../lib/scan-state.mjs";
import Desk from "./desk";
import { db, loadHistory } from "../../lib/store.mjs";
import { initial } from "../../lib/rules.mjs";
export const dynamic = "force-dynamic";
export default async function Page() {
  let state = initial(),
    message = "",
    initialHistory = null,
    initialExits = null;
  if (process.env.KEEL_DEMO === "1" && !process.env.VERCEL) {
    state = (await import("./sample.mjs")).sample();
    message = "Sample data · offline";
  } else if (!process.env.DATABASE_URL)
    message = "Offline · database not connected";
  else
    try {
      const query = db();
      const [rows, historyPage, exitsPage] = await Promise.all([
        query(scanStateSql),
        loadHistory(query, { type: "events", kind: "All", limit: 50, offset: 0 }).catch(() => null),
        loadHistory(query, { type: "exits", limit: 50, offset: 0 }).catch(() => null),
      ]);
      const [row] = rows || [];
      if (row?.state?.at) state = scanState(row);
      else message = "Waiting for first cycle";
      initialHistory = historyPage;
      initialExits = exitsPage;
    } catch {
      message = "Storage unavailable · check migration and connection";
    }
  const enabled = process.env.KEEL_RESEARCH_ENABLED === "1";
  state.research = enabled && process.env.DATABASE_URL
    ? await researchStatus(db(AbortSignal.timeout(1500)), true)
    : { status: "Disabled" };
  return (
    <Desk
      data={state}
      message={message}
      initialHistory={initialHistory}
      initialExits={initialExits}
    />
  );
}
