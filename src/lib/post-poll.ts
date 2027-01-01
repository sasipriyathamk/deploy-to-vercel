import {runLifecycleResearch} from "@/lib/lifecycle-research/store";
import {runConfidenceV2} from "@/lib/confidence-v2/store";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { markPipelineRun, tryDrainLease, releaseDrainLease } from "@/lib/db/repo";
import { loadScoreContexts, syncLifecycles } from "@/lib/lifecycle/sync";
import { refreshWaveEvidenceBatch } from "@/lib/lifecycle/wave-evidence";
import { runConf80Step } from "@/lib/conf80/book";
import { multiIntelMints, runMultiIntelStep } from "@/lib/multi-intel";
import { conf80ReadyMints, prioritizeMomentumRechecks } from "@/lib/db/repo";
import { refreshGains, runArchiveAndRevive } from "@/lib/pipeline";
import { runAPlusStep } from "@/lib/alerts/a-plus";
import { runGmgnStep, runGmgnWatch } from "@/lib/gmgn/step";
import { runSniperHoldStep } from "@/lib/sniper-hold";
import { pollPipzoPrices } from "@/lib/v01/pipeline";
import { CRON_HARD_DEADLINE_MS } from "@/lib/logic/cron-deadline";

type Stage = { name: string; intervalMs: number; budgetMs: number; work: (db: AppDb, deadline: number) => Promise<unknown> };
const MIN = 60_000;
const stages: Stage[] = ([
  { name:"priority-prices", intervalMs:5*MIN, budgetMs:15_000, work:async(db,deadline)=>{
    const holder="post-priority:"+crypto.randomUUID();
    if(!(await tryDrainLease(db,holder)))return {note:"lease busy"};
    try {
    await loadScoreContexts(db);
    const mints=await prioritizeMomentumRechecks(db,[...new Set([...(await multiIntelMints(db,40)),...(await conf80ReadyMints(db))])].slice(0,60));
    return mints.length?await refreshGains(db,{mints,deadline,reserveMs:4_000}):{updated:0,requested:0,attempted:0,deferred:0,failed:0};
    } finally {await releaseDrainLease(db,holder)}
  }},
  { name:"conf80", intervalMs:5*MIN, budgetMs:15_000, work:runConf80Step },
  { name:"multi-intel", intervalMs:5*MIN, budgetMs:12_000, work:runMultiIntelStep },
  { name:"gmgn", intervalMs:5*MIN, budgetMs:22_000, work:runGmgnStep },
  { name:"gmgn-watch", intervalMs:15*MIN, budgetMs:18_000, work:runGmgnWatch },
  { name:"sniper-hold", intervalMs:5*MIN, budgetMs:18_000, work:runSniperHoldStep },
  { name:"lifecycle", intervalMs:10*MIN, budgetMs:18_000, work:async(db,deadline)=>{
    const waves=await refreshWaveEvidenceBatch(db,Math.min(deadline-9000,Date.now()+8000)).catch(()=>({requested:0,attempted:0,updated:0,deferred:0,error:"wave cache deferred"}));
    const legacy=await syncLifecycles(db,200,deadline);
    return {...legacy,waves};
  } },
  { name:"a-plus", intervalMs:15*MIN, budgetMs:12_000, work:(db,deadline)=>runAPlusStep(db,{deadline}) },
  { name:"archive-revive", intervalMs:5*MIN, budgetMs:18_000, work:async(db,deadline)=>{
    const holder="post-archive:"+crypto.randomUUID();
    if(!(await tryDrainLease(db,holder)))return {note:"lease busy"};
    try{return await runArchiveAndRevive(db,{deadline,dueLimit:8,reviveLimit:8})}finally{await releaseDrainLease(db,holder)}
  }},
  // The V1 feed reads its own pipzo.tokens quote clock, not public.tokens.
  // Refresh only existing feed prices; do not start additional discovery/lock workflows.
  { name:"lifecycle-research", intervalMs:5*MIN, budgetMs:6_000, work:runLifecycleResearch },
  { name:"confidence-v2", intervalMs:30*MIN, budgetMs:6_000, work:runConfidenceV2 },
  { name:"v01-prices", intervalMs:15*MIN, budgetMs:24_000, work:pollPipzoPrices },
] satisfies Stage[]).map(stage=>({...stage,name:"post:"+stage.name}));

