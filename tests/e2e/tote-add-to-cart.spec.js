const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
  The add-to-cart tote (kt-tote.js). A successful add shows the bag, drops the cover in, and removes
  the bag after the animation. The cart badge still updates. Reduced motion shows no bag, just the badge.
  The bag image is requested on the first add, never on page load.
*/

const ROWS = [
  { id: 201, title: "ئانا تۈنجى", author: "A", isbn: "9780000000201", category: "رومانلار", price: 10, is_active: true, stock: 5, stock_status: "in_stock", image_url: "/covers/201.jpg", source: "romanlar.html", created_at: "2026-01-01T00:00:00Z" },
  { id: 202, title: "ئانا تۈگىگەن", author: "B", isbn: "9780000000202", category: "رومانلار", price: 11, is_active: true, stock: 0, stock_status: "out_of_stock", image_url: "/covers/202.jpg", source: "romanlar.html", created_at: "2026-01-02T00:00:00Z" }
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
      headers: { "content-range": "0-1/2", "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" },
      body: JSON.stringify(ROWS)
    });
  });
}

async function openCatalog(page) {
  await H.openFresh(page, "/books.html?q=" + encodeURIComponent("ئانا"));
  await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 45_000 });
  await expect(page.locator("[data-shelf-cart=\"201\"]").first()).toBeAttached({ timeout: 15_000 });
  await page.waitForFunction(() => !!(window.kutadguShop && window.kutadguShop.find && window.kutadguShop.find("201")), null, { timeout: 20_000 });
}

function cartButton(page, id) {
  return page.locator(`[data-shelf-cart="${id}"]:visible`).first();
}

async function watchTote(page) {
  await page.evaluate(() => {
    window.__toteSeen = 0;
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => {
      if (n.nodeType === 1 && (n.classList.contains("kt-tote") || (n.querySelector && n.querySelector(".kt-tote")))) window.__toteSeen += 1;
    }))).observe(document.body, { childList: true, subtree: true });
  });
}

test.describe("add-to-cart tote", () => {
  test("an add updates the badge, shows the store name on the bag, and removes the bag after the animation", async ({ page }) => {
    await mockCatalog(page);
    await openCatalog(page);
    await watchTote(page);
    const toteRequests = [];
    page.on("request", (req) => { if (req.url().includes("cart-tote.webp")) toteRequests.push(req.url()); });
    expect(toteRequests).toHaveLength(0);

    const btn = cartButton(page, 201);
    await btn.click({ force: true });
    await expect(btn).toHaveClass(/is-on/, { timeout: 10_000 });
    expect(await page.evaluate(() => window.kutadguShop.cartHas("201"))).toBe(true);
    await expect(page.locator("[data-cart-count]").filter({ hasText: "1" }).first()).toBeAttached({ timeout: 10_000 });

    await expect(page.locator(".kt-tote-label")).toHaveText("قۇتادغۇبىلىك كىتابخانىسى", { timeout: 5_000 });
    expect(await page.evaluate(() => window.__toteSeen)).toBeGreaterThan(0);
    expect(toteRequests.length).toBeGreaterThan(0);

    await expect(page.locator(".kt-tote")).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator(".kt-tote-mask")).toHaveCount(0);
    await expect(page.locator(".kt-tote-cover")).toHaveCount(0);
    expect(await page.evaluate(() => window.kutadguShop.cartHas("201"))).toBe(true);
  });

  test("reduced motion: no bag, the badge still updates", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockCatalog(page);
    await openCatalog(page);
    await watchTote(page);
    const btn = cartButton(page, 201);
    await btn.click({ force: true });
    await expect(btn).toHaveClass(/is-on/, { timeout: 10_000 });
    await expect(page.locator("[data-cart-count]").filter({ hasText: "1" }).first()).toBeAttached({ timeout: 10_000 });
    expect(await page.evaluate(() => window.__toteSeen)).toBe(0);
    await expect(page.locator(".kt-tote")).toHaveCount(0);
  });
});
