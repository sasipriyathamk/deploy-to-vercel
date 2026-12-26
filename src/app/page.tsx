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
  LIST_LIMIT,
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
import { istTime } from "@/lib/ui/format";
import { Shell } from "@/components/ui/shell";
import { entryBandOf, ENTRY_BANDS, type EntryBand } from "@/lib/ui/entry-bands";
import { Chip, EntryBands } from "@/components/ui/bits";
import { Performers, TokenCards, TokenTable } from "@/components/ui/token-list";
import { loadMentionSummaries } from "@/lib/socials/mention-store";
import { loadSocials } from "@/lib/socials/store";
import { AutoRefresh } from "@/components/ui/auto-refresh";
import { LivePoller } from "@/components/ui/live";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Tokens" };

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
// visitor within the window shares it. Live prices come from the browser, so this can stay a little stale.
type PageArgs = [Tab, ConfStep, string, DnFilter, number, EntryBand];
async function buildPage([tab, conf, q, dn, page, mc]: PageArgs, freshOverview = false) {
  const db = await getDb();
  const [{ items: shown, total }, { counts, performers, bars, overviewAt }] = await Promise.all([
    loadList(db, tab, conf, q, dn, page, mc), freshOverview ? buildOverview() : overviewData(),
  ]);
  const mints = [...new Set([...shown, ...performers].map((item) => item.mint))];
  // Optional enrichment must not prevent a fresh market/list snapshot from being returned.
  const [rv,so,me] = await Promise.allSettled([
    loadDeepnetsReviews(db, shown.map((t) => t.mint)),
    loadSocials(db, mints),
    loadMentionSummaries(db, mints),
  ]);
  const metadataDelayed=[rv,so,me].some(v=>v.status==="rejected");
  if(metadataDelayed)console.warn("[keel-home] optional enrichment unavailable");
  return { shown, total, counts, performers, bars, overviewAt, builtAt:Date.now(),metadataDelayed,
    reviews:rv.status==="fulfilled"?rv.value:{},socials:so.status==="fulfilled"?[...so.value.entries()]:[],mentions:me.status==="fulfilled"?me.value:{} };
}
const pageData = (...args: PageArgs) =>
  unstable_cache(
    () => withDbRetry(() => buildPage(args)),
    ["keel-home-v3-quote-time", args[0], String(args[1]), args[2], args[3], String(args[4]), args[5]],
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
  const tab = tabOf(sp.tab);
  const conf = confOf(sp.conf);
  const view = sp.view === "cards" ? "cards" : "table";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const page = Math.max(1, Math.min(100000, Math.floor(Number(sp.page) || 1)));
  const dn = dnFilterOf(sp.dn);
  const mc = entryBandOf(sp.mc);
  const { shown, total, counts, performers:cachedPerformers, bars, reviews, socials, mentions,overviewAt,builtAt,metadataDelayed } = await loadPage([tab, conf, q, dn, page, mc]);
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
      ...Object.fromEntries(
        Object.entries(patch).map(([k, v]) => [k, String(v)]),
      ),
    });
  const pages = Math.ceil(total / LIST_LIMIT);
  const liveMints = [...shown, ...performers]
    .filter((t) => t.lock && t.basis === "lock")
    .map((t) => t.mint);
  return (
    <Shell current="tokens" updatedAt={`${istTime(now)} IST`}>
      <AutoRefresh seconds={120} />
      <LivePoller mints={liveMints} />

      <div className="page-h intro">
        <h1>Token discovery</h1>
        <p>Tokens bought by the Solana wallets you track. Discovery hides tokens below $5K; Review retains their historical outcomes.</p>
      </div>
      {(now-Math.min(overviewAt,builtAt)>120_000||metadataDelayed)&&<p className="note" role="status">Stored dashboard snapshot {istTime(Math.min(overviewAt,builtAt))} IST. {now-Math.min(overviewAt,builtAt)>120_000?"Cached data delayed. ":""}{metadataDelayed?"Some optional metadata reads failed; missing fields are unknown.":""}</p>}
      <section className="overview" aria-label="Discovery overview">
        {(
          [
            ["all", Coins],
            ["locked", LockKeyhole],
            ["intel", Radar],
          ] as const
        ).map(([key, Icon]) => (
          <Link
              prefetch={false}
            href={href({ tab: key, conf: 0, dn: "any", mc: "any", q: "" })}
            className="metric"
            key={key}
          >
            <span>
              <Icon size={17} />
              {TAB_LABEL[key]}{key === "locked" ? " · visible" : ""}
            </span>
            <b>{counts[key].toLocaleString("en-US")}</b>
          </Link>
        ))}
        <div className="metric pulse">
          <span>
            <Activity size={17} />
            Wallet buys <small>Last hour</small>
          </span>
          <div>
            <b>{bars ? bars.reduce((a, b) => a + b, 0) : "—"}</b>
            {bars && (
              <div
                className="bars"
                aria-label="Buys received in five-minute intervals"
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
                      " buys"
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
        </div>
      </section>
      <details className="leaders">
        <summary>
          Running now{" "}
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
      <section className="list discovery">
        <div className="toolbar">
          <div className="tabs">
            {(["all", "locked", "intel"] as Tab[]).map((t) => (
              <Chip key={t} href={href({ tab: t })} on={tab === t}>
                {TAB_LABEL[t]}
              </Chip>
            ))}
          </div>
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
        <details className="filters">
          <summary>
            <SlidersHorizontal size={15} /> Filters{" "}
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
        <div className="result-line">
          <span>
            {total.toLocaleString("en-US")} matches ·{" "}
            {tab === "locked"
              ? "Filtered by confidence at lock"
              : "Current confidence"}
          </span>
          {(q || dn !== "any" || mc !== "any" || conf !== 0) && (
            <Link prefetch={false} href={href({ q: "", dn: "any", mc: "any", conf: 0 })}>
              Clear filters
            </Link>
          )}
        </div>
        {shown.length === 0 ? (
          <div className="card empty">
            No tokens on this page.
            <Link prefetch={false} href={href({ page: 1, q: "", dn: "any", mc: "any", conf: 0 })}>
              Reset list
            </Link>
          </div>
        ) : view === "table" ? (
          <TokenTable
            items={shown}
            now={now}
            reviews={reviews}
            socials={socials}
            mentions={mentions}
            lockConfidence={tab === "locked"}
          />
        ) : (
          <TokenCards
            items={shown}
            now={now}
            reviews={reviews}
            socials={socials}
            mentions={mentions}
            lockConfidence={tab === "locked"}
          />
        )}
        {pages > 1 && (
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
    </Shell>
  );
}
