// Run against a seeded next start server after npm run build.
import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
});
try {
  const page = await browser.newPage();
  await page.route("https://api.dexscreener.com/**", (r) =>
    r.fulfill({ json: [] }),
  );
  await page.goto(
    new URL("/desk", process.env.DESK_ORIGIN || "http://localhost:3000").href,
  );
  await page.waitForSelector("main article", { timeout: 10000 });
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 375, 390, 430, 768, 1366]) {
    await page.setViewportSize({ width, height: 812 });
    const result = await page.evaluate(() => {
      const main = document.querySelector("main");
      const grid = main.querySelector("article").parentElement;
      return {
        missing: main.querySelectorAll('[class~="undefined"]').length,
        display: getComputedStyle(grid).display,
        columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
        width: document.documentElement.scrollWidth,
        short: [...main.querySelectorAll("button, select")]
          .filter((x) => x.offsetWidth && x.offsetHeight < 44)
          .map((x) => x.innerText),
      };
    });
    assert.deepEqual(result, {
      missing: 0,
      display: "grid",
      columns: width <= 740 ? 1 : width <= 1110 ? 2 : 3,
      width,
      short: [],
    });
    console.log("Desk passed", width);
  }
} finally {
  await browser.close();
}
