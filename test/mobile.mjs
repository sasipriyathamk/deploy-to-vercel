import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const browser = await chromium.launch({
  executablePath: process.env.CHROME || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({ width, height: 830 });
    await page.goto("http://localhost:3135/agent", {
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
      if (tab !== "Health") await page.locator("summary").first().click();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (width === 390 && tab === "Scan")
        await page.screenshot({ path: "/tmp/section.png" });
    }
  }
  await page.goto("http://localhost:3135/");
  await page
    .locator('a[href="/agent"]:visible')
    .first()
    .waitFor({ timeout: 5000 });
  assert.equal(
    (await page.request.get("http://localhost:3135/api/cycle")).status(),
    401,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Agent mobile layout, Keel navigation and cron authorization passed",
  );
} finally {
  await browser.close();
}
