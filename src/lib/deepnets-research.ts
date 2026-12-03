import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";

type Research = {
  verdict: string | null;
  holders: string | null;
  topHolder: string | null;
  top10: string | null;
  topNetwork: string | null;
  analysisAge: string | null;
  safetyNotes: string[];
  sentiment: string | null;
  liquidity: string | null;
};

const publicHost = "deepnets.ai";
const short = (value: string | undefined) => value?.trim().slice(0, 220) || null;

async function extractResearch(mint: string): Promise<Research | null> {
  const browser = await puppeteer.launch({
    executablePath: await chromium.executablePath(),
    args: chromium.args,
    headless: "shell",
    timeout: 12_000,
  });
  try {
    const page = await browser.newPage();
    const blocked = new Set<string>();
    const failures = new Set<string>();
    page.on("response", response => {
      const url = new URL(response.url());
      if (url.hostname.endsWith("deepnets.ai") && response.status() >= 400) {
        failures.add(`${response.status()} ${url.hostname}${url.pathname}`);
      }
    });
    await page.setRequestInterception(true);
    page.on("request", request => {
      const url = new URL(request.url());
      const provider = url.hostname === publicHost || url.hostname === "api.deepnets.ai";
      const paidApi = url.hostname === "api.deepnets.ai" && url.pathname.startsWith("/api/");
      const allowedMethod = ["GET", "HEAD", "OPTIONS"].includes(request.method());
      const requiredType = !["image", "font", "media"].includes(request.resourceType());
      const allowed = url.protocol === "https:" && provider && !paidApi && allowedMethod && requiredType;
      if (!allowed && ["fetch", "xhr", "script"].includes(request.resourceType()) && blocked.size < 10) {
        blocked.add(url.hostname + url.pathname);
      }
      void (allowed ? request.continue() : request.abort()).catch(() => {});
    });
    const response = await page.goto(`https://${publicHost}/token/${encodeURIComponent(mint)}`, {
      waitUntil: "domcontentloaded", timeout: 12_000,
    });
    if (!response?.ok() || new URL(page.url()).pathname !== `/token/${mint}`) {
      throw new Error(`Public page returned HTTP ${response?.status() ?? "unknown"} or redirected`);
    }
    await page.waitForFunction(() => {
      const body = document.body?.innerText ?? "";
      return !!document.querySelector("h1") && (
        /\bTOP (?:HOLDER|10|NETWORK)\b/i.test(body) ||
        /\b[\d,.]+[kmb]?\s+HOLDERS\b/i.test(body) ||
        /\s[—–]\s(?:Clean|Watchlist|Caution|Risky|Flagged|Danger)/i.test(document.title)
      );
    }, { timeout: 18_000 }).catch(() => {});
    const visible = await page.evaluate(() => {
      const root = document.body;
      if (!root?.querySelector("h1")) return null;
      const links = [...root.querySelectorAll<HTMLAnchorElement>("a[href*='holder-analysis']")]
        .filter(link => link.getClientRects().length > 0).map(link => link.innerText.replace(/\s+/g, " "));
      const body = root.innerText.replace(/\r/g, "").split("\n").map(line => line.trim()).filter(Boolean);
      const safety = root.querySelector<HTMLElement>("#safety-details");
      return {
        title: document.title,
        links,
        body,
        safety: safety ? [...safety.querySelectorAll<HTMLElement>("li")]
          .filter(item => item.getClientRects().length > 0).map(item => item.innerText).slice(0, 10) : [],
      };
    });
    const noFields = () => new Error(
      `Public research did not render for ${mint}. Blocked assets: ${[...blocked].join(", ")}. Failed resources: ${[...failures].slice(0, 10).join(", ")}.`,
    );
    if (!visible) throw noFields();
    const bodyText = visible.body.join(" ");
    const value = (pattern: RegExp) => short(visible.links.join(" ").match(pattern)?.[1] ?? bodyText.match(pattern)?.[1]);
    const verdict = short(visible.title.match(/\s[—–]\s(.+)$/)?.[1]);
    const holders = value(/\b([\d,.]+[kmb]?)\s+HOLDERS\b/i);
    const topHolder = value(/\b([\d.]+\s*%)\s+TOP HOLDER\b/i);
    const top10 = value(/\b([\d.]+\s*%)\s+TOP 10\b/i);
    const topNetwork = value(/\b([\d.]+\s*%(?:\s*\/\s*[\d,]+)?)\s+TOP NETWORK\b/i);
    if (![verdict, holders, topHolder, top10, topNetwork].some(Boolean)) throw noFields();
    return {
      verdict, holders, topHolder, top10, topNetwork,
      analysisAge: short(visible.body.find(line => /Analysis from|^Analyzed\b/i.test(line))?.match(/(?:Analysis from|Analyzed)\s+(.+?)(?:\s*·|$)/i)?.[1]),
      safetyNotes: visible.safety.map(note => short(note)).filter((note): note is string => note !== null),
      sentiment: short(visible.body.join(" ").match(/\b(Positive|Negative|Neutral|Mixed|Bullish|Bearish)\s+SENTIMENT\b/i)?.[1]),
      liquidity: short(visible.body.find(line => /^Liquidity\s*(?:ok|:|warning|risk)/i.test(line))),
    };
  } finally {
    await browser.close();
  }
}

