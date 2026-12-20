import type { Rule } from "./catalog";
export type Issue = { path: string; kind: string; required: boolean };
export type Findings = { total: number; required: number; counts: Record<string,number>; examples: Issue[]; truncated: boolean; note?: string };
export function emptyFindings(note?: string): Findings {
  return {total:0,required:0,counts:{},examples:[],truncated:false,note};
}
const safeKey = (key: string) => /^[a-zA-Z_][a-zA-Z0-9_-]{0,30}$/.test(key) ? key : "[key]";
function problem(value: unknown): string | undefined {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (typeof value === "string" && !value.trim()) return "blank";
  if (typeof value === "string" && /^(?:[-–—]+|n\/?a|unknown|null|undefined)$/i.test(value.trim())) return "placeholder";
  if (Array.isArray(value) && !value.length) return "empty_array";
  if (typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length) return "empty_object";
}
export function inspect(data: unknown, rules: Rule[] = [], expected: string[] = []): Findings {
  const out = emptyFindings(), seen = new Set<string>();
  function issue(path: string, kind: string, required: boolean) {
    const key = path+"|"+kind;
    if (seen.has(key)) return;
    seen.add(key); out.total++; if(required)out.required++;
    out.counts[kind]=(out.counts[kind]??0)+1;
    if(out.examples.length<40)out.examples.push({path,kind,required}); else out.truncated=true;
  }
  for (const r of rules) {
    let value = data;
    for (const key of r.path.split(".")) value = value && typeof value === "object" ? (value as Record<string,unknown>)[key] : undefined;
    const kind = problem(value);
    if (kind && kind !== "empty_array" && kind !== "empty_object") issue(r.path,kind,true);
    else if (r.type && (r.type==="array" ? !Array.isArray(value) : r.type==="object" ? !value || typeof value!=="object" || Array.isArray(value) : typeof value!==r.type)) issue(r.path,"wrong_type",true);
  }
  let visited=0;
  function walk(value:unknown,path:string,depth:number) {
    if(++visited>4000 || depth>10){out.truncated=true;return;}
    const kind = problem(value);
    if(kind){issue(path||"$",expected.includes(path)?"expected_"+kind:kind,false);return;}
    if(Array.isArray(value)){
      if(value.length>15)out.truncated=true;
      value.slice(0,15).forEach((v,i)=>walk(v,path?path+"."+i:String(i),depth+1));
    }else if(value && typeof value==="object") {
      for(const [k,v] of Object.entries(value)){if(visited>4000)break; walk(v,path?path+"."+safeKey(k):safeKey(k),depth+1);}
    }
  }
  walk(data,"",0);
  return out;
}
export function hasUnexpected(f: Findings) { return Object.keys(f.counts).some(k=>!k.startsWith("expected_")); }
