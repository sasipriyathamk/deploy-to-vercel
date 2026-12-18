import type { AppDb } from "../db";
import { isSolanaAddress } from "../logic/address";
import { claimCapture, finishCapture, readCapture, requestCapture } from "./deepnets-jobs";

type Evidence = { url: string; text: string; visibleMintConfirmed: boolean };
type Reader = (mint: string) => Promise<Evidence>;
const origin = "https://deepnets.ai";

/** Only the requested public report; no login, refresh, paid action or retry. */
export async function readPublicDeepnets(mint: string): Promise<Evidence> {
  if (!isSolanaAddress(mint)) throw new Error("Invalid mint");
  const [{ default: binary }, { chromium }] = await Promise.all([
    import("@sparticuz/chromium"), import("playwright-core"),
  ]);
  const browser = await chromium.launch({
    executablePath: await binary.executablePath(),
    args: binary.args,
    headless: true,
    timeout: 15000,
  });
  try {
    const page = await browser.newPage({ serviceWorkers: "block", ignoreHTTPSErrors: false });
    // Keep the browser read-only and prevent arbitrary external navigation/requests.
    await page.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      const allowed = url.protocol === "https:" && !url.username && !url.password &&
        !url.port && (url.hostname === "deepnets.ai" || url.hostname.endsWith(".deepnets.ai"));
      if (!allowed || !["GET", "HEAD", "OPTIONS"].includes(req.method()) ||
          ["image", "font", "media"].includes(req.resourceType())) {
        await route.abort();
        return;
      }
      await route.continue();
    });
    const url = origin + "/token/" + mint;
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
    if (!response?.ok()) throw new Error("Deepnets public report unavailable (HTTP " + (response?.status() ?? "unknown") + ")");
    const identity = page.locator('a[href="https://solscan.io/token/' + mint + '"]').first();
    await identity.waitFor({ state: "visible", timeout: 25000 });
    await page.getByRole("heading", { name: /Liquidity/i }).first().waitFor({ state: "visible", timeout: 10000 });
    if (page.url() !== url || !await identity.isVisible()) throw new Error("Token identity not verified");
    const text = await page.locator("body").innerText({ timeout: 5000 });
    if (!text || text.length > 30000) throw new Error("Public report unavailable or too large");
    return { url, text, visibleMintConfirmed: true };
  } finally {
    await browser.close().catch(() => {});
  }
}

/** Runs one explicitly requested mint. Existing drafts and in-flight leases are reused. */
export async function runRequestedCapture(db: AppDb, mint: string, reader: Reader = readPublicDeepnets) {
  const job = await requestCapture(db, mint);
  if (!job || job.state !== "queued") return job;
  const claim = await claimCapture(db, mint);
  if (!claim) return await readCapture(db, mint);
  let evidence: Evidence | null = null;
  let reason: string | undefined;
  try {
    evidence = await reader(mint);
  } catch (error) {
    reason = error instanceof Error && /^(Deepnets public report unavailable|Token identity not verified|Public report unavailable)/.test(error.message)
      ? error.message.slice(0, 160)
      : "Production browser could not read the public report (unavailable or timed out)";
    console.error("Deepnets capture failed:", error instanceof Error ? error.message.split("\n")[0].slice(0, 200) : "Unknown error");
  }
  return await finishCapture(db, mint, claim.lease, evidence, reason) ?? await readCapture(db, mint);
}
