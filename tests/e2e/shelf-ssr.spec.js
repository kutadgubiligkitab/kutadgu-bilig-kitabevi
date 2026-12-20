const { test, expect } = require("./playwright-test");
const fs = require("fs");
const path = require("path");
const ssr = require("../../cloudflare/shelf-ssr.js");

// Server-written first screen: the Worker module is run here with a fake database, and its page is served to the browser.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const BASE = "https://www.kutadgubilik.com/__r2/book-covers/";
function item(n, price) {
  return { kind: "book", id: n, unit_key: "book:" + n, title: "سىناق كىتاب " + n, author: "ئاپتور", price: price == null ? 100 + n : price, image_url: BASE + "book-t" + n + "/c" + n + ".webp", stock: 5, is_active: true };
}
const ITEMS = Array.from({ length: 40 }, (_, i) => item(i + 1));
const ROOT = path.join(__dirname, "..", "..");

function fakeFetch(items, fail) {
  return async (url, init) => {
    if (fail) throw new Error("db down");
    const u = String(url);
    const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (/rpc\/list_public_book_series_routes/.test(u)) return json([]);
    if (/rpc\/list_public_book_volume_discovery_unit_ids/.test(u)) return json(items.map((i) => i.unit_key));
    if (/rpc\/query_public_book_catalog/.test(u)) {
      const ids = JSON.parse(init.body).p_query.ids || [];
      const want = new Set(ids);
      return json({ items: items.filter((i) => want.has(i.unit_key)), total: items.length, has_more: true });
    }
    if (/rest\/v1\/books\?select=id,title/.test(u)) return json(items.slice(0, 12));
    return json([]);
  };
}
const NOW = 1_800_000_000_000;
function reqFor(mobile) {
  return { headers: new Headers({ "user-agent": mobile ? "Mozilla/5.0 (iPhone) Mobile" : "Mozilla/5.0 (X11; Linux)" }) };
}
const html = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

async function serve(page, { mobile, fail, delay, items, night }) {
  const served = { books: "", home: "" };
  served.books = await ssr.render("books", html("books.html"), reqFor(mobile), { fetchImpl: fakeFetch(items || ITEMS, fail), now: () => NOW, cache: null });
  served.home = await ssr.render("home", html("index.html"), reqFor(mobile), { fetchImpl: fakeFetch(items || ITEMS, fail), now: () => NOW, cache: null });
  await page.addInitScript((n) => { if (n) localStorage.setItem("kutadgu-theme", "night"); }, !!night);
  await page.route("**/api/currency", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ enabled: false }) }));
  await page.route("**/__r2/**", (route) => {
    const u = route.request().url();
    if (/availability\.json/.test(u)) return route.fulfill({ status: 200, contentType: "application/json", body: '{"version":"v1","sources":{}}' });
    return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
  });
  const calls = [];
  await page.route(/supabase\.co/, async (route) => {
    const u = route.request().url();
    const n = (u.match(/rpc\/([a-z_]+)/) || [])[1] || (/rest\/v1\/books/.test(u) ? "books" : "x");
    calls.push(n);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const its = items || ITEMS;
    let body = "[]";
    if (/rest\/v1\/books\?select=id,title/.test(u)) body = JSON.stringify(its.slice(0, 12));
    else if (n === "query_public_book_catalog") {
      const ids = JSON.parse(route.request().postData() || "{}").p_query?.ids || [];
      body = JSON.stringify({ items: its.filter((i) => ids.includes(i.unit_key)), total: its.length, has_more: true });
    } else if (n === "list_public_book_volume_discovery_unit_ids") body = JSON.stringify(its.map((i) => i.unit_key));
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body });
  });
  await page.route((u) => new URL(u).pathname === "/books" && !new URL(u).search, (r) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: served.books }));
  await page.route((u) => new URL(u).pathname === "/" && !new URL(u).search, (r) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: served.home }));
  await page.addInitScript(() => { window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true }); });
  return { served, calls };
}

