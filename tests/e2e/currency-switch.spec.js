const { test, expect } = require("./playwright-test");
const path = require("path");
const H = require("./helpers");

// The note, the currency switch and the order message. Test data only; /api/currency is a stand-in.
const strip = (v) => String(v || "").replace(/[\u2066-\u2069\u200e]/g, "");
const NOTE = "ھەممە دۆلەتكە ئورتاق باھا. پوچتا ھەققى ئايرىم.";
const EUR = { enabled: true, local: "EUR", rates: { EUR: 0.0201, USD: 0.0235 }, asof: "2026-12-20T06:00:00Z" };
const CAD = { enabled: true, local: "CAD", rates: { CAD: 0.0324, USD: 0.0235, EUR: 0.0201 }, asof: "2026-12-20T06:00:00Z" };
const TR = { enabled: true, local: "TRY", rates: { USD: 0.0235, EUR: 0.0201 }, asof: "2026-12-20T06:00:00Z" };

function row(id, title, price) {
  return { id: Number(id), title, author: "سىناق ئاپتور", price, source: "romanlar.html", category: "رومانلار", image_url: "/kutadgu-logo.png",
    is_active: true, is_recommended: false, is_new: false, stock: 8, stock_status: "in_stock", sales_count: 0, created_at: "2026-08-01T00:00:00Z" };
}
const BOOKS = [row("91011", "سىناق كىتاب بىرىنچى", 153), row("91014", "سىناق كىتاب ئىككىنچى", 412.1)];

async function setup(page, answer, { night, choice } = {}) {
  await H.installReadSafeNetwork(page);
  await H.mockCartQuote(page, BOOKS);
  await page.addInitScript(({ cart, night, choice }) => {
    localStorage.setItem("kutadgu-cart-v1", JSON.stringify(cart));
    localStorage.setItem("kutadgu-shop-owner-v1", "guest");
    localStorage.removeItem("kutadgu-member-auth-v1");
    if (night) localStorage.setItem("kutadgu-theme", "night");
    if (choice) localStorage.setItem("kutadgu-currency", choice);
  }, { cart: [{ id: "91011", qty: 1 }, { id: "91014", qty: 2 }], night: !!night, choice: choice || "" });
  await page.route("**/api/currency", (r) => r.fulfill({ status: 200, contentType: "application/json", headers: { "cache-control": "private, no-store" }, body: JSON.stringify(answer) }));
  await page.route("**/rest/v1/books**", async (route) => {
    if (route.request().method() === "HEAD") return route.fulfill({ status: 206, contentType: "application/json", headers: { "content-range": "0-0/2" }, body: "" });
    return route.fulfill({ status: 206, contentType: "application/json", headers: { "content-range": "0-1/2" }, body: JSON.stringify(BOOKS) });
  });
}
async function openCart(page) {
  await page.goto("/cart.html", { waitUntil: "domcontentloaded" });
  await H.waitForShop(page);
  await expect(page.locator("#checkoutCard")).toBeVisible();
  await expect(page.locator("#cartItems")).toHaveAttribute("data-cart-quote", "ready");
}
async function previewOrder(page) {
  await page.locator("#customerName").fill("Aygul Test", { force: true });
  await page.locator("#customerPhone").fill("0555 000 11 11", { force: true });
  await page.locator("#customerCity").fill("Istanbul / Fatih", { force: true });
  await page.locator("#customerAddress").fill("Test street 1", { force: true });
  await page.locator("#prepareOrder").click();
  await expect(page.locator("#orderPreviewWrap")).toBeVisible();
  return strip(await page.locator("#orderPreview").innerText());
}

test("the cart shows the note and the switch, and the order message keeps lira as the main total", async ({ page }) => {
  await setup(page, EUR);
  await openCart(page);
  await expect(page.locator("[data-kc-note]").first()).toContainText(NOTE, { timeout: 15000 });
  const chips = await page.locator("[data-kc-note] .kc-chip").allInnerTexts();
  expect(chips).toEqual(expect.arrayContaining(["₺", "$"]));
  const text = await previewOrder(page);
  // 153 + 2 x 412.10 = 977.20 lira; 977.20 x 0.0201 = 19.64 euro (cut down)
  expect(text).toContain("جەمئىي: 977,20 ₺*");
  expect(text).toMatch(/تەخمىنەن 19,64\s*€ \(ئۇچۇر ئۈچۈن\)/);
  expect(text).not.toContain("تەخمىنىي");
  expect(text.indexOf("977,20 ₺")).toBeLessThan(text.indexOf("تەخمىنەن"));
});

test("with lira chosen the order message has no estimate line", async ({ page }) => {
  await setup(page, EUR, { choice: "TRY" });
  await openCart(page);
  const text = await previewOrder(page);
  expect(text).toContain("977,20 ₺");
  expect(text).not.toContain("تەخمىنەن");
});

test("a visitor in Turkey sees lira only, with no note; the switch lets them preview dollars and euros", async ({ page }) => {
  await setup(page, TR);
  await openCart(page);
  await expect(page.locator(".kc-chip").first()).toBeVisible({ timeout: 15000 });
  expect(await page.locator(".kc-main").count()).toBe(0);
  await expect(page.locator("[data-kc-note] .kc-note-text")).toHaveCount(0);
  await page.locator(".kc-chip", { hasText: "$" }).first().click();
  await expect(page.locator(".kc-main").first()).toContainText("$", { timeout: 5000 });
  await expect(page.locator("[data-kc-note] .kc-note-text")).toContainText(NOTE);
  await page.locator(".kc-chip", { hasText: "₺" }).first().click();
  await expect(page.locator(".kc-main")).toHaveCount(0);
});

test("the local-currency chip is separate from dollar and euro and Canada gets C$", async ({ page }) => {
  await setup(page, CAD);
  await openCart(page);
  await expect(page.locator(".kc-main").first()).toContainText("C$", { timeout: 15000 });
  const chips = await page.locator("[data-kc-note] .kc-chip").allInnerTexts();
  expect(chips.length).toBe(4);
  await page.locator(".kc-chip", { hasText: "€" }).first().click();
  await expect(page.locator(".kc-main").first()).toContainText("€", { timeout: 5000 });
  await page.locator(".kc-chip").first().click();
  await expect(page.locator(".kc-main").first()).toContainText("C$", { timeout: 5000 });
});

test("the book page has the note and switch placeholder, and no admin page loads them", async ({ page }) => {
  await setup(page, EUR);
  await page.goto("/book-shell.html?id=91011", { waitUntil: "domcontentloaded" });
  await expect(page.locator("[data-kc-note]").first()).toContainText(NOTE, { timeout: 15000 });
  const fs = require("fs");
  expect(fs.readFileSync(path.join(__dirname, "../../admin-new.html"), "utf8")).not.toContain("kutadgu-currency");
});

for (const theme of ["light", "night"]) {
  for (const w of [390, 1280]) {
    test("note and switch fit at " + w + "px in " + theme, async ({ page }) => {
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 900 });
      await setup(page, CAD, { night: theme === "night" });
      await openCart(page);
      await expect(page.locator("[data-kc-note] .kc-chip").first()).toBeVisible({ timeout: 15000 });
      for (const b of await page.locator("[data-kc-note] .kc-chip").all()) {
        const box = await b.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.width).toBeGreaterThanOrEqual(44);
      }
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over).toBeLessThanOrEqual(0);
      await page.locator("[data-kc-note]").first().scrollIntoViewIfNeeded();
      if (process.env.CROP_SHOTS) await page.screenshot({ path: path.join(process.env.CROP_SHOTS, "cart-" + theme + "-" + w + ".png") });
    });
  }
}
