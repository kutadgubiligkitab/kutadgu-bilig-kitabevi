const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * The detail page's add-to-cart button must not be enabled until shop.js can add the book:
 * shop.js add() ignores a book missing from its catalog. The book arrives late here (the REST
 * row and the availability read are slow), so the button has to wait for it, then add it.
 */

const BOOK = { id: 931, title: "ئېنىقلانغان كىتاب", author: "A", price: 12, category: "رومانلار", source: "romanlar.html", image_url: "/covers/931.jpg", is_active: true, stock: 5, stock_status: "in_stock", created_at: "2024-01-01T00:00:00Z", description: "" };

test("the detail add button waits for the book to reach the shop catalog, then adds it", async ({ page }) => {
  await H.installReadSafeNetwork(page);
  await page.route("**/rest/v1/books**", async (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    // The book row and every catalog read arrive late, so the button is pending for a while.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const url = new URL(route.request().url());
    const wantsBook = url.searchParams.get("id") === "eq.931" || (url.searchParams.get("id") || "").includes("931");
    const rows = wantsBook ? [BOOK] : [];
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range", "content-range": `0-${rows.length - 1}/${rows.length}` },
      body: JSON.stringify(rows)
    });
  });
  await H.clearShopStorage(page);
  await page.goto("/book-shell.html?id=" + BOOK.id, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".book-detail-info h1, h1").first()).toContainText(BOOK.title, { timeout: 30_000 });
  const add = page.locator("#ktAddCart");
  await expect(page.locator("#ktCartMsg")).toBeAttached();
  // While the book is not in the shop catalog the button must not be enabled.
  const early = await page.evaluate((id) => {
    const api = window.kutadguShop;
    return { enabled: !document.getElementById("ktAddCart").disabled, inCatalog: !!(api && api.find && api.find(id)) };
  }, BOOK.id);
  if (!early.inCatalog) expect(early.enabled).toBe(false);
  await expect(add).toBeEnabled({ timeout: 30_000 });
  expect(await page.evaluate((id) => !!window.kutadguShop.find(id), BOOK.id)).toBe(true);
  await add.click();
  await expect.poll(async () => page.evaluate((id) => window.kutadguShop.cartHas(String(id)), BOOK.id), { timeout: 20_000 }).toBe(true);
  await expect(page.locator("#ktCartMsg")).not.toHaveText("كىتاب سېۋەتكە قوشۇلمىدى. بەتنى يېڭىلاپ قايتا سىناڭ.");
});
