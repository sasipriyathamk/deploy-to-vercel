"use client";
import {useState} from "react";
import {Copy, Check} from "lucide-react";
import {short} from "@/lib/ui/format";
/** The exact address is always selectable, even when clipboard access is unavailable. */
export function MintCopy({mint}:{mint:string}){
 const [state,setState]=useState<"idle"|"copied"|"unavailable">("idle");
 async function copy(){try{if(!navigator.clipboard)throw Error();await navigator.clipboard.writeText(mint);setState("copied");}catch{setState("unavailable");}}
 return <div className="terminal-mint"><button type="button" className="terminal-copy" onClick={()=>void copy()} aria-label="Copy token mint address" title={mint}>{state==="copied"?<Check size={14}/>:<Copy size={14}/>}<code>{short(mint)}</code>{state==="copied"?"Copied":"Copy"}</button><details><summary>Full mint</summary><code>{mint}</code></details>{state==="unavailable"&&<span role="status">Clipboard unavailable; select the full mint.</span>}</div>;
}
