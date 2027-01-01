import { guardedSocialFetch } from "./provider-admission";
/**
 * One manual social-research fetch. Display only: it never writes confidence, locks, Intel or alerts.
 * Each source fails on its own. The report is saved either way, with the error on the card.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asRows } from "@/lib/db/rows";
import { HttpError } from "@/lib/http";
import { loadThesisLog, type Thesis } from "@/lib/fomo/theses";
import { normalizeMentions, searchMentions } from "@/lib/socials/monid";
import type { Platform } from "@/lib/socials/mentions";
import { loadSocial } from "@/lib/socials/store";
import { twitterHandle } from "@/lib/socials/parse";
import { buildNarrative, validateRepositories, type NarrativeInput } from "./narrative";
import { readPump } from "./pump";
import { searchWebWithFallback } from "./tavily";
import { logAiUsage } from "@/lib/ai/usage-log";
import { writeSocialStory } from "./ai";
import { judgePosts } from "./classify";
import { crowdHeat, firstRealAt, type FomoScoreInput, type ProfileFlags } from "./heat";
import { engagementMismatch, linkReferenced, publicHttps, readPublicPage, telegramChannel, tickerQuery, type ProjectRef } from "./links";
import { monidPaidFallbackEnabled, runMonid, telegramPostsCall, telegramSearchCall, userAboutCall, xProfileCall, xSearchCall, xSearchFallbackCall, xTweetsCall } from "./monid";
import { parsePosts, parseRecentTweets, parseUserAbout, parseXProfile, type RecentTweet, type UserAbout, type XProfile } from "./parse";
import { loadSocialReport, reserveFetch, saveReport } from "./store";
import type { LinkMatch, RawPost, SocialProfileView, SocialReportView, SourceNote } from "./types";

type FetchOpts = { fetchImpl?: typeof fetch; now?: number; includePump?: boolean; includeTavily?: boolean };

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "error";
  return message.replace(/bearer\s+\S+/gi, "bearer [redacted]").replace(/[A-Za-z0-9_-]{30,}/g, "[redacted]").slice(0, 180);
}

function note(notes: SourceNote[], source: string, state: SourceNote["state"], detail: string) {
  notes.push({ source, state, detail });
}

function xUrl(post: RawPost): RawPost {
  if (post.platform === "x" && !post.url && /^\d+$/.test(post.id) && post.author) {
    return { ...post, url: `https://x.com/${post.author}/status/${post.id}` };
  }
  return post;
}

function markCrowd(posts: RawPost[], project: ProjectRef): RawPost[] {
  return posts.map((post) => ({ ...xUrl(post), tickerOnly: !(post.text.includes(project.mint) || (project.handle && post.text.toLowerCase().split(/[^a-z0-9_@]+/).includes("@"+project.handle.toLowerCase()))) }));
}

async function freePosts(key: string, platform: Platform, mint: string, token: { name: string | null; symbol: string | null }, fetchImpl: typeof fetch): Promise<RawPost[]> {
  const output = await searchMentions(key, platform, mint, 25_000, fetchImpl);
  const seenAt = new Date().toISOString();
  return normalizeMentions(output, platform, { mint, name: token.name, symbol: token.symbol }, seenAt).map((item) => ({
    platform,
    id: item.url,
    url: item.url,
    author: item.author ?? "",
    followers: null,
    text: item.title,
    publishedAt: item.publishedAt ? Date.parse(item.publishedAt) : null,
    likes: null,
    replies: null,
    reposts: null,
    quotes: null,
    views: null,
    tickerOnly: !item.confirmed,
  }));
}

function fomoInput(items: Thesis[], total: number | null, beforeLock: number): FomoScoreInput {
  return {
    count: Math.max(total ?? 0, items.length),
    authors: new Set(items.map((item) => item.handle)).size,
    likes: items.reduce((sum, item) => sum + (item.likes || 0), 0),
    beforeLock,
  };
}

function blankProfile(kind: SocialProfileView["kind"], linkMatch: LinkMatch, extra: Partial<SocialProfileView> = {}): SocialProfileView {
  return {
    kind, handle: null, url: null, followers: null, bio: null, joinedAt: null, usernameChanges: null,
    verified: null, country: null, linkMatch, redFlags: [], error: null, ...extra,
  };
}

export async function fetchSocialResearch(db: AppDb, key: string, mint: string, options: FetchOpts = {}): Promise<SocialReportView> {
  const fetchImpl = options.fetchImpl ?? guardedSocialFetch(db);
  const [token] = asRows<{ mint: string; name: string | null; symbol: string | null; locked_at: unknown }>(await db.execute(sql`
    SELECT t.mint, t.name, t.symbol, c.locked_at
    FROM tokens t LEFT JOIN conf80_locks c ON c.mint = t.mint
    WHERE t.mint = ${mint}
  `));
  if (!token) throw new HttpError(404, "Token not found.");
  await reserveFetch(db, mint);

  const social = await loadSocial(db, mint).catch(() => null);
  const handle = twitterHandle(social?.twitterHandle ?? social?.twitterUrl);
  const telegram = telegramChannel(social?.telegram);
  const website = publicHttps(social?.website);
  const project: ProjectRef = { mint, name: token.name, symbol: token.symbol, handle };
  const lockAt = asDate(token.locked_at)?.getTime() ?? null;
  const notes: SourceNote[] = [];
  const posts: RawPost[] = [];
  const narrativeInputs: NarrativeInput[] = [];
  let monidCost = 0;
  const addCost = (cost: number) => {
    if (cost > 0) monidCost += cost;
  };

  const allowPaidMonid = monidPaidFallbackEnabled();
  const findX = async (query: string, source: string) => {
    try {
      return await runMonid(key, xSearchCall(query), fetchImpl);
    } catch (error) {
      if (!allowPaidMonid) throw error;
      note(notes, source + " primary", "error", `${safeError(error)}; trying alternate provider`);
      return runMonid(key, xSearchFallbackCall(query), fetchImpl);
    }
  };
  const xMint = findX(mint, "X search (mint)").then((result) => {
    addCost(result.costUsd);
    const found = markCrowd(parsePosts(result.output, "x", true), project);
    note(notes, "X search (mint)", "ok", `${found.length} posts`);
    posts.push(...found);
  }).catch((error) => note(notes, "X search (mint)", "error", safeError(error)));

  const ticker = tickerQuery(token.symbol);
  const xTicker = ticker
    ? findX(ticker, "X search (ticker)").then((result) => {
      addCost(result.costUsd);
      const found = markCrowd(parsePosts(result.output, "x", true), project);
      const unverified = found.filter((post) => post.tickerOnly).length;
      note(notes, "X search (ticker)", "ok", `${found.length} posts, ${unverified} ticker-only`);
      posts.push(...found);
    }).catch((error) => note(notes, "X search (ticker)", "error", safeError(error)))
    : Promise.resolve(note(notes, "X search (ticker)", "skipped", "No ticker to search."));

  const freePlatforms: Platform[] = ["reddit", "youtube"];
  if (process.env.MONID_TIKTOK_ENABLED === "1") freePlatforms.push("tiktok");
  else note(notes, "TikTok", "skipped", "TikTok search is off.");
  const free = freePlatforms.map((platform) => freePosts(key, platform, mint, token, fetchImpl).then((found) => {
    note(notes, platform === "youtube" ? "YouTube" : platform === "reddit" ? "Reddit" : "TikTok", "ok", `${found.length} posts`);
    posts.push(...found);
  }).catch((error) => note(notes, platform === "youtube" ? "YouTube" : platform === "reddit" ? "Reddit" : "TikTok", "error", safeError(error))));

  const got: {
    about: UserAbout | null;
    profile: XProfile | null;
    tweets: RecentTweet[];
    channelPosts: RawPost[];
    siteText: string | null;
    fomo: FomoScoreInput;
    fomoLines: string[];
  } = { about: null, profile: null, tweets: [], channelPosts: [], siteText: null, fomo: { count: 0, authors: 0, likes: 0, beforeLock: 0 }, fomoLines: [] };
  const linkedX = handle
    ? Promise.all([
      allowPaidMonid
        ? runMonid(key, userAboutCall(handle), fetchImpl).then((result) => {
          addCost(result.costUsd);
          got.about = parseUserAbout(result.output);
          note(notes, "X account about", got.about ? "ok" : "error", got.about ? `${got.about.usernameChanges ?? "unknown"} username changes` : "Unrecognized profile.");
        }).catch((error) => note(notes, "X account about", "error", safeError(error)))
        : Promise.resolve(note(notes, "X account about", "skipped", "Paid Monid disabled (using $0 free X profile).")),
      runMonid(key, xProfileCall(handle), fetchImpl).then((result) => {
        addCost(result.costUsd);
        got.profile = parseXProfile(result.output);
        note(notes, "X profile", got.profile ? "ok" : "error", got.profile ? `${got.profile.followers ?? "unknown"} followers ($0 free)` : "Unrecognized profile.");
      }).catch((error) => note(notes, "X profile", "error", safeError(error))),
      allowPaidMonid
        ? runMonid(key, xTweetsCall(handle), fetchImpl).then((result) => {
          addCost(result.costUsd);
          got.tweets = parseRecentTweets(result.output);
          note(notes, "X recent posts", "ok", `${got.tweets.length} posts`);
        }).catch((error) => note(notes, "X recent posts", "error", safeError(error)))
        : Promise.resolve(note(notes, "X recent posts", "skipped", "Paid Monid disabled ($0 free mode).")),
    ])
    : Promise.resolve(note(notes, "Linked X", "skipped", "No linked X on this token."));

  const linkedTg = telegram.channel && allowPaidMonid
    ? runMonid(key, telegramPostsCall(telegram.channel), fetchImpl).then((result) => {
      addCost(result.costUsd);
      got.channelPosts = parsePosts(result.output, "telegram", false).map((post) => ({
        ...post,
        author: post.author || telegram.channel!,
        url: post.url || (post.id ? `https://t.me/${telegram.channel}/${post.id}` : null),
        tickerOnly: !post.text.includes(project.mint),
      }));
      note(notes, "Telegram channel", got.channelPosts.length ? "ok" : "ok", got.channelPosts.length ? `${got.channelPosts.length} posts` : "Channel has no posts.");
      posts.push(...got.channelPosts);
    }).catch((error) => note(notes, "Telegram channel", "error", safeError(error)))
    : Promise.resolve(note(notes, "Telegram channel", "skipped", telegram.unreadable ? "The Telegram link is an invite, so its posts were not read." : "No linked Telegram on this token."));

  const tgSearch = allowPaidMonid ? runMonid(key, telegramSearchCall(mint), fetchImpl, 40_000).then((result) => {
    addCost(result.costUsd);
    const found = markCrowd(parsePosts(result.output, "telegram", true), project);
    note(notes, "Telegram search", "ok", `${found.length} posts`);
    posts.push(...found);
  }).catch((error) => note(notes, "Telegram search", "error", safeError(error))) : Promise.resolve(note(notes, "Telegram search", "skipped", "Paid Monid disabled ($0 free mode)."));

  const site = website
    ? readPublicPage(website, fetchImpl).then((text) => {
      got.siteText = text;
      note(notes, "Website", text == null ? "error" : "ok", text == null ? "Could not read the site." : "Read the linked site.");
    })
    : Promise.resolve(note(notes, "Website", "skipped", social?.website ? "The website is not a public https link." : "No linked website on this token."));

  const fomoJob = loadThesisLog(db, mint, lockAt).then((result) => {
    if (!result.ok) {
      note(notes, "FOMO", result.reason==="queue_only"?"skipped":"error", result.reason==="queue_only"?"Waiting for scheduled FOMO receipt.":"Theses could not be loaded.");
      return;
    }
    const before = result.log.preLock?.fetched ?? (lockAt == null ? 0 : result.log.items.filter((item) => item.at <= lockAt).length);
    got.fomo = fomoInput(result.log.items, result.log.total, before);
    narrativeInputs.push(...result.log.items.map(item=>({source:"FOMO",id:item.id,author:item.handle,text:item.text,at:item.at,mcap:item.mcap})));
    got.fomoLines = result.log.items.slice(0, 12).map((item) => `@${item.handle} ${item.likes} likes: ${item.text.slice(0, 160)}`);
    note(notes, "FOMO", "ok", `${got.fomo.count} theses, ${result.log.items.length} fetched${result.stale ? ", stale" : ""}`);
  }).catch(() => note(notes, "FOMO", "error", "Theses could not be loaded."));

  const pumpKey = process.env.PUMPFOMO_API_KEY?.trim();
  const pumpJob = options.includePump && pumpKey ? readPump(pumpKey,mint,"callouts",fetchImpl,true,options.fetchImpl?undefined:db).then(result=>{
    if(result.error){note(notes,"PumpFOMO callouts","error",result.error);return;}
    const envelope=result.data as {data?:{callouts?:unknown[];nextPageToken?:unknown}} | null;
    const rows=envelope?.data?.callouts;
    if(!Array.isArray(rows)){note(notes,"PumpFOMO callouts","error","Unrecognized callout response.");return;}
    for(const raw of rows.slice(0,100)){
      if(!raw || typeof raw!=="object")continue;
      const r=raw as Record<string,unknown>;
      if(typeof r.thesis!=="string" || !r.thesis.trim())continue;
      const author=r.author as {username?:string;userId?:string}|undefined;
      narrativeInputs.push({source:"PumpFOMO",id:String(r.calloutId??r.id??r.thesis),author:String(r.userId??author?.userId??author?.username??"unknown"),text:r.thesis,at:typeof r.createdAt==="number"?r.createdAt:null,mcap:typeof r.marketCap==="number"?r.marketCap:null,claims:r.factCheck??null});
    }
    note(notes,"PumpFOMO callouts","ok",rows.length+" returned; cost "+(result.cost??"unknown")+" credits; latest page only.");
  }).catch(error=>note(notes,"PumpFOMO callouts","error",safeError(error))) : Promise.resolve(note(notes,"PumpFOMO callouts","skipped",options.includePump?"Provider not configured.":"Optional paid callouts not requested."));
  const exaKey = process.env.EXA_API_KEY?.trim();
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  await Promise.all([xMint, xTicker, ...free, linkedX, linkedTg, tgSearch, site, fomoJob, pumpJob]);
  const xPostCount = posts.filter((p) => p.platform === "x").length;
  const shouldRunWeb = Boolean(options.includeTavily || (xPostCount === 0 && (exaKey || tavilyKey)));
  const webSearch = shouldRunWeb
    ? await searchWebWithFallback(exaKey, tavilyKey, mint, fetchImpl).then((result) => {
      note(notes, "Web search (Exa/Tavily)", result.state, result.detail);
      return result;
    })
    : undefined;
  if (!shouldRunWeb) note(notes, "Web search (Exa/Tavily)", "skipped", "Optional web search not requested.");

  const xText = [got.profile?.bio, got.profile?.website, got.profile?.location, got.profile?.name, ...got.tweets.map((tweet) => tweet.text)].filter(Boolean).join("\n");
  const xMatch: LinkMatch = !handle ? "none" : !xText ? "unknown" : linkReferenced(xText, project) ? "match" : "mismatch";
  const tgMatch: LinkMatch = telegram.unreadable ? "unreadable" : !telegram.channel ? "none" : notes.some((item) => item.source === "Telegram channel" && item.state === "error") ? "unknown" : got.channelPosts.length === 0 ? "empty" : got.channelPosts.some((post) => linkReferenced(post.text, project)) ? "match" : "mismatch";
  const siteMatch: LinkMatch = !social?.website ? "none" : !website || got.siteText == null ? "unknown" : linkReferenced(got.siteText, project) ? "match" : "mismatch";
  const flags: ProfileFlags = {
    manyUsernameChanges: (got.about?.usernameChanges ?? 0) >= 3,
    engagementMismatch: engagementMismatch(got.profile?.followers ?? null, got.tweets),
    linkMismatch: xMatch === "mismatch" || tgMatch === "mismatch" || siteMatch === "mismatch",
    emptyTelegram: tgMatch === "empty",
  };
  const xFlags = [
    flags.manyUsernameChanges ? `Username changed ${got.about?.usernameChanges} times.` : "",
    flags.engagementMismatch ? "1,000+ followers and no engagement on recent posts." : "",
    xMatch === "mismatch" ? "Bio and recent posts do not mention this mint or ticker." : "",
  ].filter(Boolean);
  const profiles: SocialProfileView[] = [
    blankProfile("x", xMatch, {
      handle, url: handle ? `https://x.com/${handle}` : null, followers: got.profile?.followers ?? null, bio: got.profile?.bio ?? null,
      joinedAt: got.profile?.joinedAt ?? null, usernameChanges: got.about?.usernameChanges ?? null,
      verified: got.about?.verified ?? got.profile?.verified ?? null, country: got.about?.country ?? null, redFlags: xFlags,
      error: notes.filter((item) => item.state === "error" && item.source.startsWith("X ") && item.source !== "X search (mint)" && item.source !== "X search (ticker)" && !item.source.startsWith("X search (")).map((item) => `${item.source}: ${item.detail}`).join(" ") || null,
    }),
    blankProfile("telegram", tgMatch, {
      handle: telegram.channel, url: telegram.channel ? `https://t.me/${telegram.channel}` : social?.telegram ?? null,
      redFlags: tgMatch === "empty" ? ["Linked Telegram has no posts."] : tgMatch === "mismatch" ? ["Channel posts do not mention this mint or ticker."] : [],
      error: notes.find((item) => item.source === "Telegram channel" && item.state === "error")?.detail ?? null,
    }),
    blankProfile("website", siteMatch, {
      url: social?.website ?? null,
      redFlags: siteMatch === "mismatch" ? ["The site does not mention this mint or ticker."] : [],
      error: siteMatch === "unknown" && social?.website ? notes.find((item) => item.source === "Website")?.detail ?? null : null,
    }),
  ];

  const judged = judgePosts(posts, mint).slice(0, 120);
  const scored = crowdHeat({ posts: judged, fomo: got.fomo, flags: { ...flags, linkMismatch: false, emptyTelegram: false }, now: options.now });
  narrativeInputs.push(...judged.filter(post=>!post.tickerOnly && post.cls!=="spam").map(post=>({source:post.platform,id:post.id||post.url||post.text,author:post.author,text:post.text,at:post.publishedAt,url:post.url})));
  const narrative=buildNarrative(narrativeInputs,profiles,notes,lockAt,options.now??Date.now(),mint);
  if(webSearch) narrative.webSearch=webSearch;
  await validateRepositories(narrative,fetchImpl);
  const timing = { lockAt, firstRealAt: firstRealAt(judged), narrative };
  const allowedUrls = [...posts, ...got.tweets].flatMap((item) => item.url ? [item.url] : []);
  const story = await writeSocialStory({
    symbol: token.symbol, name: token.name, mint, heat: scored.heat, subscores: scored.subscores,
    posts: judged.filter(post=>!post.tickerOnly), profiles: profiles.map((item) => `${item.kind}: ${item.linkMatch}${item.redFlags.length ? ` (${item.redFlags.join(" ")})` : ""}`),
    fomoLines: got.fomoLines, allowedUrls,
  }, db);

  await logAiUsage(db, {
    feature: "social-story",
    mint,
    model: story.model,
    promptTokens: story.promptTokens,
    completionTokens: story.completionTokens,
    costUsd: story.costUsd,
    ok: story.story != null,
  });
  await saveReport(db, {
    mint, heat: scored.heat, subscores: scored.subscores, counts: scored.counts,
    story: story.story, aiError: story.error, monidCostUsd: Math.round(monidCost * 1e6) / 1e6, aiCostUsd: story.costUsd,
    sources: notes, timing, posts: judged, profiles,
  });
  const saved = await loadSocialReport(db, mint);
  if (!saved) throw new HttpError(500, "The report was saved but could not be read back.");
  return saved;
}
