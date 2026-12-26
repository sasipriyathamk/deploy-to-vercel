"use client";

import { useState, type FormEvent } from "react";
import { endpointId, endpoints, type Endpoint } from "./catalog";

type Result = { data?: unknown; upstreamStatus?: number; retryAfter?: string | null; error?: string };
const display = (v: unknown) => v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const groups = ["All", "Solana", "Robinhood Chain"] as const;

function responseFields(data: unknown, name = "", depth = 0): [string, unknown][] {
  if (!isRecord(data) || depth === 3) return [[name || "Results", data]];
  return Object.entries(data).flatMap(([key, value]) =>
    responseFields(value, [name, key.replaceAll("_", " ")].filter(Boolean).join(" · "), depth + 1));
}

function ResultData({ data }: { data: unknown }) {
  const fields = responseFields(data);
  const tables = fields.filter((entry): entry is [string, Record<string, unknown>[]] =>
    Array.isArray(entry[1]) && isRecord(entry[1][0])).slice(0, 8);
  const scalar = fields.filter(([, v]) => v === null || typeof v !== "object").slice(0, 24);
  return <>
    {scalar.length ? <dl className="chankeel-fields">{scalar.map(([k, v]) => <div key={k}><dt>{k.replaceAll("_", " ")}</dt><dd>{display(v)}</dd></div>)}</dl> : null}
    {tables.map(([name, list]) => {
      const cols = Object.keys(list[0]!).slice(0, 10);
      return <section key={name}><h3>{name.replaceAll("_", " ")} ({list.length})</h3>
        <div className="chankeel-table-wrap"><table><thead><tr>{cols.map((col) => <th scope="col" key={col}>{col.replaceAll("_", " ")}</th>)}</tr></thead>
          <tbody>{list.slice(0, 12).filter(isRecord).map((row, i) => <tr key={i}>{cols.map((col) => <td key={col} className="chankeel-response-cell">{display(row[col])}</td>)}</tr>)}</tbody></table></div>
      </section>;
    })}
    <details open={!scalar.length && !tables.length || undefined}><summary>Full response</summary><pre>{typeof data === "string" ? data : JSON.stringify(data, null, 2)}</pre></details>
  </>;
}

export function Explorer({ mint }: { mint: string }) {
  const [key, setKey] = useState("");
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState<typeof groups[number]>("All");
  const [selected, setSelected] = useState<Endpoint>(endpoints.find((e) => mint ? e.path === "/token/{mint}" : e.path === "/me")!);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const visible = endpoints.filter((e) => (group === "All" || e.path.startsWith("/rhc/") === (group === "Robinhood Chain")) &&
    `${endpointId(e)} ${e.title}`.toLowerCase().includes(search.trim().toLowerCase()));

  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const params = Object.fromEntries(selected.params.map(({ name }) => [name, String(form.get(name) ?? "").trim()]).filter(([, value]) => value));
    const batch = selected.batch ? String(form.get("batch") ?? "").split(/[,\s]+/).filter(Boolean) : undefined;
    setBusy(true);
    setResult(null);
    try {
      const response = await fetch("/api/chankeel/tools", {
        method: "POST", signal: AbortSignal.timeout(20000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key.trim()}` },
        body: JSON.stringify({ endpoint: endpointId(selected), params, batch }),
      });
      setResult(await response.json() as Result);
    } catch {
      setResult({ error: "The request could not be completed." });
    } finally { setBusy(false); }
  }

  return <div className="chankeel-tools-grid">
    <aside className="chankeel-panel">
      <label>Find an endpoint<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buyer quality, wallet, quota…" /></label>
      <label>Network<select value={group} onChange={(e) => setGroup(e.target.value as typeof group)}>{groups.map((g) => <option key={g}>{g}</option>)}</select></label>
      <p className="chankeel-muted">{visible.length} of {endpoints.length} free endpoints</p>
      <div className="chankeel-endpoint-list">{visible.map((e) =>
        <button key={endpointId(e)} type="button" aria-pressed={selected === e} disabled={busy} onClick={() => { setSelected(e); setResult(null); }}>
          <span>{e.title}</span><code>{endpointId(e)}</code>
        </button>)}</div>
    </aside>

    <div className="chankeel-tool-main">
      <form className="chankeel-panel" onSubmit={run} autoComplete="off">
        <h2>{selected.title}</h2><code>{endpointId(selected)}</code>
        <div className="chankeel-key-row">
          <label>MadeOnSol API key<input type="password" value={key} onChange={(e) => setKey(e.target.value)} required placeholder="msk_…" autoComplete="off" spellCheck={false} /></label>
          <button type="button" onClick={() => { setKey(""); setResult(null); }} disabled={!key || busy}>Clear key</button>
        </div>
        <p className="chankeel-muted">The key stays in memory until you leave or reload this page.</p>
        <fieldset key={endpointId(selected)} disabled={busy} className="chankeel-ranges">
          <legend>Request parameters</legend>
          {selected.params.map((param) => <label key={param.name} title={param.description}>
            {param.name}{param.required ? " *" : ""}
            {param.options || param.kind === "boolean" ? <select name={param.name} required={param.required} defaultValue="">
              <option value="">Provider default</option>{(param.options ?? ["true", "false"]).map((option) => <option key={String(option)}>{String(option)}</option>)}</select>
              : <input name={param.name} type={["integer", "number"].includes(param.kind) ? "number" : "text"} step={param.kind === "number" ? "any" : undefined}
                defaultValue={param.name === "mint" && !selected.path.startsWith("/rhc/") ? mint : undefined} required={param.required} maxLength={2000} />}
          </label>)}
          {selected.batch ? <label>{selected.batch.field} · max {selected.batch.max}
            <textarea name="batch" rows={3} placeholder="One address per line" defaultValue={selected.batch.field === "mints" ? mint : ""} required /></label> : null}
          {!selected.params.length && !selected.batch ? <span className="chankeel-muted">This endpoint needs no parameters.</span> : null}
        </fieldset>
        <button className="chankeel-primary" type="submit" disabled={busy}>{busy ? "Running…" : "Run endpoint"}</button>
      </form>
      {result ? <section className="chankeel-panel" aria-live="polite">
        <h2>Response {result.upstreamStatus ? <span className="chankeel-badge">HTTP {result.upstreamStatus}</span> : null}</h2>
        {result.error ? <p role="alert">{result.error}</p> : null}
        {result.retryAfter ? <p className="chankeel-muted">Retry-After: {result.retryAfter}</p> : null}
        {result.data !== undefined ? <ResultData data={result.data} /> : null}
      </section> : null}
    </div>
  </div>;
}
