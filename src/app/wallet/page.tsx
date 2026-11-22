import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { compactUsd, fmtAge, fmtTime, shortAddress, signedPct } from "@/lib/format";
import { WALLET_FOLLOW_CONFIG as CFG } from "@/lib/walletFollow/config";
import { listWalletFollow, type WfView } from "@/lib/walletFollow/engine";
import { AutoRefresh } from "../signals/refresh";

export const dynamic = "force-dynamic";
export const metadata = { title: "Keel · Wallet follow" };

type Row = Record<string, unknown>;
const VIEWS: { key: WfView; label: string }[] = [
  { key: "passed", label: "Passed" },
  { key: "survivors", label: "Survivors" },
  { key: "candidates", label: "In pipeline" },
  { key: "rejected", label: "Rejected" },
  { key: "archived", label: `Archived <$${CFG.archiveBelowMcapUsd / 1000}k` },
  { key: "all", label: "All" },
];
const n = (v: unknown) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const tone = (v: number | null) => (v == null ? "" : v > 0 ? "pos" : v < 0 ? "neg" : "");
const sol = (v: unknown) => (n(v) == null ? "—" : `${n(v)!.toFixed(2)} SOL`);

async function load(view: WfView) {
  try {
    return { data: await listWalletFollow(await getDb(), view, 200), error: null as string | null };
  } catch (error) {
    console.error("[wallet-follow] page", error);
    return { data: null, error: "Couldn’t load wallet-follow data." };
  }
}

export default async function WalletPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const raw = typeof sp.view === "string" ? sp.view : "passed";
  const view = (VIEWS.some((v) => v.key === raw) ? raw : "passed") as WfView;
  const { data, error } = await load(view);
  const w = data?.wallets[0];
  const last = (w?.last_result ?? null) as Row | null;
  const counts = data?.counts ?? {};
  return (
    <div className="k-page">
      <AutoRefresh ms={60_000} />
      <header className="k-head">
        <div>
          <div className="k-brand"><Link href="/">Keel</Link> · Wallet follow</div>
          <h1>{(w?.label as string) ?? "Wallet"} buys</h1>
          <p className="k-sub">
            <a href={`https://gmgn.ai/sol/address/${String(w?.address ?? "")}`} target="_blank" rel="noreferrer">{shortAddress(String(w?.address ?? ""), 6, 6)}</a>
            {" "}· separate from Keel tokens. Archive &lt;${CFG.archiveBelowMcapUsd / 1000}k MC → size/repeat/hold gate → crowd → safety checks → Keel confidence.
            {w?.last_scan_at ? ` Last scan ${fmtTime(w.last_scan_at as string)} IST.` : " Not scanned yet."}
          </p>
        </div>
        <Link className="k-btn" href="/">Tokens</Link>
      </header>
      {error && <div className="k-note" role="alert">{error}</div>}
      <div className="k-stats">
        {(["passed", "survivors", "confluence", "candidate", "pending", "rejected", "archived"] as const).map((s) => (
          <div className="k-stat" key={s}><span>{s}</span><b>{counts[s] ?? 0}</b></div>
        ))}
        {last && <div className="k-stat"><span>Last tick</span><b>{String(last.buys ?? 0)} buys · {String(last.sells ?? 0)} sells</b></div>}
      </div>
      <div className="k-chips" style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "8px 0" }}>
        {VIEWS.map((v) => (
          <Link key={v.key} className={`k-btn${v.key === view ? " k-primary" : ""}`} href={`/wallet?view=${v.key}`}>{v.label}</Link>
        ))}
      </div>
      {data && (data.tokens.length
        ? <ul className="k-list">{data.tokens.map((t) => (view === "survivors" ? <SvItem key={`${t.wallet}:${t.mint}`} t={t} /> : <Item key={`${t.wallet}:${t.mint}`} t={t} />))}</ul>
        : <div className="k-empty">Nothing here yet. Scans run with every Keel poll (about every 10 minutes).</div>)}
      <p className="k-dim" style={{ marginTop: 12 }}>
        Exit plan: TP1 +{CFG.exitPlan.tp1Pct}–{CFG.exitPlan.tp1HighPct}%, TP2 +{CFG.exitPlan.tp2Pct}%, no 2x target · stop {CFG.exitPlan.stopPct}%, hard stop {CFG.exitPlan.hardStopPct}% · max hold 30m, stale after 60m. MEV flips (exit Quick-flip targets {CFG.flipTargetsPct.map((x) => `+${x}%`).join(" / ")}.lt;30s) ignored. He scalps (median hold ~3 min) — “Wallet exited” means he sold ≥{CFG.exitedFraction * 100}% of his bag. Entry MC is from his own fill price. Paper data only.
      </p>
    </div>
  );
}

