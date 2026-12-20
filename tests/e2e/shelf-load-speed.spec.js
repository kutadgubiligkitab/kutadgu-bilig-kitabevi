const { test, expect } = require("./playwright-test");
const path = require("path");

// Shelf covers: small pictures, first row at once, fallback to the full picture, no layout jump. Test data only.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const BASE = "https://www.kutadgubilik.com/__r2/book-covers/";
function item(n, key) {
  return { kind: "book", id: n, unit_key: "book:" + n, title: "سىناق كىتاب " + n, author: "ئاپتور", price: 100 + n, image_url: BASE + key + ".webp", stock: 5, is_active: true };
}
const ITEMS = Array.from({ length: 24 }, (_, i) => item(i + 1, "book-t" + (i + 1) + "/c" + (i + 1)));
const MISSING = 3; // this book has no small picture

async function setup(page, opts = {}) {
  const asked = [];
  await page.addInitScript((night) => { if (night) localStorage.setItem("kutadgu-theme", "night"); }, !!opts.night);
  await page.route("**/api/currency", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(opts.currency || { enabled: false }) }));
  await page.route("**/__r2/**", async (route) => {
    const url = route.request().url();
    asked.push(url);
    if (/availability\.json/.test(url)) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ version: "v1", sources: {} }) });
    if (url.includes("/variants/v1/w480/book-t" + MISSING + "/")) return route.fulfill({ status: 404, body: "" });
    if (opts.delay) await new Promise((r) => setTimeout(r, opts.delay));
    return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
  });
  await page.route(/supabase\.co/, async (route) => {
    const u = route.request().url();
    const n = (u.match(/rpc\/([a-z_]+)/) || [])[1] || "x";
    let body = "[]";
    if (/rest\/v1\/books\?select=id,title/.test(u)) body = JSON.stringify(ITEMS.slice(0, 12));
    else if (n === "query_public_book_catalog") body = JSON.stringify({ items: ITEMS, total: 730, has_more: true });
    else if (n === "list_public_book_volume_discovery_unit_ids") body = JSON.stringify(ITEMS.map((i) => i.unit_key));
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body });
  });
  return asked;
}
const clsOf = (page) => page.evaluate(() => window.__cls || 0);
async function trackCls(page) {
  await page.addInitScript(() => { window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true }); });
}

test("/books shelf covers load the small picture, never the full one", async ({ page }) => {
  const asked = await setup(page);
  await page.goto("/books", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-cover img").first()).toBeVisible({ timeout: 15000 });
  await expect.poll(() => page.locator(".kt-cover img").evaluateAll((l) => l.filter((i) => i.complete && i.naturalWidth > 0).length)).toBeGreaterThan(3);
  const srcs = await page.locator(".kt-cover img").evaluateAll((l) => l.map((i) => i.getAttribute("src")));
  expect(srcs.filter((s) => /\/variants\/v1\/w480\//.test(s)).length).toBeGreaterThan(10);
  expect(asked.some((u) => /book-t1\/c1\.webp$/.test(u))).toBe(false);
});

test("a book with no small picture falls back to the full one and is not blank", async ({ page }) => {
  const asked = await setup(page);
  await page.goto("/books", { waitUntil: "domcontentloaded" });
  const img = page.locator('a.kt-cover[aria-label="سىناق كىتاب ' + MISSING + '"] img');
  await img.scrollIntoViewIfNeeded();
  await expect.poll(() => img.evaluate((i) => i.complete && i.naturalWidth > 0 && /book-t3\/c3\.webp$/.test(i.getAttribute("src")))).toBe(true);
  await expect(page.locator(".kt-cover--blank")).toHaveCount(0);
});

test("the first row loads at once with high priority, later rows stay lazy", async ({ page }) => {
  await setup(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/books", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-cover img").first()).toBeVisible({ timeout: 15000 });
  const info = await page.locator(".kt-cat-row").evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll(".kt-cover img")].map((i) => [i.getAttribute("loading"), i.getAttribute("fetchpriority")])));
  expect(info[0].every(([l, p]) => l === "eager" && p === "high")).toBe(true);
  expect(info[1].every(([l]) => l === "lazy")).toBe(true);
  const dims = await page.locator(".kt-cover img").first().evaluate((i) => [i.getAttribute("width"), i.getAttribute("height")]);
  expect(dims).toEqual(["140", "203"]);
});

test("home shelves use small pictures and the first shelf's first covers are eager", async ({ page }) => {
  const asked = await setup(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#shelfRecommended .kt-cover img").first()).toBeVisible({ timeout: 15000 });
  const eager = await page.locator("#shelfRecommended .kt-cover img").evaluateAll((l) => l.map((i) => i.getAttribute("loading")));
  expect(eager.slice(0, 4)).toEqual(["eager", "eager", "eager", "eager"]);
  expect(eager[5]).toBe("lazy");
  expect(await page.locator("#shelfRecommended .kt-cover img").first().getAttribute("src")).toMatch(/\/variants\/v1\/w480\//);
});

for (const theme of ["light", "night"]) {
  for (const w of [390, 1280]) {
    test("no layout jump and covers fit at " + w + "px in " + theme, async ({ page }) => {
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 900 });
      await trackCls(page);
      await setup(page, { night: theme === "night", delay: 150 });
      await page.goto("/books", { waitUntil: "domcontentloaded" });
      await expect(page.locator(".kt-cover img").first()).toBeVisible({ timeout: 15000 });
      await page.waitForTimeout(1200);
      expect(await clsOf(page)).toBeLessThan(0.02);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over).toBeLessThanOrEqual(0);
      if (process.env.CROP_SHOTS) await page.screenshot({ path: path.join(process.env.CROP_SHOTS, "shelf-" + theme + "-" + w + ".png") });
    });
  }
}
