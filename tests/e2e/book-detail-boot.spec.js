const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const BOOK_ID = "252";

// Preview and local hosts have no /book/<id> rewrite, so they open the shell with ?id=.
// Production keeps /book/<id>. Same rule as book-clean-urls.spec.js.
const PREVIEW_HOST_RE = /^(?:127\.0\.0\.1|localhost)$|\.pages\.dev$/i;
function bookRoutePath(id) {
  const base = (test.info().project.use && test.info().project.use.baseURL) || "http://127.0.0.1";
  return PREVIEW_HOST_RE.test(new URL(base).hostname) ? `/book-shell.html?id=${id}` : `/book/${id}`;
}

function textUrl(url) {
  try { return decodeURIComponent(url); } catch (error) { return String(url || ""); }
}

function pageBookUrl(url) {
  const text = textUrl(url);
  /* Redesigned book page reads id=eq.<id>; legacy shop.js reads id=in.(<id>). Match both. */
  return /\/rest\/v1\/books\?/.test(text) && new RegExp(`(?:^|[?&])id=(?:in\\.\\(|eq\\.)${BOOK_ID}\\)?(?:&|$)`).test(text);
}

function savedBooksUrl(url) {
  const text = textUrl(url);
  return /\/rest\/v1\/books\?/.test(text) && /(?:^|[?&])id=in\.\(/.test(text) && !pageBookUrl(text);
}

function availabilityHead(request) {
  if (request.method() !== "HEAD") return false;
  const text = textUrl(request.url());
  return /\/rest\/v1\/books\?/.test(text) && /(?:^|[?&])select=id(?:&|$)/.test(text) && /is_active=eq\.true/.test(text);
}

async function silenceAnalytics(page) {
  await page.route("**/rest/v1/analytics_events**", (route) => route.fulfill({
    status: 201,
    contentType: "application/json",
    body: ""
  }));
}

async function rememberSavedBooks(page) {
  await page.addInitScript(() => {
    const now = Date.now();
    sessionStorage.setItem("kutadgu-catalog-active-count-v1", JSON.stringify({ total: 350, at: now }));
    localStorage.setItem("kutadgu-cart-v1", JSON.stringify([{ id: "100", qty: 1 }]));
    localStorage.setItem("kutadgu-favorites-v1", JSON.stringify(["101"]));
    localStorage.setItem("kutadgu-recent-v1", JSON.stringify(["102"]));
  });
}

async function detailState(page) {
  return page.evaluate(() => {
    const cart = document.querySelector("#ktAddCart");
    return {
      h1: (document.querySelector(".book-detail-info h1") || {}).textContent || "",
      purchase: !!(cart && !cart.hidden),
      price: (document.querySelector("#ktBookPrice") || {}).textContent || "",
      cartDisabled: cart ? cart.disabled : null,
      fav: !!document.querySelector("#ktFavorite"),
      gallery: !!document.querySelector("#ktInteriorThumbs"),
      reviews: !!document.querySelector("[data-book-reviews]"),
      related: !!document.querySelector("#ktRelated"),
      authorHref: (document.querySelector(".book-author a") || {}).getAttribute ? document.querySelector(".book-author a").getAttribute("href") || "" : "",
      shop: typeof window.kutadguShop === "object" && !!window.kutadguShop
    };
  });
}

function detailReady(state) {
  return !!(
    state.purchase &&
    state.h1.trim() &&
    state.h1 !== "كىتاب" &&
    state.price.trim() &&
    (state.authorHref.includes("/author/") || state.authorHref.includes("author=")) &&
    state.fav &&
    state.related &&
    state.reviews &&
    state.shop
  );
}

async function expectCompleteDetail(page) {
  let latest = null;
  await expect.poll(async () => {
    latest = await detailState(page);
    return detailReady(latest);
  }, { timeout: 15000 }).toBe(true);
  const state = latest || await detailState(page);
  expect(state.h1.trim()).not.toBe("");
  expect(state.h1).not.toBe("كىتاب");
  expect(state.price.trim()).not.toBe("");
  expect(state.authorHref).toMatch(/[?&]author=|\/author\//);
  expect(state.fav).toBe(true);
  expect(state.related).toBe(true);
  expect(state.reviews).toBe(true);
  expect(state.shop).toBe(true);
  return state;
}

test.beforeEach(async ({ page }) => {
  await silenceAnalytics(page);
  H.allowLiveCatalogReads(page);
});

test("direct entry with saved books completes the detail page without reload", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await rememberSavedBooks(page);
  await page.goto(bookRoutePath(BOOK_ID), { waitUntil: "commit" });
  const state = await expectCompleteDetail(page);
  expect(state.gallery).toBe(true);
  expect(state.cartDisabled).toBe(false);
  await page.locator("#ktFavorite").click();
  await expect.poll(async () => page.evaluate(() => {
    const raw = localStorage.getItem("kutadgu-favorites-v1") || "[]";
    return JSON.parse(raw).map(String);
  })).toContain(BOOK_ID);
  await page.locator("#ktAddCart").click();
  await expect.poll(async () => page.evaluate((id) => {
    const raw = localStorage.getItem("kutadgu-cart-v1") || "[]";
    return JSON.parse(raw).some((item) => String(item && item.id) === id);
  }, BOOK_ID)).toBe(true);
  expect(errors).toEqual([]);
});

test("phone-width direct entry completes the same detail page without reload", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await rememberSavedBooks(page);
  await page.goto(bookRoutePath(BOOK_ID), { waitUntil: "commit" });
  const state = await expectCompleteDetail(page);
  expect(state.gallery).toBe(true);
  expect(state.cartDisabled).toBe(false);
});

