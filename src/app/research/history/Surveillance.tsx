import { sql } from "drizzle-orm";
import { Activity } from "lucide-react";
import { getDb } from "@/lib/db";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import s from "./history.module.css";

type Row = Record<string, unknown>;

async function readSurveillance(): Promise<Row> {
  const db = await getDb();
  const rows = asRows<Row>(await db.execute(sql`
    WITH watching AS (
      SELECT count(*)::int AS watching,
        count(*) FILTER (WHERE last_checked_at >= now()-interval '30 minutes' AND last_checked_at <= now())::int AS checked_30m,
        count(*) FILTER (WHERE price_at >= now()-interval '30 minutes' AND price_at <= now() AND last_mcap_usd > 0)::int AS priced_30m,
        count(*) FILTER (WHERE price_at IS NULL)::int AS no_quote_time,
        count(*) FILTER (WHERE last_mcap_usd IS NULL OR last_mcap_usd <= 0)::int AS no_mc,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM now()-last_checked_at)/60)
          FILTER (WHERE last_checked_at <= now()) AS check_p95_min,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM now()-price_at)/60)
          FILTER (WHERE price_at <= now() AND last_mcap_usd > 0) AS quote_p95_min
      FROM tokens WHERE status='watching'
    ), wallet_poll AS (
      SELECT count(*)::int AS enabled_wallets,
        count(*) FILTER (WHERE last_polled_at BETWEEN now()-interval '10 minutes' AND now())::int AS polled_10m
      FROM wallets WHERE enabled
    ), captures AS (
      SELECT count(*)::int AS due_captures,
        count(*) FILTER (WHERE status='done')::int AS done,
        count(*) FILTER (WHERE status='partial')::int AS partial,
        count(*) FILTER (WHERE status IN ('pending','retrying','running'))::int AS capture_pending,
        count(*) FILTER (WHERE status NOT IN ('done','partial','pending','retrying','running'))::int AS capture_other
      FROM capture_snapshots
      WHERE due_at BETWEEN now()-interval '24 hours' AND now()
    ), queue AS (
      SELECT count(*) FILTER (WHERE status='pending')::int AS pending,
        count(*) FILTER (WHERE status='pending' AND run_after<=now())::int AS due_jobs,
        count(*) FILTER (WHERE status='running')::int AS running
      FROM pipeline_jobs WHERE status IN ('pending','running')
    )
    SELECT now() AS sampled_at,watching.*,wallet_poll.*,captures.*,queue.*
    FROM watching CROSS JOIN wallet_poll CROSS JOIN captures CROSS JOIN queue
  `));
  if (!rows[0]) throw new Error("Surveillance aggregates unavailable");
  return rows[0];
}

const TTL_MS = 60_000;
let cache: { until: number; value: Promise<Row> } | undefined;
function loadSurveillance(): Promise<Row> {
  const now = Date.now();
  if (cache && cache.until > now) return cache.value;
  const value = readSurveillance().catch(error => {
    if (cache?.value === value) cache = undefined;
    throw error;
  });
  cache = { until: now + TTL_MS, value };
  return value;
}

const int = (row: Row, key: string) => asNumber(row[key]) ?? 0;
const fmt = (n: number) => new Intl.NumberFormat("en-IN").format(n);
const fraction = (row: Row, numerator: string, denominator: string) =>
  `${fmt(int(row,numerator))} / ${fmt(int(row,denominator))}`;
const minutes = (value: unknown) => {
  const n = asNumber(value);
  return n === null ? "No timed readings" : `${n.toFixed(1)} min`;
};

export default async function Surveillance() {
  let data: Row;
  try {
    data = await loadSurveillance();
  } catch {
    return <section className={s.panel}>
      <header className={s.sectionHead}><div><h2><Activity size={17} aria-hidden /> Monitoring coverage</h2>
        <p>Current monitoring aggregates are temporarily unavailable. Historical results remain independent.</p>
      </div></header>
    </section>;
  }
  const sampledAt = asDate(data.sampled_at);
  return <section className={s.panel}>
    <header className={s.sectionHead}><div><h2><Activity size={17} aria-hidden /> Monitoring coverage</h2>
      <p>Current database readings · polling and quote freshness are measured separately.</p>
    </div><span className={s.badge}>{sampledAt ? sampledAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }) + " IST" : "Timestamp unavailable"}</span></header>
    <div className={s.stats}>
      <article className={s.stat}>
        <span>Watching · checked ≤30m</span>
        <strong>{fraction(data, "checked_30m", "watching")}</strong>
        <small>p95 check age: {minutes(data.check_p95_min)}</small>
      </article>
      <article className={s.stat}>
        <span>Watching · MC quote ≤30m</span>
        <strong>{fraction(data, "priced_30m", "watching")}</strong>
        <small>p95 quote age: {minutes(data.quote_p95_min)}</small>
        <small>{fmt(int(data,"no_quote_time"))} without quote timestamp · {fmt(int(data,"no_mc"))} without positive MC</small>
      </article>
      <article className={s.stat}>
        <span>Enabled wallets · polled ≤10m</span>
        <strong>{fraction(data, "polled_10m", "enabled_wallets")}</strong>
        <small>Polling coverage, not proof of complete transaction ingestion.</small>
      </article>
      <article className={s.stat}>
        <span>Captures due · past 24h</span>
        <strong>{fmt(int(data,"due_captures"))}</strong>
        <small>{fmt(int(data,"done"))} done · {fmt(int(data,"partial"))} partial · {fmt(int(data,"capture_pending"))} pending/retrying/running · {fmt(int(data,"capture_other"))} expired/other</small>
      </article>
    </div>
    <dl className={s.metrics}>
      <div><dt>Pipeline pending jobs</dt><dd>{fmt(int(data,"pending"))} <small>({fmt(int(data,"due_jobs"))} due now)</small></dd></div>
      <div><dt>Running jobs</dt><dd>{fmt(int(data,"running"))}</dd></div>
    </dl>
    <p className={s.helper}>Stored quote age uses price_at, not the most recent check attempt. Capture status reflects jobs scheduled in the last 24 hours; a partial capture has source errors. Read-only counts are cached for one minute.</p>
  </section>;
}
