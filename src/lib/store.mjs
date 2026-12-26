import { neon } from "@neondatabase/serverless";
import { randomUUID } from "node:crypto";
import { cycle } from "./engine.mjs";
export function db() {
  const sql = neon(process.env.DATABASE_URL);
  return (q, args = []) => sql.query(q, args);
}
export async function run(query, simulate = cycle) {
  const id = randomUUID();
  const [row] = await query(
    `update keel_agent set owner=$1,lease_until=now()+interval '80 seconds',last_start=now()
 where id=1 and (lease_until is null or lease_until<now()) and (last_start is null or last_start<now()-interval '90 seconds') returning state`,
    [id],
  );
  if (!row) return { skipped: true };
  const wallets = await query(
    "select address from pipzo.selected_wallets where enabled order by added_at limit 2",
  ).catch(() => null);
  const { state, log } = await simulate(
    row.state,
    Date.now(),
    wallets?.map((x) => x.address) || [],
  );
  if (!wallets) state.issues.push("Wallet configuration unavailable");
  const saved = await query(
    `with saved as (update keel_agent set state=$1::jsonb,owner=null,lease_until=null where owner=$2 and lease_until>now() returning $2::uuid as owner)
 insert into keel_cycles(id,mode,issues,decisions) select owner,$3,$4::jsonb,$5::jsonb from saved returning id`,
    [
      JSON.stringify(state),
      id,
      state.mode,
      JSON.stringify(state.issues),
      JSON.stringify(log),
    ],
  );
  if (!saved.length) throw Error("Expired lease");
  return { id, mode: state.mode, issues: state.issues, decisions: log.length };
}
