"use client";

import { useState } from "react";
import type { PlayNote } from "@/lib/playground/model";
import { istDateTime } from "@/lib/ui/format";

const PASS_KEY = "keel_write_passcode";
const LOCAL_KEY = "keel.playground.notes.v1";
const TOPICS = ["conf/score", "safety", "momentum", "flow", "smart/KOL", "entry", "exit", "wallet behaviour", "other"] as const;
const TAGS = ["scam", "good", "watch"] as const;

type Draft = { body: string; topic: string; tag: string };

const empty = (): Draft => ({ body: "", topic: "", tag: "" });

function readLocal(): PlayNote[] {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { notes?: PlayNote[] };
    return Array.isArray(parsed.notes) ? parsed.notes : [];
  } catch {
    return [];
  }
}

function writeLocal(notes: PlayNote[]) {
  localStorage.setItem(LOCAL_KEY, JSON.stringify({ notes }));
}

export function NotesPad({
  title,
  hint,
  notes,
  scope,
  mint,
  pass,
  localMode,
  onPass,
  onLocalMode,
  onChange,
}: {
  title: string;
  hint: string;
  notes: PlayNote[];
  scope: "token" | "board";
  mint: string | null;
  pass: string;
  localMode: boolean;
  onPass: (value: string) => void;
  onLocalMode: () => void;
  onChange: (notes: PlayNote[]) => void;
}) {
  const mine = notes.filter((n) => n.scope === scope && (scope === "board" ? true : n.mint === mint));
  const [draft, setDraft] = useState<Draft>(empty);
  const [editing, setEditing] = useState<number | null>(null);
  const [edit, setEdit] = useState<Draft>(empty);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState<number | null>(null);

  async function send(method: "POST" | "PATCH" | "DELETE", body: Record<string, unknown>): Promise<PlayNote | "local" | "deleted" | null> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (pass.trim()) headers["x-keel-passcode"] = pass.trim();
    const res = await fetch("/api/playground/notes", { method, headers, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({})) as { note?: PlayNote; error?: string; passcode?: boolean; deleted?: boolean };
    if (res.status === 401 && data.passcode) {
      setErr("Enter the write passcode to save.");
      return null;
    }
    if (res.status === 503) return "local";
    if (!res.ok) {
      setErr(data.error || "Could not save the note.");
      return null;
    }
    if (pass.trim()) {
      try { sessionStorage.setItem(PASS_KEY, pass.trim()); } catch { /* ignore */ }
    }
    if (method === "DELETE") return "deleted";
    return data.note ?? null;
  }

  async function add() {
    const body = draft.body.trim();
    if (!body) { setErr("Write what you saw."); return; }
    setBusy(true);
    setErr(null);
    const payload = { scope, mint, body, topic: draft.topic || null, tag: draft.tag || null };
    if (localMode) {
      const note: PlayNote = { id: -Date.now(), scope, mint, body, topic: draft.topic || null, tag: draft.tag || null, createdAt: Date.now(), updatedAt: Date.now() };
      const next = [note, ...notes];
      onChange(next);
      writeLocal(readLocal().concat(note));
      setDraft(empty());
      setBusy(false);
      return;
    }
    const saved = await send("POST", payload);
    setBusy(false);
    if (saved === "local") {
      onLocalMode();
      const note: PlayNote = { id: -Date.now(), scope, mint, body, topic: draft.topic || null, tag: draft.tag || null, createdAt: Date.now(), updatedAt: Date.now() };
      const locals = readLocal().concat(note);
      writeLocal(locals);
      onChange([note, ...notes]);
      setErr("Writes are off on this server. This note stays in this browser. Export it if you want a copy.");
      setDraft(empty());
      return;
    }
    if (saved && saved !== "deleted") {
      onChange([saved, ...notes]);
      setDraft(empty());
    }
  }

  async function saveEdit(id: number) {
    const body = edit.body.trim();
    if (!body) { setErr("Write what you saw."); return; }
    setBusy(true);
    setErr(null);
    if (localMode || id < 0) {
      const next = notes.map((n) => n.id === id ? { ...n, body, topic: edit.topic || null, tag: edit.tag || null, updatedAt: Date.now() } : n);
      onChange(next);
      if (id < 0) writeLocal(readLocal().map((n) => n.id === id ? next.find((x) => x.id === id)! : n));
      setEditing(null);
      setBusy(false);
      return;
    }
    const saved = await send("PATCH", { id, body, topic: edit.topic || null, tag: edit.tag || null });
    setBusy(false);
    if (saved && saved !== "local" && saved !== "deleted") {
      onChange(notes.map((n) => n.id === id ? saved : n));
      setEditing(null);
    } else if (saved === "local") {
      setErr("Writes are off on this server, so this edit was not stored.");
    }
  }

  async function remove(id: number) {
    if (armed !== id) { setArmed(id); return; }
    setBusy(true);
    setErr(null);
    if (localMode || id < 0) {
      onChange(notes.filter((n) => n.id !== id));
      writeLocal(readLocal().filter((n) => n.id !== id));
      setArmed(null);
      setBusy(false);
      return;
    }
    const saved = await send("DELETE", { id });
    setBusy(false);
    if (saved === "deleted") onChange(notes.filter((n) => n.id !== id));
    setArmed(null);
  }

  return (
    <section className="pg-notes">
      <header>
        <h3>{title}</h3>
        <p>{hint}</p>
      </header>
      <label className="pg-pass">
        Write passcode
        <input type="password" value={pass} autoComplete="current-password" onChange={(e) => onPass(e.target.value)} />
      </label>
      {localMode ? <p className="pg-local">Notes are in this browser only. The server has writes turned off.</p> : null}
      <ul>
        {mine.map((n) => (
          <li key={n.id}>
            {editing === n.id ? (
              <NoteForm value={edit} onChange={setEdit} onSubmit={() => void saveEdit(n.id)} submit="Save" busy={busy} />
            ) : (
              <>
                <p>{n.body}</p>
                <footer>
                  <span>{[n.topic, n.tag].filter(Boolean).join(" · ") || "note"}</span>
                  <span>{istDateTime(n.updatedAt)} IST</span>
                  <button type="button" onClick={() => { setEditing(n.id); setEdit({ body: n.body, topic: n.topic ?? "", tag: n.tag ?? "" }); }}>Edit</button>
                  <button type="button" onClick={() => void remove(n.id)}>{armed === n.id ? "Confirm delete" : "Delete"}</button>
                </footer>
              </>
            )}
          </li>
        ))}
        {mine.length === 0 ? <li className="dim">Nothing written here yet.</li> : null}
      </ul>
      <NoteForm value={draft} onChange={setDraft} onSubmit={() => void add()} submit="Add note" busy={busy} />
      {err ? <p className="pg-err" role="alert">{err}</p> : null}
    </section>
  );
}

