import {FORECAST_ABSTENTION} from "@/lib/forecast/presentation-policy";
import Link from "next/link";
import "./forecast-card.css";

export function ForecastAbstention({mint}:{mint:string}){
 return <section className="keel-fc" aria-labelledby="forecast-withheld-title">
  <header className="keel-fc-head"><div><h2 id="forecast-withheld-title">{FORECAST_ABSTENTION.title}</h2><p className="keel-fc-sub">Research-only · no live probabilities</p></div><span className="keel-fc-pill" data-lvl="low">Unverified anchor</span></header>
  <p className="keel-fc-meta">{FORECAST_ABSTENTION.reason}</p><p className="keel-fc-meta">{FORECAST_ABSTENTION.note}</p>
  <Link prefetch={false} href={"/tokens/"+mint+"?view=evidence"}>Inspect stored evidence →</Link>
 </section>
}
