import "./v1.css";
import { getDb } from "@/lib/db/index";
import { loadV1Feed } from "@/lib/v1/data";
import { V1FeedClient } from "@/components/v1/v1-feed-client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "sin1";

export const metadata = {
  title: "Pipzo V1 · Combined Token Read",
  description: "Realistic combined Solana token read: True Age, Dev History, Run-State, and MC-Independent Thesis.",
};

export default async function PipzoV1Page() {
  const db = await getDb();
  const initial = await loadV1Feed(db, { tab: "active", limit: 80 });
  return <V1FeedClient initial={initial} />;
}
