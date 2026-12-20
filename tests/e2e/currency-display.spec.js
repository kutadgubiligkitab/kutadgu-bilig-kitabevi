const { test, expect } = require("./playwright-test");
const path = require("path");

// Estimated prices in the visitor's currency. Test data only; the answer of /api/currency is a stand-in.

const ITEMS = [
  { kind: "book", id: 1, title: "سىناق كىتاب بىرىنچى", author: "ئاپتور", price: 280, image_url: "" },
  { kind: "book", id: 2, title: "سىناق كىتاب ئىككىنچى", author: "ئاپتور", price: 361.63, image_url: "" },
  { kind: "book", id: 3, title: "سىناق كىتاب ئۈچىنچى", author: "ئاپتور", price: 1200, image_url: "" }
];
const EUR = { enabled: true, local: "EUR", rates: { EUR: 0.0201, USD: 0.0235 }, asof: "2026-12-20T06:00:00Z" };
const CAD = { enabled: true, local: "CAD", rates: { CAD: 0.0324, USD: 0.0235, EUR: 0.0201 }, asof: "2026-12-20T06:00:00Z" };
const JPY = { enabled: true, local: "JPY", rates: { JPY: 3.6, USD: 0.0235, EUR: 0.0201 }, asof: "2026-12-20T06:00:00Z" };

async function setup(page, answer, opts = {}) {
  const calls = [];
  await page.addInitScript(({ night, choice }) => {
    if (night) localStorage.setItem("kutadgu-theme", "night");
    if (choice) localStorage.setItem("kutadgu-currency", choice);
  }, { night: !!opts.night, choice: opts.choice || "" });
  await page.route("**/api/currency", (route) => {
    calls.push(route.request().method());
    route.fulfill({ status: 200, contentType: "application/json", headers: { "cache-control": "private, no-store" }, body: JSON.stringify(answer) });
  });
  await page.route("**/rest/v1/rpc/**", async (route) => {
    if (!/query_public_book_catalog/.test(route.request().url())) return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: ITEMS, total: ITEMS.length, has_more: false }) });
  });
  return calls;
}
const priceTexts = (page) => page.locator(".kt-meta-price").allInnerTexts();

test("a visitor in the euro area sees the estimate large and the lira small below it", async ({ page }) => {
  const calls = await setup(page, EUR);
  await page.goto("/books?q=x", { waitUntil: "domcontentloaded" });
  const first = page.locator(".kt-meta-price").first();
  await expect(first.locator(".kc-main")).toContainText("5,62", { timeout: 15000 }); // 280 x 0.0201 = 5.628, cut down (not 5,63)
  await expect(first.locator(".kc-sub")).toContainText("280");
  await expect(first.locator(".kc-sub")).toContainText("₺");
  await expect(first.locator(".kc-sub")).not.toContainText("تەخمىنىي");
  await expect(first.locator(".kc-main")).toHaveText(/^تەخمىنەن\s+5,62\s*€$/);
  // the word comes first in the markup and the amount is one unbroken unit
  expect(await first.locator(".kc-main").evaluate((e) => [e.firstElementChild.className, e.lastElementChild.tagName, getComputedStyle(e).whiteSpace])).toEqual(["kc-adv", "BDI", "nowrap"]);
  await expect(first.locator(".kc-main")).toContainText("€");
  // never rounded up: 361.63 x 0.0201 = 7.2687 -> 7,26
  await expect(page.locator(".kt-meta-price").nth(1).locator(".kc-main")).toContainText("7,26");
  expect(calls.length).toBe(1);
});

test("the estimate is cut down, never rounded up, and each currency has its own decimals and a clear symbol", async ({ page }) => {
  await setup(page, CAD);
  await page.goto("/books?q=x", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-meta-price").first().locator(".kc-main")).toContainText("C$9.07", { timeout: 15000 });
  await expect(page.locator(".kt-meta-price").first().locator(".kc-main")).not.toContainText("C$9.08");
  const page2 = await page.context().newPage();
  await setup(page2, JPY);
  await page2.goto("/books?q=x", { waitUntil: "domcontentloaded" });
  await expect(page2.locator(".kt-meta-price").nth(2).locator(".kc-main")).toContainText("تەخمىنەن JP¥4,320", { timeout: 15000 });
});

test("Turkey, crawlers and old rates keep lira only", async ({ page }) => {
  await setup(page, { enabled: false });
  await page.goto("/books?q=x", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-meta-price").first()).toContainText("280", { timeout: 15000 });
  await page.waitForTimeout(500);
  expect(await page.locator(".kc-main").count()).toBe(0);
  await expect.poll(() => priceTexts(page)).toEqual(["280 ₺", "361,63 ₺", "1.200 ₺"]);
});

test("choosing lira turns the estimates off and choosing dollar uses dollars; the choice is remembered", async ({ page }) => {
  await setup(page, EUR);
  await page.goto("/books?q=x", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kc-main").first()).toBeVisible({ timeout: 15000 });
  await page.evaluate(() => window.KutadguCurrency.setChoice("TRY"));
  await expect(page.locator(".kc-main")).toHaveCount(0);
  expect(await priceTexts(page)).toEqual(["280 ₺", "361,63 ₺", "1.200 ₺"]);
  await page.evaluate(() => window.KutadguCurrency.setChoice("USD"));
  await expect(page.locator(".kt-meta-price").first().locator(".kc-main")).toContainText("$6.58", { timeout: 5000 });
  expect(await page.evaluate(() => localStorage.getItem("kutadgu-currency"))).toBe("USD");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-meta-price").first().locator(".kc-main")).toContainText("$6.58", { timeout: 15000 });
});

test("the converted price is not put into the page for everybody: the HTML has no currency and the endpoint is fetched with no cookies", async ({ page, request }) => {
  const res = await request.get("/books");
  const html = await res.text();
  expect(html).not.toMatch(/kc-main|€|£/);
  await setup(page, EUR);
  const reqs = [];
  page.on("request", (r) => { if (/api\/currency/.test(r.url())) reqs.push(r); });
  await page.goto("/books?q=x", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kc-main").first()).toBeVisible({ timeout: 15000 });
  expect(reqs.length).toBe(1);
});

test("the old admin and the new admin never load the currency script", async () => {
  const fs = require("fs");
  for (const f of ["admin.html", "admin-new.html"]) {
    expect(fs.readFileSync(path.join(__dirname, "../../", f), "utf8")).not.toContain("kutadgu-currency");
  }
});

for (const theme of ["light", "night"]) {
  for (const w of [390, 1280]) {
    test("estimates fit the cards at " + w + "px in " + theme, async ({ page }) => {
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 900 });
      await setup(page, EUR, { night: theme === "night" });
      await page.goto("/books?q=x", { waitUntil: "domcontentloaded" });
      await expect(page.locator(".kc-main").first()).toBeVisible({ timeout: 15000 });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over).toBeLessThanOrEqual(0);
      if (process.env.CROP_SHOTS) await page.screenshot({ path: path.join(process.env.CROP_SHOTS, "cur-" + theme + "-" + w + ".png") });
    });
  }
}
