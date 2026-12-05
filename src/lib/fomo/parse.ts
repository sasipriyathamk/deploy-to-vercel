/** Pure parsers: any FOMO-shaped payload (prod-api, pumpfomo, fomoapi) into the one internal shape. Display only. */
export type Thesis = {
  id: string;
  handle: string;
  text: string;
  mcap: number | null;
  likes: number;
  sizeUsd: number;
  pnlUsd: number;
  closed: boolean;
  at: string;
  isDev: boolean;
};
export type TapeItem = { id: string; side: "buy" | "sell"; usd: number; handle: string; at: string; mcap: number | null; isDev: boolean };
export type Holder = { handle: string; valueUsd: number; pnlUsd: number; costBasisUsd: number; isDev: boolean };
export type Page<T> = { items: T[]; hasNext: boolean; count: number | null; lastId: string | null };

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : 0;
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const isoOrEmpty = (v: unknown): string => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : "";
};

/** prod-api wraps in responseObject, pumpfomo in data, fomoapi may return bare arrays or data/items/theses. */
export function unwrap(payload: unknown): Record<string, unknown> {
  const root = rec(payload);
  for (const key of ["responseObject", "data"]) {
    const inner = root[key];
    if (Array.isArray(inner)) return { items: inner };
    if (inner && typeof inner === "object") return inner as Record<string, unknown>;
  }
  if (Array.isArray(payload)) return { items: payload };
  return root;
}

function itemsOf(box: Record<string, unknown>): unknown[] {
  for (const key of ["items", "theses", "results", "trades", "rows"]) {
    const v = box[key];
    if (Array.isArray(v)) return v;
  }
  return [];
}

function pageMeta(box: Record<string, unknown>, rawItems: unknown[]): { hasNext: boolean; count: number | null; lastId: string | null } {
  const last = rec(rawItems[rawItems.length - 1]);
  const lastId = str(last.id) || null;
  return { hasNext: box.hasNextPage === true, count: numOrNull(box.count) ?? numOrNull(box.total), lastId };
}

export function cleanText(text: string, max = 280): string {
  const t = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function parseTheses(payload: unknown): Page<Thesis> {
  const box = unwrap(payload);
  const raw = itemsOf(box);
  const items: Thesis[] = [];
  for (const entry of raw) {
    const item = rec(entry);
    const comment = rec(item.comment);
    const trade = rec(item.authorTrade);
    const at = isoOrEmpty(item.createdAt) || isoOrEmpty(comment.createdAt);
    const text = cleanText(typeof item.comment === "string" ? item.comment : str(comment.comment) || str(item.text));
    if (!at) continue;
    items.push({
      id: str(item.id) || str(comment.id),
      handle: str(item.userHandle) || str(item.displayName) || "unknown",
      text,
      mcap: numOrNull(comment.marketCapAtCreation) ?? numOrNull(item.marketCapAtCreation),
      likes: num(comment.numLikes ?? item.numLikes),
      sizeUsd: num(trade.usdValue),
      pnlUsd: num(trade.realizedPnlUsd) + num(trade.unrealizedPnlUsd),
      closed: Boolean(trade.closedAt),
      at,
      isDev: item.isDev === true,
    });
  }
  return { items, ...pageMeta(box, raw) };
}

export function parseTape(payload: unknown): Page<TapeItem> {
  const box = unwrap(payload);
  const raw = itemsOf(box);
  const items: TapeItem[] = [];
  for (const entry of raw) {
    const item = rec(entry);
    const type = str(item.type);
    const at = isoOrEmpty(item.createdAt);
    if (!at || (type !== "swap_buy" && type !== "swap_sell")) continue;
    items.push({
      id: str(item.id),
      side: type === "swap_buy" ? "buy" : "sell",
      usd: num(item.usdAmount),
      handle: str(item.userHandle) || str(item.displayName) || "unknown",
      at,
      mcap: numOrNull(item.marketCap),
      isDev: item.isDev === true,
    });
  }
  return { items, ...pageMeta(box, raw) };
}

/** /hodlers/top answers [{topHolders, totalHolders}] (prod-api and pumpfomo data array). fomoapi may answer an object with topHolders/holders. */
export function parseHolders(payload: unknown): { total: number | null; items: Holder[] } {
  const root = rec(payload);
  let box: Record<string, unknown> = rec(root.responseObject ?? root.data ?? payload);
  const inner = root.responseObject ?? root.data ?? payload;
  if (Array.isArray(inner)) box = rec(inner[0]);
  const list = (Array.isArray(box.topHolders) ? box.topHolders : Array.isArray(box.holders) ? box.holders : Array.isArray(box.items) ? box.items : []) as unknown[];
  const items = list.map((entry) => {
    const h = rec(entry);
    const user = rec(h.user);
    return {
      handle: str(user.userHandle) || str(h.userHandle) || str(user.displayName) || "unknown",
      valueUsd: num(h.value ?? h.valueUsd),
      pnlUsd: num(h.pnl ?? h.pnlUsd),
      costBasisUsd: num(h.costBasis),
      isDev: h.isDev === true,
    };
  });
  items.sort((a, b) => b.valueUsd - a.valueUsd);
  return { total: numOrNull(box.totalHolders) ?? (items.length || null), items };
}

export function parseDevCount(payload: unknown): number {
  const box = unwrap(payload);
  const list = box.devHoldings ?? box.devs ?? box.items;
  return Array.isArray(list) ? list.length : 0;
}
