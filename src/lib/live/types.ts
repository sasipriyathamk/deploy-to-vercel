/** Compact live numbers for one token (short keys keep the polled payload small). */
export type LiveRow = {
  m: string;
  /** Latest published confidence, separate from any frozen signal. */
  cf?: number | null;
  /** price USD */ p: number | null;
  /** market cap USD */ c: number | null;
  /** price observed at (epoch ms) */ at: number | null;
  /** gain since entry, % */ g: number | null;
  /** peak gain since entry, % */ pg: number | null;
  /** peak MC since entry */ pk: number | null;
  /** peak time (epoch ms) */ pt: number | null;
  /** drawdown from peak, % below (>= 0) */ dd: number | null;
  /** since the Conf80 lock, when locked */
  lk: { g: number | null; pg: number | null; pk: number | null; pt: number | null; dd: number | null } | null;
};

export type LiveResponse = { now: number; rows: LiveRow[] };

