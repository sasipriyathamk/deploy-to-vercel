// Offline only. USDC integers are millionths. Token amounts are raw integer strings.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { assess, variant } from "./replay.mjs";
import { mark, policy } from "../../src/lib/rules.mjs";

export const ticket = 25_000_000,
  initialCash = 1_000_000_000;
const minute = 60_000;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const amount = (n) => Number.isSafeInteger(n) && n >= 0;
const positive = (n) => Number.isFinite(n) && n > 0;
const key = (s) => typeof s === "string" && /^[a-zA-Z0-9-]{1,96}$/.test(s);
const same = (e, c) => e.mint === c.mint && e.pool === c.pool;
function requireThat(ok, why) {
  if (!ok) throw Error(why);
}
function initial(name) {
  return {
    name,
    cash: initialCash,
    net: 0,
    reserved: 0,
    paused: false,
    brake: false,
    day: null,
    basis: initialCash,
    last: 0,
    positions: [],
    pending: [],
    closed: [],
    used: [],
    breaches: [],
  };
}
function priceable(b, t) {
  return b.positions.every(
    (p) => p.value != null && t - p.checked <= 2 * minute,
  );
}
export function equity(b, t = b.last) {
  return priceable(b, t)
    ? b.cash + b.positions.reduce((n, p) => n + p.value, 0)
    : null;
}
function cancel(b, p) {
  b.pending = b.pending.filter((x) => x !== p);
  b.reserved -= ticket;
}
function halt(b) {
  b.paused = true;
  for (const p of [...b.pending]) cancel(b, p);
}
function blocked(b, t) {
  return (
    b.paused || b.brake || !priceable(b, t) || b.positions.some((p) => p.exit)
  );
}
function brake(b, t) {
  const value = equity(b, t);
  if (value == null || value > b.basis - ticket) return;
  if (!b.breaches.some((x) => x.day === b.day))
    b.breaches.push({ day: b.day, at: t, value });
  if (b.name === "primary") {
    b.brake = true;
    halt(b);
  }
}
function invariant(b) {
  const exposure = b.positions.reduce((n, p) => n + p.debit, 0);
  const expected = b.closed.reduce((n, x) => n + x.proceeds - x.debit, 0);
  const all = [...b.pending, ...b.positions];
  requireThat(
    amount(b.cash) &&
      b.cash >= b.reserved &&
      b.reserved === ticket * b.pending.length &&
      b.net === expected &&
      b.cash + exposure === initialCash + b.net &&
      all.length <= policy.capacity &&
      all.length === new Set(all.map((x) => x.mint)).size,
    "Ledger reconciliation failed",
  );
}
// Only normalized read-only quote fields. Pool fees and impact are already in amountOut.
function route(q, p, t, side, earliest) {
  if (
    !q ||
    Object.keys(q).some(
      (k) =>
        ![
          "mint",
          "pool",
          "side",
          "at",
          "cost",
          "source",
          "impactBps",
          "tokens",
          "usdc",
        ].includes(k),
    ) ||
    !same(q, p) ||
    q.side !== side ||
    !key(q.source) ||
    !amount(q.at) ||
    q.at <= earliest ||
    q.at > t ||
    t - q.at > 10000 ||
    !amount(q.cost) ||
    !amount(q.impactBps) ||
    q.impactBps > 10000
  )
    return false;
  if (side === "BUY")
    return (
      amount(q.usdc) &&
      q.usdc > 0 &&
      q.usdc + q.cost === ticket &&
      typeof q.tokens === "string" &&
      /^[1-9]\d{0,19}$/.test(q.tokens) &&
      BigInt(q.tokens) <= 18446744073709551615n
    );
  return q.tokens === p.tokens && amount(q.usdc) && q.usdc > q.cost;
}
function eligible(e, check, t, mode, sleeve) {
  return (
    e.source === (sleeve==="sniper_source"?"sniper_source":"tracked") &&
    key(e.mint) &&
    key(e.pool) &&
    typeof e.lockId === "string" &&
    /^\d{1,18}$/.test(e.lockId) &&
    BigInt(e.lockId) <= BigInt(t) * 1000n &&
    BigInt(e.lockId) > BigInt(t - 60 * minute) * 1000n &&
    check?.at === t &&
    !!assess(e, check, "B", mode).score
  );
}
function step(b, c) {
  const t = c.at;
  requireThat(
    amount(t) && t >= b.last && t > 0,
    "Events must be chronological",
  );
  const day = new Date(t).toISOString().slice(0, 10);
  if (day !== b.day) {
    // Carry the last known equity benchmark across midnight until a fresh mark exists.
    b.basis = equity(b, b.last) ?? b.basis;
    b.day = day;
  }
  b.last = t;
  for (const p of [...b.pending]) if (t >= p.expires) cancel(b, p);
  brake(b, t);
  if (c.kind === "TICK") return "Checked";
  if (c.kind === "PAUSE" || c.kind === "FLATTEN") {
    halt(b);
    if (c.kind === "FLATTEN")
      for (const p of b.positions) {
        if (!p.exit) {
          p.exit = "Emergency";
          p.triggered = t;
        }
      }
    return c.kind;
  }
  if (c.kind === "RESUME") {
    if (
      c.ack !== true ||
      !priceable(b, t) ||
      b.positions.some((p) => p.exit) ||
      (b.name === "primary" && equity(b, t) <= b.basis - ticket)
    )
      return "Resume blocked";
    b.paused = false;
    b.brake = false;
    return "Resumed";
  }
  if (c.kind === "INTENT") {
    const e = c.episode;
    if(b.name==="sniper_source" && e?.source!=="sniper_source")return "Ineligible";
    if(b.name!=="sniper_source" && e?.source==="sniper_source")return "Ineligible";
    const aiStatus=c.aiStatus??c.check?.aiStatus;
    if(aiStatus==="unavailable" && b.name==="primary")return "Model unavailable";
    if(aiStatus!=null && !["unavailable","SUPPORT"].includes(aiStatus))return "AI hold";
    if (blocked(b, t)) return "Entries paused";
    if (b.experiment && e && c.check?.at === t) {
      const id = e.mint + ":" + e.lockId;
      const prev = b.flow[id];
      if (
        prev &&
        (prev.n >= b.experiment.tries || t - Number(e.lockId) / 1000 > 2400000)
      )
        return "Flow expired";
      if (prev && t - prev.at < 600000) return "Retry not due";
      if (assess(e, c.check, "B", b.experiment).reason === "Weak buy flow") {
        b.flow[id] = { n: (prev?.n || 0) + 1, at: t };
        return b.flow[id].n < b.experiment.tries
          ? "Retry flow"
          : "Flow expired";
      }
    }
    if (!e || !eligible(e, c.check, t, b.experiment,b.name)) return "Ineligible";
    const id = e.mint + ":" + e.lockId;
    if (b.used.includes(id)) return "Already committed";
    if (b.closed.some((p) => p.mint === e.mint && t - p.closed < 86400000))
      return "Cooldown";
    const all = [...b.positions, ...b.pending];
    if (
      all.length >= policy.capacity ||
      all.some((p) => p.mint === e.mint) ||
      b.cash - b.reserved < ticket
    )
      return "Capacity";
    const { mint, pool, lockId, source } = e;
    const digest = sha(JSON.stringify([c.id, e, c.check, policy]));
    b.pending.push({
      mint,
      pool,
      lockId,
      source,
      digest,
      ...(aiStatus==="unavailable"?{aiStatus}:{}),
      id: c.id,
      at: t,
      expires: t + 30000,
    });
    b.reserved += ticket;
    b.used.push(id);
    return "Reserved";
  }
  if (c.kind === "FILL" || c.kind === "CANCEL") {
    const p = b.pending.find((x) => x.id === c.intent);
    if (!p) return "No reservation";
    cancel(b, p);
    if (
      c.kind === "CANCEL" ||
      blocked(b, t) ||
      !eligible(p, c.check, t, b.experiment,b.name) ||
      !route(c.buy, p, t, "BUY", p.at) ||
      c.buy.impactBps > 200 ||
      !route(c.reverse, { ...p, tokens: c.buy.tokens }, t, "SELL", p.at) ||
      c.reverse.at < c.buy.at ||
      c.reverse.impactBps > 200
    )
      return "Cancelled";
    const selected = assess(p, c.check, "B").source;
    const q = c.check[selected];
    if (q.observed <= p.at || t - q.observed > 10000) return "Cancelled";
    b.cash -= ticket;
    b.positions.push({
      ...p,
      at: t,
      price: q.price,
      mc: q.mc,
      peak: 1,
      checked: t,
      tokens: c.buy.tokens,
      debit: ticket,
      value: c.reverse.usdc - c.reverse.cost,
    });
    return "Open";
  }
  const p = b.positions.find((x) => x.id === c.intent);
  if (c.kind === "MARK") {
    if (!p) return "No position";
    const q = c.quote;
    if (
      !q ||
      !same(p, q) ||
      !amount(q.at) ||
      q.at <= p.checked ||
      q.at > t ||
      t - q.at > 10000 ||
      !positive(q.price) ||
      !positive(q.mc) ||
      !Number.isFinite(q.liq) ||
      q.liq < 0
    ) {
      p.value = null;
      return "Unpriced";
    }
    const next = mark(p, q, t);
    p.checked = t;
    p.peak = next.peak;
    p.hit2x = next.hit2x;
    p.value = route(c.sell, p, t, "SELL", p.at)
      ? c.sell.usdc - c.sell.cost
      : null;
    if (!p.exit && next.exit) {
      p.exit = next.exit;
      p.triggered = t;
    }
    return p.exit ? "Exit pending" : p.value == null ? "Unpriced" : "Marked";
  }
  if (c.kind === "SELL") {
    if (!p?.exit) return "No pending exit";
    if (!route(c.sell, p, t, "SELL", Math.max(p.triggered, p.checked - 1))) {
      p.value = null;
      return "Exit pending";
    }
    const proceeds = c.sell.usdc - c.sell.cost;
    b.positions = b.positions.filter((x) => x !== p);
    b.closed.push({ ...p, proceeds, closed: t, realized: proceeds - p.debit });
    b.net += proceeds - p.debit;
    b.cash += proceeds;
    return "Closed";
  }
  throw Error("Unknown paper command");
}
function apply(books, c) {
  const result = {};
  for (const b of books) {
    result[b.name] = step(b, c);
    brake(b, c.at);
    invariant(b);
  }
  return result;
}

