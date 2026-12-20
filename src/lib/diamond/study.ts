import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { forwardOutcomes } from "./engine";
import type { Sample } from "./types";

type RecordRow = {
  mint:string; symbol:string; kind:string; reason:string; entry_mc:number;
  captured:number; observed:number; snapshot:Sample;
  path:{at:number;mc:number}[];
};

export async function study(db:AppDb) {
  // First captured observation per catalyst and mint, so a noisy token cannot dominate a group.
  const rows = asRows<RecordRow>(await db.execute(sql`
    WITH firsts AS (
      SELECT DISTINCT ON (kind,mint) mint,symbol,kind,reason,entry_mc,captured_at,observed_at,snapshot
      FROM diamond_events WHERE prospective AND first_mc BETWEEN 11000 AND 600000
      ORDER BY kind,mint,captured_at,observed_at
    ), cohort AS (SELECT * FROM firsts ORDER BY captured_at DESC,mint,kind LIMIT 500)
    SELECT c.mint,c.symbol,c.kind,c.reason,c.entry_mc,c.snapshot,
      (extract(epoch FROM c.captured_at)*1000)::float8 captured,
      (extract(epoch FROM c.observed_at)*1000)::float8 observed,
      (SELECT json_agg(json_build_object('at',(extract(epoch FROM q.observed_at)*1000)::float8,'mc',q.mc)
        ORDER BY q.observed_at) FROM diamond_followup q WHERE q.mint=c.mint AND q.observed_at>c.captured_at
        AND q.observed_at<=c.captured_at+interval '25 hours') path
    FROM cohort c ORDER BY c.captured_at DESC,c.mint,c.kind
  `));
  const now = Date.now();
  return rows.map(({path,...r}) => {
    const entry = {at:r.captured,mc:r.entry_mc};
    const outcome = forwardOutcomes(entry,path??[],Math.min(now,r.captured+86400000))!;
    const checkpoints = forwardOutcomes(entry,path??[],now)!.checkpoints;
    return {...r, ...outcome, checkpoints};
  });
}

// Match distinct tracked pairs using only buys available at capture. These
// describe associated token outcomes; no wallet rating, auto-enable or trade.
export async function walletPairs(db:AppDb, rows:Awaited<ReturnType<typeof study>>) {
  const first = [...rows].sort((a,b)=>a.captured-b.captured).filter((r,i,a)=>a.findIndex(x=>x.mint===r.mint)===i);
  const inputs=first.map(r=>({mint:r.mint,captured:new Date(r.captured).toISOString()}));
  if (!inputs.length) return [];
  const matches=asRows<{mint:string;buyers:string[]}>(await db.execute(sql`
    SELECT i.mint,ARRAY(SELECT DISTINCT r.wallet FROM raw_events r JOIN wallets w ON r.wallet=w.address
      WHERE r.mint=i.mint AND NOT r.err AND r.side='buy' AND r.block_time BETWEEN i.captured-interval '30 minutes' AND i.captured
        AND r.ingested_at<=i.captured ORDER BY r.wallet LIMIT 16) buyers
    FROM jsonb_to_recordset(${JSON.stringify(inputs)}::jsonb) AS i(mint text,captured timestamptz)
  `));
  const outcomes=new Map(first.map(r=>[r.mint,r]));
  const groups=new Map<string,{label:string;matches:number;followed:number;doubles:number;below5k:number}>();
  for(const m of matches){
    const r=outcomes.get(m.mint)!;
    for(let i=0;i<m.buyers.length;i++)for(let j=i+1;j<m.buyers.length;j++){
      const a=m.buyers[i],b=m.buyers[j],key=a+":"+b;
      const short=(w:string)=>w.slice(0,5)+"…"+w.slice(-4);
      const row=groups.get(key)??{label:short(a)+" + "+short(b),matches:0,followed:0,doubles:0,below5k:0};
      row.matches++;row.followed+=Number(r.count>0);row.doubles+=Number(!!r.hitAt[2]);row.below5k+=Number(!!r.firstBelow5k);
      groups.set(key,row);
    }
  }
  return [...groups.values()].filter(g=>g.matches>=2).sort((a,b)=>b.matches-a.matches||a.label.localeCompare(b.label)).slice(0,30);
}


export async function captureStatus(db:AppDb) {
  return asRows<{attempted_at:string;completed_at:string|null;saved:number|null;followed:number|null;error_code:string|null}>(
    await db.execute(sql`SELECT attempted_at,completed_at,saved,followed,error_code FROM diamond_capture_status WHERE id`))[0]??null;
}
