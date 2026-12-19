const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * Catalog cards carry a small cart control (kt-shelf.js). It adds through
 * shop.js, flies the cover to the cart (kt-fly-to-cart.js), and an out-of-stock
 * book keeps a disabled control labelled as sold out instead of losing it.
 */

const ROWS = [
  { id: 201, title: "ئانا تۈنجى", author: "A", isbn: "9780000000201", category: "رومانلار", price: 10, is_active: true, stock: 5, stock_status: "in_stock", image_url: "/covers/201.jpg", source: "romanlar.html", created_at: "2024-01-01T00:00:00Z" },
  { id: 202, title: "ئانا تۈگىگەن", author: "B", isbn: "9780000000202", category: "رومانلار", price: 11, is_active: true, stock: 0, stock_status: "out_of_stock", source: "romanlar.html", created_at: "2024-01-02T00:00:00Z" }
];

async function mockCatalog(page) {
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  await page.route("**/app-config.js*", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("multiVolumeBooks:true", "multiVolumeBooks:false");
    return route.fulfill({ status: 200, contentType: "application/javascript; charset=utf-8", body });
  });
  await page.route("**/rest/v1/books**", (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": `0-1/2`, "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" },
      body: JSON.stringify(ROWS)
    });
  });
}

// Each card renders the control twice (desktop hover row and touch row); the visible one is the real target.
function cartButton(page, id) {
  return page.locator(`[data-shelf-cart="${id}"]:visible`).first();
}

async function openCatalog(page) {
  await H.openFresh(page, "/books.html?q=" + encodeURIComponent("ئانا"));
  await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 45_000 });
  await expect(page.locator("[data-shelf-cart=\"201\"]").first()).toBeAttached({ timeout: 15_000 });
  // The cart reads the book from the shop catalog; wait for it so a click never races the first read.
  await page.waitForFunction(() => !!(window.kutadguShop && window.kutadguShop.find && window.kutadguShop.find("201")), null, { timeout: 20_000 });
}

test.describe("catalog card add-to-cart", () => {
  test("adds an in-stock book, flies its cover and marks the control on", async ({ page }) => {
    await mockCatalog(page);
    await openCatalog(page);
    await page.evaluate(() => {
      window.__flyCount = 0;
      new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => {
        if (n.nodeType === 1 && (n.classList.contains("kt-fly") || (n.querySelector && n.querySelector(".kt-fly")))) window.__flyCount += 1;
      }))).observe(document.body, { childList: true, subtree: true });
    });
    const btn = cartButton(page, 201);
    await btn.click({ force: true });
    await expect(btn).toHaveClass(/is-on/, { timeout: 10_000 });
    expect(await page.evaluate(() => window.kutadguShop.cartHas("201"))).toBe(true);
    expect(await page.evaluate(() => window.__flyCount)).toBeGreaterThan(0);
    // A second press removes the book again; it never adds a second copy.
    await btn.click({ force: true });
    await expect(btn).not.toHaveClass(/is-on/, { timeout: 10_000 });
    expect(await page.evaluate(() => window.kutadguShop.cartHas("201"))).toBe(false);
  });

  test("an out-of-stock book keeps a disabled control labelled as sold out", async ({ page }) => {
    await mockCatalog(page);
    await openCatalog(page);
    const btn = page.locator("[data-shelf-cart=\"202\"]").first();
    await expect(btn).toBeAttached({ timeout: 15_000 });
    await expect(page.locator("[data-shelf-cart=\"202\"]")).not.toHaveCount(0);
    for (const el of await page.locator("[data-shelf-cart=\"202\"]").all()) await expect(el).toBeDisabled();
    await expect(btn).toHaveAttribute("aria-label", "تۈگەپ كەتتى");
    expect(await page.evaluate(() => window.kutadguShop.cartHas("202"))).toBe(false);
  });

  test("the control has a 44px hit area and stays usable in night mode", async ({ page }) => {
    await mockCatalog(page);
    await page.addInitScript(() => { try { localStorage.setItem("kutadgu-theme", "night"); } catch (e) {} });
    await openCatalog(page);
    const btn = cartButton(page, 201);
    const hit = await btn.evaluate((el) => parseFloat(getComputedStyle(el, "::before").width));
    expect(hit).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe("night");
    await expect(btn).toHaveCSS("cursor", "pointer");
  });
});
