import "./v1.css";
import { getDb } from "@/lib/db/index";
import { loadV1PublicFeed } from "@/lib/v1/public-observations";
import { V1FeedClient } from "@/components/v1/v1-feed-client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "sin1";

export const metadata = {
  title: "Pipzo V1 · Stored Token Evidence",
  description: "Stored Solana token observations, historical engine records and reported age/dev context.",
};

export default async function PipzoV1Page() {
  const db = await getDb();
  const initial = await loadV1PublicFeed(db, { tab: "active", limit: 80 });
  return <V1FeedClient initial={initial} />;
}
