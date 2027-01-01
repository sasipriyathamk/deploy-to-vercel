import {TokenIdentity} from "@/components/ui/token-identity";
import Link from "next/link";
import { unstable_cache } from "next/cache";
import {
  Coins,
  LockKeyhole,
  Radar,
  Search,
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  Activity,
} from "lucide-react";
import { loadActivity } from "@/lib/ui/discovery";
import { getDb } from "@/lib/db/index";
import {
  CONF_STEPS,
  listPageOf,
  listScope,
  LIVE_FRESH_MS,
  confOf,
  loadCounts,
  loadList,
  loadPerformers,
  tabOf,
  type Tab,
  type ConfStep,
} from "@/lib/ui/data";
import { DN_FILTERS, DN_FILTER_LABEL, dnFilterOf, type DnFilter } from "@/lib/ui/deepnets";
import { loadDeepnetsReviews } from "@/lib/ui/deepnets-data";
import { quoteState } from "@/lib/ui/reading";
import { istTime } from "@/lib/ui/format";
import { Shell } from "@/components/ui/shell";
import { entryBandOf, ENTRY_BANDS, type EntryBand } from "@/lib/ui/entry-bands";
import { Chip, EntryBands } from "@/components/ui/bits";
import { Performers, TokenCards, TokenTable } from "@/components/ui/token-list";
import { loadMentionSummaries } from "@/lib/socials/mention-store";
import { loadSocials } from "@/lib/socials/store";

import { sql } from "drizzle-orm";
import { asRows } from "@/lib/db/rows";
import {ResearchDesk} from "@/components/phase3/research-desk";
import {loadResearchDesk,researchFilters} from "@/lib/ui/research-desk";
import {loadHeld,loadFomoFeed,pageOf} from "@/lib/ui/phase3";
import {Empty,Frame,Money,Pager,Stamp} from "@/components/phase3/workspace";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Live" };

const TAB_LABEL: Record<Tab, string> = {
  all: "All tokens",
  locked: "Locked",
  intel: "Keel Intel",
};
// Share global overview across filter combinations.
async function buildOverview() {
  const db = await getDb();
  const [counts, performers, bars] = await Promise.all([
    loadCounts(db, 0), loadPerformers(db), loadActivity(db).catch(() => null),
  ]);
  return { counts, performers, bars, overviewAt:Date.now() };
}
const overviewData = unstable_cache(buildOverview, ["keel-discovery-overview-v3-quote-time"], { revalidate: 20 });
// One cached bundle per filter combination: the page opens without running seven Neon queries, and every
// visitor within the window shares it. Stored quotes are served with their observed timestamp; no browser provider polling.
type PageArgs = [Tab, ConfStep, string, DnFilter, number, EntryBand];
async function buildPage([tab, conf, q, dn, page, mc]: PageArgs, freshOverview = false) {
  const db = await getDb();
  const [{ items: shown, total }, { counts, performers, bars, overviewAt }] = await Promise.all([
    loadList(db, tab, conf, q, dn, page, mc), freshOverview ? buildOverview() : overviewData(),
  ]);
  const mints = [...new Set([...shown, ...performers].map((item) => item.mint))];
  // Optional enrichment must not prevent a fresh market/list snapshot from being returned.
  const [rv,so,me,pr,fo] = await Promise.allSettled([
    loadDeepnetsReviews(db, shown.map((t) => t.mint)),
    loadSocials(db, mints),
    loadMentionSummaries(db, mints),
    mints.length ? db.execute(sql`SELECT mint,discovery_source,sniper_hold,sniper_promoted_at FROM tokens WHERE mint IN (${sql.join(mints.map(m=>sql`${m}`),sql`,`)}) LIMIT 100`).then(r=>asRows<{mint:string;discovery_source:string|null;sniper_hold:boolean;sniper_promoted_at:unknown}>(r)) : [],
    mints.length ? db.execute(sql`SELECT mint,fetched_at FROM fomo_cache WHERE mint IN (${sql.join(mints.map(m=>sql`${m}`),sql`,`)}) LIMIT 100`).then(r=>asRows<{mint:string;fetched_at:unknown}>(r)) : [],
  ]);
  const metadataDelayed=[rv,so,me,fo,pr].some(v=>v.status==="rejected");
  if(metadataDelayed)console.warn("[keel-home] optional enrichment unavailable");
  return { shown, total, counts, performers, bars, overviewAt, builtAt:Date.now(),metadataDelayed,
    provenance:pr.status==="fulfilled"?pr.value:[],fomo:fo.status==="fulfilled"?fo.value:[],reviews:rv.status==="fulfilled"?rv.value:{},socials:so.status==="fulfilled"?[...so.value.entries()]:[],mentions:me.status==="fulfilled"?me.value:{} };
}
const pageData = (...args: PageArgs) =>
  unstable_cache(
    () => withDbRetry(() => buildPage(args)),
    ["keel-home-v4-exact-filter-total", args[0], String(args[1]), args[2], args[3], String(args[4]), args[5]],
    { revalidate: 20 },
  )();

