"use client";
import { useCallback, useEffect, useState } from "react";
import { keelWrite } from "@/lib/write-client";

type NoteFile = { id: number; mime: string; bytes: number };
type Note = { id: number; body: string; verified: boolean; tag: string | null; topic: string | null; createdAt: number; updatedAt: number; files: NoteFile[] };
type Draft = { body: string; verified: boolean; tag: string; topic: string; files: File[] };

const TOPICS = ["conf/score", "safety", "momentum", "flow", "smart/KOL", "entry", "exit", "wallet behaviour", "other"];
const TAGS = ["scam", "good", "watch"];
const MAX = 4 * 1024 * 1024;
const ist = (t: number) => new Date(t).toLocaleString("en-IN", { timeZone: "Asia/Calcutta", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) + " IST";

/** Shrink a big screenshot in the browser so it fits the 4 MB upload cap (Vercel caps request bodies at 4.5 MB). */
async function fit(file: File): Promise<Blob> {
  if (file.size <= MAX) return file;
  const bmp = await createImageBitmap(file);
  for (const [w, q] of [[2400, 0.85], [1800, 0.8], [1400, 0.75], [1000, 0.7]] as const) {
    const s = Math.min(1, w / bmp.width);
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * s);
    c.height = Math.round(bmp.height * s);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const b = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", q));
    if (b && b.size <= MAX) return b;
  }
  throw new Error("Image too large even after shrinking.");
}

async function err(res: Response): Promise<string> {
  const b = await res.json().catch(() => ({}));
  return (b as { error?: string }).error ?? `HTTP ${res.status}`;
}

function Editor({ init, onSave, onCancel, busy }: { init?: Partial<Note>; onSave: (v: Draft) => void; onCancel?: () => void; busy: boolean }) {
  const [body, setBody] = useState(init?.body ?? "");
  const [verified, setVerified] = useState(init?.verified ?? false);
  const [tag, setTag] = useState(init?.tag ?? "");
  const [topic, setTopic] = useState(init?.topic ?? "");
  const [files, setFiles] = useState<File[]>([]);
  return (
    <div className="kn-form">
      <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="What did you observe?" rows={3} maxLength={4000} />
      <div className="kn-row">
        <label className="kn-check"><input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} /> Verified fact</label>
        <select value={topic} onChange={(e) => setTopic(e.target.value)} aria-label="Topic"><option value="">Topic…</option>{TOPICS.map((t) => <option key={t} value={t}>{t}</option>)}</select>
        <input list="kn-tags" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="Tag (scam / good / watch)" maxLength={24} />
        <datalist id="kn-tags">{TAGS.map((t) => <option key={t} value={t} />)}</datalist>
      </div>
      <div className="kn-row">
        <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={(e) => setFiles([...(e.target.files ?? [])])} />
        <span className="kn-grow" />
        {onCancel ? <button type="button" className="wr-btn" onClick={onCancel} disabled={busy}>Cancel</button> : null}
        <button type="button" className="wr-btn kn-primary" disabled={busy || !body.trim()} onClick={() => onSave({ body, verified, tag, topic, files })}>{busy ? "Saving…" : init?.id ? "Save" : "Add note"}</button>
      </div>
    </div>
  );
}

