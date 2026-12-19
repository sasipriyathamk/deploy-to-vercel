"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { MONID_FETCH_CEILING_USD, type PostClass, type PostPlatform, type SocialReportView, type SocialSubscores } from "@/lib/social-research/types";
import { istDateTime } from "@/lib/ui/format";

const PLATFORM: Record<PostPlatform, string> = { x: "X", telegram: "Telegram", reddit: "Reddit", youtube: "YouTube", tiktok: "TikTok" };
const CLASS_LABEL: Record<PostClass, string> = { good: "Organic", shill: "Shill", spam: "Spam" };
const SUBS: { key: keyof SocialSubscores; label: string }[] = [
  { key: "velocity", label: "Mention velocity" },
  { key: "reach", label: "Non-spam reach" },
  { key: "quality", label: "Organic share" },
  { key: "spread", label: "Cross-platform" },
  { key: "fomo", label: "FOMO theses" },
  { key: "spamPenalty", label: "Spam / shill penalty" },
  { key: "profilePenalty", label: "Legacy profile observations" },
];

function money(value: number | null): string {
  if (value == null) return "—";
  if (value === 0) return "$0";
  return `$${value < 0.01 ? value.toFixed(5) : value.toFixed(4)}`;
}

function signed(current: number, previous: number | undefined): string | null {
  if (previous == null) return null;
  const delta = current - previous;
  return delta > 0 ? `+${delta}` : String(delta);
}

function when(lockAt: number | null, firstRealAt: number | null): string {
  if (firstRealAt == null) return "No dated non-spam mention in this fetch.";
  const at = `${istDateTime(firstRealAt)} IST`;
  if (lockAt == null) return `First real mention ${at}. This token is not locked.`;
  const minutes = Math.round((firstRealAt - lockAt) / 60_000);
  const abs = Math.abs(minutes);
  const span = abs < 60 ? `${abs}m` : abs < 60 * 48 ? `${Math.round(abs / 60)}h` : `${Math.round(abs / 1440)}d`;
  const rel = minutes < -1 ? `${span} before the lock` : minutes > 1 ? `${span} after the lock` : "around the lock";
  return `First real mention ${at}, ${rel} (${istDateTime(lockAt)} IST).`;
}

/** Older reports stored the raw AI SDK message; show it in plain words. */
function plainAiError(error: string | null): string {
  if (!error) return "No AI note for this fetch.";
  if (/could not parse the response/i.test(error)) return "AI note unavailable: the AI reply came back unreadable. Fetch latest to retry. The posts and scores below were saved.";
  if (/did not match schema/i.test(error)) return "AI note unavailable: the AI reply came back in the wrong format. Fetch latest to retry. The posts and scores below were saved.";
  return error;
}

