import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { snapFromRow } from "@/lib/ui/snapshots";

export const PRO_METRICS = [
  ["safety", "Safety"], ["momentum", "Momentum"], ["flow", "Flow"], ["liq", "Liquidity"],
  ["holders", "Holders"], ["bundler", "Bundler"], ["top10", "Top 10"], ["insiders", "Insiders"],
  ["dev", "Dev"], ["kol", "KOL"], ["smart", "Smart"], ["chgH1", "1h move"], ["volMc", "Vol / MC"],
] as const;

type AlertRow = {
  mint: string; entry_at: Date | string; confidence: number; source: string; ref: string | number;
  entry_mcap: number | null; snapshot: unknown; peak_at: unknown; peak_mcap: number | null;
  latest_at: unknown; latest_mcap: number | null;
};
type EntryLabel = "Trigger" | "Lock" | "Discovery" | "15m follow-up" | "1h follow-up" | "6h follow-up" |
  "Manual capture" | "Capture snapshot" | "Score history" | "Intel entry" | "Published reading" | "Stored token reading" |
  "Lock-ready reading" | "Wallet Follow" | "Wallet Follow survivor";
const captures: Record<string, EntryLabel> = {
  trigger: "Trigger", lock: "Lock", discovery: "Discovery", f15: "15m follow-up", f60: "1h follow-up",
  f360: "6h follow-up", manual: "Manual capture",
};
const sources: Record<string, EntryLabel> = {
  score_history: "Score history", lock: "Lock", intel: "Intel entry", published: "Published reading", token: "Stored token reading",
  lock_ready: "Lock-ready reading", wallet_follow: "Wallet Follow", wallet_survivor: "Wallet Follow survivor",
};

function fromRow(row: AlertRow) {
  const snapshot = asJson<Record<string, unknown>>(row.snapshot) ?? {};
  const capture = row.source === "capture" ? snapFromRow({ ...snapshot, id: row.ref }) : null;
  const metrics = Object.fromEntries(PRO_METRICS.map(([key]) => [
    key, asNumber(capture ? capture[key] : row.source === "intel" && key === "chgH1" ? snapshot.chg1h : snapshot[key]),
  ])) as Record<typeof PRO_METRICS[number][0], number | null>;
  if (row.source === "intel" && row.entry_mcap && asNumber(snapshot.vol1h) != null) {
    metrics.volMc = asNumber(snapshot.vol1h)! / row.entry_mcap;
  }
  const entryMcap = asNumber(row.entry_mcap);
  const peakMcap = asNumber(row.peak_mcap);
  const latestMcap = asNumber(row.latest_mcap);
  return {
    mint: row.mint, confidence: row.confidence, source: row.source,
    captureId: capture?.id ?? null,
    label: capture ? (captures[capture.kind] ?? "Capture snapshot") : (sources[row.source] ?? "Stored token reading"),
    entryAt: asDate(row.entry_at)!.getTime(), entryMcap, metrics,
    peakMcap, peakAt: asDate(row.peak_at)?.getTime() ?? null,
    peakMultiple: entryMcap && peakMcap != null ? peakMcap / entryMcap : null,
    latestMcap, latestAt: asDate(row.latest_at)?.getTime() ?? null,
    latestMultiple: entryMcap && latestMcap != null ? latestMcap / entryMcap : null,
  };
}

export type ProAlert = ReturnType<typeof fromRow>;

export async function loadProAlert(db: AppDb, mint: string) {
  const row = asRows<AlertRow>(await db.execute(sql`SELECT * FROM pro_suggested_alerts WHERE mint = ${mint}`))[0];
  return row ? fromRow(row) : null;
}

export async function listProAlerts(db: AppDb, limit: number, offset: number) {
  const rows = asRows<AlertRow & { symbol: string | null; name: string | null }>(await db.execute(sql`
    SELECT a.*, t.symbol, t.name FROM pro_suggested_alerts a JOIN tokens t ON t.mint = a.mint
    ORDER BY a.entry_at DESC, a.mint LIMIT ${limit + 1} OFFSET ${offset}`));
  return {
    alerts: rows.slice(0, limit).map((row) => ({ ...fromRow(row), symbol: row.symbol, name: row.name })),
    nextOffset: rows.length > limit ? offset + limit : null,
  };
}
