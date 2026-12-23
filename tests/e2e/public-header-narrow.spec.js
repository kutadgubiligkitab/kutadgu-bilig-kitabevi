const { test, expect } = require("./playwright-test");

// On very narrow phones the header icons must never cover the site name.
const PAGES = ["/", "/about.html", "/account.html", "/books", "/cart.html", "/favorites.html", "/feedback",
  "/my-books.html", "/order-info", "/privacy", "/returns", "/delete-account", "/reset-password.html", "/scan",
  "/404.html", "/credit-books.html", "/book-shell.html"];

for (const width of [320, 360]) {
  test(`header at ${width}px: nothing overlaps`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    for (const path of PAGES) {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await expect(page.locator(".kt-header .kt-brand")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const problems = await page.evaluate(() => {
        const header = document.querySelector(".kt-header");
        const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
        // the name itself (its text, not only its box) against every button and the logo
        const range = document.createRange();
        range.selectNodeContents(header.querySelector(".kt-brand"));
        const name = range.getBoundingClientRect();
        const others = Array.from(header.querySelectorAll(".kt-actions > *, .kt-logo")).filter(shown);
        const hits = others.filter((el) => {
          const b = el.getBoundingClientRect();
          return b.width > 0 && name.left < b.right - 1 && b.left < name.right - 1 && name.top < b.bottom - 1 && b.top < name.bottom - 1;
        }).map((el) => el.className.baseVal === undefined ? el.className : el.tagName);
        if (name.left < -1 || name.right > document.documentElement.clientWidth + 1) hits.push("name off screen");
        return hits;
      });
      expect(problems, path).toEqual([]);
    }
  });
}

test("the header on a normal phone keeps its design", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto("/feedback", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-header .kt-brand")).toHaveCSS("font-size", "18px");
  await expect(page.locator(".kt-header .kt-brand")).toHaveCSS("white-space", "nowrap");
});