/** Notes on a wallet or a token. Display only: nothing in Keel reads them for scoring, Keelo or wallet polling. */
export function NotesPanel({ type, target }: { type: "wallet" | "token"; target: string }) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [big, setBig] = useState<number | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/notes?type=${type}&target=${encodeURIComponent(target)}`, { cache: "no-store" });
    if (res.ok) setNotes(await res.json());
    else setMsg(await err(res));
  }, [type, target]);
  useEffect(() => {
    let alive = true;
    fetch(`/api/notes?type=${type}&target=${encodeURIComponent(target)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: Note[]) => { if (alive) setNotes(d); })
      .catch((e: Error) => { if (alive) setMsg(e.message); });
    return () => { alive = false; };
  }, [type, target]);

  const upload = async (noteId: number, files: File[]) => {
    for (const f of files) {
      const fd = new FormData();
      fd.set("note", String(noteId));
      fd.set("file", await fit(f), f.name);
      const res = await keelWrite("/api/notes/files", { method: "POST", body: fd });
      if (!res.ok) throw new Error(`${f.name}: ${await err(res)}`);
    }
  };
  const act = async (f: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try { await f(); await load(); } catch (e) { setMsg(e instanceof Error ? e.message : "Failed"); } finally { setBusy(false); }
  };
  const create = (v: Draft) => act(async () => {
    const res = await keelWrite("/api/notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type, id: target, body: v.body, verified: v.verified, tag: v.tag, topic: v.topic }) });
    if (!res.ok) throw new Error(await err(res));
    const n = (await res.json()) as Note;
    await upload(n.id, v.files);
  });
  const save = (id: number, v: Draft) => act(async () => {
    const res = await keelWrite(`/api/notes?id=${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: v.body, verified: v.verified, tag: v.tag, topic: v.topic }) });
    if (!res.ok) throw new Error(await err(res));
    await upload(id, v.files);
    setEditing(null);
  });
  const remove = (id: number) => { if (window.confirm("Delete this note and its screenshots?")) void act(async () => { const r = await keelWrite(`/api/notes?id=${id}`, { method: "DELETE" }); if (!r.ok) throw new Error(await err(r)); }); };
  const removeFile = (id: number) => { if (window.confirm("Delete this screenshot?")) void act(async () => { const r = await keelWrite(`/api/notes/files/${id}`, { method: "DELETE" }); if (!r.ok) throw new Error(await err(r)); }); };

  const shown = (notes ?? []).filter((n) => !onlyVerified || n.verified);
  return (
    <section className="ko-sec kn">
      <div className="kn-head">
        <h2>Your notes ({notes?.length ?? "…"})</h2>
        <label className="kn-check"><input type="checkbox" checked={onlyVerified} onChange={(e) => setOnlyVerified(e.target.checked)} /> Verified facts only</label>
      </div>
      <p className="wr-note" style={{ marginTop: 0 }}>Your own notes. Keel never uses them for scoring, Keelo or turning wallets off. Saving asks for the Keel passcode once per device.</p>
      <Editor key={notes?.length ?? 0} onSave={create} busy={busy} />
      {msg ? <p className="dn" style={{ fontSize: "0.8rem" }}>{msg}</p> : null}
      <div className="kn-list">
        {shown.map((n) => editing === n.id ? (
          <Editor key={n.id} init={n} busy={busy} onCancel={() => setEditing(null)} onSave={(v) => save(n.id, v)} />
        ) : (
          <article key={n.id} className="kn-note">
            <div className="kn-meta">
              {n.verified ? <span className="kn-badge v">Verified fact</span> : null}
              {n.topic ? <span className="ko-tag">{n.topic}</span> : null}
              {n.tag ? <span className={`ko-tag kn-tag-${n.tag}`}>{n.tag}</span> : null}
              <span className="wr-dim">{ist(n.createdAt)}{n.updatedAt - n.createdAt > 5000 ? ` · edited ${ist(n.updatedAt)}` : ""}</span>
              <span className="kn-grow" />
              <button type="button" className="kn-link" onClick={() => setEditing(n.id)} disabled={busy}>Edit</button>
              <button type="button" className="kn-link dn" onClick={() => remove(n.id)} disabled={busy}>Delete</button>
            </div>
            <p className="kn-body">{n.body}</p>
            {n.files.length ? <div className="kn-thumbs">{n.files.map((f) => (
              <span key={f.id} className="kn-thumb">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/notes/files/${f.id}`} alt="screenshot" loading="lazy" onClick={() => setBig(f.id)} />
                <button type="button" className="kn-x" onClick={() => removeFile(f.id)} aria-label="Delete screenshot">×</button>
              </span>))}</div> : null}
          </article>
        ))}
        {notes && shown.length === 0 ? <div className="ko-empty">No notes yet.</div> : null}
      </div>
      {big != null ? (
        <div className="kn-modal" onClick={() => setBig(null)} role="dialog">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/notes/files/${big}`} alt="screenshot full size" />
        </div>
      ) : null}
    </section>
  );
}