export function duePostStages(now:number, receipts:Map<string,number>, attempts:Map<string,number>=new Map()): string[]{
  // Oldest relative to due time, not always the first stage. Missing receipts are
  // highest priority and are serviced in the defined order.
  return stages.filter(s=>now>=(receipts.get(s.name)??0)+s.intervalMs)
    .sort((a,b)=>Math.max((receipts.get(a.name)??0)+a.intervalMs,attempts.get(a.name)??0)-Math.max((receipts.get(b.name)??0)+b.intervalMs,attempts.get(b.name)??0))
    .map(s=>s.name);
}

export async function runPostPoll(db: AppDb, started=Date.now()) {
  // 120-second function ceiling; lease outlives even a killed invocation.
  const claim=asRows<{claimed_at:string}>(await db.execute(sql`INSERT INTO pipeline_runs(route,started_at,finished_at)
    VALUES('post-poll',now(),NULL) ON CONFLICT(route) DO UPDATE SET started_at=now(),finished_at=NULL
    WHERE pipeline_runs.finished_at IS NOT NULL OR pipeline_runs.started_at<now()-interval '150 seconds' RETURNING started_at::text AS claimed_at`));
  if(!claim.length)return {skipped:"another post-poll invocation is active"};
  const completed:string[]=[],failed:string[]=[],partial:string[]=[],attempted:string[]=[];
  const results:Record<string,unknown>={};
  let deferred:string[]=[];
  const deadline=started+80_000;
  try{
    const rows=asRows<{route:string;started_at:Date|string;finished_at:Date|string|null}>(await db.execute(sql`
      SELECT route,started_at,finished_at FROM pipeline_runs WHERE route LIKE 'post:%' LIMIT 20`));
    const receipts=new Map(rows.filter(r=>r.finished_at!=null).map(r=>[r.route,new Date(r.finished_at!).getTime()]));
    const due=duePostStages(Date.now(),receipts,new Map(rows.map(r=>[r.route,new Date(r.started_at).getTime()])));
    for(const name of due){
      const stage=stages.find(s=>s.name===name)!;
      if(Date.now()+stage.budgetMs+3_000>=deadline){deferred.push(name);continue;}
      attempted.push(name);
      await markPipelineRun(db,name,"start");
      try{
        const stageDeadline=Math.min(deadline-3_000,Date.now()+stage.budgetMs);
        const result=await stage.work(db,stageDeadline);
        results[name]=result;
        const note=typeof result==="object"&&result!==null&&"note" in result?String(result.note):"";
        if(result===null||/failed/i.test(note))throw new Error("stage unsuccessful");
        if(/lease busy|paused|hourly cap|no key/i.test(note)){deferred.push(name);continue;}
        const tally=result as {requested?:number;attempted?:number;deferred?:number;failed?:number}|null;
        if(/partial/i.test(note)||(tally?.deferred??0)>0||(tally?.failed??0)>0||Date.now()>=stageDeadline){partial.push(name);continue;}
        await markPipelineRun(db,name,"finish");
        completed.push(name);
      }catch{
        failed.push(name);
        console.warn("[keel] post-poll stage unsuccessful",name);
      }
    }
    return {requested:due.length,attempted,completed,failed,deferred,partial,results};
  }finally{
    if(Date.now()-started>=CRON_HARD_DEADLINE_MS)console.warn("[keel] post-poll hit 100000ms hard deadline; work settled");
    await db.execute(sql`UPDATE pipeline_runs SET finished_at=now() WHERE route='post-poll' AND started_at=${claim[0]!.claimed_at}::timestamptz`);
  }
}