test("a storefront card opens a complete detail page without reload", async ({ page }) => {
  await page.goto("/books", { waitUntil: "commit" });
  /* Redesigned shelves link covers with a.kt-cover; preview hosts use book-shell.html?id=. */
  const card = page.locator("a.kt-cover[href]").first();
  await expect(card).toBeVisible({ timeout: 15000 });
  await card.click();
  await expect(page).toHaveURL(/\/book\/\d+|book-shell\.html\?id=\d+/);
  await expectCompleteDetail(page);
});

test("held credits and saved-book requests do not block purchase", async ({ page }) => {
  let releaseCredits;
  let releaseSaved;
  const creditsGate = new Promise((resolve) => { releaseCredits = resolve; });
  const savedGate = new Promise((resolve) => { releaseSaved = resolve; });
  const seen = [];
  await rememberSavedBooks(page);
  await page.route("**/rest/v1/book_credits**", async (route) => {
    seen.push("credits");
    await creditsGate;
    await route.continue();
  });
  await page.route("**/rest/v1/books**", async (route) => {
    if (!savedBooksUrl(route.request().url())) return route.continue();
    seen.push("saved");
    await savedGate;
    await route.continue();
  });
  await page.goto(bookRoutePath(BOOK_ID), { waitUntil: "commit" });
  await expect.poll(async () => (await detailState(page)).purchase, { timeout: 6000 }).toBe(true);
  const early = await detailState(page);
  expect(early.authorHref).toMatch(/[?&]author=|\/author\//);
  /* Credits are no longer read by the redesigned book page, so only the saved-book request is awaited. */
  /* Held credits and saved-book requests do not block purchase (asserted above). */
  releaseCredits();
  releaseSaved();
  await expectCompleteDetail(page);
});

/* Retired: asserted the removed data-detail-boot="pending" attribute.
   Replacement: the add button is disabled while the book request is pending and enabled once it loads. */
test("the add button stays disabled while the book request is pending, then enables after it loads", async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let matched = false;
  await rememberSavedBooks(page);
  await page.route("**/rest/v1/books**", async (route) => {
    if (!pageBookUrl(route.request().url())) return route.continue();
    matched = true;
    await Promise.race([gate, new Promise((r) => setTimeout(r, 20000))]);
    await route.continue();
  });
  await page.goto(bookRoutePath(BOOK_ID), { waitUntil: "commit" });
  await expect.poll(() => matched).toBe(true);
  await page.waitForTimeout(300);
  const held = await detailState(page);
  expect(held.purchase).toBe(false);
  release();
  const done = await expectCompleteDetail(page);
  expect(done.purchase).toBe(true);
  expect(done.cartDisabled).toBe(false);
});

/* Retired: clicked a boot-state retry button that the redesigned page does not render.
   Replacement: a failed book request never enables the add button. */
test("a failed book request never enables the add button", async ({ page }) => {
  await rememberSavedBooks(page);
  await page.route("**/rest/v1/books**", async (route) => {
    if (!pageBookUrl(route.request().url())) return route.continue();
    return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
  });
  await page.goto(bookRoutePath(BOOK_ID), { waitUntil: "commit" });
  await page.waitForTimeout(2000);
  const failed = await detailState(page);
  expect(failed.purchase).toBe(false);
  /* The button stays hidden for a book that never loaded (asserted above). */
});

