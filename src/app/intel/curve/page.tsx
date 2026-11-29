import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { loadCurveWatch, MAIN_WALLET, type CurveRow } from "@/lib/curve/watch";
import { gmgnUrl, istStamp, mc } from "@/lib/intel/format";
import "../intel.css";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Curve Watch · Keel Intel" };
export const viewport = { themeColor: "#07090d", width: "device-width", initialScale: 1, viewportFit: "cover" } as const;

const tone = (v: number | null) => (v == null ? "c-na" : v >= 85 ? "c-hi" : v >= 77 ? "c-good" : v >= 70 ? "c-ok" : "c-lo");

function Row({ r }: { r: CurveRow }) {
  return (
    <li className="kc-row">
      <div className="kc-top">
        <span className="kc-sym">{r.s}{r.n && r.n !== r.s ? <em>{r.n}</em> : null}</span>
        <b className={`kc-conf ${tone(r.cf)}`}>{r.cf != null ? Math.round(r.cf) : "—"}</b>
      </div>
      <div className="kc-tags">
        {r.tags.includes("meteora77") ? <span className="kc-tag m">Meteora 77+</span> : null}
        {r.tags.includes("main") ? <span className="kc-tag w">Main wallet buy</span> : null}
        {r.locked ? <span className="kc-tag l">Conf80 lock</span> : null}
        {r.state === "migrated" || r.state === "unknown" ? null : <span className="kc-tag s on">Not graduated</span>}
      </div>
      <div className="kc-meta">
        {r.buyAt ? <span title="Approximate: the main wallet's own price per token x supply x SOL price"><label>MC at buy</label>{r.buyMc != null ? `≈ ${mc(r.buyMc)}` : "—"}</span> : r.seenMc != null ? <span><label>MC when seen</label>{mc(r.seenMc)}</span> : null}
        <span><label>Now MC</label>{mc(r.mc)}</span>
        <span><label>{r.buyAt ? (r.buys > 1 ? `Buys (${r.buys})` : "Bought") : "Seen"}</label>{r.buyAt ? istStamp(r.lastBuyAt ?? r.buyAt) : r.seenAt ? istStamp(r.seenAt) : "—"}</span>
        <a className="kc-go" href={gmgnUrl(r.m)} target="_blank" rel="noopener noreferrer" aria-label={`${r.s} on GMGN`}>GMGN ↗</a>
      </div>
    </li>
  );
}

export default async function CurveWatchPage() {
  const db = await getDb();
  const rows = await loadCurveWatch(db);
  const a = rows.filter((r) => r.tags.includes("meteora77"));
  const b = rows.filter((r) => r.tags.includes("main"));
  return (
    <div className="ki-root">
      <div className="ki-wrap">
        <header className="ki-head">
          <div>
            <h1>Curve Watch</h1>
            <p>Tokens still on their launch curve. No alerts, view only.</p>
          </div>
          <nav className="ki-nav" aria-label="Main"><Link href="/intel">Keel Intel</Link><Link href="/">Tokens</Link><a href="/locks">Locks</a></nav>
        </header>
        <section className="kc-sec">
          <h2>Meteora 77+ <b>{a.length}</b></h2>
          <p>On the Meteora virtual curve (not migrated) with Keel conf 77+ or a Conf80 lock.</p>
          {a.length ? <ul className="kc-list">{a.map((r) => <Row key={r.m} r={r} />)}</ul> : <p className="ki-empty">None right now.</p>}
        </section>
        <section className="kc-sec">
          <h2>Main wallet buy <b>{b.length}</b></h2>
          <p>Real buys by {MAIN_WALLET.slice(0, 6)}…{MAIN_WALLET.slice(-4)} made on a launch curve (pump.fun, Meteora DBC, LaunchLab), before the token migrated.</p>
          {b.length ? <ul className="kc-list">{b.map((r) => <Row key={r.m} r={r} />)}</ul> : <p className="ki-empty">None yet.</p>}
        </section>
      </div>
    </div>
  );
}
