import { getDb } from "@/lib/db/index";
import { CONF_STEPS, confOf, loadCounts, loadList, loadPerformers, tabOf, type ConfStep, type Tab } from "@/lib/ui/data";
import { DN_FILTERS, DN_FILTER_LABEL, dnFilterOf, filterByDeepnets, type DnFilter } from "@/lib/ui/deepnets";
import { loadDeepnetsReviews } from "@/lib/ui/deepnets-data";
import { istTime } from "@/lib/ui/format";
import { Shell } from "@/components/ui/shell";
import { Chip } from "@/components/ui/bits";
import { Performers, TokenCards, TokenTable } from "@/components/ui/token-list";
import { loadMentionSummaries } from "@/lib/socials/mention-store";
import { loadSocials } from "@/lib/socials/store";
import { AutoRefresh } from "@/components/ui/auto-refresh";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Tokens" };

const TAB_LABEL: Record<Tab, string> = { all: "All tokens", locked: "Locked", intel: "Keel Intel" };
const TAB_NOTE: Record<Tab, string> = {
  all: "Latest 20 tokens Keel added, newest first. Confidence filter uses current confidence.",
  locked: "Latest 20 Conf80 locks, newest lock first. Confidence filter uses confidence at lock. Gain is since the lock MC.",
  intel: "Latest 20 Keel Intel entries, newest entry first. Confidence filter uses current confidence. Gain is since the lock MC, else the Intel entry MC.",
};

function href(tab: Tab, conf: ConfStep, view: "cards" | "table", dn: DnFilter) {
  const p = new URLSearchParams();
  if (tab !== "all") p.set("tab", tab);
  if (conf) p.set("conf", String(conf));
  if (view !== "cards") p.set("view", view);
  if (dn !== "any") p.set("dn", dn);
  const q = p.toString();
  return q ? `/keel?${q}` : "/keel";
}

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const tab = tabOf(sp.tab);
  const conf = confOf(sp.conf);
  const view = sp.view === "table" ? "table" : "cards";
  const dn = dnFilterOf(sp.dn);
  const db = await getDb();
  const [items, counts, performers] = await Promise.all([loadList(db, tab, conf), loadCounts(db, conf), loadPerformers(db)]);
  const reviews = await loadDeepnetsReviews(db, items.map((t) => t.mint));
  const shown = filterByDeepnets(items, reviews, dn);
  const mints = [...new Set([...shown, ...performers].map((item) => item.mint))];
  const [socials, mentions] = await Promise.all([loadSocials(db, mints), loadMentionSummaries(db, mints)]);
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  return (
    <Shell current="tokens" updatedAt={`${istTime(now)} IST`}>
      <AutoRefresh seconds={60} />
      <Performers items={performers} now={now} socials={socials} mentions={mentions} />
      <section className="list">
        <div className="toolbar">
          <div className="tabs" role="tablist">
            {(["all", "locked", "intel"] as Tab[]).map((t) => (
              <Chip key={t} href={href(t, conf, view, dn)} on={t === tab}>
                {TAB_LABEL[t]} <span className="cnt">{counts[t]}</span>
              </Chip>
            ))}
          </div>
          <div className="tools">
            <div className="seg" aria-label="Confidence">
              {CONF_STEPS.map((c) => (
                <Chip key={c} href={href(tab, c, view, dn)} on={c === conf}>{c === 0 ? "Any conf" : `${c}+`}</Chip>
              ))}
            </div>
            <div className="seg" aria-label="View">
              <Chip href={href(tab, conf, "cards", dn)} on={view === "cards"}>Cards</Chip>
              <Chip href={href(tab, conf, "table", dn)} on={view === "table"}>Table</Chip>
            </div>
            <div className="seg" aria-label="Deepnets">
              {DN_FILTERS.map((d) => (
                <Chip key={d} href={href(tab, conf, view, d)} on={d === dn}>{DN_FILTER_LABEL[d]}</Chip>
              ))}
            </div>
          </div>
        </div>
        <p className="note">{TAB_NOTE[tab]} Showing {shown.length} of {counts[tab]}{dn !== "any" ? " in this list" : ""}.</p>
        {shown.length === 0 ? (
          <div className="card empty">No tokens match this filter.</div>
        ) : view === "table" ? (
          <TokenTable items={shown} now={now} reviews={reviews} socials={socials} mentions={mentions} />
        ) : (
          <TokenCards items={shown} now={now} reviews={reviews} socials={socials} mentions={mentions} />
        )}
      </section>
    </Shell>
  );
}
