import { unstable_cache } from "next/cache";
import { loadSamples } from "./data";
import { evaluate, forwardOutcomes, verifiedSamples } from "./engine";
import type { Board, Candidate } from "./types";
import { encodeBoard, decodeBoard } from "./cache-codec";
import { getDb } from "@/lib/db";
import { errorCode } from "./journal";
import { readResearchEvidence } from "@/lib/research/collection";

async function buildBoard(): Promise<Board> {
  const db=await getDb();
  const [series,research]=await Promise.all([loadSamples({db}),readResearchEvidence(db).catch(()=>null)]);
  const now = Date.now();
  const rows: Candidate[] = [];
  for (const s of series) {
    const row = evaluate(s, now);
    if (!row) continue;
    // Extended outcome paths are calculated separately for the study.
    const path=verifiedSamples(s.samples,now).filter(p=>!p.lock).map(p=>({at:Date.parse(p.at),mc:p.mc}));
    const events=new Map(row.signals.map(t=>[t.kind+t.at,t]));
    for (const r of s.recorded??[]) {
      const outcome=forwardOutcomes({at:Date.parse(r.at),mc:r.mc},path,now);
      events.set(r.kind+r.at,{...r,recorded:true,peak:outcome?.peakX??null,low:outcome?.lowX??null,latest:outcome?.lastX??null});
    }
    row.signals = [...events.values()].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,24)
      .map(({kind,at,mc,reason,peak,low,latest,recorded,prospective})=>({kind,at,mc,reason,peak,low,latest,recorded,prospective}));
    rows.push(row);
  }
  return { updatedAt: new Date(now).toISOString(), rows, research:research??[],researchUnavailable:research===null };
}

// Cache only the compressed representation. All routes decode the identical
// snapshot, so summary, full details and timestamp keep the same semantics.
const cached = unstable_cache(async (): Promise<string> => {
  try { return encodeBoard(await buildBoard()); } catch(error) {
    console.warn("[diamond] board rebuild failed",errorCode(error));
    throw error; // do not replace the retained snapshot with empty results
  }
}, ["diamond-board-v6-qualitative-gzip"], { revalidate: 45 });

export async function readBoard(): Promise<Board> {
  try {
    const board=decodeBoard(await cached());
    if(Date.now()-Date.parse(board.updatedAt)>120000) return {...board,warning:"Cached board is delayed; prices show their actual observation time."};
    return board;
  }
  catch (error) {
    console.error("[diamond] board unavailable", error instanceof Error ? error.name : "unknown");
    return { updatedAt: new Date().toISOString(), rows: [], warning: "Radar data unavailable. Retry after the next refresh." };
  }
}