/** Neon connect/pool timeouts are brief; one retry usually succeeds. Other errors are not retried. */
function isDbConnectError(e: unknown): boolean {
  for (let cur = e, depth = 0; cur && depth < 4; depth++) {
    const msg = cur instanceof Error ? cur.message : String(cur);
    if (/timeout exceeded when trying to connect|connection timeout|Connection terminated|ECONNRESET|ETIMEDOUT/i.test(msg)) return true;
    cur = cur instanceof Error ? (cur.cause as unknown) : undefined;
  }
  return false;
}
async function withDbRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!isDbConnectError(e)) throw e;
    await new Promise((r) => setTimeout(r, 400));
    return fn();
  }
}
// A stored copy older than this is rebuilt during the request instead of being shown.
const MAX_SNAPSHOT_AGE_MS = 15 * 60_000;
async function loadPage(args: PageArgs) {
  let cached: Awaited<ReturnType<typeof buildPage>> | null = null;
  try {
    cached = await pageData(...args);
  } catch (e) {
    // No stored copy yet (or it could not be read): build directly below.
    console.warn("[keel-home] cached snapshot unavailable", e instanceof Error ? e.message : e);
  }
  if (cached && Date.now() - Math.min(cached.overviewAt, cached.builtAt) <= MAX_SNAPSHOT_AGE_MS)
    return { ...cached, socials: new Map(cached.socials) };
  try {
    // Bypass both caches so a stuck overview copy is rebuilt too.
    const fresh = await withDbRetry(() => buildPage(args, true));
    return { ...fresh, socials: new Map(fresh.socials) };
  } catch (e) {
    if (!cached) throw e;
    console.warn("[keel-home] rebuild of old snapshot failed", e instanceof Error ? e.message : e);
    return { ...cached, socials: new Map(cached.socials) };
  }
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  if(sp.lane==="research"){
    const filters=researchFilters(sp),data=await getDb().then(db=>loadResearchDesk(db)).catch(()=>null);
    return <ResearchDesk data={data} filters={filters} page={pageOf(sp.page)}/>;
  }
  if(sp.lane==="fomo"){
    const page=pageOf(sp.page),data=await getDb().then(db=>loadFomoFeed(db,page)).catch(()=>null);
    return <Frame title="FOMO evidence" eyebrow="Research" description="Two stored evidence datasets, not trade recommendations. A mint may appear in both; counts are separate page rows, never added as unique tokens. No provider request or eligibility change."><Link href="/" prefetch={false}>Back to Live feed</Link> · <Link href="/research/fomo" prefetch={false}>Refresh coverage</Link>{!data?<Empty>FOMO evidence unavailable.</Empty>:<>
      <p className="p3-muted">Stored snapshot as of <Stamp value={data.asOf}/>.</p>
      <section aria-label="Research watch receipts"><div className="sec-h"><h2>Research watch · 24h</h2><span className="dim">{data.research?data.research.rows.length+(data.research.rows.length===1?" row":" rows")+" on this page":"Unavailable"}</span></div><p className="p3-muted">Research attempts in the last 24 hours, including older tokens refreshed by the queue. Attempts need not succeed; publication and receipt times differ.</p>
      {!data.research?<Empty>Stored research-watch receipts unavailable.</Empty>:data.research.rows.length===0?<Empty>No research-watch rows on this page.</Empty>:<div className="p3-grid">{data.research.rows.map(r=><article key={r.mint} className="p3-panel"><div className="p3-row"><h2><TokenIdentity row={r}/></h2><span className="p3-tag">Research receipt</span></div><p>Recorded status: {r.status}</p><small>Attempt · <Stamp value={r.last_attempt_at}/><br/>Last success · <Stamp value={r.last_success_at}/><br/>Saved thesis count · {r.thesis_count==null?"Unknown":String(r.thesis_count)}<br/>Newest thesis · <Stamp value={r.newest_thesis_at}/></small><p><Link prefetch={false} href={"/tokens/"+r.mint+"?view=evidence"}>Open token evidence</Link></p></article>)}</div>}</section>
      <section aria-label="Cached FOMO receipts"><div className="sec-h"><h2>FOMO cache · 7d</h2><span className="dim">{data.cache?data.cache.rows.length+(data.cache.rows.length===1?" row":" rows")+" on this page":"Unavailable"}</span></div><p className="p3-muted">Stored cache receipt time only; not proof of successful current collection or unique coverage.</p>
      {!data.cache?<Empty>Stored FOMO cache unavailable.</Empty>:data.cache.rows.length===0?<Empty>No FOMO cache rows on this page.</Empty>:<div className="p3-grid">{data.cache.rows.map(r=><article key={r.mint} className="p3-panel"><div className="p3-row"><h2><TokenIdentity row={r}/></h2><span className="p3-tag">Cache receipt</span></div><small>Fetched · <Stamp value={r.fetched_at}/></small><p>{r.status?<Link prefetch={false} href={"/tokens/"+r.mint+"?view=evidence"}>Open token evidence</Link>:"Not in tracked token directory"}</p></article>)}</div>}</section>
      <p className="p3-muted">Page controls move both datasets independently through their respective ordered rows. One dataset may end before the other.</p><Pager path="/" page={page} more={data.more} params={{lane:"fomo"}}/>
    </>}</Frame>
  }
  if(sp.lane==="held"){
    const page=pageOf(sp.page),data=await getDb().then(db=>loadHeld(db,page)).catch(()=>null);
    return <Frame title="Legacy held backlog" eyebrow="Collection" description="Stored historical holds awaiting normal enrichment. Not ranked, not scored, not eligible merely because observed."><Link href="/" prefetch={false}>Back to Live feed</Link>{!data?<Empty>Hold records unavailable.</Empty>:<><div className="p3-grid">{data.rows.map(r=><Link key={r.mint} prefetch={false} className="p3-panel" href={"/tokens/"+r.mint}><h2><TokenIdentity row={r}/></h2><p>WATCH · prior hold, awaiting release</p><small>First seen <Stamp value={r.first_seen_at}/><br/>Last hold check <Stamp value={r.sniper_hold_checked_at}/><br/>Hold market cap <Money value={r.sniper_hold_mcap_usd}/></small></Link>)}</div>{!data.rows.length&&<Empty>No recorded held backlog.</Empty>}<Pager path="/" page={page} more={data.more} params={{lane:"held"}}/></>}</Frame>
  }
  const tab = tabOf(sp.tab);
  const conf = confOf(sp.conf);
  const view = sp.view === "cards" ? "cards" : "table";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const page = listPageOf(sp.page);
  const dn = dnFilterOf(sp.dn);
  const mc = entryBandOf(sp.mc);
  const { shown, total, counts, performers:cachedPerformers, bars, reviews, socials, mentions,overviewAt,builtAt,metadataDelayed,fomo,provenance } = await loadPage([tab, conf, q, dn, page, mc]);
  const now = Date.now();
  const performers=cachedPerformers.filter(t=>t.priceAt!=null&&t.priceAt<=now&&now-t.priceAt<=LIVE_FRESH_MS);
  const href = (patch: Record<string, string | number>) =>
    "/?" +
    new URLSearchParams({
      tab,
      conf: String(conf),
      view,
      dn,
      mc,
      q,
      page: "1",
      ...Object.fromEntries(
        Object.entries(patch).map(([k, v]) => [k, String(v)]),
      ),
    });
  const {pages,capped,accessible,outOfRange}=listScope(total,page);
  const activeFilters=Number(!!q)+Number(conf!==0)+Number(dn!=="any")+Number(mc!=="any");
  const unverifiedQuotes=shown.filter(t=>{const state=quoteState(t.mcap,t.priceTimeUnknown?null:t.priceAt,now);return state==="Missing quote"||state==="Time unverified"||state==="Stale quote"}).length;
  const provenanceByMint=Object.fromEntries(provenance.map(r=>[r.mint,[r.discovery_source||"Unknown source",r.sniper_hold?"Historical hold":r.sniper_promoted_at?"Released from hold":"No recorded hold"].join(" · ")]));
  const fomoByMint=Object.fromEntries(fomo.map(r=>[r.mint,String(r.fetched_at)]));
  return (
    <Shell current="tokens">



      <div className="k-discover keel-terminal">
      <div className="k-heading">
        <div className="terminal-heading"><span className="k-eyebrow">SOLANA / MARKET INTELLIGENCE</span><h1>Live feed</h1><span className="terminal-clock"><i aria-hidden/> Stored snapshot · {istTime(builtAt)} IST</span></div>
        <nav className="k-shortcuts" aria-label="Research workspaces">
          <Link prefetch={false} href="/?lane=research">Research desk</Link>
          <Link prefetch={false} href="/?lane=held">Held backlog</Link>
          <Link prefetch={false} href="/?lane=fomo">FOMO receipts</Link>
          <Link prefetch={false} href="/performance">Performance</Link>
        </nav>
        <p>New captures and locks, $5K+ or unpriced. Evidence for research, not trade recommendations. Real money OFF.</p>
      </div>
      {(now-Math.min(overviewAt,builtAt)>120_000||metadataDelayed)&&<p className="note" role="status">Stored dashboard snapshot {istTime(Math.min(overviewAt,builtAt))} IST. {now-Math.min(overviewAt,builtAt)>120_000?"Cached data delayed. ":""}{metadataDelayed?"Some optional metadata reads failed; missing fields are unknown.":""}</p>}
      <Link className="k-coverage-link" prefetch={false} href="/system#coverage"><span>Evidence &amp; coverage</span><small>{shown.length} on this page · {unverifiedQuotes} missing/stale/unverified quotes</small><span aria-hidden>›</span></Link>
      <section className="overview terminal-overview" aria-label="Discovery overview">
        {(
          [
            ["all", Coins],
            ["locked", LockKeyhole],
            ["intel", Radar],
          ] as const
        ).map(([key, Icon]) => (
          <Link
              prefetch={false}
            aria-current={tab===key?"page":undefined} href={href({ tab: key, conf: 0, dn: "any", mc: "any", q: "" })}
            className="metric"
            key={key}
          >
            <span>
              <Icon size={17} />
              {TAB_LABEL[key]}
            </span>
            <b>{counts[key].toLocaleString("en-US")}</b>
          </Link>
        ))}
        <div className="metric pulse">
          <span>
            <Activity size={17} />
            Enabled-wallet buy receipts <small>Received · last hour</small>
          </span>
          <div>
            <b>{bars ? bars.reduce((a, b) => a + b, 0) : "—"}</b>
            {bars && (
              <div
                className="bars"
                aria-label="Enabled-wallet buy receipts ingested in five-minute intervals"
              >
                {bars.map((n, i) => (
                  <i
                    key={i}
                    title={
                      (12 - i) * 5 +
                      "–" +
                      (11 - i) * 5 +
                      " min ago · " +
                      n +
                      " buy receipts"
                    }
                    style={{
                      height:
                        Math.max(5, (n * 100) / Math.max(1, ...bars)) + "%",
                      opacity: n ? 1 : 0.18,
                    }}
                  />
                ))}
              </div>
            )}
          </div>
          <small className="dim">As of {istTime(overviewAt)} IST · ingestion time, not trade time; delayed receipts may be included.</small>
        </div>
      </section>
      <section className="list discovery terminal-discovery" aria-label="Token results">
        <div className="terminal-filterbar">
        <div className="toolbar">
          <form className="finder" key={q} action="/" role="search">
            {Object.entries({ tab, conf, view, dn, mc }).map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={v} />
            ))}
            <Search size={16} />
            <input
              name="q"
              type="search"
              maxLength={100}
              defaultValue={q}
              placeholder="Symbol, name or mint"
              aria-label="Search tokens"
            />
            <button>Search</button>
          </form>
          <div className="seg">
            {(["table", "cards"] as const).map((v) => (
              <Chip key={v} on={view === v} href={href({ view: v })}>
                {v === "cards" ? "Cards" : "Table"}
              </Chip>
            ))}
          </div>
        </div>
        <details className="filters" open={activeFilters>0||undefined}>
          <summary>
            <SlidersHorizontal size={15} /> Filters <span className="terminal-filter-count">{activeFilters} active</span>{" "}
            <span>
              {conf ? conf + "+ confidence" : "Any confidence"} ·{" "}
              {DN_FILTER_LABEL[dn]} Deepnets · {ENTRY_BANDS.find(b => b.key === mc)?.label}
            </span>
          </summary>
          <div className="tools">
            <div className="seg" aria-label="Confidence">
              {CONF_STEPS.map((c) => (
                <Chip key={c} href={href({ conf: c })} on={c === conf}>
                  {c ? c + "+" : "Any conf"}
                </Chip>
              ))}
            </div>
            <div className="seg" aria-label="Deepnets">
              {DN_FILTERS.map((d) => (
                <Chip key={d} href={href({ dn: d })} on={dn === d}>
                  {DN_FILTER_LABEL[d]}
                </Chip>
              ))}
            </div>
          </div>
          <EntryBands value={mc} href={band => href({ mc: band })} />
        </details>
        </div>
        <div className="result-line">
          <span>
            <strong>{total.toLocaleString("en-US")} matches</strong> · {shown.length} displayed{capped&&` · first ${accessible.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} available across 100 pages`} ·{" "}
            {tab === "locked"
              ? "Filtered by confidence at lock"
              : "Current confidence"} · Sort applies to this page
          </span>
          {(q || dn !== "any" || mc !== "any" || conf !== 0) && (
            <Link prefetch={false} href={href({ q: "", dn: "any", mc: "any", conf: 0 })}>
              Clear filters
            </Link>
          )}
        </div>
        {shown.length === 0 ? (
          <div className="card empty">
            {outOfRange?<><p>No tokens on page {page}; {total.toLocaleString("en-US")} matches under the current filters.</p><Link prefetch={false} href={href({page:pages})}>Last available page</Link>{" · "}<Link prefetch={false} href={href({page:1})}>First page</Link></>:total>0?<><p>No tokens returned on this page, but {total.toLocaleString("en-US")} matches at the latest count.</p><Link prefetch={false} href={href({page:1})}>First page</Link></>:<><p>No tokens match the selected filters.</p><Link prefetch={false} href={href({page:1,q:"",dn:"any",mc:"any",conf:0})}>Reset list</Link></>}
          </div>
        ) : view === "table" ? (
          <TokenTable
            items={shown}
            now={now}
            reviews={reviews}
            socials={socials}
            mentions={mentions}
            lockConfidence={tab === "locked"} fomoByMint={fomoByMint} provenanceByMint={provenanceByMint}
          />
        ) : (
          <TokenCards
            items={shown}
            now={now}
            reviews={reviews}
            socials={socials}
            mentions={mentions}
            lockConfidence={tab === "locked"} fomoByMint={fomoByMint} provenanceByMint={provenanceByMint}
          />
        )}
        {pages > 1 && !outOfRange && (
          <nav className="pager" aria-label="Token pages">
            {page > 1 && (
              <Link prefetch={false} href={href({ page: page - 1 })}>
                <ChevronLeft size={16} />
                Previous
              </Link>
            )}
            <span>
              Page {page} of {pages}
            </span>
            {page < pages && (
              <Link prefetch={false} href={href({ page: page + 1 })}>
                Next
                <ChevronRight size={16} />
              </Link>
            )}
          </nav>
        )}
      </section>
      <div className="terminal-secondary">      <details className="leaders">
        <summary>
          Above stored lock{" "}
          <span>
            {performers.slice(0, 3).map((t) => (
              <span key={t.mint}>
                {t.symbol} <b>{t.nowX?.toFixed(2)}×</b>
              </span>
            ))}
          </span>
        </summary>
        <Performers
          items={performers}
          now={now}
          socials={socials}
          mentions={mentions}
        />
      </details>
      <details className="filters"><summary>Specialized views · retained during migration</summary><div className="tools">{[["/fresh","Fresh"],["/diamond","Diamond"],["/pumpfomo","FOMO"],["/omega","Omega"],["/agent","Agent"],["/desk","Trader desk"],["/degen","Activity"],["/chankeel","Directory"],["/v1","V1"],["/v01","V0.1 archive"]].map(([path,label])=><Chip key={path} href={path} on={false}>{label}</Chip>)}</div><p className="dim">These original views remain while their evidence is consolidated. They are not part of the new read-only render guarantee.</p></details>
</div>
      <p className="terminal-note">WATCH is an observation label. STRONG awaits validation. Stored gain and peak ratios are not executable returns.</p>
      </div>
    </Shell>
  );
}
