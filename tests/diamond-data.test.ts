import { it, expect, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { loadSamples } from "@/lib/diamond/data";

const client = new PGlite();
const db = drizzle(client, { schema });
afterAll(() => client.close());

it("connects locks across archives and attaches only information known by each quote", async () => {
  await applyMigrations(db);
  await client.exec(`
    INSERT INTO tokens(mint,symbol,name,image_url) VALUES ('a','OLD','Old token','https://example.org/token.png'),('b','OLD',null,null);
    INSERT INTO keel_archive.evidence(origin,kind,mint,body)
      VALUES ('test','conf80_locks','a',jsonb_build_object('locked_at',now()-interval '4 days','entry_confidence',85,'entry_mcap_usd',12000));
    INSERT INTO conf80_locks(mint,symbol,locked_at,entry_confidence,entry_mcap_usd)
      VALUES ('a','OLD',now()-interval '2 minutes',89,18000),('b','OLD',now()-interval '1 day',88,25000);
    INSERT INTO wallets(address) VALUES ('private1'),('private2');
    INSERT INTO raw_events(signature,wallet,mint,block_time,ingested_at,side) VALUES
      ('1','private1','a',now()-interval '5 minutes',now()-interval '4 minutes','buy'),
      ('2','private1','a',now()-interval '5 minutes',now()-interval '3 minutes','buy'),
      ('3','private2','a',now()-interval '5 minutes',now()-interval '90 seconds','buy');
    INSERT INTO token_socials(mint,updated_at,website) VALUES ('a',now()-interval '70 seconds','https://example.org');
    INSERT INTO degen_samples(mint,bucket,observed_at,mc,vol5,vol60,buys,sells)
      VALUES ('a',1,now()-interval '1 minute',19000,1000,3000,13,7),
      ('a',2,now()-interval '30 seconds',1000000,1000,3000,13,7),
      ('a',3,now()+interval '1 minute',21000,1000,3000,13,7);
    INSERT INTO diamond_market_samples(mint,bucket,observed_at,mc,price,liq,vol5,vol60,buys,sells)
      VALUES('a',1,now()-interval '40 seconds',19500,0.0000195,11000,900,1800,6,3);
    INSERT INTO diamond_latest_quotes(mint,observed_at,mc,price,liq,vol5,vol60,buys,sells,source,dex)
      VALUES('a',now()-interval '10 seconds',20000,0.00002,12000,1000,2000,8,2,'dexscreener','pumpswap');
    INSERT INTO market_quote_quarantine(mint,observed_at,source,reason,payload)
      SELECT mint,observed_at,'test','test','{}' FROM degen_samples WHERE bucket=2;
  `);
  const rows=await loadSamples({db,since:new Date(Date.now()-10*60_000)});
  expect(rows).toHaveLength(1);
  expect(rows[0].metadata).toMatchObject({name:'Old token',image:'https://example.org/token.png',dex:'pumpswap'});
  expect(rows[0].samples.at(-1)).toMatchObject({mc:20000,liq:12000,volume5m:1000,trades5m:10,buyShare:80});
  expect(rows[0].samples.find(q=>q.source==="Radar market")).toMatchObject({mc:19500,price:0.0000195,liq:11000,volume5m:900,trades5m:9,buyShare:100*6/9});
  const samples = rows[0].samples.filter(q=>q.lock || q.source==='Degen');
  expect(samples.map(q=>q.mc)).toEqual([12000,18000,19000]);
  expect(samples[1].wallets).toBe(1);
  expect(samples[1].social).toBeUndefined();
  expect(samples[2]).toMatchObject({wallets:2,social:'Website',pace:4,buyShare:65});
  expect(JSON.stringify(rows)).not.toContain('private1');
  expect(await loadSamples({db})).toHaveLength(2);
}, 60000);
