import {sql} from "drizzle-orm";
import {getDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
type Identity={mint:string;symbol:string|null;name:string|null;image_url:string|null};

/** Decoration for bounded historical displays only. Never modifies their evidence. */
export async function readTokenIdentities(mints:string[]):Promise<Map<string,Identity>>{
 const unique=[...new Set(mints)].slice(0,500);
 if(!unique.length)return new Map();
 try{
  const db=await getDb();
  const rows=asRows<Identity>(await db.execute(sql`SELECT mint,symbol,name,image_url FROM tokens WHERE mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(unique)}::jsonb))`));
  return new Map(rows.map(r=>[r.mint,r]));
 }catch{return new Map();}
}
