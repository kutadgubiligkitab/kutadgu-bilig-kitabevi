const { test, expect } = require("./playwright-test");
const path = require("path");

// Browser copy of the last list: drawn at once on a repeat visit, refreshed quietly, nothing jumps. Test data only.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const BASE = "https://www.kutadgubilik.com/__r2/book-covers/";
function item(n, price) {
  return { kind: "book", id: n, unit_key: "book:" + n, title: "سىناق كىتاب " + n, author: "ئاپتور", price: price == null ? 100 + n : price, image_url: BASE + "book-t" + n + "/c" + n + ".webp", stock: 5, is_active: true };
}
const ITEMS = Array.from({ length: 24 }, (_, i) => item(i + 1));

async function setup(page, ctl) {
  await page.addInitScript((night) => { if (night) localStorage.setItem("kutadgu-theme", "night"); }, !!ctl.night);
  await page.route("**/api/currency", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ enabled: false }) }));
  await page.route("**/__r2/**", (route) => {
    if (/availability\.json/.test(route.request().url())) return route.fulfill({ status: 200, contentType: "application/json", body: "{\"version\":\"v1\",\"sources\":{}}" });
    return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
  });
  await page.route(/supabase\.co/, async (route) => {
    const u = route.request().url();
    const n = (u.match(/rpc\/([a-z_]+)/) || [])[1] || "x";
    ctl.calls.push(n);
    if (ctl.fail && (n === "query_public_book_catalog" || /rest\/v1\/books\?select=id,title/.test(u))) return route.abort();
    if (ctl.delay) await new Promise((r) => setTimeout(r, ctl.delay));
    const items = ctl.items || ITEMS;
    let body = "[]";
    if (/rest\/v1\/books\?select=id,title/.test(u)) body = JSON.stringify(items.slice(0, 12));
    else if (n === "query_public_book_catalog") body = JSON.stringify({ items, total: 730, has_more: true });
    else if (n === "list_public_book_volume_discovery_unit_ids") body = JSON.stringify(ITEMS.map((i) => i.unit_key));
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body });
  });
  await page.addInitScript(() => { window.__cls = 0; window.__shifts = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; window.__shifts.push([Math.round(e.startTime), e.value.toFixed(3), (e.sources || []).map((x) => (x.node && (x.node.className || x.node.nodeName)) + "").join("|")]); } }).observe({ type: "layout-shift", buffered: true }); });
}
const cards = (page) => page.locator(".kt-cat-covers a.kt-cover");
const prices = (page) => page.locator(".kt-cat-row .kt-meta-price").allInnerTexts();

async function firstVisit(page, ctl) {
  await page.goto("/books", { waitUntil: "domcontentloaded" });
  await expect(cards(page).first()).toBeVisible({ timeout: 15000 });
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem("kutadgu-books-last-v1"))).toBe(true);
}

test("a repeat visit draws the saved list before the database answers, then keeps it still", async ({ page, context }) => {
  const ctl = { calls: [] };
  await setup(page, ctl);
  await firstVisit(page, ctl);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kutadgu-books-last-v1")));
  expect(saved.cards.length).toBe(24);
  expect(JSON.stringify(saved)).not.toMatch(/cart|member|token|email/i);
  // repeat visit: a new tab (new session), the database answers only after 3 s
  const page2 = await context.newPage();
  const ctl2 = { calls: [], delay: 3000 };
  await setup(page2, ctl2);
  const t0 = Date.now();
  await page2.goto("/books", { waitUntil: "domcontentloaded" });
  await expect(cards(page2).first()).toBeVisible({ timeout: 2500 });
  expect(Date.now() - t0).toBeLessThan(2800);
  expect(await cards(page2).count()).toBe(24);
  await expect(page2.locator(".kt-skel, [class*=skeleton]")).toHaveCount(0);
  await page2.evaluate(() => { document.querySelector(".kt-cat-row").setAttribute("data-mark", "same"); });
  await expect.poll(() => ctl2.calls.includes("query_public_book_catalog"), { timeout: 15000 }).toBe(true);
  await page2.waitForTimeout(3500);
  // the same row element is still there: nothing was redrawn
  expect(await page2.locator('.kt-cat-row[data-mark="same"]').count()).toBe(1);
  if (process.env.DBG) console.log(JSON.stringify(await page2.evaluate(() => window.__shifts)));
  expect(await page2.evaluate(() => window.__cls)).toBeLessThan(0.01);
});

test("a changed price is corrected in place and a failed refresh leaves the list on screen", async ({ page, context }) => {
  const ctl = { calls: [] };
  await setup(page, ctl);
  await firstVisit(page, ctl);
  const page2 = await context.newPage();
  const changed = ITEMS.map((it) => (it.id === 1 ? { ...it, price: 999 } : it));
  const ctl2 = { calls: [], items: changed, delay: 300 };
  await setup(page2, ctl2);
  await page2.goto("/books", { waitUntil: "domcontentloaded" });
  await expect(cards(page2).first()).toBeVisible({ timeout: 5000 });
  await page2.evaluate(() => { document.querySelector(".kt-cat-row").setAttribute("data-mark", "same"); });
  await expect.poll(async () => (await prices(page2)).some((t) => /999/.test(t)), { timeout: 15000 }).toBe(true);
  expect(await page2.locator('.kt-cat-row[data-mark="same"]').count()).toBe(1);
  // failed refresh
  const page3 = await context.newPage();
  const ctl3 = { calls: [], fail: true };
  await setup(page3, ctl3);
  await page3.goto("/books", { waitUntil: "domcontentloaded" });
  await expect(cards(page3).first()).toBeVisible({ timeout: 5000 });
  await page3.waitForTimeout(2500);
  expect(await cards(page3).count()).toBe(24);
  await expect(page3.locator(".kt-cat-retry")).toHaveCount(0);
});

