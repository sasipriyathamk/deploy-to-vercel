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
    await page.goto("http://localhost:3123/", { waitUntil: "networkidle" });
    for (const tab of ["Positions", "Journal", "Health"]) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      await page
        .getByText(
          tab === "Health"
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
      if (width === 390 && tab === "Positions")
        await page.screenshot({ path: "/tmp/desk.png" });
    }
  }
  for (const path of [
    "/v1",
    "/v01",
    "/api/cron/poll",
    "/api/v1/feed",
    "/api/cycle",
  ])
    assert.equal(
      (await page.request.get("http://localhost:3123" + path)).status(),
      path === "/api/cycle" ? 401 : 404,
    );
  assert.deepEqual(errors, []);
  console.log("Mobile, desktop, retired routes and cron auth passed");
} finally {
  await browser.close();
}