export function SocialResearch({ mint, initial, enabled }: { mint: string; initial: SocialReportView | null; enabled: boolean }) {
  const router = useRouter();
  const [report, setReport] = useState<SocialReportView | null>(initial);
  const [pass, setPass] = useState("");
  const [needPass, setNeedPass] = useState(false);
  const [busy, setBusy] = useState(false);
  const [includePump, setIncludePump] = useState(false);
  const [includeTavily, setIncludeTavily] = useState(false);
  const [message, setMessage] = useState("");

  async function fetchLatest(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const cached = sessionStorage.getItem("keel_write_passcode");
      const code = pass.trim() || cached || "";
      const response = await fetch(`/api/social-research?mint=${encodeURIComponent(mint)}&pump=${includePump ? "1" : "0"}&tavily=${includeTavily ? "1" : "0"}`, {
        method: "POST",
        headers: { "x-keel-passcode": code },
      });
      // A timeout or crash can return an HTML page; read it as text so the real status is shown instead of a JSON parse error.
      const raw = await response.text();
      let body: SocialReportView & { error?: string; passcode?: boolean };
      try {
        body = JSON.parse(raw) as typeof body;
      } catch {
        const timedOut = response.status === 504 || /timed? ?out|FUNCTION_INVOCATION_TIMEOUT/i.test(raw);
        setMessage(timedOut
          ? `Social research timed out on the server (HTTP ${response.status}).`
          : `Social research failed: the server returned HTTP ${response.status} without a readable error.`);
        return;
      }
      if (!response.ok || !body.fetchedAt) {
        if (response.status === 401 && body.passcode) {
          setNeedPass(true);
          sessionStorage.removeItem("keel_write_passcode");
        }
        setMessage(body.error ? `Social research failed: ${body.error}` : `Social research failed (HTTP ${response.status}).`);
        return;
      }
      if (code) sessionStorage.setItem("keel_write_passcode", code);
      setNeedPass(false);
      setPass("");
      setReport(body);
      const failed = body.sources?.filter((source) => source.state === "error") ?? [];
      if (failed.length) setMessage(`Saved the report. Couldn’t refresh ${failed.map((source) => source.source).join(", ")}.`);
      router.refresh();
    } catch (error) {
      setMessage(`Social research failed: ${error instanceof Error ? error.message : "network error"}.`);
    } finally {
      setBusy(false);
    }
  }

  const verified = report?.posts.filter((post) => !post.tickerOnly) ?? [];
  const tickerOnly = report?.posts.filter((post) => post.tickerOnly) ?? [];
  const backing = report?.authors.filter((author) => author.cls === "good").slice(0, 5) ?? [];
  const shilling = report?.authors.filter((author) => author.cls === "shill").slice(0, 5) ?? [];
  const spam = report?.authors.filter((author) => author.cls === "spam").slice(0, 5) ?? [];

  return (
    <section className="card pad social-research" id="socials">
      <div className="sec-h">
        <h2>Social Research</h2>
        {report ? <span className="dim">Fetched {istDateTime(report.fetchedAt)} IST</span> : null}
      </div>
      <p className="dim">Manual only. A full fetch is about {money(MONID_FETCH_CEILING_USD)} in Monid calls, with a 10-minute wait per token and 100 fetches a day.</p>
      {enabled ? (
        <form className="mention-actions" onSubmit={fetchLatest}>
          {needPass ? <label>Write passcode <input type="password" value={pass} onChange={(event) => setPass(event.target.value)} autoComplete="current-password" required /></label> : null}
          <label><input type="checkbox" checked={includeTavily} onChange={e=>setIncludeTavily(e.target.checked)} disabled={busy}/> Independent web search (Tavily · 1 basic search)</label>
          <label><input type="checkbox" checked={includePump} onChange={e=>setIncludePump(e.target.checked)} disabled={busy}/> Include PumpFOMO callouts (est. 4 credits)</label>
          <button className="chip" type="submit" disabled={busy}>{busy ? "Fetching…" : "Fetch latest"}</button>
        </form>
      ) : <p className="dim">Live search is currently unavailable.</p>}
      {message ? <p role="status" className="dim">{message}</p> : null}
      {!report ? <p className="dim">No saved research yet.</p> : (
        <>
          <div className="heat-row">
            <p className="heat-num">{report.heat}<span className="dim"> / 100</span></p>
            <p className="dim">Crowd heat {report.previous ? <span className={report.heat - report.previous.heat > 0 ? "up" : report.heat - report.previous.heat < 0 ? "down" : "dim"}>{signed(report.heat, report.previous.heat)} vs the previous report</span> : <span>first saved report</span>}</p>
          </div>
          <div className="subscore">
            {SUBS.map((row) => {
              const delta = signed(report.subscores[row.key], report.previous?.subscores[row.key]);
              return (
                <div key={row.key}>
                  <span>{row.label}</span>
                  <span className="num">{report.subscores[row.key]}</span>
                  <span className={delta?.startsWith("+") ? "up" : delta?.startsWith("-") ? "down" : "dim"}>{delta ?? ""}</span>
                </div>
              );
            })}
          </div>
          <p className="dim">{when(report.timing.lockAt, report.timing.firstRealAt)}</p>
          <p className="dim">Monid {money(report.monidCostUsd)} · AI {money(report.aiCostUsd)}. {report.counts.verified} token-associated posts, {report.counts.tickerOnly} ticker-only, {report.counts.good} organic, {report.counts.shill} shill, {report.counts.spam} spam. FOMO {report.counts.fomoCount} theses, {report.counts.fomoAuthors} authors, {report.counts.fomoLikes} likes, {report.counts.fomoBeforeLock} before the lock.</p>

          {report.narrative ? <div className="mention-platform">
            <h3>Narrative intelligence · experimental</h3>
            <p className="heat-num">{report.narrative.score ?? "—"}<span className="dim"> / 100</span></p>
            <p className="dim">Observational score only; not a safety or return prediction. Missing profiles and failed sources do not subtract points.</p>
            <div className="subscore">{Object.entries(report.narrative.parts).map(([name,points])=><div key={name}><span>{({breadth:"Narrative breadth / 30",participation:"Observed authors / 30",early:"Pre-lock authors / 15",presence:"Linked profile presence / 15",evidence:"Exact mint references / 10"} as Record<string,string>)[name]??name}</span><span className="num">{points}</span></div>)}</div>
            <p className="dim">{report.narrative.coverage.ok} sources returned · {report.narrative.coverage.error} errors · {report.narrative.coverage.skipped} skipped</p>
            {report.narrative.webSearch ? <div className="mention-platform"><h4>Independent web research · Tavily</h4>
              <p className="dim">{report.narrative.webSearch.detail}</p>
              <ul className="mention-list">{report.narrative.webSearch.results.map(item=><li key={item.url}><a href={item.url} target="_blank" rel="noopener noreferrer" style={{overflowWrap:"anywhere"}}>{item.title||item.url}</a><span>{item.snippet}</span><span className="dim">{item.exactMint?"Exact mint mentioned (not claim verification)":"Unverified token association"}{item.publishedAt?" · "+item.publishedAt:""}</span></li>)}</ul></div>:null}
            <h4>Source feeds</h4>
            <ul className="mention-list">{report.narrative.feeds.map(f=><li key={f.source}><b>{f.source}</b><span>{f.posts} posts · {f.authors} author IDs · {f.beforeLock} before lock · {f.dated} dated</span><span className="dim">{f.firstAt ? istDateTime(f.firstAt)+" IST" : "Unknown first post time"}</span></li>)}</ul>
            <h4>Linked profiles (positive only)</h4>
            <ul className="mention-list">{report.narrative.profiles.map(p=><li key={p.kind}><span>{p.kind} · {p.present ? p.match : "Not linked"}</span><span className="num">+{p.points}</span></li>)}</ul>
            <h4>Tracked keywords</h4>
            <ul className="mention-list">{report.narrative.keywords.slice(0,30).map(k=><li key={k.category+":"+k.keyword}><b>{k.keyword}</b><span className="dim">{k.category} · {k.authors} author IDs · {k.posts} posts · {k.beforeLock} before lock</span><span className="dim">{k.firstAt ? istDateTime(k.firstAt)+" IST": "Undated"}</span></li>)}</ul>
            <details><summary>All keywords ({report.narrative.keywords.length})</summary><ul className="mention-list">{report.narrative.keywords.map(k=><li key={k.category+":"+k.keyword}>{k.keyword} · {k.posts} posts · {k.beforeLock} pre-lock</li>)}</ul></details>
            <p className="dim">Mentioned accounts: {report.narrative.entities.join(", ")||"None detected"}</p>
            <details><summary>Evidence links ({report.narrative.links.length}) — verification status</summary><ul className="mention-list">{report.narrative.links.map(l=><li key={l.url}><a href={l.url} target="_blank" rel="noopener noreferrer" style={{overflowWrap:"anywhere"}}>{l.url}</a><span className="dim">{l.kind} · {l.postIds.length} source posts · {l.status}{l.detail?" · "+l.detail:""}</span></li>)}</ul></details>
            <details><summary>Collected feed ({report.narrative.observations.length})</summary><ul className="mention-list">{report.narrative.observations.map(p=><li key={p.id}><b>{p.source} · {p.author}</b><span>{p.text}</span><span className="dim">{p.at ? istDateTime(p.at)+" IST" : "Undated"}{p.mcap!=null?" · MC $"+p.mcap.toLocaleString():""}</span>{p.claims?<details><summary>Provider claim-check metadata (not independently verified)</summary><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{JSON.stringify(p.claims,null,2)}</pre></details>:null}</li>)}</ul></details>
          </div>:<p className="dim">Narrative intelligence is not available for legacy reports. Fetch latest to capture it.</p>}
          <div className="social-story">
            <h3>What the crowd is saying</h3>
            {report.story && report.narrative ? (
              <>
                <p>{report.story.crowd}</p>
                {report.story.narratives.length ? <p><b>Narratives. </b>{report.story.narratives.join(" ")}</p> : null}
                {report.story.redFlags.length ? <p><b>Red flags. </b>{report.story.redFlags.join(" ")}</p> : null}
                <p><b>Shilling. </b>{report.story.shilling}</p>
                <p><b>Backing. </b>{report.story.backing}</p>
                <p><b>FOMO and posts. </b>{report.story.fomoAgreement}</p>
              </>
            ) : <p className="dim">{report.narrative ? plainAiError(report.aiError) : "Legacy AI note hidden until refreshed; it may contain unverified assertions."}</p>}
          </div>

          <div className="mention-platform">
            <h3>Authors with organic-looking posts (not endorsements)</h3>
            {backing.length ? <ul className="mention-list">{backing.map((author) => (
              <li key={`good-${author.platform}-${author.author}`}><span className="cls-good">{author.author}</span><span className="dim">{PLATFORM[author.platform]} · {author.followers ?? "—"} followers · weight {author.weight} · {author.posts} post{author.posts === 1 ? "" : "s"}</span></li>
            ))}</ul> : <p className="dim">No organic authors in this fetch.</p>}
            <h3>Who is shilling</h3>
            {shilling.length ? <ul className="mention-list">{shilling.map((author) => (
              <li key={`shill-${author.platform}-${author.author}`}><span className="cls-shill">{author.author}</span><span className="dim">{PLATFORM[author.platform]} · {author.followers ?? "—"} followers · weight {author.weight} · {author.posts} post{author.posts === 1 ? "" : "s"}</span></li>
            ))}</ul> : <p className="dim">No shill accounts in this fetch.</p>}
            {spam.length ? <p className="dim">Spam or scam accounts: {spam.map((author) => author.author).join(", ")}.</p> : null}
          </div>

          <div className="mention-platform">
            <h3>Linked profiles</h3>
            <ul className="mention-list">{report.profiles.map((profile) => (
              <li key={profile.kind}>
                <span>{profile.kind === "x" ? "X" : profile.kind === "telegram" ? "Telegram" : "Website"} · {profile.linkMatch}{profile.verified ? " · platform verification" : ""}{profile.country ? ` · ${profile.country}` : ""}{profile.usernameChanges != null ? ` · ${profile.usernameChanges} username changes` : ""}{profile.followers != null ? ` · ${profile.followers} followers` : ""}</span>
                {profile.url ? <a href={profile.url} target="_blank" rel="noopener noreferrer">{profile.handle ?? profile.url}</a> : <span className="dim">{profile.handle ?? "Not linked"}</span>}
                {profile.bio ? <span className="dim">{profile.bio}</span> : null}
                {profile.redFlags.map((flag) => <span key={flag} className="cls-spam">{flag}</span>)}
                {profile.error ? <span className="dim">{profile.error}</span> : null}
              </li>
            ))}</ul>
          </div>

          {(Object.keys(PLATFORM) as PostPlatform[]).map((platform) => {
            const items = verified.filter((post) => post.platform === platform);
            if (!items.length) return null;
            return (
              <div key={platform} className="mention-platform">
                <h3>{PLATFORM[platform]}</h3>
                <ul className="mention-list">{items.map((post, index) => (
                  <li key={`${post.url ?? post.text}-${index}`}>
                    {post.url ? <a href={post.url} target="_blank" rel="noopener noreferrer">{post.text.slice(0, 180)}</a> : <span>{post.text.slice(0, 180)}</span>}
                    <span className={post.cls === "good" ? "cls-good" : post.cls === "shill" ? "cls-shill" : "cls-spam"}>{CLASS_LABEL[post.cls]}{post.author ? ` · ${post.author}` : ""}{post.followers != null ? ` · ${post.followers} followers` : ""}</span>
                    <span className="dim">{post.publishedAt ? `${istDateTime(post.publishedAt)} IST · ` : ""}{post.likes ?? "—"} likes · {post.replies ?? "—"} replies · weight {post.weight}</span>
                  </li>
                ))}</ul>
              </div>
            );
          })}
          {tickerOnly.length ? (
            <div className="mention-platform">
              <h3>Ticker-only, unverified</h3>
              <ul className="mention-list">{tickerOnly.map((post, index) => (
                <li key={`ticker-${post.url ?? index}`}>
                  {post.url ? <a href={post.url} target="_blank" rel="noopener noreferrer">{post.text.slice(0, 180)}</a> : <span>{post.text.slice(0, 180)}</span>}
                  <span className="dim">{PLATFORM[post.platform]}{post.author ? ` · ${post.author}` : ""} · not counted in the score</span>
                </li>
              ))}</ul>
            </div>
          ) : null}

          {report.sources.length > 0 ? (
            <div className="mention-platform">
              <h3>Sources</h3>
              <ul className="mention-list">{report.sources.map((source) => (
                <li key={source.source}><span className={source.state === "error" ? "cls-spam" : "dim"}>{source.source}</span><span className="dim">{source.detail}</span></li>
              ))}</ul>
            </div>
          ) : null}

          <p className="dim score-note">Heat is display-only and does not change confidence, locks, or Intel. Velocity (up to 25) counts non-spam posts from the last 24 hours, or undated posts from this fetch. Reach (up to 20) is 2 points for each log10 of a non-spam author’s followers, so one large account cannot fill it. Quality (up to 15) is the share of verified posts classed as organic. Spread (up to 15) is 3 points for each of X, Telegram, Reddit, TikTok, YouTube, and FOMO that has a real mention; YouTube is included because we fetch it, and the cap stays 15. FOMO (up to 25) adds thesis count, distinct authors, likes, and theses from before the lock. FOMO also fills one spread slot. Spam and shill share subtracts up to 20. Linked-profile flags subtract up to 10: 3 for three or more username changes, 3 when 1,000+ followers have no engagement on recent posts, 2 when a linked site, X, or Telegram does not mention the mint or ticker, and 2 for an empty Telegram. Ticker-only posts are shown and left out of the score. Weight for the author lists is log10(followers) times engagement rate.</p>
        </>
      )}
    </section>
  );
}
