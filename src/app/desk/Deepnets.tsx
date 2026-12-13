import { useState } from "react";
import { dnScore, type DN } from "@/lib/desk/quality";
import { fmt, type Token } from "@/lib/desk/model";
import { DN_STATUSES, DN_FILTER_LABEL } from "@/lib/ui/deepnets";
import s from "./desk.module.css";
export default function Deepnets({
  t,
  passcode,
  onSave,
}: {
  t: Token;
  passcode: string;
  onSave: (d: DN) => void;
}) {
  const [status, choose] = useState<DN["status"] | null>(null),
    [share, amount] = useState(""),
    [safe, check] = useState(""),
    [busy, wait] = useState(false),
    [msg, say] = useState("");
  const draft = status
    ? {
        status,
        walletSupplyPct:
          status === "clean" || !share
            ? null
            : Math.round(Number(share) * 10) / 10,
        safeLiquidity: safe === "" ? null : safe === "yes",
      }
    : null;
  const valid =
    draft &&
    draft.safeLiquidity != null &&
    (draft.status === "clean" ||
      (draft.walletSupplyPct != null &&
        Number(share) >= 0 &&
        Number(share) <= 100));
  async function save() {
    if (!valid || busy) return;
    wait(true);
    try {
      const res = await fetch("/api/deepnets-reviews", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-keel-passcode": passcode,
        },
        body: JSON.stringify({ ...draft, mint: t.mint }),
      });
      const data = await res.json();
      if ((res.ok || res.status === 409) && data.review) {
        const { status, walletSupplyPct, safeLiquidity } = data.review;
        onSave({ status, walletSupplyPct, safeLiquidity });
        say(res.ok ? "Deepnets saved." : "Existing review loaded.");
      } else say("Could not save. Check the passcode and values.");
    } catch {
      say("Connection failed. Retry when online.");
    } finally {
      wait(false);
    }
  }
  return (
    <section className={s.path}>
      <strong>
        Deepnets · {t.dn ? DN_FILTER_LABEL[t.dn.status] : "Manual check"}
      </strong>
      {t.dn ? (
        <p>
          {fmt(dnScore(t.dn))} / 100 ·{" "}
          {t.dn.safeLiquidity === true
            ? "Liquidity marked safe"
            : t.dn.safeLiquidity === false
              ? "Unsafe liquidity"
              : "Liquidity unverified"}
          {t.dn.walletSupplyPct != null &&
            " · " + fmt(t.dn.walletSupplyPct) + "% supply"}
        </p>
      ) : (
        <>
          <div className={s.tabs}>
            {DN_STATUSES.map((x) => (
              <button
                type="button"
                key={x}
                onClick={() => choose(x)}
                aria-pressed={status === x}
              >
                {DN_FILTER_LABEL[x]}
              </button>
            ))}
          </div>
          {status && status !== "clean" && (
            <label>
              Flagged supply %
              <input
                type="number"
                step="any"
                min="0"
                max="100"
                value={share}
                onChange={(e) => amount(e.target.value)}
              />
            </label>
          )}
          <label>
            Liquidity
            <select value={safe} onChange={(e) => check(e.target.value)}>
              <option value="">Select</option>
              <option value="yes">Safe</option>
              <option value="no">Unsafe</option>
            </select>
          </label>
          <p>
            {valid ? fmt(dnScore(draft)) + " / 100 · " : ""}One-time entry
            shared with Keel. Saved separately from notes.
          </p>
          <button
            type="button"
            disabled={busy || !valid}
            onClick={() => void save()}
          >
            Save Deepnets
          </button>
        </>
      )}
      <output>{msg}</output>
    </section>
  );
}
