import type { Board, Candidate, Sample } from "./types";
/** Keep one latest event per catalyst for filtering. Full frozen evidence is lazy-loaded. */
export function compactBoard(board:Board):Board {
  return {...board,rows:board.rows.map(compactCandidate)};
}
export function compactCandidate(row:Candidate):Candidate {
  const byKind=new Map<string,Candidate["signals"][number]>();
  for(const signal of row.signals) {
    const current=byKind.get(signal.kind);
    if(!current||signal.at>current.at)byKind.set(signal.kind,signal);
  }
  const first:Sample={at:row.first.at,mc:row.first.mc,price:row.first.price,liq:row.first.liq,confidence:row.first.confidence,source:row.first.source,lock:true};
  const latest=Object.fromEntries(Object.entries(row.latest).filter(([,v])=>v!=null)) as Sample;
  const metadata=row.metadata?Object.fromEntries(Object.entries(row.metadata).filter(([,v])=>v!=null)):undefined;
  return {...row,first,latest,metadata,locks:[],signals:[...byKind.values()].sort((a,b)=>b.at.localeCompare(a.at)),evidence:row.evidence.slice(0,2)};
}
