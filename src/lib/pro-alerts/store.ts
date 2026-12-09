import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { proEvidence, proEvidenceOrder } from "./evidence";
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
  "Lock-ready reading" | "Wallet Follow" | "Wallet Follow survivor" | "Market check" | "Lock reading" | "Telegram alert" | "Telegram observation" | "Token snapshot";
const captures: Record<string, EntryLabel> = {
  trigger: "Trigger", lock: "Lock", discovery: "Discovery", f15: "15m follow-up", f60: "1h follow-up",
  f360: "6h follow-up", manual: "Manual capture",
};
export const proSourceLabels: Record<string, EntryLabel> = {
  score_history: "Score history", lock: "Lock", intel: "Intel entry", published: "Published reading", token: "Stored token reading",
  market_check: "Market check", lock_reading: "Lock reading", telegram: "Telegram alert", telegram_observation: "Telegram observation", capture: "Token snapshot",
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
    label: capture ? (captures[capture.kind] ?? "Capture snapshot") : (proSourceLabels[row.source] ?? "Stored token reading"),
    entryAt: asDate(row.entry_at)!.getTime(), entryMcap, metrics,
    peakMcap, peakAt: asDate(row.peak_at)?.getTime() ?? null,
    peakMultiple: entryMcap && peakMcap != null ? peakMcap / entryMcap : null,
    latestMcap, latestAt: asDate(row.latest_at)?.getTime() ?? null,
    latestMultiple: entryMcap && latestMcap != null ? latestMcap / entryMcap : null,
  };
}

export type ProAlert = ReturnType<typeof fromRow>;

export async function loadProAlert(db: AppDb, mint: string) {
  const evidence = await proEvidence(db);
  const row = asRows<AlertRow>(await db.execute(sql`
    SELECT q.mint, q.at AS entry_at, q.confidence, q.source, q.ref, q.mcap AS entry_mcap, q.snapshot,
      a.peak_at, a.peak_mcap, a.latest_at, a.latest_mcap
    FROM (
      SELECT * FROM (${evidence}) o WHERE o.mint = ${mint} ORDER BY ${proEvidenceOrder} LIMIT 1
    ) q
    LEFT JOIN pro_suggested_alerts a ON a.mint = q.mint AND (a.entry_at, a.rank, a.ref) = (q.at, q.rank, q.ref)
      AND a.entry_mcap IS NOT DISTINCT FROM q.mcap
  `))[0];
  return row ? fromRow(row) : null;
}

export async function listProAlerts(db: AppDb, limit: number, offset: number) {
  const evidence = await proEvidence(db);
  const rows = asRows<AlertRow & { symbol: string | null; name: string | null }>(await db.execute(sql`
    WITH first_observed AS (
      SELECT DISTINCT ON (mint) mint, at, confidence, source, rank, ref, mcap, snapshot, symbol, name
      FROM (${evidence}) o ORDER BY mint, ${proEvidenceOrder}
    )
    SELECT q.mint, q.at AS entry_at, q.confidence, q.source, q.ref, q.mcap AS entry_mcap, q.snapshot,
      a.peak_at, a.peak_mcap, a.latest_at, a.latest_mcap,
      COALESCE(t.symbol, q.symbol, a.symbol) AS symbol, COALESCE(t.name, q.name, a.name) AS name
    FROM first_observed q
    LEFT JOIN pro_suggested_alerts a ON a.mint = q.mint AND (a.entry_at, a.rank, a.ref) = (q.at, q.rank, q.ref)
      AND a.entry_mcap IS NOT DISTINCT FROM q.mcap
    LEFT JOIN tokens t ON t.mint = q.mint
    ORDER BY q.at DESC, q.mint LIMIT ${limit + 1} OFFSET ${offset}
  `));
  return {
    alerts: rows.slice(0, limit).map((row) => ({ ...fromRow(row), symbol: row.symbol, name: row.name })),
    nextOffset: rows.length > limit ? offset + limit : null,
  };
}
