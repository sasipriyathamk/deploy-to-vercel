/** Pure, bounded local normalization. No invented evidence, no retry or truncation of claims mid-sentence. */
type Obj=Record<string,unknown>;
const obj=(v:unknown):v is Obj=>v!=null&&typeof v==="object"&&!Array.isArray(v);
export function normalizeResearchOutput(raw:unknown, allowed:readonly string[]):unknown {
  if(!obj(raw)||!Array.isArray(raw.observations)||!Array.isArray(raw.gaps))return raw;
  // Reject unknown references even in surplus observations. Never reinterpret nested IDs as proof.
  if(raw.observations.some(o=>!obj(o)||!Array.isArray(o.sources)||!o.sources.length||o.sources.some(id=>typeof id!=="string"||!allowed.includes(id))))return raw;
  const compact=(v:unknown,max:number,fallback:string):unknown=>{
    if(typeof v!=="string")return v;
    const t=v.trim();if(t.length<=max)return t;
    // Do not cut a narrative in half or discard later qualifiers.
    return fallback;
  };
  const observations=raw.observations
    .filter(o=>typeof o.text==="string"&&o.text.trim().length>0&&o.text.trim().length<=220&&new Set(o.sources).size<=4)
    .slice(0,3).map(o=>({...o,text:o.text.trim(),sources:[...new Set(o.sources)]}));
  const changed=observations.length!==raw.observations.length;
  // If every asserted observation is too long, leave it invalid instead of claiming success.
  if(raw.observations.length&&!observations.length)return raw;
  const gaps=raw.gaps.filter(g=>typeof g==="string"&&g.trim().length>0&&g.trim().length<=150).slice(0,changed?3:4);
  if(changed)gaps.push("Additional model observations omitted because they exceeded the output limits.");
  return {...raw,summary:compact(raw.summary,380,"Model summary exceeded the length limit; inspect retained observations."),
    observations,milestones:compact(raw.milestones,280,"Model chronology exceeded the length limit; review the dated source evidence."),
    gaps,nextCheck:compact(raw.nextCheck,200,"Verify original source evidence before drawing conclusions.")};
}
