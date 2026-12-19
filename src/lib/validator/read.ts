import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { catalog } from "./catalog";
import type { Findings } from "./inspect";
type Run = {id:string;started_at:string;finished_at:string|null;state:string;checks:number;failed:number;partial:number};
type Check = {check_id:string;observed_at:string;source_at:string|null;status:string;http_status:number|null;duration_ms:number;findings:Findings;last_pass:string|null};
export async function validationLog(db:AppDb,selected?:string) {
  const runs=asRows<Run>(await db.execute(sql`
    SELECT r.id,r.started_at,r.finished_at,r.state,count(c.run_id)::int AS checks,
      count(*) FILTER (WHERE c.status IN ('failed','stale'))::int AS failed,
      count(*) FILTER (WHERE c.status='partial')::int AS partial
    FROM (SELECT * FROM keel_validator_runs ORDER BY started_at DESC LIMIT 48) r
    LEFT JOIN keel_validator_checks c ON c.run_id=r.id GROUP BY r.id,r.started_at,r.finished_at,r.state ORDER BY r.started_at DESC`));
  const run=runs.find(r=>r.id===selected)??runs[0];
  const checks=run?asRows<Check>(await db.execute(sql`
    SELECT c.check_id,c.observed_at,c.source_at,c.status,c.http_status,c.duration_ms,c.findings,
      (SELECT max(h.observed_at) FROM keel_validator_checks h WHERE h.check_id=c.check_id AND h.status='pass' AND h.observed_at<=c.observed_at) AS last_pass
    FROM keel_validator_checks c WHERE run_id=${run.id}::uuid`)):[];
  return {asOf:Date.now(),scheduleMinutes:30,retentionDays:14,run:run??null,runs,checks:catalog.map(p=>({id:p.id,route:p.route,method:p.method,mode:p.mode,observation:checks.find(c=>c.check_id===p.id)??null}))};
}
