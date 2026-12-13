import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { loadList } from "@/lib/ui/data";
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
    expect(await loadActivity(db)).toEqual([...Array(11).fill(0), 1]);
  } finally {
    await client.close();
  }
}, 30000);
