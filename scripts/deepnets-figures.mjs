// Usage: npm exec playwright -- install chromium
// node scripts/deepnets-figures.mjs [output.json]
// Set KEEL_FIGURES_IMPORT_URL and CRON_SECRET to import through Keel after capture.
import { readFile, writeFile, rename } from "node:fs/promises";
import { chromium } from "playwright";

const origin = "https://deepnets.ai";
const out = process.argv[2] ?? "deepnets-figures.json";
const account = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const slugPattern = /^[\w.:%~-]{1,150}$/;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const importUrl = process.env.KEEL_FIGURES_IMPORT_URL;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {}),
});
const context = await browser.newContext();
let result;
try {
  const directory = await context.newPage();
  await directory.goto(`${origin}/figures`, { waitUntil: "domcontentloaded" });
  await directory.locator('main a[href^="/figures/"]').first().waitFor({ timeout: 45_000 });
  const slugs = [...new Set(await directory.locator('main a[href^="/figures/"]').evaluateAll((links) =>
    links.map((a) => new URL(a.href).pathname.slice("/figures/".length))))].filter((slug) => slugPattern.test(slug));
  const countText = await directory.getByText(/^\d[\d,]* figures?$/).first().textContent();
  const directoryCount = Number(countText.match(/[\d,]+/)?.[0].replaceAll(",", ""));
  if (directoryCount !== slugs.length) throw new Error(`Directory shows ${directoryCount}, but only ${slugs.length} profile links loaded`);
  const previous = await readFile(out, "utf8").then(JSON.parse).catch(() => null);
  const observedAt = previous?.observedAt ?? new Date().toISOString();
  const profiles = new Map((previous?.figures ?? []).filter((figure) => slugs.includes(figure.slug)).map((f) => [f.slug, f]));
  const missing = slugs.filter((slug) => !profiles.has(slug));
  const failed = [];
  const snapshot = () => ({ observedAt, directoryCount, figures: slugs.flatMap((slug) => profiles.get(slug) ? [profiles.get(slug)] : []), failed });
  async function save() {
    await writeFile(`${out}.tmp`, JSON.stringify(snapshot(), null, 2));
    await rename(`${out}.tmp`, out);
  }
  console.log(`Directory: ${directoryCount} figures; ${missing.length} to capture`);
  for (let offset = 0; offset < missing.length; offset += 3) {
    const batch = missing.slice(offset, offset + 3);
    await Promise.all(batch.map(async (slug, index) => {
      await pause(index * 400);
      const page = await context.newPage();
      try {
        const response = await page.goto(`${origin}/figures/${slug}`, { waitUntil: "domcontentloaded", timeout: 20_000 });
        if (!response?.ok()) throw new Error(`HTTP ${response?.status() ?? "unknown"}`);
        await page.locator('main a[href="/figures"]').first().waitFor({ timeout: 15_000 });
        await page.locator("main h1").waitFor({ timeout: 15_000 });
        const data = await page.locator("main").evaluate((main) => {
          const name = main.querySelector("h1")?.textContent?.trim();
          const links = [...main.querySelectorAll("a[href]")].map((a) => ({
            label: (a.innerText || a.getAttribute("title") || a.getAttribute("aria-label") || "").trim().replace(/^[^\p{L}\p{N}@]+/u, "").slice(0, 100),
            url: a.href,
          }));
          const label = [...main.querySelectorAll("h2")].find((el) => /^linked wallets/i.test(el.textContent.trim()))?.textContent;
          return { name, links, walletCount: Number(label?.match(/\((\d+)\)/)?.[1] ?? 0) };
        });
        const link = (entry) => ({ label: entry.label || new URL(entry.url).hostname, url: entry.url });
        const tokenLinks = data.links.filter(({ url }) => url.startsWith(`${origin}/token/`)).map(link);
        const wallets = new Map();
        const socials = [];
        for (const entry of data.links) {
          const url = new URL(entry.url);
          if (url.origin === origin && url.pathname.startsWith("/wallet/")) {
            const address = url.pathname.split("/")[2];
            if (account.test(address)) wallets.set(address, { address, label: entry.label || null });
          } else if (url.protocol === "https:" && /^(www\.)?(x\.com|twitter\.com|t\.me|github\.com|instagram\.com|youtube\.com|linkedin\.com|tiktok\.com)$/.test(url.hostname)) {
            socials.push(link(entry));
          }
        }
        if (!data.name || /not found|unavailable/i.test(data.name) || data.walletCount !== wallets.size) throw new Error("Profile or linked-wallet count could not be verified");
        const x = socials.find(({ url }) => /^https:\/\/(www\.)?(x|twitter)\.com\/[\w]+\/?$/.test(url));
        const handle = x ? `@${new URL(x.url).pathname.split("/")[1]}` : null;
        profiles.set(slug, { slug, name: data.name, handle, socials, tokens: tokenLinks, wallets: [...wallets.values()] });
      } catch (error) {
        failed.push({ slug, error: String(error.message).split("\n")[0] });
      } finally {
        await page.close();
      }
    }));
    await save();
    if ((offset / 3) % 10 === 0) console.log(`Captured ${profiles.size}/${directoryCount}; failures ${failed.length}`);
    await pause(650);
    if (failed.some(({ error }) => /HTTP (403|429)/.test(error))) break;
  }
  result = snapshot();
  await save();
} finally {
  await browser.close();
}

console.log(`Captured ${result.figures.length}/${result.directoryCount} figures with ${new Set(result.figures.flatMap((f) => f.wallets.map((w) => w.address))).size} unique wallets`);
if (result.figures.length !== result.directoryCount) {
  throw new Error(`Incomplete capture saved to ${out}; rerun with the same path to resume`);
}
if (importUrl) {
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new Error("CRON_SECRET is required for import");
  const endpoint = new URL("/api/figures", importUrl);
  if (endpoint.protocol !== "https:" && endpoint.hostname !== "localhost" && endpoint.hostname !== "127.0.0.1") throw new Error("Import requires HTTPS");
  for (let offset = 0; offset < result.figures.length; offset += 25) {
    const response = await fetch(endpoint, { method: "POST", redirect: "error",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify({ ...result, figures: result.figures.slice(offset, offset + 25) }) });
    if (!response.ok) throw new Error(`Keel import failed: HTTP ${response.status}`);
    console.log(await response.json());
  }
}