export async function readDeepnetsResearch(db: AppDb, mint: string) {
  const result = await db.execute(sql`
    SELECT e.mint, coalesce(r.state, 'pending') AS state, r.research, r.captured_at AS "capturedAt",
      coalesce(r.attempted_at <= now() - CASE WHEN r.state = 'ready' THEN interval '24 hours' ELSE interval '2 minutes' END, true) AS "canRefresh"
    FROM chanakya_entries e LEFT JOIN chanakya_deepnets r USING (mint)
    WHERE e.mint = ${mint}
  `);
  return asRows<{ mint: string; state: string; research: Research | null; capturedAt: string | null; canRefresh: boolean }>(result)[0] ?? null;
}

export async function collectDeepnetsResearch(db: AppDb, mint?: string) {
  const claim = await db.execute(sql`
    INSERT INTO chanakya_deepnets (mint, attempted_at, state)
    SELECT e.mint, now(), 'collecting'
    FROM chanakya_entries e LEFT JOIN chanakya_deepnets r USING (mint)
    WHERE (r.attempted_at IS NULL OR r.attempted_at <= now() - CASE WHEN r.state = 'ready' OR ${mint ?? null}::text IS NULL THEN interval '24 hours' ELSE interval '2 minutes' END)
      ${mint ? sql`AND e.mint = ${mint}` : sql``}
    ORDER BY r.attempted_at ASC NULLS FIRST, e.qualified_at DESC, e.mint LIMIT 1
    ON CONFLICT (mint) DO UPDATE SET attempted_at = EXCLUDED.attempted_at, state = 'collecting'
    WHERE chanakya_deepnets.attempted_at <= now() - CASE WHEN chanakya_deepnets.state = 'ready' OR ${mint ?? null}::text IS NULL THEN interval '24 hours' ELSE interval '2 minutes' END
    RETURNING mint
  `);
  const [entry] = asRows<{ mint: string }>(claim);
  if (!entry) return mint ? readDeepnetsResearch(db, mint) : null;
  let research: Research | null = null;
  try {
    research = await extractResearch(entry.mint);
  } catch (error) {
    console.warn("Deepnets public research extraction failed", error instanceof Error ? error.message.slice(0, 1400) : "");
  }
  if (research) {
    await db.execute(sql`UPDATE chanakya_deepnets SET state = 'ready', captured_at = now(),
      research = ${JSON.stringify(research)}::jsonb WHERE mint = ${entry.mint}`);
  } else {
    await db.execute(sql`UPDATE chanakya_deepnets SET state = 'unavailable' WHERE mint = ${entry.mint}`);
  }
  return readDeepnetsResearch(db, entry.mint);
}
