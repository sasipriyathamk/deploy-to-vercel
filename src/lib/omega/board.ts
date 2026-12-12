import type { Board, Item } from "./read";
const order: Record<string, (t: Item) => number> = {
  "Omega Score": (t) => t.score ?? -1,
  "Latest buy": (t) => t.lastBuy ?? 0,
  "Market cap": (t) => t.mc ?? 0,
  Wallets: (t) => t.buyers,
  Coverage: (t) => t.coverage,
};
export const sorts = Object.keys(order);
export function pageOf(board: Board, params = new URLSearchParams()) {
  const all = board.items;
  const sort = params.get("sort") ?? "Omega Score";
  const key = Object.hasOwn(order, sort) ? order[sort] : order["Omega Score"];
  const search = (params.get("q") ?? "").trim().slice(0, 100);
  const filter = params.get("state") || "All";
  const matched = all
    .filter(
      (t) =>
        (filter === "All" || t.state === filter) &&
        (t.symbol.toLowerCase().includes(search.toLowerCase()) ||
          t.mint.includes(search)),
    )
    .sort((a, b) => key(b) - key(a));
  const page = Math.min(
    Math.max(0, Math.floor(Number(params.get("page")) || 0)),
    Math.max(0, Math.ceil(matched.length / 30) - 1),
  );
  const has = (t: Item, name: string) =>
    t.factors.some((f) => f.name === name && f.points != null);
  const sources = [
    [
      "Fresh price and baseline",
      all.filter((t) => has(t, "Distance from discovery")).length,
    ],
    [
      "Complete buyer quality",
      all.filter(
        (t) =>
          t.factors.filter((f) => f.max === 5 && f.points != null).length === 6,
      ).length,
    ],
    ["Deepnets reviews", all.filter((t) => has(t, "Deepnets")).length],
    ["Public searches", all.filter((t) => t.mentions != null).length],
    ["FOMO snapshots", all.filter((t) => t.authors != null).length],
  ] as const;
  return {
    now: board.now,
    version: board.version,
    items: matched.slice(page * 30, page * 30 + 30),
    page,
    matched: matched.length,
    sources,
    observed: all.length,
    scored: all.filter((t) => t.score != null).length,
    multi: all.filter((t) => t.recent >= 2).length,
    priority: all.filter((t) => t.state === "Priority").length,
    flagged: all.filter((t) => t.risks.length).length,
  };
}
export type View = ReturnType<typeof pageOf>;
