import { z } from "zod";
import { httpsLink, type Mention, type Platform } from "./mentions";

const BASE = "https://api.monid.ai/v1";
const FREE_PRICE = z.object({ amount: z.union([z.literal(0), z.object({ value: z.literal(0) }).passthrough()]), flatFee: z.literal(0).nullish() });
const endpointSchema = z.object({ provider: z.string().min(1), endpoint: z.string(), price: FREE_PRICE });
const inputShape = z.object({
  properties: z.record(z.object({ type: z.string().optional(), default: z.unknown() }).passthrough()),
  required: z.array(z.string()).optional(),
}).passthrough();
const inspectSchema = endpointSchema.extend({
  inputSchema: inputShape.optional(),
  input: z.object({ body: inputShape.optional() }).passthrough().optional(),
});
const runSchema = z.object({
  status: z.string(),
  output: z.unknown(),
  resultCount: z.number().nullish(),
  providerResponse: z.object({ httpStatus: z.number().min(200).max(299) }).optional(),
});

type RecordData = Record<string, unknown>;

function object(value: unknown): RecordData | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordData : undefined;
}

function field(row: RecordData, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function list(value: unknown, depth = 0): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (depth > 4) return null;
  const row = object(value);
  if (!row) return null;
  for (const key of ["items", "posts", "videos", "results", "data", "children", "entries", "list", "contents"]) {
    const result = list(row[key], depth + 1);
    if (result) return result;
  }
  return null;
}

function sourceUrl(platform: Platform, row: RecordData): string | null {
  const hosts = { reddit: "reddit.com", youtube: "youtube.com", tiktok: "tiktok.com" };
  const host = hosts[platform];
  const raw = field(row, "permalink", "url", "video_url", "videoUrl", "webpage_url", "share_url", "shareUrl", "link");
  const youtubeId = field(row, "video_id", "videoId", "id") || field(object(row.id) ?? {}, "videoId");
  const tiktokId = field(row, "id", "aweme_id", "video_id");
  const tiktokAuthor = field(object(row.author) ?? {}, "unique_id", "uniqueId", "username");
  const fallback = platform === "tiktok" && /^\d+$/.test(tiktokId) && /^[\w.-]+$/.test(tiktokAuthor)
    ? `https://www.tiktok.com/@${tiktokAuthor}/video/${tiktokId}` : null;
  const href = raw.startsWith("/") && !raw.startsWith("//") ? `https://www.${host}${raw}` : raw;
  const url = httpsLink(href || (platform === "youtube" && /^[\w-]{11}$/.test(youtubeId)
    ? `https://www.youtube.com/watch?v=${youtubeId}` : fallback));
  if (!url || !(url.hostname === host || url.hostname.endsWith(`.${host}`) ||
    (platform === "youtube" && url.hostname === "youtu.be"))) return null;
  const videoId = platform === "youtube"
    ? (url.hostname === "youtu.be" ? url.pathname.slice(1) : (url.searchParams.get("v") ?? url.pathname.match(/^\/shorts\/([\w-]+)/)?.[1]))
    : null;
  if (platform === "youtube") return videoId && /^[\w-]{11}$/.test(videoId) ? `https://www.youtube.com/watch?v=${videoId}` : null;
  const path = platform === "reddit"
    ? url.pathname.match(/^\/r\/[\w]+\/comments\/[\w]+/i)?.[0]
    : url.pathname.match(/^\/@[\w.-]+\/video\/\d+/i)?.[0];
  return path ? `https://www.${host}${path}` : null;
}

