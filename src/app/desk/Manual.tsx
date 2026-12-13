import { useState } from "react";
import {
  deep,
  finalScore,
  fmt,
  progress,
  clock,
  type Token,
  type Notes,
  type Review,
  type Status,
} from "@/lib/desk/model";
import s from "./desk.module.css";
export default function Manual({
  t,
  saved,
  story,
}: {
  t: Token;
  saved: (r: Review) => void;
  story: string;
}) {
  const [history, archive] = useState<
    {
      revision: number;
      stamp: number;
      score: string | null;
      status: string;
      reason: string;
      lesson: string;
    }[]
  >([]);
  const [key, pass] = useState(""),
    [r, set] = useState<Notes | null>(null),
    [message, say] = useState(""),
    [busy, working] = useState(false);
  async function submit() {
    working(true);
    say("");
    try {
      const res = await fetch("/api/desk/manual/" + t.mint, {
        headers: { "x-keel-passcode": key, "Content-Type": "application/json" },
        method: r ? "POST" : "GET",
        body: r ? JSON.stringify(r) : undefined,
        cache: "no-store",
      });
      if (!res.ok) {
        say(
          res.status === 409
            ? "Review changed. Copy your edits and reopen."
            : res.status === 401
              ? "Check your passcode."
              : res.status === 503
                ? "Writes are disabled."
                : "Check all fields and try again.",
        );
        return;
      }
      const data = await res.json();
      if (r) {
        const next = { ...r, ...data };
        set(next);
        saved(next);
        say("Review saved.");
      } else {
        const { history, ...notes } = data;
        archive(history ?? []);
        set(notes);
      }
    } catch {
      say("Connection failed. Retry when online.");
    } finally {
      working(false);
    }
  }
  const patch = (v: Partial<Notes>) => {
    if (r) set({ ...r, ...v });
    say("");
  };
  return (
    <form
      className={s.form}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {!r ? (
        <label>
          Keel write passcode
          <input
            type="password"
            autoComplete="off"
            value={key}
            required
            onChange={(e) => pass(e.target.value)}
          />
        </label>
      ) : (
        <>
          <div className={s.scores}>
            <span>
              Auto<b>{fmt(t.auto)}</b>
            </span>
            <span>
              Manual<b>{fmt(r.manual)}</b>
            </span>
            <span>
              Final<b>{fmt(finalScore(t.auto, r))}</b>
            </span>
          </div>
          <p>
            Checklist · {progress(r)}/4 <progress value={progress(r)} max={4} />
          </p>
          <div className={s.tabs}>
            {(["safetyChecked", "thesisChecked", "socialChecked"] as const).map(
              (k, i) => (
                <label key={k}>
                  <input
                    type="checkbox"
                    checked={r[k]}
                    onChange={(e) => patch({ [k]: e.target.checked })}
                  />
                  {["Safety", "Thesis", "Social"][i]}
                </label>
              ),
            )}
            <label>
              <input type="checkbox" disabled checked={r.manual != null} />
              Score set
            </label>
          </div>
          {(["social", "fomo"] as const).map((k, i) => {
            const text = i ? "fomoText" : "socialNotes";
            return (
              <div key={k}>
                <label>
                  {i ? "FOMO thesis" : "Social research"} · {r[k] ?? "Unscored"}
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={r[k] ?? 0}
                    onChange={(e) => patch({ [k]: +e.target.value })}
                  />
                </label>
                <input
                  type="number"
                  aria-label={k + " score"}
                  min="0"
                  max="100"
                  placeholder="Score 0–100"
                  value={r[k] ?? ""}
                  onChange={(e) =>
                    patch({
                      [k]: e.target.value === "" ? null : +e.target.value,
                    })
                  }
                />
                <textarea
                  aria-label={text}
                  placeholder={i ? "Write your thesis" : "Sources and notes"}
                  maxLength={3000}
                  value={r[text]}
                  onChange={(e) => patch({ [text]: e.target.value })}
                />
                {i === 1 && story && !r.fomoText && (
                  <button
                    type="button"
                    onClick={() => patch({ fomoText: story.slice(0, 3000) })}
                  >
                    Use saved AI draft
                  </button>
                )}
              </div>
            );
          })}
          <label>
            Deepnets Intel wallets · score {fmt(deep(r.intel))}
            <input
              type="number"
              min="0"
              max="1000000"
              value={r.intel ?? ""}
              onChange={(e) =>
                patch({ intel: e.target.value === "" ? null : +e.target.value })
              }
            />
          </label>
          <textarea
            aria-label="Deepnets notes"
            placeholder="Deepnets notes"
            value={r.deepnetsNotes}
            maxLength={3000}
            onChange={(e) => patch({ deepnetsNotes: e.target.value })}
          />
          <label>
            Manual score
            <input
              type="number"
              min="0"
              max="100"
              required={r.status === "Reviewed"}
              value={r.manual ?? ""}
              onChange={(e) =>
                patch({
                  manual: e.target.value === "" ? null : +e.target.value,
                })
              }
            />
          </label>
          <label>
            One-line reason
            <input
              maxLength={220}
              required={r.manual != null}
              value={r.reason}
              onChange={(e) => patch({ reason: e.target.value })}
            />
          </label>
          <label>
            Review status
            <select
              value={r.status}
              onChange={(e) => patch({ status: e.target.value as Status })}
            >
              {["Unreviewed", "Reviewed", "Needs follow-up"].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <label>
            Lesson learned
            <textarea
              value={r.lesson}
              maxLength={3000}
              onChange={(e) => patch({ lesson: e.target.value })}
            />
          </label>
          <label>
            Public editor alias
            <input
              required
              maxLength={60}
              value={r.editor}
              onChange={(e) => patch({ editor: e.target.value })}
            />
          </label>
          <small>
            Scores, checks, status and alias are public. Notes require the
            passcode.
          </small>
        </>
      )}
      {!!history.length && (
        <details>
          <summary>Saved reviews at open · last {history.length}</summary>
          {history.map((h) => (
            <p key={h.revision}>
              {clock(h.stamp)} IST · {h.status} · {h.score ?? "Unscored"}
              <br />
              {h.reason} {h.lesson}
            </p>
          ))}
        </details>
      )}
      <button className={s.action} disabled={busy}>
        {r ? "Save review" : "Unlock review"}
      </button>
      <output>{message}</output>
      {r?.updated && <small>Saved {clock(r.updated)} IST</small>}
    </form>
  );
}
