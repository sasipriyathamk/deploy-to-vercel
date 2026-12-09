import { asDate } from "@/lib/db/rows";
import { istDateTime } from "@/lib/ui/format";

export const tidy = (key: string) => key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
export function secline(row: Record<string, unknown>, index: number) {
  const at = asDate(row.completed_at ?? row.observed_at ?? row.checked_at ?? row.locked_at ?? row.entry_at ?? row.at ?? row.updated_at ?? row.created_at ?? row.block_time)?.getTime();
  return [row.kind ?? row.stage ?? row.source ?? `Record ${index}`, at ? `${istDateTime(at)} IST` : null, row.status]
    .filter((s) => typeof s === "string").join(" · ");
}
