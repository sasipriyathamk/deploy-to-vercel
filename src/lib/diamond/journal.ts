import { verifiedSamples } from "./engine";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { loadSamples } from "./data";
import { evaluate } from "./engine";
import type { Sample, Series } from "./types";

type Event = {
  mint:string; symbol:string; kind:string; observed_at:string; snapshot:Sample;
  first_mc:number; entry_mc:number; reason:string; prospective:boolean;
};

// Keep reconstructed history distinct from alerts that could be acted on in real time.
export async function recordSeries(db: AppDb, series: Series[], now: number) {
  const events: Event[] = [];
  const quotes: {mint:string; observed_at:string; mc:number; source:string}[] = [];
  for (const s of series) {
    const row = evaluate(s, now);
    if (!row) continue;
    const {mint,symbol} = s;
    const first_mc = row.first.mc;
    const byTime = new Map<string,Sample>();
    for (const p of verifiedSamples(s.samples,now)) {
      const age = now - Date.parse(p.at);
      if (!Number.isFinite(age) || age<0 || p.conflict || !Number.isFinite(p.mc) || p.mc<=0) continue;
      if (!p.lock || !byTime.has(p.at)) byTime.set(p.at,p);
      if (!p.lock && age<=30*60_000) quotes.push({mint, observed_at:p.at, mc:p.mc, source:p.source});
    }
    for (const p of row.locks) {
      events.push({mint,symbol,kind:"Lock",observed_at:p.at,snapshot:p,first_mc,entry_mc:p.mc,reason:"Frozen lock",prospective:false});
    }
    for (const signal of row.signals) {
      const p = byTime.get(signal.at);
      if (!p || p.mc!==signal.mc) continue;
      events.push({mint,symbol,kind:signal.kind,observed_at:p.at,snapshot:p,first_mc,
        entry_mc:p.mc,reason:signal.reason,prospective:now-Date.parse(p.at)<=300_000 && !p.lock && !row.stale && Date.parse(row.latest.at)===Date.parse(p.at)});
    }
  }
  // One SQL request per batch, no wallet-by-wallet queries or writes on page reads.
  const [result] = asRows<{saved:number;followed:number}>(await db.execute(sql`
    WITH saved AS (
      INSERT INTO diamond_events(mint,symbol,kind,observed_at,snapshot,first_mc,entry_mc,reason,prospective)
      SELECT mint,symbol,kind,observed_at,snapshot,first_mc,entry_mc,reason,prospective
      FROM jsonb_to_recordset(${JSON.stringify(events)}::jsonb)
      AS t(mint text,symbol text,kind text,observed_at timestamptz,snapshot jsonb,
           first_mc float8,entry_mc float8,reason text,prospective boolean)
      ON CONFLICT DO NOTHING RETURNING mint
    ), followed AS (
      INSERT INTO diamond_followup(mint,observed_at,mc,source)
      SELECT q.* FROM jsonb_to_recordset(${JSON.stringify(quotes)}::jsonb)
      AS q(mint text,observed_at timestamptz,mc float8,source text)
      WHERE EXISTS (SELECT 1 FROM diamond_events e WHERE e.mint=q.mint AND e.prospective
        AND e.captured_at<q.observed_at AND e.captured_at>=q.observed_at-interval '25 hours')
      ON CONFLICT DO NOTHING RETURNING mint
    )
    SELECT (SELECT count(*)::int FROM saved) saved, (SELECT count(*)::int FROM followed) followed
  `));
  return result;
}

export function errorCode(error:unknown):string {
  const cause=(error as {cause?:{code?:unknown}}|null)?.cause;
  const code=cause?.code ?? (error as {code?:unknown}|null)?.code;
  return typeof code==='string' && /^[A-Z0-9_]+$/i.test(code) ? code.slice(0,40) : error instanceof Error ? error.name : 'unknown';
}
export async function captureDiamond(db:AppDb) {
  await db.execute(sql`INSERT INTO diamond_capture_status(id,attempted_at) VALUES(true,now())
    ON CONFLICT(id) DO UPDATE SET attempted_at=excluded.attempted_at,completed_at=NULL,saved=NULL,followed=NULL,error_code=NULL`);
  try {
    const samples = await loadSamples({db,since:new Date(Date.now()-30*60_000)});
    const result=await recordSeries(db,samples,Date.now());
    await db.execute(sql`UPDATE diamond_capture_status SET completed_at=now(),saved=${result?.saved??0},followed=${result?.followed??0} WHERE id`);
    return result;
  } catch (error) {
    const code=errorCode(error);
    await db.execute(sql`UPDATE diamond_capture_status SET completed_at=now(),error_code=${code} WHERE id`).catch(()=>{});
    console.warn('[diamond] capture failed',code);
    throw error;
  }
}
