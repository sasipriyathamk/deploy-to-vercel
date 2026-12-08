"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PLATFORM_LABELS, summarizeMentions, type MentionSources, type Platform } from "@/lib/socials/mentions";
import { istDateTime } from "@/lib/ui/format";

export function PublicMentions({ mint, initial, enabled }: { mint: string; initial: MentionSources; enabled: boolean }) {
  const router = useRouter();
  const [updated, setUpdated] = useState<MentionSources | null>(null);
  const [pass, setPass] = useState("");
  const [needPass, setNeedPass] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const sources = updated ?? initial;
  const summary = summarizeMentions(sources);

  async function check(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const cached = sessionStorage.getItem("keel_write_passcode");
      const code = pass.trim() || cached || "";
      const response = await fetch(`/api/public-mentions?mint=${encodeURIComponent(mint)}`, {
        method: "POST",
        headers: { "x-keel-passcode": code },
      });
      const body = await response.json() as { sources?: MentionSources; unavailable?: Platform[]; error?: string; passcode?: boolean };
      if (!response.ok || !body.sources) {
        if (response.status === 401 && body.passcode) {
          setNeedPass(true);
          sessionStorage.removeItem("keel_write_passcode");
        }
        setMessage(body.error ?? "Public mentions search failed.");
        return;
      }
      if (code) sessionStorage.setItem("keel_write_passcode", code);
      setNeedPass(false);
      setPass("");
      setUpdated(body.sources);
      if (body.unavailable?.length) setMessage(`Couldn’t refresh ${body.unavailable.map((p) => PLATFORM_LABELS[p]).join(", ")}. Any saved results are shown below.`);
      router.refresh();
    } catch {
      setMessage("Public mentions search failed. Try again later.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card pad public-mentions" id="socials">
      <div className="sec-h"><h2>Public mentions</h2></div>
      {enabled ? (
        <form className="mention-actions" onSubmit={check}>
          {needPass ? <label>Write passcode <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} required /></label> : null}
          <button className="chip" type="submit" disabled={busy}>{busy ? "Checking…" : "Check public mentions"}</button>
        </form>
      ) : <p className="dim">Live search is currently unavailable.</p>}
      {message ? <p role="status" className="dim">{message}</p> : null}
      {summary.checked ? (Object.keys(PLATFORM_LABELS) as Platform[]).map((platform) => {
        const result = sources[platform];
        if (!result) return null;
        return (
          <div key={platform} className="mention-platform">
            <h3>{PLATFORM_LABELS[platform]}</h3>
            <p className="dim">Checked {istDateTime(Date.parse(result.checkedAt))} IST</p>
            {result.items.length ? (
              <ul className="mention-list">{result.items.map((item) => (
                <li key={item.url}>
                  <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
                  <span className={item.confirmed ? "mention-mint" : "dim"}>{item.confirmed ? "Mint match" : "Possible match"}{item.author ? ` · ${item.author}` : ""}</span>
                  <span className="dim">{item.publishedAt ? `Published ${istDateTime(Date.parse(item.publishedAt))} IST · ` : ""}First seen {istDateTime(Date.parse(item.firstSeenAt))} IST</span>
                </li>
              ))}</ul>
            ) : <p className="dim">No matching posts found in this search.</p>}
          </div>
        );
      }) : <p className="dim">No saved search yet.</p>}
    </section>
  );
}
