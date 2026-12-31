import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { loadList,listPageOf,listScope } from "@/lib/ui/data";
import { loadActivity } from "@/lib/ui/discovery";

it("searches before paging, keeps lock confidence and limits the activity chart to tracked buys", async () => {
  const client = new PGlite();
  try {
    const db = drizzle(client, { schema });
    await applyMigrations(db);
    await client.exec(`
 insert into tokens(mint,symbol,name,first_seen_at,confidence)
 select 'Mint'||i,'T'||i,'Token '||i,now()-i*interval '1 minute',72 from generate_series(1,22)i;
 insert into keel_deepnets_reviews(mint,status) values('Mint22','clean');
 insert into conf80_locks(mint,locked_at,entry_confidence) values('Mint22',now(),91);
 insert into wallets(address,enabled) values ('yes',true),('no',false);
 insert into raw_events(signature,wallet,mint,side,err,ingested_at) values
 ('1','yes','Mint22','buy',false,now()),('2','no','Mint22','buy',false,now()),
 ('3','yes','Mint22','sell',false,now()),('4','yes','Mint22','buy',true,now()),
 ('5','yes','Mint22','buy',false,now()-interval '61 minutes')`);
    const a = await loadList(db, "all", 0, "", "any", 1);
    expect(a.total).toBe(22);
    expect(a.items).toHaveLength(20);
    expect(
      (await loadList(db, "all", 0, "", "any", 2)).items.map((t) => t.mint),
    ).toEqual(["Mint21", "Mint22"]);
    expect((await loadList(db, "all", 0, "token 22", "clean", 1)).total).toBe(
      1,
    );
    expect((await loadList(db, "locked", 90, "Mint22", "any", 1)).total).toBe(
      1,
    );
    expect((await loadList(db, "all", 90, "Mint22", "any", 1)).total).toBe(0);
    expect((await loadList(db, "all", 0, "%'", "any", 1)).total).toBe(0);
    const spy=vi.spyOn(db,"execute");
    expect(await loadList(db,"all",0,"token 22","clean",2)).toEqual({items:[],total:1});
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    expect(await loadList(db,"locked",90,"Mint22","any",99)).toEqual({items:[],total:1});
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(await loadList(db,"all",90,"Mint22","any",99)).toEqual({items:[],total:0});
    expect(await loadList(db,"all",0,"","any",999)).toEqual({items:[],total:22});
    await client.exec("UPDATE conf80_locks SET entry_mcap_usd=18000 WHERE mint='Mint22'; INSERT INTO intel_entries(mint,entry_at,entry_mcap_usd,snapshot,entry_source) VALUES ('Mint22',now(),18000,jsonb_build_object('conf',90),'lock')");
    expect((await loadList(db,"locked",90,"Mint22","clean",1,"11-25")).total).toBe(1);
    expect(await loadList(db,"locked",90,"Mint22","clean",8,"11-25")).toEqual({items:[],total:1});
    expect((await loadList(db,"locked",90,"Mint22","clean",1,"25-50")).total).toBe(0);
    expect((await loadList(db,"intel",0,"Mint22","clean",1)).items.map(t=>t.mint)).toEqual(["Mint22"]);
    expect(await loadList(db,"intel",0,"Mint22","clean",99)).toEqual({items:[],total:1});
    expect([listPageOf(101),listPageOf(-10),listPageOf("bad")]).toEqual([100,1,1]);
    expect(listScope(8315,100)).toEqual({pages:100,capped:true,accessible:2000,outOfRange:false});
    expect(listScope(23,99)).toEqual({pages:2,capped:false,accessible:23,outOfRange:true});
    expect(listScope(0,99)).toEqual({pages:1,capped:false,accessible:0,outOfRange:false});
    expect(await loadActivity(db)).toEqual([...Array(11).fill(0), 1]);
  } finally {
    await client.close();
  }
}, 30000);
