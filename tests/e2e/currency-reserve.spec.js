const { test, expect } = require("./playwright-test");
const fs = require("fs");
const path = require("path");
const ssr = require("../../cloudflare/shelf-ssr.js");

// The converted price's room is kept up front, so the page does not move when the estimate arrives. Test data only.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const ITEMS = Array.from({ length: 24 }, (_, i) => ({ kind: "book", id: i + 1, unit_key: "book:" + (i + 1), title: "سىناق كىتاب " + (i + 1), author: "ئاپتور", price: 280 + i, image_url: "https://www.kutadgubilik.com/__r2/book-covers/b" + i + "/c.webp", is_active: true }));
const EUR = { enabled: true, local: "EUR", rates: { EUR: 0.0201, USD: 0.0235 }, asof: "2026-12-20T06:00:00Z" };
const OFF = { enabled: false };

async function setup(page, { answer, hint, night, delay = 900 }) {
  await page.addInitScript(({ hint, night }) => {
    if (night) localStorage.setItem("kutadgu-theme", "night");
    if (hint) localStorage.setItem("kutadgu-currency-hint", hint);
    window.__cls = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true });
  }, { hint, night: !!night });
  await page.route("**/api/currency", async (r) => { await new Promise((x) => setTimeout(x, delay)); r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) }); });
  await page.route("**/__r2/**", (route) => /availability\.json/.test(route.request().url())
    ? route.fulfill({ status: 200, contentType: "application/json", body: '{"version":"v1","sources":{}}' })
    : route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await page.route(/supabase\.co/, (route) => {
    const u = route.request().url();
    let body = "[]";
    if (/query_public_book_catalog/.test(u)) body = JSON.stringify({ items: ITEMS, total: 24, has_more: false });
    else if (/unit_ids/.test(u)) body = JSON.stringify(ITEMS.map((i) => i.unit_key));
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body });
  });
}

for (const vp of [{ w: 390, h: 800 }, { w: 1280, h: 800 }]) {
  for (const night of [false, true]) {
    test("a repeat visitor abroad: no jump when the estimate arrives (" + vp.w + "px, " + (night ? "night" : "light") + ")", async ({ page }) => {
      await setup(page, { answer: EUR, hint: "1", night });
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await page.goto("/books?q=x", { waitUntil: "domcontentloaded" });
      const price = page.locator(".kt-meta-price").first();
      await expect(price).toContainText("₺", { timeout: 15000 });
      const before = (await price.boundingBox()).height;
      await expect(price.locator(".kc-main")).toContainText("تەخمىنەن", { timeout: 15000 });
      await page.waitForTimeout(500);
      const after = (await price.boundingBox()).height;
      expect(Math.abs(after - before)).toBeLessThan(0.6);
      expect(await page.evaluate(() => window.__cls)).toBeLessThan(0.001);
    });
  }
}

test("a visitor in Turkey keeps no extra room", async ({ page }) => {
  await setup(page, { answer: OFF, hint: "0" });
  await page.goto("/books?q=x", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-meta-price").first()).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => document.documentElement.classList.contains("kc-reserve"))).toBe(false);
  expect(await page.locator(".kt-meta-price").first().evaluate((e) => e.getBoundingClientRect().height)).toBeLessThan(33);
});

test("choosing lira only removes the room; the hint follows the answer", async ({ page }) => {
  await setup(page, { answer: EUR, hint: "" , delay: 100 });
  await page.goto("/books?q=x", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-meta-price .kc-main").first()).toBeVisible({ timeout: 15000 });
  expect(await page.evaluate(() => localStorage.getItem("kutadgu-currency-hint"))).toBe("1");
  await page.evaluate(() => window.KutadguCurrency.setChoice("TRY"));
  expect(await page.evaluate(() => document.documentElement.classList.contains("kc-reserve"))).toBe(false);
});

test("the written page only says yes or no for outside Turkey, never a currency; crawlers get nothing", async () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "..", "books.html"), "utf8");
  const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
  const fetchImpl = async (u, i) => {
    u = String(u);
    if (/unit_ids/.test(u)) return json(ITEMS.map((x) => x.unit_key));
    if (/query_public/.test(u)) { const w = JSON.parse(i.body).p_query.ids; return json({ items: ITEMS.filter((x) => w.includes(x.unit_key)) }); }
    return json([]);
  };
  const req = (country) => ({ headers: new Headers({ "user-agent": "Mobile" }), cf: country ? { country } : undefined });
  const de = await ssr.render("books", html, req("DE"), { fetchImpl, now: () => 1, cache: null });
  const tr = await ssr.render("books", html, req("TR"), { fetchImpl, now: () => 1, cache: null });
  const bot = await ssr.render("books", html, req(""), { fetchImpl, now: () => 1, cache: null });
  expect(de).toMatch(/<html data-kc-reserve="1" /);
  expect(tr).not.toMatch(/data-kc-reserve/);
  expect(bot).not.toMatch(/data-kc-reserve/);
  expect(de).not.toMatch(/€|EUR|Germany|DE"/);
});
