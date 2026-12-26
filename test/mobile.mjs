import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const base = "http://localhost:" + (process.env.TEST_PORT || 3135);
const browser = await chromium.launch({
  executablePath: process.env.CHROME || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 830 });
    await page.goto(base + "/agent", {
      waitUntil: "networkidle",
    });
    for (const tab of ["Scan", "Positions", "Journal", "Health"]) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      await page
        .getByText(
          tab === "Scan"
            ? "Entry checks"
            : tab === "Health"
              ? "Cycle health"
              : tab === "Journal"
                ? "Decisions"
                : "Open positions",
          { exact: false },
        )
        .first()
        .waitFor({ timeout: 3000 });
      if (tab === "Scan") {
        await page.getByRole("button", { name: /Waiting 1/ }).click();
        await page.locator("summary").first().click();
        await page.getByLabel("Decision path").getByText("6/7").waitFor({timeout:3000});
        await page.getByText("Previous check · Thin liquidity").waitFor({timeout: 3000});
        await page.getByText(/Liquidity · .*7,200.*8,400/).waitFor({timeout: 3000});
      } else if (tab !== "Health") await page.locator("summary").first().click();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (width === 390 && tab === "Scan")
        await page.screenshot({ path: "/tmp/section.png" });
    }
  }
  await page.goto(base + "/");
  await page
    .locator('a[href="/agent"]:visible')
    .first()
    .waitFor({ timeout: 5000 });
  assert.equal(
    (await page.request.get(base + "/api/cycle")).status(),
    401,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Agent mobile layout, Keel navigation and cron authorization passed",
  );
} finally {
  await browser.close();
}