test("when the books changed the list is redrawn; an old or foreign copy is not used", async ({ page, context }) => {
  const ctl = { calls: [] };
  await setup(page, ctl);
  await firstVisit(page, ctl);
  const page2 = await context.newPage();
  const fewer = ITEMS.filter((it) => it.id !== 2);
  const ctl2 = { calls: [], items: fewer, delay: 300 };
  await setup(page2, ctl2);
  await page2.goto("/books", { waitUntil: "domcontentloaded" });
  await expect.poll(() => cards(page2).count(), { timeout: 15000 }).toBe(23);
  // a copy older than 14 days is ignored
  await page2.evaluate(() => { const v = JSON.parse(localStorage.getItem("kutadgu-books-last-v1")); v.at = Date.now() - 15 * 24 * 3600 * 1000; localStorage.setItem("kutadgu-books-last-v1", JSON.stringify(v)); });
  const page3 = await context.newPage();
  const ctl3 = { calls: [], delay: 2500 };
  await setup(page3, ctl3);
  await page3.goto("/books", { waitUntil: "domcontentloaded" });
  await page3.waitForTimeout(1200);
  expect(await cards(page3).count()).toBe(0);
});

test("home shelves draw the saved books at once and keep them still", async ({ page, context }) => {
  const ctl = { calls: [] };
  await setup(page, ctl);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#shelfRecommended .kt-cover").first()).toBeVisible({ timeout: 15000 });
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem("kutadgu-home-shelves-v1"))).toBe(true);
  const page2 = await context.newPage();
  const ctl2 = { calls: [], delay: 3000 };
  await setup(page2, ctl2);
  const t0 = Date.now();
  await page2.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page2.locator("#shelfRecommended .kt-cover").first()).toBeVisible({ timeout: 2500 });
  expect(Date.now() - t0).toBeLessThan(2800);
  await page2.evaluate(() => { document.querySelector("#shelfRecommended ul[data-covers]").setAttribute("data-mark", "same"); });
  await page2.waitForTimeout(4200);
  expect(await page2.locator('#shelfRecommended ul[data-covers][data-mark="same"]').count()).toBe(1);
  expect(await page2.evaluate(() => window.__cls)).toBeLessThan(0.01);
});

for (const theme of ["light", "night"]) {
  for (const w of [390, 1280]) {
    test("repeat visit does not jump at " + w + "px in " + theme, async ({ page, context }) => {
      const ctl = { calls: [], night: theme === "night" };
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 900 });
      await setup(page, ctl);
      await firstVisit(page, ctl);
      const page2 = await context.newPage();
      await page2.setViewportSize({ width: w, height: w === 390 ? 844 : 900 });
      await setup(page2, { calls: [], night: theme === "night", delay: 800 });
      await page2.goto("/books", { waitUntil: "domcontentloaded" });
      await expect(cards(page2).first()).toBeVisible({ timeout: 5000 });
      await page2.waitForTimeout(2200);
      expect(await page2.evaluate(() => window.__cls)).toBeLessThan(0.01);
      const over = await page2.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over).toBeLessThanOrEqual(0);
      if (process.env.CROP_SHOTS) await page2.screenshot({ path: path.join(process.env.CROP_SHOTS, "copy-" + theme + "-" + w + ".png") });
    });
  }
}

// The page can be painted before its deferred scripts have run. By itself that happens only now and then,
// so here the catalog script is held until the first paint: what it draws must not move what was on screen.
// The script after it is held until the books are drawn, so a frame shows them (as on a slow line).
for (const w of [390, 1280]) {
  test("a paint before the catalog script does not make the books page jump at " + w + "px", async ({ page, context }) => {
    const ctl = { calls: [] };
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 900 });
    await setup(page, ctl);
    await firstVisit(page, ctl);
    const page2 = await context.newPage();
    await page2.setViewportSize({ width: w, height: w === 390 ? 844 : 900 });
    await setup(page2, { calls: [], delay: 800 });
    const gate = () => { let open; const wait = new Promise((r) => { open = r; }); return { wait, open }; };
    const painted = gate();
    const drawn = gate();
    await page2.route(/\/kt-catalog\.js/, async (route) => { await painted.wait; return route.fallback(); });
    await page2.route(/\/supabase-config\.js/, async (route) => { await drawn.wait; return route.fallback(); });
    await page2.goto("/books", { waitUntil: "commit" });
    await page2.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0);
    painted.open();
    await expect(cards(page2).first()).toBeVisible({ timeout: 15000 });
    await page2.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    drawn.open();
    await page2.waitForTimeout(2200);
    expect(await page2.evaluate(() => window.__cls)).toBeLessThan(0.01);
    await expect(page2.locator(".kt-cat-clear")).toBeHidden();
  });
}
