import type { AppDb } from "@/lib/db";
import { tryWalletLease,releaseWalletLease,tryDrainLease,releaseDrainLease,conf80ReadyMints, prioritizeMomentumRechecks } from "@/lib/db/repo";
import { pollWallets,processQueue,refreshGains } from "@/lib/pipeline";
import { POLL_WALLET_BUDGET_MS } from "@/lib/logic/poll-guard";
import { runResearchCollection } from "@/lib/research/collection";
import { runConf80Step, syncConf80 } from "@/lib/conf80/book";
import { loadScoreContexts } from "@/lib/lifecycle/sync";
import { flushAlerts } from "@/lib/alerts/telegram";
import { flushNtfyAlerts } from "@/lib/alerts/ntfy";
import { sweepProAlerts } from "@/lib/pro-alerts/sweep";
import { runMultiIntelStep,multiIntelMints } from "@/lib/multi-intel";
import type { Stage } from "./receipts";
import { captureDiscoveryObservations } from "./observation";
import { tryParseLease,releaseParseLease } from "@/lib/logic/parse-lease";

export const PARSE_TYPES = ["parse","parse_rpc"] as const;
export const SCORE_TYPES = ["enrich_t0"] as const;
export const TRACK_TYPES = ["recheck_t5","recheck_t15","recheck_t60","recheck_trade","hold_check"] as const;

/** Export the identical lock sync for offline, same-input replay (no live holder RPC). */
export const replayLockStage = syncConf80;

/** Candidate stage adapters. Existing queue jobs retain their durable retries, priority and gates.
 * Receipt success means a bounded batch returned, not that every wallet/queue item completed. */
export async function runStageWork(db:AppDb, stage:Stage):Promise<Record<string,unknown>> {
  switch(stage) {
    case 'COLLECT': {
      const holder=`stage-collect:${crypto.randomUUID()}`;
      if (!(await tryWalletLease(db,holder))) throw new Error('wallet lease busy');
      let wallet;
      try { wallet=await pollWallets(db,undefined,{deadline:Date.now()+POLL_WALLET_BUDGET_MS}); }
      finally { await releaseWalletLease(db,holder); }
      // FOMO supplementary evidence is not a gate override. Existing daily budget/lease retained.
      const fomo=process.env.RESEARCH_DISABLED==='1'?{skipped:'disabled'}:await runResearchCollection(db);
      return {wallet,fomo,partial:wallet.partial};
    }
    case 'PARSE': {
      const claimedAt=await tryParseLease(db);
      if (!claimedAt) throw new Error("parse lease busy");
      try {
        const queue=await processQueue(db,12,70_000,{types:PARSE_TYPES,flush:false});
        const observed=await captureDiscoveryObservations(db);
        return {queue,observed};
      } finally { await releaseParseLease(db,claimedAt); }
    }
    case 'SCORE_LOCK': {
      const holder=`stage-score:${crypto.randomUUID()}`;
      if (!(await tryDrainLease(db,holder))) throw new Error("drain lease busy");
      try {
        await loadScoreContexts(db);
        const queue=await processQueue(db,12,35_000,{types:SCORE_TYPES,maintenance:false,flush:false});
        const conf80=await runConf80Step(db,Date.now()+15_000);
        if (conf80.note==='sync failed') throw new Error('lock sync failed');
        return {queue,conf80};
      } finally { await releaseDrainLease(db,holder); }
    }
    case 'TRACK': {
      const holder=`stage-track:${crypto.randomUUID()}`;
      if (!(await tryDrainLease(db,holder))) throw new Error("drain lease busy");
      try {
        await loadScoreContexts(db);
        const mints=await prioritizeMomentumRechecks(db,[...new Set([...(await multiIntelMints(db,40)),...(await conf80ReadyMints(db))])].slice(0,60));
        const ready=mints.length ? await refreshGains(db,{mints,deadline:Date.now()+15_000,reserveMs:4_000,flush:false}) : {updated:0};
        const gains=await refreshGains(db,{limit:450,deadline:Date.now()+55_000,reserveMs:12_000,flush:false});
        const queue=await processQueue(db,12,35_000,{types:TRACK_TYPES,maintenance:false,flush:false});
        return {ready,gains,queue};
      } finally { await releaseDrainLease(db,holder); }
    }
    case 'ALERT': {
      const multi=await runMultiIntelStep(db);
      await flushAlerts(db,Date.now()+15_000);
      const ntfy=await flushNtfyAlerts(db);
      const pro=await sweepProAlerts(db);
      return {multi,ntfy,pro};
    }
  }
}