// Both books and their input commit together. Rebuild before acting after a restart.
// Only local, trusted fixture files. Never configure this with a network connection.
export class Broker {
  #db;
  #experiment;
  #sniper;
  constructor(path = ":memory:", experiment) {
    this.#sniper=experiment?.sniperSleeve===true;
    this.#experiment = experiment ? variant(experiment) : null;
    this.#db = new DatabaseSync(path);
    this.#db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS paper(
        seq INTEGER PRIMARY KEY, event TEXT UNIQUE NOT NULL,
        body TEXT NOT NULL, outcome TEXT NOT NULL, digest TEXT NOT NULL
      );`);
  }
  #restore() {
    const books = [initial("primary"), initial("research")];
    if (this.#experiment)
      Object.assign(books[1], { experiment: {...this.#experiment}, flow: {} });
    if(this.#sniper)books.push(initial("sniper_source"));
    let primaryDigest = "start";
    let digest = this.#experiment
      ? sha(JSON.stringify(this.#experiment))
      : "start";
    if(this.#sniper)digest=sha(digest+"sniper_source");
    for (const r of this.#db
      .prepare("SELECT * FROM paper ORDER BY seq")
      .iterate()) {
      const c = JSON.parse(r.body);
      primaryDigest=sha(JSON.stringify([primaryDigest,r.body,JSON.parse(r.outcome).primary]));
      digest = sha(JSON.stringify([digest, r.body, r.outcome]));
      requireThat(
        c.id === r.event && r.digest === digest,
        "Journal integrity failure",
      );
      requireThat(
        JSON.stringify(apply(books, c)) === r.outcome,
        "Replay mismatch",
      );
    }
    return { books, digest, primaryDigest };
  }
  snapshot() {
    const state = this.#restore();
    const sleeve=state.books[2];
    const sniper=sleeve?{source:sleeve.name,closed:sleeve.closed.length,expectancyUSD:sleeve.closed.length?sleeve.net/1e6/sleeve.closed.length:null,insufficientSample:new Set(sleeve.closed.map(x=>x.mint)).size<20}:undefined;
    return { ...state,...(sniper?{sniper}:{}), learning: lessonGate(state.books[1].closed) };
  }
  history() {
    this.#restore();
    return this.#db
      .prepare("SELECT body FROM paper ORDER BY seq")
      .all()
      .map((x) => JSON.parse(x.body));
  }
  submit(input) {
    // Accept an actual journal outage alongside independently timed Research evidence.
    // Never persist the model body, or turn an ordinary WAIT / VETO into an outage.
    if(input?.decision!==undefined){
      const {decision:d,...command}=input;
      const e=command.episode;
      requireThat(command.kind==="INTENT"&&e?.source==="tracked"&&d?.kind==="Wait"&&
        d.reason==="Model unavailable"&&d.mint===e.mint&&d.facts?.lockId===e.lockId&&
        d.facts.source==="tracked"&&d.facts.pair===e.pool&&d.facts.safety==="Passed"&&
        Number.isSafeInteger(d.at)&&d.at<=command.at&&command.at-d.at<=120000&&
        BigInt(d.at)*1000n>=BigInt(e.lockId),"Invalid outage evidence");
      input={...command,aiStatus:"unavailable",reviewAt:d.at};
    }
    const body = JSON.stringify(input, (k, v) => {
      if (/signature|transaction|privatekey|secret|mnemonic|keypair/i.test(k))
        throw Error("Paper input only");
      if (typeof v === "number" && !Number.isFinite(v))
        throw Error("Invalid number");
      return v;
    });
    const c = JSON.parse(body);
    requireThat(key(c.id), "Invalid event ID");
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const { books, digest } = this.#restore();
      const old = this.#db
        .prepare("SELECT body,outcome FROM paper WHERE event=?")
        .get(c.id);
      if (old) {
        requireThat(body === old.body, "Conflicting event ID");
        this.#db.exec("COMMIT");
        return JSON.parse(old.outcome);
      }
      const result = apply(books, c);
      const out = JSON.stringify(result);
      this.#db
        .prepare("INSERT INTO paper(event,body,outcome,digest) VALUES(?,?,?,?)")
        .run(c.id, body, out, sha(JSON.stringify([digest, body, out])));
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }
  close() {
    this.#db.close();
  }
}

// Admission only. No model or lesson can mutate an execution policy.
export function lessonGate(outcomes, { holdoutPassed, humanApproved } = {}) {
  const closedMints = new Set(
    outcomes
      .filter(
        (x) =>
          key(x?.mint) &&
          Number.isSafeInteger(x.closed) &&
          x.closed > 0 &&
          Number.isSafeInteger(x.realized),
      )
      .map((x) => x.mint),
  ).size;
  return {
    closedMints,
    eligible:
      closedMints >= 20 && holdoutPassed === true && humanApproved === true,
  };
}
