import "./v01.css";
import { getDb } from "@/lib/db/index";
import { loadV01Feed } from "@/lib/v01/data";
import { V01FeedClient } from "@/components/v01/v01-feed-client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "sin1";

export const metadata = {
  title: "Pipzo V0.1 · Selected-Wallet Feed",
  description: "Premium selected-wallet Solana token cockpit built on Keel.",
};

export default async function PipzoV01Page() {
  const db = await getDb();
  const initial = await loadV01Feed(db, { tab: "active", limit: 80 });
  return <V01FeedClient initial={initial} />;
}
