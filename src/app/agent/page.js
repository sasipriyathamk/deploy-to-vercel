import { unstable_cache } from "next/cache";
import { imageMap } from "./metadata.mjs";
import { researchStatus } from "../../lib/research/runtime.mjs";
import "./style.css";
export const metadata = { title: "Keel · Paper agent" };
import { scanStateSql, scanState } from "../../lib/scan-state.mjs";
import Desk from "./desk";
import { db, loadHistory } from "../../lib/store.mjs";
import { initial } from "../../lib/rules.mjs";
export const dynamic = "force-dynamic";
// Display metadata only. A slow CDN or missing image must not affect decisions.
const recentImages = unstable_cache(async () => {
  const rows = await db(AbortSignal.timeout(800))(`
    select c.mint, t.image_url
    from (select mint from public.keel_candidates order by locked_at desc limit 100) c
    join public.tokens t using (mint)
    where length(t.image_url) between 1 and 1024`);
  return imageMap(rows);
}, ["agent-token-images-v1"], { revalidate: 120 });

export default async function Page() {
  let images = {},
    state = initial(),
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
      const [rows, historyPage, exitsPage, icons] = await Promise.all([
        query(scanStateSql),
        loadHistory(query, { type: "events", kind: "All", limit: 50, offset: 0 }).catch(() => null),
        loadHistory(query, { type: "exits", limit: 50, offset: 0 }).catch(() => null),
        recentImages().catch(() => ({})),
      ]);
      images = icons;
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
      images={images}
      data={state}
      message={message}
      initialHistory={initialHistory}
      initialExits={initialExits}
    />
  );
}
