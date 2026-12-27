import { randomUUID } from "node:crypto";

export const DAILY_BYTES = 250_000_000;
const reserve = 1_000_000;
const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
const date = (ms) => new Date(ms).toISOString().slice(0, 10);

// Reserve before starting. A crashed worker leaves its full reservation charged.
// This meters application payloads plus headroom, not Neon's billing counters.
const claim = `
with claimed as (
 update public.keel_research_control set owner=$1,lease_until=now()+interval '70 seconds',last_cycle=coalesce($2,last_cycle)
 where id=1 and not paused and ($2::uuid is null or last_cycle is distinct from $2)
   and (lease_until is null or lease_until < now()) returning id
)
insert into public.keel_research_daily as d(day,estimated_bytes)
 select $3::date,$4::bigint from claimed
 on conflict(day) do update set
 budget_paused=d.budget_paused or d.estimated_bytes+$4>$5,
 estimated_bytes=case when d.budget_paused or d.estimated_bytes+$4>$5
   then d.estimated_bytes else d.estimated_bytes+$4 end
 returning budget_paused`;

const finish = `
with released as (
 update public.keel_research_control set owner=null,lease_until=null,last_run=case when $4 then last_run else now() end,
   last_error=$3
 where id=1 and owner=$1 returning id
)
update public.keel_research_daily set estimated_bytes=estimated_bytes-$5+$6,
 write_bytes=write_bytes+$7,rows_written=rows_written+$8,
 http_200=http_200+$9,http_429=http_429+$10,synthetic=synthetic+$11,
 budget_paused=budget_paused or $12
where day=$2 and exists(select from released)`;

export async function researchStatus(query, enabled, now = Date.now()) {
  if (!enabled) return { status: "Disabled" };
  try {
    const [row] = await query(
      `select c.paused,c.last_run,c.last_error,d.budget_paused,
   coalesce(d.estimated_bytes,0)::float8 estimated_bytes,coalesce(d.write_bytes,0)::float8 write_bytes,
   coalesce(d.rows_written,0) rows_written,coalesce(d.http_200,0) http_200,
   coalesce(d.http_429,0) http_429,coalesce(d.synthetic,0) synthetic
   from public.keel_research_control c left join public.keel_research_daily d on d.day=$1 where c.id=1`,
      [date(now)],
    );
    return {
      ...row,
      status: row.paused
        ? "Paused"
        : row.budget_paused
          ? "Budget paused"
          : row.last_error
            ? "Degraded"
            : "Enabled",
    };
  } catch {
    return { status: "Unavailable" };
  }
}

export async function guardedResearch({
  enabled,
  id,
  connect,
  work,
  now = Date.now,
  timeoutMs = 30000,
}) {
  if (!enabled) return "disabled";
  const controller = new AbortController();
  const { signal } = controller;
  const deadline = performance.now() + timeoutMs;
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, timeoutMs);
  });
  async function execute() {
    const owner = randomUUID(),
      day = date(now());
    const raw = connect(signal);
    const [lease] = await raw(claim, [owner, id, day, reserve, DAILY_BYTES]);
    if (!lease) return "skipped";
    const metrics = { bytes: 4096, writes: 0, rows: 0, ok: 0, limited: 0, synthetic: 0 };
    let error = lease.budget_paused ? "budget" : null;
    const charge = (n) => {
      if (metrics.bytes + n > reserve || date(now()) !== day) {
        error = "budget";
        controller.abort();
        throw Error("Research budget");
      }
      metrics.bytes += n;
    };
    async function query(sql, args = []) {
      signal.throwIfAborted();
      const size = Buffer.byteLength(sql) + bytes(args) + 1024;
      charge(size);
      const rows = await raw(sql, args);
      signal.throwIfAborted();
      if (/^\s*(insert|update|with expired)/i.test(sql)) {
        metrics.writes += bytes(args);
        metrics.rows += rows.length;
        for (const r of rows) if (r.synthetic) metrics.synthetic++;
      }
      charge(bytes(rows));
      return rows;
    }
    // Last, optional read. Leave time for lease release and keep the full
    // allowance charged if the response is lost. Never abort the shared tick.
    async function shadowQuery(sql, args = []) {
      const remaining = Math.min(500, deadline - performance.now() - 1600);
      const size = Buffer.byteLength(sql) + bytes(args) + 1024;
      const allowance = 128_000;
      if (remaining < 1 || signal.aborted || date(now()) !== day ||
          metrics.bytes + size + allowance > reserve) return [];
      metrics.bytes += size + allowance;
      const child = new AbortController();
      let alarm;
      try {
        const isolated = AbortSignal.any([signal, child.signal]);
        const limit = new Promise((_, reject) => {
          alarm = setTimeout(() => {
            child.abort();
            reject(Error("Shadow timeout"));
          }, remaining);
        });
        const rows = await Promise.race([connect(isolated)(sql, args), limit]);
        metrics.bytes += bytes(rows) - allowance;
        if (/^(insert into public\.keel_runner_shadow|with due as materialized)/i.test(sql)) {
          metrics.writes += bytes(args) + rows.length * 512;
          metrics.rows += rows.length;
        }
        return rows;
      } finally {
        clearTimeout(alarm);
      }
    }
    try {
      signal.throwIfAborted();
      if (!error) {
        const result = await Promise.race([work({ query, shadowQuery, signal, metrics }), timeout]);
        if (result === "timeout" || signal.aborted) error = "timeout";
      }
    } catch {
      error ??= signal.aborted ? "timeout" : "worker_error";
    } finally {
      const reserved = lease.budget_paused ? 0 : reserve;
      const used = error === "budget" ? reserved : metrics.bytes;
      await connect(AbortSignal.timeout(1500))(finish, [
        owner,
        day,
        error,
        id === null,
        reserved,
        used,
        metrics.writes,
        metrics.rows,
        metrics.ok,
        metrics.limited,
        metrics.synthetic,
        error === "budget",
      ]);
    }
    return error ?? "ok";
  }
  try {
    return await Promise.race([execute(), timeout]);
  } catch {
    return "unavailable";
  } finally {
    clearTimeout(timer);
  }
}
