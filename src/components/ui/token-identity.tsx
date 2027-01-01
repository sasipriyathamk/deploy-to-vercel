import {Avatar} from "@/components/ui/avatar";
import {tokenTitle,tokenSubtitle} from "@/lib/logic/metadata";

/** Canonical token display, not evidence or scoring. Never invent metadata. */
export function TokenIdentity({row,size=28}:{row:{mint:string;symbol?:string|null;name?:string|null;image_url?:string|null};size?:number}){
  const title=tokenTitle(row.symbol,row.name,row.mint),subtitle=tokenSubtitle(row.symbol,row.name);
  return <span className="token-identity" title={subtitle?title+" · "+subtitle:title} style={{display:"inline-flex",alignItems:"center",maxWidth:"100%",gap:8,verticalAlign:"middle"}}>
    <Avatar src={row.image_url??null} label={title} size={size}/><span style={{minWidth:0,overflowWrap:"anywhere"}}>{title}{subtitle&&<small style={{display:"block",fontSize:11,opacity:.8}}>{subtitle}</small>}</span>
  </span>;
}
