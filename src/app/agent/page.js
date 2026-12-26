import "./style.css";
export const metadata = { title: "Keel · Paper agent" };
import Desk from "./desk";
import { db } from "../../lib/store.mjs";
import { initial } from "../../lib/rules.mjs";
export const dynamic = "force-dynamic";
export default async function Page() {
  let state = initial(),
    message = "";
  if (process.env.KEEL_DEMO === "1" && !process.env.VERCEL) {
    state = (await import("./sample.mjs")).sample();
    message = "Sample data · offline";
  } else if (!process.env.DATABASE_URL)
    message = "Offline · database not connected";
  else
    try {
      const [row] = await db()("select state from keel_agent where id=1");
      if (row?.state.at) state = row.state;
      else message = "Waiting for first cycle";
    } catch {
      message = "Storage unavailable · check migration and connection";
    }
  return <Desk data={state} message={message} />;
}