function publishedAt(row: RecordData): string | null {
  const value = row.published_at ?? row.publishedAt ?? row.created_utc ?? row.created_at ?? row.createTime ?? row.create_time ?? row.upload_date;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const epoch = typeof value === "number" || /^\d{10,13}$/.test(value) ? Number(value) : null;
  const date = epoch === null ? new Date(value) : new Date(epoch < 1e12 ? epoch * 1000 : epoch);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function normalizeMentions(output: unknown, platform: Platform, token: { mint: string; name: string | null; symbol: string | null }, seenAt: string): Mention[] {
  const rows = list(output);
  if (!rows) throw new Error("Unrecognized Monid search response");
  const aliases = [token.name, token.symbol].flatMap((value) => value && words(value).length >= 3 ? [words(value)] : []);
  const address = new RegExp(`(^|[^1-9A-HJ-NP-Za-km-z])${token.mint}($|[^1-9A-HJ-NP-Za-km-z])`);
  const unique = new Map<string, Mention>();
  for (const entry of rows.slice(0, 100)) {
    const envelope = object(entry);
    if (!envelope) continue;
    const payload = object(envelope.data) ?? object(envelope.video) ?? object(envelope.aweme_info) ?? envelope;
    const row = { ...object(payload.snippet), ...payload };
    const title = field(row, "title", "caption", "desc", "description", "text");
    const content = [title, field(row, "selftext", "body", "description", "snippet", "text"), field(row, "url", "external_url")].join(" ");
    const confirmed = address.test(content);
    const normalized = ` ${words(content)} `;
    if (!confirmed && !aliases.some((alias) => normalized.includes(` ${alias} `))) continue;
    const url = sourceUrl(platform, row);
    if (!url || (unique.has(url) && !confirmed)) continue;
    const author = field(row, "author", "channel_title", "channelTitle", "channel_name", "username", "subreddit") ||
      field(object(row.author) ?? {}, "username", "unique_id", "uniqueId", "name");
    unique.set(url, { url, title: title.slice(0, 160) || "Open mention", author: author.slice(0, 80) || null, publishedAt: publishedAt(row), firstSeenAt: seenAt, confirmed });
  }
  return [...unique.values()].sort((a, b) => Number(b.confirmed) - Number(a.confirmed)).slice(0, 10);
}

async function monid(path: "/discover" | "/inspect" | "/run", key: string, body: unknown, timeoutMs = 5_000, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  const response = await fetchImpl(`${BASE}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
    redirect: "error",
  });
  if (response.status === 404 && path === "/run") {
    const missing = await response.json().catch(() => null) as { providerResponse?: { httpStatus?: number } } | null;
    if (missing?.providerResponse?.httpStatus === 404) return { status: "COMPLETED", output: null, resultCount: 0, providerResponse: { httpStatus: 200 } };
    throw new Error("Monid request returned HTTP 404");
  }
  if (response.status !== 200 && response.status !== 202) throw new Error(`Monid request returned HTTP ${response.status}`);
  let out = await response.json() as { status?: string; runId?: string; id?: string };
  const pending = (b: { status?: string } | null) => ["RUNNING", "PENDING", "QUEUED", "STARTED", "IN_PROGRESS"].includes(String(b?.status ?? "").toUpperCase());
  if (response.status === 202 || pending(out)) {
    const runId = out?.runId ?? out?.id;
    if (!runId || !/^[\w-]{1,120}$/.test(runId)) throw new Error("Monid run still pending without a run id");
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const poll = await fetchImpl(`${BASE}/runs/${runId}`, {
        method: "GET",
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(Math.max(1_000, Math.min(timeoutMs, deadline - Date.now()))),
        cache: "no-store",
        redirect: "error",
      });
      if (poll.status === 202) continue;
      if (poll.status !== 200) throw new Error(`Monid request returned HTTP ${poll.status}`);
      out = await poll.json() as typeof out;
      if (!pending(out)) return out;
    }
    throw new Error("Monid run timed out");
  }
  return out;
}

export async function searchMentions(key: string, platform: Platform, query: string, timeoutMs = 5_000, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  const endpoint = `/free/${platform}/search`;
  const discovery = z.object({ results: z.array(z.unknown()) }).parse(await monid("/discover", key, {
    query: `Monid Free Social API exact endpoint ${endpoint} search ${platform}`,
    limit: 10,
  }, timeoutMs, fetchImpl));
  const match = discovery.results.map((item) => endpointSchema.safeParse(item))
    .find((item) => item.success && item.data.endpoint === endpoint);
  if (!match?.success) throw new Error("Monid free search endpoint was not found");
  const provider = match.data.provider;
  const inspected = inspectSchema.parse(await monid("/inspect", key, { provider, endpoint }, timeoutMs, fetchImpl));
  if (inspected.endpoint !== endpoint || inspected.provider !== provider) throw new Error("Monid endpoint mismatch");
  const shape = inspected.inputSchema ?? inspected.input?.body;
  if (!shape) throw new Error("Monid search input schema changed");
  const properties = shape.properties;
  const queryField = ["query", "keyword", "keywords", "q", "search", "search_query", "searchQuery", "search_term", "searchTerm"]
    .find((name) => ["string", "array"].includes(properties[name]?.type ?? ""));
  if (!queryField) throw new Error("Monid search input schema changed");
  const input: RecordData = { [queryField]: properties[queryField]?.type === "array" ? [query] : query };
  for (const key of shape.required ?? []) {
    if (Object.hasOwn(input, key)) continue;
    const value = properties[key]?.default;
    if (value === undefined) throw new Error("Monid search requires an unsupported parameter");
    input[key] = value;
  }
  const run = runSchema.parse(await monid("/run", key, { provider, endpoint, input, maxCost:0 }, timeoutMs, fetchImpl));
  if (run.status !== "COMPLETED" || !run.providerResponse) throw new Error("Monid search did not complete");
  if (run.output == null && run.resultCount === 0) return [];
  return run.output;
}
