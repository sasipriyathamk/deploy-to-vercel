import type { IntelCard } from "./types";

/** 2+/3+/4+ = multi-wallet floor. "keel" = Conf80 lock-path entries. */
export type IntelListFilter = 2 | 3 | 4 | "keel";

/** Whether a card belongs in the list for the selected filter. Log-only is left to the caller. */
export function matchesIntelFilter(c: Pick<IntelCard, "so" | "n1">, filter: IntelListFilter): boolean {
  if (filter === "keel") return c.so === "lock";
  return c.n1 >= filter;
}

export function filterIntelRows(cards: IntelCard[], filter: IntelListFilter, logOnly: boolean): IntelCard[] {
  return cards.filter((c) => c.lo === logOnly && matchesIntelFilter(c, filter));
}