test("a held app config shows the book without enabling purchase until config arrives", async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await rememberSavedBooks(page);
  await page.route("**/app-config.js**", async (route) => {
    await Promise.race([gate, new Promise((r) => setTimeout(r, 20000))]);
    await route.continue();
  });
  await page.goto(bookRoutePath(BOOK_ID), { waitUntil: "commit" });
  await expect.poll(async () => (await detailState(page)).purchase, { timeout: 12000 }).toBe(true);
  const waiting = await detailState(page);
  expect(waiting.cartDisabled).toBe(true);
  expect(waiting.price.trim()).not.toBe("");
  release();
  await expect.poll(async () => (await detailState(page)).cartDisabled, { timeout: 6000 }).toBe(false);
});

test("a held public header does not keep the detail page incomplete", async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let held = false;
  await rememberSavedBooks(page);
  await page.route("**/public-header.js**", async (route) => {
    held = true;
    await Promise.race([gate, new Promise((r) => setTimeout(r, 20000))]);
    await route.continue();
  });
  await page.goto(bookRoutePath(BOOK_ID), { waitUntil: "commit" });
  /* Replacement for the retired header-gate wait: the redesigned header is static, so public-header.js is not requested. */
  await expect.poll(async () => (await detailState(page)).purchase, { timeout: 14000 }).toBe(true);
  expect(held).toBe(false);
  const state = await detailState(page);
  expect(state.authorHref).toMatch(/[?&]author=|\/author\//);
  release();
  /* Replacement for the retired legacy-header check: the redesigned header is static, so no legacy header is injected. */
  expect(await page.locator(".kutadgu-public-header").count()).toBe(0);
});

/* Retired: the stale-response race relied on the removed boot retry button and on the legacy
   price/title copy. The redesigned page issues one book request per load and has no retry control.
   Coverage gap: a stale-response race is not tested on the redesigned page yet. */

test("an empty current book response does not purchase a book cached by saved-book hydration", async ({ page }) => {
  let releasePage = () => {};
  const pageGate = new Promise((resolve) => { releasePage = resolve; });
  let savedCached = false;
  await page.addInitScript(() => {
    const now = Date.now();
    sessionStorage.setItem("kutadgu-catalog-active-count-v1", JSON.stringify({ total: 350, at: now }));
    localStorage.setItem("kutadgu-cart-v1", JSON.stringify([{ id: "252", qty: 1 }, { id: "100", qty: 1 }]));
    localStorage.setItem("kutadgu-favorites-v1", JSON.stringify(["101"]));
    localStorage.setItem("kutadgu-recent-v1", JSON.stringify(["102"]));
  });
  await page.route("**/rest/v1/books**", async (route) => {
    const url = route.request().url();
    if (pageBookUrl(url) && route.request().method() === "GET") {
      await pageGate;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "content-range": "*/0", "content-type": "application/json" },
        body: "[]"
      });
    }
    if (savedBooksUrl(url) && /(?:^|[?&])id=in\.\([^)]*\b252\b/.test(textUrl(url))) {
      await route.continue();
      savedCached = true;
      return;
    }
    return route.continue();
  });
  await page.goto(bookRoutePath(BOOK_ID), { waitUntil: "commit" });
  await expect.poll(() => savedCached, { timeout: 15000 }).toBe(true);
  await page.waitForTimeout(300);
  const cached = await detailState(page);
  expect(cached.purchase).toBe(false);
  releasePage();
  const after = await detailState(page);
  expect(after.purchase).toBe(false);
  expect(after.price).toBe("");
  /* The hidden button is never enabled for a book that did not load. */
  expect(await page.locator("#ktAddCart").isEnabled()).toBe(false);
});

async function recoverAvailability(page, mode) {
  let open = true;
  await page.route("**/rest/v1/books**", async (route) => {
    if (!availabilityHead(route.request())) return route.continue();
    if (!open) return route.continue();
    if (mode === "status") return route.fulfill({ status: 500, contentType: "application/json", body: "" });
    await new Promise(() => {});
  });
  return {
    recover() { open = false; }
  };
}

test("a failed catalog availability check still reads the book", async ({ page }) => {
  const gate = await recoverAvailability(page, "status");
  await page.goto(bookRoutePath(BOOK_ID), { waitUntil: "commit" });
  const done = await expectCompleteDetail(page);
  expect(done.cartDisabled).toBe(false);
  expect(done.h1).not.toContain("تەمىنلەنمەيدۇ");
  gate.recover();
});

test("a timed-out catalog availability check still reads the book", async ({ page }) => {
  const gate = await recoverAvailability(page, "timeout");
  await page.goto(bookRoutePath(BOOK_ID), { waitUntil: "commit" });
  const done = await expectCompleteDetail(page);
  expect(done.cartDisabled).toBe(false);
  expect(done.h1).not.toContain("تەمىنلەنمەيدۇ");
  gate.recover();
});