function Item({ t }: { t: Row }) {
  const mint = String(t.mint);
  const gain = n(t.gain_pct);
  const dd = n(t.drawdown_pct);
  const labels = Array.isArray(t.labels) ? (t.labels as string[]) : [];
  const stage = t.archived ? "archived" : String(t.stage);
  return (
    <li className="k-card">
      <div className="k-card-top">
        <div className="k-sym">
          <span className={`k-pill ${stage}`}>{stage}</span>
          <a href={`https://gmgn.ai/sol/token/${mint}`} target="_blank" rel="noreferrer"><b>{(t.symbol as string) ?? shortAddress(mint)}</b></a>
        </div>
        <span className="k-dim">{t.first_buy_at ? `${fmtTime(t.first_buy_at as string).split(", ")[1] ?? ""} · ${fmtAge(t.first_buy_at as string)}` : ""}</span>
      </div>
      {t.reason ? <div className="k-reason">{String(t.reason)}</div> : null}
      <dl className="k-grid">
        <div><dt>His buy</dt><dd>{sol(t.first_buy_sol)}{Number(t.buy_count) > 1 ? ` · bag ${sol(t.total_buy_sol)}` : ""}</dd></div>
        <div><dt>MC entry → now</dt><dd>{compactUsd(n(t.entry_mcap_usd))} → {compactUsd(n(t.current_mcap_usd))}</dd></div>
        <div><dt>Gain / peak</dt><dd><span className={tone(gain)}>{signedPct(gain)}</span> / {signedPct(n(t.peak_gain_pct))}</dd></div>
        <div><dt>Peak MC · off peak</dt><dd>{compactUsd(n(t.peak_mcap_usd))} · {dd == null ? "—" : `${dd.toFixed(1)}%`}</dd></div>
        <div><dt>Conf · S/M/F</dt><dd>{n(t.confidence) ?? "—"} · {n(t.safety) ?? "—"}/{n(t.momentum) ?? "—"}/{n(t.flow) ?? "—"}</dd></div>
        <div><dt>Liq · buys 5m</dt><dd>{compactUsd(n(t.liq_usd))} · {n(t.buys_m5) ?? "—"}</dd></div>
      </dl>
      {labels.length > 0 && (
        <div className="k-tags" style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 6 }}>
          {labels.map((l) => <span key={l} className="k-tag">{l}</span>)}
        </div>
      )}
    </li>
  );
}

function SvItem({ t }: { t: Row }) {
  const mint = String(t.mint);
  const gain = n(t.sv_gain_pct);
  const labels = Array.isArray(t.sv_labels) ? (t.sv_labels as string[]) : [];
  const conf = n(t.sv_confidence);
  return (
    <li className="k-card">
      <div className="k-card-top">
        <div className="k-sym">
          <span className="k-pill">{conf != null && conf >= CFG.survivor.keelHighConfidence ? "Keel 80+" : "survivor"}</span>
          <a href={`https://gmgn.ai/sol/token/${mint}`} target="_blank" rel="noreferrer"><b>{(t.symbol as string) ?? shortAddress(mint)}</b></a>
        </div>
        <span className="k-dim">bought {t.first_buy_at ? fmtAge(t.first_buy_at as string) : "—"} · checked {t.sv_checked_at ? fmtAge(t.sv_checked_at as string) : "—"}</span>
      </div>
      <dl className="k-grid">
        <div><dt>His entry MC</dt><dd>{compactUsd(n(t.entry_mcap_usd))} · {sol(t.first_buy_sol)}</dd></div>
        <div><dt>MC now · peak</dt><dd>{compactUsd(n(t.sv_mcap_usd))} · {compactUsd(n(t.sv_peak_mcap_usd))}</dd></div>
        <div><dt>Since his buy</dt><dd className={tone(gain)}>{signedPct(gain)}</dd></div>
        <div><dt>Conf · S/M/F</dt><dd>{conf ?? "—"} · {n(t.sv_safety) ?? "—"}/{n(t.sv_momentum) ?? "—"}/{n(t.sv_flow) ?? "—"}</dd></div>
        <div><dt>Liq · buys 5m</dt><dd>{compactUsd(n(t.sv_liq_usd))} · {n(t.sv_buys_m5) ?? "—"}</dd></div>
        <div><dt>Gate · Keel</dt><dd>{String(t.stage)} · {t.keel_handoff ? `${String(t.keel_handoff)} (Sandwich)` : "not yet"}</dd></div>
      </dl>
      {labels.length > 0 && (
        <div className="k-tags" style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 6 }}>
          {labels.map((l) => <span key={l} className="k-tag">{l}</span>)}
        </div>
      )}
    </li>
  );
}
