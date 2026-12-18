/** One mint, one public page, read-only. Do not batch/schedule without provider permission.
 * Compile: npx tsc scripts/deepnets-review-demo.ts --target es2022 --module commonjs --esModuleInterop --skipLibCheck --outDir .deepnets-demo
 * Run: node .deepnets-demo/scripts/deepnets-review-demo.js <mint>
 */
import { chromium } from "playwright";
import { isSolanaAddress } from "../src/lib/logic/address";
import { deepnetsCaptureDraft } from "../src/lib/ui/deepnets-capture";

async function main() {
  const mint = process.argv[2] ?? "";
  if (!isSolanaAddress(mint) || process.argv.length !== 3) throw new Error("Supply exactly one Solana mint");
  const url = "https://deepnets.ai/token/" + mint;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const page = await browser.newPage();
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    if (!response?.ok()) throw new Error("Page HTTP " + (response?.status() ?? "unknown") + "; stopping");
    // No calls to credit-consuming buttons or internal/private APIs.
    await page.getByRole("heading", { name: "Liquidity", exact: true }).waitFor({ state: "visible", timeout: 45000 });
    const links = page.locator('a[href="https://solscan.io/token/' + mint + '"]');
    const visibleMintConfirmed = (await links.count()) > 0 && await links.first().isVisible();
    const result = deepnetsCaptureDraft({
      mint, url: page.url(), visibleMintConfirmed, text: await page.locator("body").innerText(),
      capturedAt: new Date().toISOString(),
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.state !== "draft") process.exitCode = 2;
  } finally { await browser.close(); }
}
main().catch(error => { console.error(String(error.message).split("\n")[0]); process.exitCode = 1; });
