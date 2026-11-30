/** Keel Intel shared types. Short, serialisable shapes: they cross the server → client boundary. */

/** One card. Everything is a number or short string so the page payload stays small. */
export type IntelCard = {
  m: string;
  s: string;
  n: string | null;
  img: string | null;
  /** entry time, epoch ms (the moment the token first became Multi Intel) */ at: number;
  /** wallets when it entered (frozen) */ n0: number;
  /** wallets now */ n1: number;
  /** entry market cap, frozen */ e: number | null;
  /** current market cap */ c: number | null;
  /** peak market cap since entry */ pk: number | null;
  /** peak time, epoch ms */ pt: number | null;
  /** liquidity now */ lq: number | null;
  /** frozen Conf score at entry */ cf: number | null;
  /** price observed at, epoch ms */ ob: number | null;
  /** dead: no price, or the pool is drained */ d: boolean;
  /** entry numbers reconstructed from the nearest stored sample */ ap: boolean;
  /** has a Conf80 lock */ lk: boolean;
  /** live Keel conf now (the frozen entry conf stays in cf) */ lc: number | null;
  /** token age start: pair created, epoch ms */ ta: number | null;
  /** how it entered: 2+ wallet buys, or a high-conf lock */ so: "multi" | "lock";
  /** entry MC above $600K: logged only, not in any stat, no alerts */ lo: boolean;
  /** CRY-59: extra discovery sources that listed it (first = the one that brought it into Keel, when not a wallet) */ ds?: string[];
  /** CRY-59: the extra source that brought it into Keel; null/absent = a tracked wallet */ dsf?: string | null;
  /** display-only Dex paid / CTO / X (from token_socials; not used in scoring) */ paid?: boolean;
  cto?: boolean;
  x?: string | null;
};

export type IntelLiveRow = { m: string; lc?: number | null; c: number | null; pk: number | null; pt: number | null; lq: number | null; ob: number | null; n1: number; d: boolean };
export type IntelLiveResponse = { now: number; rows: IntelLiveRow[] };

export type IntelWalletBuy = { address: string; label: string; at: string | null; sol: number | null; sig: string | null };
export type IntelEventRow = { count: number; at: string; mcap: number | null; approx: boolean; label: string | null };

export type IntelSnapshot = {
  conf: number | null;
  safety: number | null;
  momentum: number | null;
  flow: number | null;
  mcap: number | null;
  price: number | null;
  liq: number | null;
  buys1h: number | null;
  sells1h: number | null;
  vol1h: number | null;
  chg1h: number | null;
  smart: number | null;
  kol: number | null;
  holders: number | null;
  /** where the numbers came from */ src: "score_history" | "checks" | "current";
  /** when that sample was taken (ISO) */ sampledAt: string | null;
  /** seconds between the sample and entry_at (signed: negative = sample was earlier) */ lagSec: number | null;
  /** same for the GMGN score (Conf, sub-scores, smart/KOL), which is sparser */ scoreLagSec: number | null;
  /** the wallets that made it Multi Intel, first two */ wallets: { address: string; label: string; at: string | null }[];
};

/** Latest stored GMGN quality fields (read-only). Rates are 0-1. Null when GMGN has not fetched the token. */
export type IntelQuality = {
  at: number | null;
  holders: number | null; holdersChgPct: number | null;
  liq: number | null; liqChgPct: number | null;
  buys1h: number | null; sells1h: number | null; buyPressure: number | null;
  bundler: number | null; insider: number | null; devHold: number | null; top10: number | null; rug: number | null; botDegen: number | null;
  sniper: number | null; smart: number | null; kol: number | null; serialDev: number | null;
  mintRenounced: boolean | null; freezeRenounced: boolean | null;
};

export type IntelDetail = {
  m: string;
  entryAt: string;
  entryCount: number;
  entrySource: "multi" | "lock";
  entryMcap: number | null;
  source: "live" | "backfill";
  approx: boolean;
  approxNote: string | null;
  snapshot: IntelSnapshot;
  quality: IntelQuality | null;
  events: IntelEventRow[];
  wallets: IntelWalletBuy[];
  lock: { at: string; entryMcap: number | null; relock: boolean } | null;
  live: { mcap: number | null; liq: number | null; at: string | null; peakMcap: number | null; peakAt: string | null; conf: number | null; source: string | null };
};

/** A Multi Intel token (2+ real buys) that has not passed the gate yet. Shown muted, not as an entry. */
export type IntelPending = { m: string; s: string; img: string | null; n: number; cf: number | null; mc: number | null; why: string; w: boolean; ck: number | null };