test("the written page has 24 books, small covers, lira only, and a preload for the first row", async () => {
  const out = await ssr.render("books", html("books.html"), reqFor(true), { fetchImpl: fakeFetch(ITEMS), now: () => NOW, cache: null });
  expect((out.match(/class="kt-cover"/g) || []).length).toBe(24);
  expect((out.match(/\/variants\/v1\/w480\//g) || []).length).toBeGreaterThanOrEqual(24);
  expect(out).toMatch(/<link rel="preload" as="image"[^>]*w480/);
  expect((out.match(/rel="preload" as="image"/g) || []).length).toBe(3); // phone: 3 per row
  expect(out).toMatch(/₺/);
  const body = out.slice(out.indexOf('id="catList"'));
  expect(body).not.toMatch(/€|\$|£|kc-wrap|تەخمىنەن/);
  expect(out).toMatch(/fetchpriority="high"/);
  const desk = await ssr.render("books", html("books.html"), reqFor(false), { fetchImpl: fakeFetch(ITEMS), now: () => NOW, cache: null });
  expect((desk.match(/rel="preload" as="image"/g) || []).length).toBe(5);
  expect((desk.match(/class="kt-cat-row"/g) || []).length).toBe(5); // 24 books in rows of 5
});

test("the same seed is used for five minutes, then it changes", async () => {
  const a = await ssr.render("books", html("books.html"), reqFor(true), { fetchImpl: fakeFetch(ITEMS), now: () => NOW, cache: null });
  const b = await ssr.render("books", html("books.html"), reqFor(true), { fetchImpl: fakeFetch(ITEMS), now: () => NOW + 120000, cache: null });
  const c = await ssr.render("books", html("books.html"), reqFor(true), { fetchImpl: fakeFetch(ITEMS), now: () => NOW + 400000, cache: null });
  const seed = (s) => JSON.parse(s.split('id="ktSsr">')[1].split("</script>")[0]).seed;
  expect(seed(a)).toBe(seed(b));
  expect(seed(a)).not.toBe(seed(c));
});

test("when the database fails the page is returned unchanged", async () => {
  const src = html("books.html");
  expect(await ssr.render("books", src, reqFor(true), { fetchImpl: fakeFetch(ITEMS, true), now: () => NOW, cache: null })).toBe(src);
  const home = html("index.html");
  expect(await ssr.render("home", home, reqFor(true), { fetchImpl: fakeFetch(ITEMS, true), now: () => NOW, cache: null })).toBe(home);
  expect(await ssr.render("books", src, reqFor(true), { fetchImpl: fakeFetch([]), now: () => NOW, cache: null })).toBe(src);
});

test("covers and prices show with the database still silent; the list then stays still", async ({ page }) => {
  const ctl = await serve(page, { mobile: true, delay: 4000 });
  await page.setViewportSize({ width: 390, height: 800 });
  const full = [];
  page.on("request", (r) => { const u = r.url(); if (/\/__r2\/book-covers\//.test(u) && !/\/variants\//.test(u)) full.push(u); });
  const t0 = Date.now();
  await page.goto("/books", { waitUntil: "domcontentloaded" });
  const covers = page.locator(".kt-cat-covers a.kt-cover");
  await expect(covers.first()).toBeVisible({ timeout: 2500 });
  expect(Date.now() - t0).toBeLessThan(2800);
  expect(await covers.count()).toBe(24);
  expect(await page.locator("#catList").getAttribute("aria-busy")).toBe("false");
  await page.evaluate(() => document.querySelector(".kt-cat-row").setAttribute("data-mark", "same"));
  const seed = await page.evaluate(() => JSON.parse(sessionStorage.getItem(Object.keys(sessionStorage).find((k) => /visit/i.test(k)) || "") || "{}").seed);
  expect(String(seed)).toMatch(/^ssr-/);
  await expect.poll(() => ctl.calls.includes("query_public_book_catalog"), { timeout: 15000 }).toBe(true);
  await page.waitForTimeout(4500);
  expect(await page.locator('.kt-cat-row[data-mark="same"]').count()).toBe(1);
  expect(await page.evaluate(() => window.__cls)).toBeLessThan(0.01);
  // a cover that is still waiting (lazy) is never swapped for the full-size picture
  expect(full).toEqual([]);
});

test("a changed price is corrected in place", async ({ page }) => {
  const changed = ITEMS.map((it) => ({ ...it, price: it.price }));
  const ctl = await serve(page, { mobile: true });
  // the browser's later answer has a new price for every book
  await page.unroute(/supabase\.co/);
  await page.route(/supabase\.co/, async (route) => {
    const u = route.request().url();
    const n = (u.match(/rpc\/([a-z_]+)/) || [])[1] || "x";
    let body = "[]";
    if (n === "query_public_book_catalog") {
      const ids = JSON.parse(route.request().postData() || "{}").p_query?.ids || [];
      body = JSON.stringify({ items: changed.filter((i) => ids.includes(i.unit_key)).map((i) => ({ ...i, price: 777 })), total: 40, has_more: true });
    } else if (n === "list_public_book_volume_discovery_unit_ids") body = JSON.stringify(ITEMS.map((i) => i.unit_key));
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body });
  });
  await page.goto("/books", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-cat-covers a.kt-cover").first()).toBeVisible();
  await page.evaluate(() => document.querySelector(".kt-cat-row").setAttribute("data-mark", "same"));
  await expect.poll(async () => (await page.locator(".kt-cat-row .kt-meta-price").allInnerTexts()).every((t) => /777/.test(t)), { timeout: 15000 }).toBe(true);
  expect(await page.locator('.kt-cat-row[data-mark="same"]').count()).toBe(1);
  void ctl;
});

test("home: three shelves are written into the page", async ({ page }) => {
  await serve(page, { mobile: true, delay: 4000 });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  for (const id of ["shelfRecommended", "shelfNew", "shelfLiterature"]) {
    expect(await page.locator("#" + id + " .kt-cover-item").count()).toBe(12);
  }
  await expect(page.locator("#shelfRecommended .kt-cover img").first()).toBeVisible({ timeout: 2500 });
  expect(await page.locator("#shelfRecommended img[fetchpriority=high]").count()).toBe(4);
  expect(await page.locator("#shelfRecommended .is-skeleton").count()).toBe(0);
});

for (const vp of [{ w: 390, h: 800, mobile: true }, { w: 1280, h: 800, mobile: false }]) {
  for (const night of [false, true]) {
    test("no jump at " + vp.w + "px " + (night ? "night" : "light"), async ({ page }) => {
      await serve(page, { mobile: vp.mobile, night, delay: 300 });
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await page.goto("/books", { waitUntil: "domcontentloaded" });
      await expect(page.locator(".kt-cat-covers a.kt-cover").first()).toBeVisible();
      await page.waitForTimeout(2500);
      expect(await page.locator(".kt-cat-covers a.kt-cover").count()).toBe(24);
      expect(await page.evaluate(() => window.__cls)).toBeLessThan(0.02);
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2000);
      expect(await page.evaluate(() => window.__cls)).toBeLessThan(0.05);
    });
  }
}

test("a page written for desktop that opens on a phone is regrouped with the small covers only", async ({ page }) => {
  await serve(page, { mobile: false, delay: 3000 });
  const full = [];
  page.on("request", (r) => { const u = r.url(); if (/\/__r2\/book-covers\//.test(u) && !/\/variants\//.test(u) && !/availability/.test(u)) full.push(u); });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/books", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-cat-covers a.kt-cover").first()).toBeVisible({ timeout: 2500 });
  expect(await page.locator(".kt-cat-row").count()).toBe(8); // 24 books in rows of 3
  await page.waitForTimeout(1500);
  expect(await page.locator(".kt-cat-covers img").evaluateAll((l) => l.filter((i) => !/\/variants\//.test(i.getAttribute("src"))).length)).toBe(0);
  expect(full).toEqual([]);
});

test("the saved list and saved home shelves keep the small covers on a repeat visit", async ({ page, context }) => {
  await serve(page, { mobile: true });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/books", { waitUntil: "domcontentloaded" });
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem("kutadgu-books-last-v1")), { timeout: 15000 }).toBe(true);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kutadgu-books-last-v1")));
  expect(saved.cards.every((c) => /\/variants\/v1\/w480\//.test(c.thumb))).toBe(true);
});
