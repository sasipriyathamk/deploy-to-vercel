/** Credit-bounded, opt-in external search (Exa -> Tavily fallback). Result snippets are discovery evidence, never endorsement proof. */
export type WebEvidence = { url: string; title: string; snippet: string; exactMint: boolean; publishedAt: string | null; providerRank: number };
export type TavilyReport = { query: string; state: "ok" | "error" | "skipped"; detail: string; fetchedAt: number; results: WebEvidence[] };
const MAX_RESULTS = 5;
const RECORD = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const stringOf = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
function safeLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try { const u = new URL(value); if (u.protocol !== "https:" || u.username || u.password || u.port) return null; u.hash = ""; return u.toString(); } catch { return null; }
}
function exactMint(text: string, mint: string): boolean {
  return text.split(/[^1-9A-HJ-NP-Za-km-z]+/).includes(mint);
}

export async function searchExa(key: string | undefined, mint: string, fetchImpl: typeof fetch = fetch): Promise<TavilyReport> {
  const query = '"' + mint + '" Solana token';
  const report: TavilyReport = { query, state: "skipped", detail: "Exa is not configured.", fetchedAt: Date.now(), results: [] };
  if (!key?.trim()) return report;
  try {
    const response = await fetchImpl("https://api.exa.ai/search", {
      method: "POST",
      headers: { "x-api-key": key.trim(), "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        numResults: MAX_RESULTS,
        type: "auto",
        contents: { text: { maxCharacters: 600 } },
      }),
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) return { ...report, state: "error", detail: "Exa returned HTTP " + response.status };
    const data = RECORD(await response.json());
    if (!Array.isArray(data.results)) return { ...report, state: "error", detail: "Unrecognized Exa response." };
    const links = new Set<string>();
    const results = data.results.slice(0, MAX_RESULTS).flatMap((raw, index) => {
      const row = RECORD(raw);
      const url = safeLink(row.url);
      if (!url || links.has(url)) return [];
      links.add(url);
      const title = stringOf(row.title, 250);
      const highlights = Array.isArray(row.highlights) ? row.highlights.filter((x): x is string => typeof x === "string").join(" ") : "";
      const snippet = stringOf(row.text ?? highlights, 1000);
      const publishedAt = stringOf(row.publishedDate ?? row.published_date ?? row.published_at, 100);
      return [{ url, title, snippet, exactMint: exactMint(title + " " + snippet + " " + url, mint), publishedAt: publishedAt || null, providerRank: index + 1 }];
    });
    return {
      ...report,
      state: "ok",
      detail: "Exa: " + results.length + " web results; " + results.filter((r) => r.exactMint).length + " explicit mint matches. Snippets are not independently verified.",
      results,
    };
  } catch {
    return { ...report, state: "error", detail: "Exa unavailable or timed out." };
  }
}

export async function searchTavily(key: string | undefined, mint: string, fetchImpl: typeof fetch = fetch): Promise<TavilyReport> {
  const query = '"' + mint + '" Solana token';
  const report: TavilyReport = { query, state: "skipped", detail: "Tavily is not configured.", fetchedAt: Date.now(), results: [] };
  if (!key?.trim()) return report;
  try {
    const response = await fetchImpl("https://api.tavily.com/search", {
      method: "POST",
      headers: { Authorization: "Bearer " + key.trim(), "Content-Type": "application/json" },
      body: JSON.stringify({ query, search_depth: "basic", max_results: MAX_RESULTS, include_answer: false, include_raw_content: false, include_images: false, auto_parameters: false }),
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) return { ...report, state: "error", detail: "Tavily returned HTTP " + response.status };
    const data = RECORD(await response.json());
    if (!Array.isArray(data.results)) return { ...report, state: "error", detail: "Unrecognized Tavily response." };
    const links = new Set<string>();
    const results = data.results.slice(0, MAX_RESULTS).flatMap((raw, index) => {
      const row = RECORD(raw);
      const url = safeLink(row.url);
      if (!url || links.has(url)) return [];
      links.add(url);
      const title = stringOf(row.title, 250);
      const snippet = stringOf(row.content, 1000);
      const publishedAt = stringOf(row.published_date ?? row.published_at, 100);
      return [{ url, title, snippet, exactMint: exactMint(title + " " + snippet + " " + url, mint), publishedAt: publishedAt || null, providerRank: index + 1 }];
    });
    return {
      ...report,
      state: "ok",
      detail: "Tavily: " + results.length + " web results; " + results.filter((r) => r.exactMint).length + " explicit mint matches. Snippets are not independently verified.",
      results,
    };
  } catch {
    return { ...report, state: "error", detail: "Tavily unavailable or timed out." };
  }
}

/** Exa primary -> Tavily automatic fallback for web/narrative evidence. */
export async function searchWebWithFallback(
  exaKey: string | undefined,
  tavilyKey: string | undefined,
  mint: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TavilyReport> {
  const exa = await searchExa(exaKey, mint, fetchImpl);
  if (exa.state === "ok" && exa.results.length > 0) return exa;
  const tavily = await searchTavily(tavilyKey, mint, fetchImpl);
  if (tavily.state === "ok") return tavily;
  if (exa.state === "ok") return exa;
  if (exa.state === "error" && tavily.state === "skipped") return exa;
  if (exa.state === "error" && tavily.state === "error") {
    return { ...tavily, detail: `${exa.detail} Fallback: ${tavily.detail}` };
  }
  return tavily;
}
