// Replacement for the retired header specs: header-diag (opt-in diagnostic, not on the redesigned
// pages), instagram-header-flow and mobile-header-anchor (legacy mobile.css header fallbacks),
// mobile-menu (the drawer was replaced by the header actions and the bottom nav), and
// public-header's "unified public header" checks (the legacy header chrome).
// The redesigned header is header.kt-header; the phone navigation is nav.kt-bottom-nav.
const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const PAGES = ["/", "/books.html", "/cart.html", "/favorites.html", "/account.html", "/book-shell.html?id=1"];

test.describe("redesigned header and navigation", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
  });

  for (const path of PAGES) {
    test(`header chrome is present on ${path}`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await expect(page.locator("header.kt-header")).toHaveCount(1);
      await expect(page.locator("header.kt-header .kt-brand-link")).toBeVisible();
      await expect(page.locator("header.kt-header #ktSearch")).toBeVisible();
      await expect(page.locator("header.kt-header .kt-cart-count")).toBeAttached();
    });
  }

  test("the header stays at the top on a phone after scrolling", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/books.html", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => window.scrollTo(0, 650));
    const top = await page.locator("header.kt-header").evaluate((el) => el.getBoundingClientRect().top);
    expect(top).toBeLessThanOrEqual(1);
    const position = await page.locator("header.kt-header").evaluate((el) => getComputedStyle(el).position);
    expect(["sticky", "fixed"]).toContain(position);
  });

  test("the phone bottom nav links navigate", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator("nav.kt-bottom-nav")).toBeVisible();
    await page.locator("nav.kt-bottom-nav a[href='/cart.html']").click();
    await expect(page).toHaveURL(/cart\.html/);
  });

  test("desktop shows the header about link and hides the phone nav", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator("nav.kt-bottom-nav")).toBeHidden();
    await expect(page.locator("header.kt-header .kt-about-link")).toBeVisible();
  });

  test("the header has one copy and no legacy drawer toggle", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const counts = await page.evaluate(() => ({
      headers: document.querySelectorAll("header.kt-header").length,
      drawer: document.querySelectorAll(".mobile-menu-toggle, nav#mobileSiteMenu").length
    }));
    expect(counts.headers).toBe(1);
    expect(counts.drawer).toBe(0);
  });
});
