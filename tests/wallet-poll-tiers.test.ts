import {describe,it,expect} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {sql} from "drizzle-orm";
import {enabledWallets,markWalletPolled,watchedAddressSet,isWatchedAddress,claimJobs} from "@/lib/db/repo";
import type {AppDb} from "@/lib/db";
describe("wallet scheduling policy",()=>{
 it("primary every run; due or catching-up secondary only; reserve is historical and never polled",async()=>{
  const client=new PGlite();const db=drizzle(client) as unknown as AppDb;
  try{
   await client.exec(`CREATE TABLE wallets(address text primary key,label text,enabled boolean,last_signature text,resume_before text,poll_tier text,poll_head_signature text,last_polled_at timestamptz,throttle_count int default 0,last_throttled_at timestamptz);
   INSERT INTO wallets VALUES ('primary','P',true,'old',null,'primary',null,now(),0,null),('due','Due',true,'s',null,'secondary',null,now()-interval '16 minutes',0,null),('notdue','Not due',true,'s',null,'secondary',null,now(),0,null),('catchup','Catch',true,'s','end','secondary','head',now(),0,null),('reserve','R',true,'s',null,'reserve',null,null,0,null),('off','Off',false,null,null,'primary',null,null,0,null);`);
   expect((await enabledWallets(db,20)).map(w=>w.address)).toEqual(['primary','due','catchup']);
   expect((await enabledWallets(db,20,['reserve','notdue'])).map(w=>w.address)).toEqual(['notdue']);
   expect(await enabledWallets(db,20,[])).toEqual([]);
   expect(await isWatchedAddress(db,'reserve')).toBe(true);
   expect((await watchedAddressSet(db)).has('reserve')).toBe(false);
   await markWalletPolled(db,'primary','old','end',true,'head');
   await markWalletPolled(db,'primary',null,'end');
   expect((await enabledWallets(db,20,['primary']))[0]).toMatchObject({last_signature:'old',resume_before:'end',poll_head_signature:'head'});
   await markWalletPolled(db,'primary','head',null,false,null);
   expect((await enabledWallets(db,20,['primary']))[0]).toMatchObject({last_signature:'head',resume_before:null,poll_head_signature:null});
  }finally{await client.close();}
 });
 it("prefers a new primary parse over newer secondary while old fairness is preserved",async()=>{
  const client=new PGlite();const db=drizzle(client) as unknown as AppDb;
  try{
   await client.exec(`CREATE TABLE pipeline_jobs(id bigserial primary key,type text,payload jsonb,status text,attempts int default 0,run_after timestamptz,created_at timestamptz,locked_at timestamptz);
   CREATE TABLE multi_intel(mint text,wallet_count int);
   INSERT INTO pipeline_jobs(type,payload,status,run_after,created_at) VALUES
    ('parse_rpc','{"signature":"secondary","pollTier":"secondary"}','pending',now(),now()),
    ('parse_rpc','{"signature":"primary","pollTier":"primary"}','pending',now(),now()-interval '1 minute'),
    ('parse_rpc','{"signature":"old"}','pending',now(),now()-interval '1 hour');`);
   expect((await claimJobs(db,1,['parse_rpc'],false))[0].payload.signature).toBe('primary');
   expect((await claimJobs(db,1,['parse_rpc'],true))[0].payload.signature).toBe('old');
  }finally{await client.close();}
 });
});
