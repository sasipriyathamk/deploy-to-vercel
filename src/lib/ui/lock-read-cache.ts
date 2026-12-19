import { unstable_cache } from "next/cache";
import { getDb } from "@/lib/db";
import { loadReview } from "./data";

/** Read-only lock cohort shared by Review and Fresh; reviews themselves stay fresh. */
export const loadSharedLocks = unstable_cache(
  async () => loadReview(await getDb(), true),
  ["keel-shared-lock-cohort-v1"],
  { revalidate: 15 },
);
