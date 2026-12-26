import { useState } from "react";
import { clock, money } from "@/lib/desk/model";
import type { daily } from "@/lib/desk/evidence";
import s from "./desk.module.css";
type Rows = Awaited<ReturnType<typeof daily>>;
export default function DayReplay({ date }: { date: string }) {
  const [data, set] = useState<{ at: number; rows: Rows } | null>(null),
    [status, update] = useState("");
  async function load() {
    update("Loading…");
    try {
      const res = await fetch("/api/desk/replay?day=" + date);
      if (!res.ok) throw Error();
      set(await res.json());
      update("");
    } catch {
      update("Retry replay");
    }
  }
  const rows = data?.rows ?? [];
  const fraction = (hits: number, total: number) =>
    total ? hits + "/" + total : "unresolved";
  const phases = new Set(rows.map((r) => r.phase));
  return (
    <div className={s.replay}>
      <button
        disabled={status === "Loading…"}
        onClick={() => (data ? set(null) : void load())}
        aria-expanded={!!data}
      >
        {status || (data ? "Close replay" : "Replay +2h")}
      </button>
      {data && (
        <>
          <p>
            {rows.length} ledger and current locks · As of {clock(data.at)} IST
            · Phase at 2h after lock. Next 6h from the last observed MC at that
            point. First +50% before −30% and any 2× are separate tests.
          </p>
          <small>
            Gaps over 30 min stop unresolved tests. Pending, sparse and excluded
            rows stay out of denominators. Observations only.
          </small>
          {[...phases].map((phase) => {
            const group = rows.filter((r) => r.phase === phase);
            const resolved = group.filter((r) =>
              ["+50%", "−30%", "Neither"].includes(r.result),
            );
            const doubles = group.filter((r) =>
              ["Yes", "No"].includes(r.double),
            );
            return (
              <details key={phase}>
                <summary>
                  {phase} · {group.length}{" "}
                  {group.length === 1 ? "token" : "tokens"}
                  {group[0].result !== "Excluded" && (
                    <>
                      {" "}
                      · +50% first{" "}
                      {fraction(
                        resolved.filter((r) => r.result === "+50%").length,
                        resolved.length,
                      )}{" "}
                      · 2×{" "}
                      {fraction(
                        doubles.filter((r) => r.double === "Yes").length,
                        doubles.length,
                      )}
                    </>
                  )}
                </summary>
                {group.map((r) => (
                  <div key={r.mint}>
                    {r.phase === "Ledger only" ? (
                      <span>{r.mint.slice(0, 8)} · archived</span>
                    ) : (
                      <a
                        href={"/tokens/" + r.mint}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {r.symbol} · {r.mint.slice(0, 6)} ↗
                      </a>
                    )}
                    <span>
                      {r.base == null ? (
                        r.result
                      ) : (
                        <>
                          {money(r.base)} · {r.result} · 2× {r.double}
                        </>
                      )}
                    </span>
                  </div>
                ))}
              </details>
            );
          })}
        </>
      )}
    </div>
  );
}
