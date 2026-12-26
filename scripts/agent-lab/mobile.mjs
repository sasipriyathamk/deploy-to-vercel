import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const root = mkdtempSync(join(tmpdir(), "keel-review-"));
const lab = resolve("scripts/agent-lab/lab.mjs");
const html = join(root, "preview.html");
execFileSync(process.execPath, [lab, "export", html]);
const browser = await chromium.launch({
  executablePath: process.env.CHROME || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const server = spawn(process.execPath, [lab, "serve"], { cwd: root });
try {
  const url = (await once(server.stdout, "data"))[0].toString().trim();
  const origin = new URL(url).origin;
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.setContent(readFileSync(html, "utf8"));
  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({ width, height: 850 });
    await page.locator("#slider").evaluate((el) => {
      el.value = "10";
      el.dispatchEvent(new Event("input"));
    });
    await page.getByText("Loss brake", { exact: true }).waitFor();
    assert.equal(await page.locator("#books article").count(), 2);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator("#queueTab").click();
    assert.equal(await page.locator("#locks article").count(), 16);
    await page.locator("#locks summary").first().click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator("#bookTab").click();
  }
  assert.equal((await page.request.get(origin + "/state")).status(), 401);
  await page.goto(url);
  await page.locator("#next").click();
  await page.getByText("DELTA reserved").waitFor();
  await page.locator("#next").click();
  await page.getByText("DELTA entry quote").waitFor();
  await page.locator("#pause").click();
  await page.getByText("Paused", { exact: true }).first().waitFor();
  await page.reload();
  await page.getByText("Paused", { exact: true }).first().waitFor();
  await page.locator("#resume").click();
  await page.getByText("Monitoring", { exact: true }).first().waitFor();
  await page.locator("#flatten").click();
  await page.getByText("Emergency").first().waitFor();
  console.log(
    "Offline review: 320/390/1024px, queue, auth, pause, reload, resume, emergency passed",
  );
} finally {
  server.kill();
  await browser.close();
}
