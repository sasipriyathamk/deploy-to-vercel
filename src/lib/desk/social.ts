import { sql } from "drizzle-orm";
import { asDate, asJson } from "@/lib/db/rows";

// Reuse the story query. Read the latest report and the last one actually
// available at first lock. A post's publication time cannot establish that.
export function researchSql(mint: string, start: string, since: string, asOf: string) {
  return sql`with selected as (
 (select id,fetched_at,sources from social_reports where mint=${mint} and fetched_at between ${since}::timestamptz and ${asOf}::timestamptz order by fetched_at desc,id desc limit 1)
 union
 (select id,fetched_at,sources from social_reports where mint=${mint} and fetched_at between ${since}::timestamptz and least(${start}::timestamptz,${asOf}::timestamptz) order by fetched_at desc,id desc limit 1)
 )
 select t.confidence,t.confidence_reasons,t.score_breakdown,
 (select jsonb_agg(jsonb_build_object('at',x->'at','text',left(x->>'text',220)) order by ord) from fomo_cache f cross join lateral (
 select x,ord from jsonb_array_elements(case when jsonb_typeof(f.body->'items')='array' then f.body->'items' else '[]'::jsonb end) with ordinality v(x,ord) limit 20
 ) retained where f.mint='thesis2:'||${mint} and f.body->>'v'='2' and f.fetched_at between ${since}::timestamptz and ${asOf}::timestamptz) theses,
 (select left(text,4000) from token_ai_story where mint=${mint} and created_at between ${since}::timestamptz and ${asOf}::timestamptz order by created_at desc limit 1) text,
 (select jsonb_agg(jsonb_build_object('at',r.fetched_at,
 'searched',exists(select 1 from jsonb_array_elements(r.sources) s where s->>'source'='X search (mint)' and s->>'state'='ok'),
 'posts',(select jsonb_agg(jsonb_build_object('id',p.post_id,'url',p.url,'author',p.author,'class',p.class,'ticker',p.ticker_only,'exact',p.text ~ ('(^|[^1-9A-HJ-NP-Za-km-z])' || ${mint} || '($|[^1-9A-HJ-NP-Za-km-z])')) order by p.id) from
 (select id,post_id,url,author,class,ticker_only,text from social_posts where report_id=r.id and platform='x' order by id limit 201) p)
 ) order by r.fetched_at desc,r.id desc) from selected r) reports from (values (1)) seed(k) left join tokens t on t.mint=${mint} LIMIT 1`;
}
type Post = {
  id: string | null;
  url: string | null;
  author: string | null;
  class: string;
  ticker: boolean;
  exact: boolean | null;
};
type Report = { at: string; searched: boolean; posts: Post[] | null };
export function socialEvidence(raw: unknown, lock: number) {
  const rows = asJson<Report[]>(raw) ?? [];
  return rows.flatMap((r) => {
    const at = asDate(r.at)?.getTime();
    if (!at) return [];
    const seen = new Set<string>(),
      authors = new Set<string>(),
      links: string[] = [];
    let ticker = 0,
      flagged = 0,
      exact = 0;
    const posts = r.posts ?? [];
    for (const p of posts.slice(0,200)) {
      const status = p.url?.match(
        /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(?:[\w]+|i\/web)\/status\/(\d+)(?:[/?#]|$)/i,
      )?.[1];
      const id = status ?? p.id;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      if (!p.exact) {
        if (p.ticker) ticker++;
        continue;
      }
      exact++;
      if (p.class === "spam" || p.class === "shill") flagged++;
      const author = p.author?.trim().replace(/^@/, "").toLowerCase();
      if (author) authors.add(author);
      if (status && links.length < 3)
        links.push("https://x.com/i/web/status/" + status);
    }
    return [
      {
        at,
        pre: at <= lock,
        searched: r.searched,
        sampleN: Math.min(posts.length,200),
        capped: posts.length>200,
        exact,
        authors: authors.size,
        flagged,
        ticker,
        links,
      },
    ];
  });
}