function NoteForm({ value, onChange, onSubmit, submit, busy }: { value: Draft; onChange: (d: Draft) => void; onSubmit: () => void; submit: string; busy: boolean }) {
  return (
    <form
      className="pg-note-form"
      onSubmit={(e) => { e.preventDefault(); onSubmit(); }}
    >
      <textarea value={value.body} rows={3} maxLength={4000} placeholder="What did you see?" onChange={(e) => onChange({ ...value, body: e.target.value })} />
      <div>
        <label>
          Topic
          <select value={value.topic} onChange={(e) => onChange({ ...value, topic: e.target.value })}>
            <option value="">—</option>
            {TOPICS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label>
          Tag
          <select value={value.tag} onChange={(e) => onChange({ ...value, tag: e.target.value })}>
            <option value="">—</option>
            {TAGS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <button type="submit" disabled={busy}>{submit}</button>
      </div>
    </form>
  );
}

export function downloadNotes(notes: PlayNote[]) {
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), notes }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "keel-playground-notes.json";
  a.click();
  URL.revokeObjectURL(url);
}

export function parseNoteFile(text: string): { scope: "token" | "board"; mint: string | null; body: string; topic: string | null; tag: string | null }[] {
  const parsed = JSON.parse(text) as { notes?: unknown };
  if (!Array.isArray(parsed.notes)) return [];
  return parsed.notes.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const n = item as Record<string, unknown>;
    const body = typeof n.body === "string" ? n.body.trim() : "";
    if (!body) return [];
    const scope = n.scope === "board" ? "board" : "token";
    const mint = scope === "token" && typeof n.mint === "string" ? n.mint : null;
    if (scope === "token" && !mint) return [];
    return [{
      scope,
      mint,
      body,
      topic: typeof n.topic === "string" ? n.topic : null,
      tag: typeof n.tag === "string" ? n.tag : null,
    }];
  });
}
