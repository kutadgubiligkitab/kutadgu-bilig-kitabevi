const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
  Redesign of books-visit-rotation (main's spec). The default /books order (no sort chosen) is the visit
  discovery order: one shuffled snapshot per tab session in sessionStorage. The redesigned page pages with
  numbered links (#catPager) instead of Load more, sorts with #catSort, and searches with #ktSearch.
  Multi-volume books are off here so the listing reads the mocked books table directly; the volume path
  is the same snapshot with unit keys.
*/

function book(id, overrides = {}) {
  return {
    id,
    title: `كىتاب ${String(id).padStart(2, "0")}`,
    author: `ئاپتور ${id}`,
    price: 100 + id,
    source: id % 2 ? "romanlar.html" : "universal.html",
    category: "رومانلار",
    image_url: "/kutadgu-logo.png",
    is_active: true,
    is_recommended: id % 5 === 0,
    is_new: true,
    stock: id === 4 ? 0 : 6,
    stock_status: id === 4 ? "out_of_stock" : "in_stock",
    sales_count: id % 7,
    created_at: new Date(Date.UTC(2024, 0, id)).toISOString(),
    ...overrides
  };
}

function catalog(count) {
  return Array.from({ length: count }, (_, i) => book(i + 1));
}

async function mockCatalog(page, options = {}) {
  const state = {
    books: options.books || catalog(30),
    fail: !!options.fail,
    rowCap: options.rowCap || 0,
    recordCap: options.recordCap || 0,
    omitIds: new Set((options.omitIds || []).map(String)),
    delayForOrder: options.delayForOrder || null,
    holdNextRecord: null,
    heldRecord: false,
    recordStarts: 0,
    analytics: []
  };
  page.on("request", (req) => {
    const url = req.url();
    if (/analytics_events|get_kutadgu_analytics|\/kbg\//.test(url)) state.analytics.push(url);
  });
  await page.route("**/rest/v1/analytics_events**", (route) => route.fulfill({
    status: 201,
    contentType: "application/json",
    body: "[]"
  }));
  await page.route("**/rest/v1/rpc/get_kutadgu_analytics**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: "{}"
  }));
  await page.route("**/rest/v1/books**", async (route) => {
    const req = route.request();
    if (state.fail) {
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "catalog down" }) });
    }
    const url = new URL(req.url());
    const order = url.searchParams.get("order") || "";
    if (state.delayForOrder && order.startsWith(state.delayForOrder)) {
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    // PostgREST exposes Content-Range. A short 206 without that header is a truncated id index.
    if (req.method() === "HEAD") {
      const active = state.books.filter((row) => row.is_active !== false).length;
      return route.fulfill({
        status: 206,
        headers: {
          "content-range": `0-0/${active}`,
          "access-control-expose-headers": "Content-Range"
        },
        body: ""
      });
    }
    let rows = state.books.filter((row) => row.is_active !== false);
    if (url.searchParams.get("is_active") === "eq.false") rows = [];
    const source = url.searchParams.get("source") || "";
    if (source.startsWith("eq.")) rows = rows.filter((row) => row.source === source.slice(3));
    const idFilter = url.searchParams.get("id") || "";
    if (idFilter.startsWith("eq.")) rows = rows.filter((row) => String(row.id) === idFilter.slice(3));
    if (idFilter.startsWith("in.(")) {
      state.recordStarts += 1;
      const wanted = new Set(idFilter.slice(4, -1).split(",").filter(Boolean));
      rows = rows.filter((row) => wanted.has(String(row.id)) && !state.omitIds.has(String(row.id)));
      if (state.holdNextRecord && !state.heldRecord) {
        state.heldRecord = true;
        await state.holdNextRecord;
      }
    }
    const sales = url.searchParams.get("sales_count") || "";
    if (sales.startsWith("gt.")) rows = rows.filter((row) => Number(row.sales_count) > Number(sales.slice(3)));
    const searchBlob = `${url.searchParams.get("or") || ""} ${url.searchParams.get("and") || ""}`;
    if (/ilike\./i.test(searchBlob)) {
      const patterns = [...searchBlob.matchAll(/ilike\.([^,)&]+)/gi)].map((match) => match[1] || "");
      rows = rows.filter((row) => {
        const hay = `${row.title} ${row.author} ${row.category || ""}`;
        return patterns.some((pattern) => {
          const tokens = pattern.split("*").map((part) => part.trim()).filter(Boolean);
          return tokens.length && tokens.every((token) => hay.includes(token));
        });
      });
    }
    rows = rows.slice().sort((a, b) => {
      if (order.startsWith("title")) return String(a.title).localeCompare(String(b.title), "ug") || a.id - b.id;
      if (order.startsWith("author")) return String(a.author).localeCompare(String(b.author), "ug") || a.id - b.id;
      if (order.startsWith("price.asc")) return a.price - b.price || a.id - b.id;
      if (order.startsWith("price.desc")) return b.price - a.price || a.id - b.id;
      if (order.startsWith("sales_count")) return b.sales_count - a.sales_count || b.id - a.id;
      if (order.startsWith("id.asc")) return a.id - b.id;
      return String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id;
    });
    const select = url.searchParams.get("select") || "";
    const indexRequest = select === "id,is_active" || select === "id";
    const range = String(req.headers().range || "0-23");
    const [fromRaw, toRaw] = range.split("-").map((part) => Number(part));
    const from = Number.isFinite(fromRaw) ? fromRaw : 0;
    const to = Number.isFinite(toRaw) ? toRaw : from + 23;
    let slice = rows.slice(from, to + 1);
    if (indexRequest && state.rowCap > 0) slice = slice.slice(0, state.rowCap);
    if (!indexRequest && state.recordCap > 0) slice = slice.slice(0, state.recordCap);
    if (!slice.length) {
      return route.fulfill({
        status: 416,
        contentType: "application/json",
        headers: {
          "content-range": `*/${rows.length}`,
          "access-control-expose-headers": "Content-Range"
        },
        body: "[]"
      });
    }
    const end = from + slice.length - 1;
    const payload = indexRequest ? slice.map((row) => ({ id: row.id, is_active: row.is_active !== false })) : slice;
    return route.fulfill({
      status: 206,
      contentType: "application/json",
      headers: {
        "content-range": `${from}-${end}/${rows.length}`,
        "access-control-expose-headers": "Content-Range"
      },
      body: JSON.stringify(payload)
    });
  });
  return state;
}

/* Real cards only: the skeleton has the same markup but aria-busy is still "true" there. */
async function titles(page) {
  return page.locator("#catList[aria-busy='false'] .kt-meta-title").allTextContents();
}

async function waitForCards(page, count) {
  await expect(page.locator("#catList[aria-busy='false'] .kt-cover-item")).toHaveCount(count);
}

/* Waits for a painted page that differs from `previous` (the skeleton has no titles, so it never matches). */
async function settleTitles(page, previous) {
  let found = [];
  await expect.poll(async () => {
    const now = await titles(page);
    if (!now.length || now.join("|") === (previous || []).join("|")) return "";
    found = now;
    return now.join("|");
  }, { timeout: 15000 }).not.toBe("");
  return found;
}

/* Every page of the default listing, in order, read through the numbered pager. */
async function allPages(page) {
  await expect(page.locator("#catList[aria-busy='false'] .kt-cover-item").first()).toBeVisible();
  const pages = [await titles(page)];
  for (let i = 0; i < 20; i += 1) {
    const next = page.locator("#catPager a", { hasText: "كېيىنكى" });
    if (!(await next.count())) break;
    if ((await next.getAttribute("aria-disabled")) === "true") break;
    await next.click();
    pages.push(await settleTitles(page, pages[pages.length - 1]));
  }
  return pages;
}

async function openSort(page, value) {
  await page.locator("#catSort").selectOption(value);
}

test.describe("visit discovery order on all books", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    // Direct table reads for this spec: the multi-volume storefront has its own contract tests.
    await page.addInitScript(() => {
      window.KUTADGU_APP_CONFIG = { featureFlags: { multiVolumeBooks: false } };
    });
  });

  test("keeps one order across paging, detail back, and reload, then rotates on a new visit", async ({ page, browser }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockCatalog(page, { books: catalog(30) });
    await H.stubNumericBookDocuments(page, catalog(30).map((row) => row.id));
    const response = await page.goto("/books", { waitUntil: "domcontentloaded" });
    const html = await response.text();
    expect(html).toContain('rel="canonical" href="https://www.kutadgubilik.com/books"');
    expect(html.match(/application\/ld\+json/g)).toHaveLength(1);
    expect(html).toContain("CollectionPage");
    // No sort is chosen, so no sort item is marked and no discovery item is listed.
    await expect(page.locator("#catSort option[value='discover']")).toHaveCount(0);
    expect(await page.locator("#catSort").evaluate((sel) => sel.selectedIndex)).toBe(-1);
    await waitForCards(page, 24);
    const first = await titles(page);
    const pages = await allPages(page);
    const all = pages.flat();
    expect(pages).toHaveLength(2);
    expect(new Set(all).size).toBe(30);
    expect(pages[0]).toEqual(first);
    expect(await page.evaluate(() => sessionStorage.getItem("kutadgu-books-visit-v1"))).toContain("\"seed\"");

    // Back on page 1, a book opens and returns to the same order, and reload keeps it.
    await page.locator("#catPager a", { hasText: "ئالدىنقى" }).click();
    await settleTitles(page, pages[1]);
    expect(await titles(page)).toEqual(first);
    await page.locator("#catList .kt-meta-link").first().click();
    await expect.poll(() => page.url(), { timeout: 15000 }).toMatch(/\/book\/\d+\/?$|book-shell\.html\?id=\d+/);
    await page.goBack({ waitUntil: "domcontentloaded" });
    await waitForCards(page, 24);
    expect(await titles(page)).toEqual(first);
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForCards(page, 24);
    expect(await titles(page)).toEqual(first);

    // A book added during this visit joins the next visit, not this one.
    state.books.push(book(99, { title: "يېڭى كىتاب" }));
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForCards(page, 24);
    const reloaded = (await allPages(page)).flat();
    expect(reloaded).toHaveLength(30);
    expect(reloaded).not.toContain("يېڭى كىتاب");

    const fresh = await browser.newContext();
    const freshPage = await fresh.newPage();
    await H.installReadSafeNetwork(freshPage);
    await freshPage.addInitScript(() => {
      window.KUTADGU_APP_CONFIG = { featureFlags: { multiVolumeBooks: false } };
    });
    await mockCatalog(freshPage, { books: state.books });
    await freshPage.setViewportSize({ width: 1280, height: 900 });
    await freshPage.goto("/books", { waitUntil: "domcontentloaded" });
    const freshTitles = (await allPages(freshPage)).flat();
    expect(freshTitles).toContain("يېڭى كىتاب");
    expect(freshTitles).not.toEqual(all);
    const freshSeed = await freshPage.evaluate(() => sessionStorage.getItem("kutadgu-books-visit-v1"));
    const seed = await page.evaluate(() => sessionStorage.getItem("kutadgu-books-visit-v1"));
    expect(freshSeed).not.toBe(seed);
    expect(state.analytics.filter((url) => /fxlojnqwyojqjskfggmh/.test(url) && /analytics_events|get_kutadgu_analytics/.test(url))).toEqual([]);
    await fresh.close();
  });

  test("still covers every id on a phone when the index page is short", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await mockCatalog(page, { books: catalog(30), rowCap: 4 });
    await page.goto("/books", { waitUntil: "domcontentloaded" });
    await waitForCards(page, 24);
    const pages = await allPages(page);
    const all = pages.flat();
    expect(all).toHaveLength(30);
    expect(new Set(all).size).toBe(30);
  });

  test("preserves explicit sorts, search, and the same order when the default returns", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockCatalog(page, { books: catalog(18), delayForOrder: "title.asc" });
    await page.goto("/books", { waitUntil: "domcontentloaded" });
    await waitForCards(page, 18);
    const discovery = await titles(page);

    await openSort(page, "title");
    const byTitle = catalog(18).slice().sort((a, b) => String(a.title).localeCompare(String(b.title), "ug") || a.id - b.id).map((row) => row.title);
    await expect.poll(async () => (await titles(page)).join("|"), { timeout: 10000 }).toBe(byTitle.join("|"));

    await openSort(page, "priceHigh");
    const byPriceHigh = catalog(18).slice().reverse().map((row) => row.title);
    await expect.poll(async () => (await titles(page)).join("|"), { timeout: 10000 }).toBe(byPriceHigh.join("|"));

    await openSort(page, "new");
    await expect.poll(async () => (await titles(page))[0]).toBe("كىتاب 18");

    await page.locator("#ktSearch").fill("كىتاب 07");
    await expect.poll(async () => await titles(page), { timeout: 10000 }).toEqual(["كىتاب 07"]);

    // Leaving the search and the sort goes back to the default: the same visit order as before.
    await page.goto("/books", { waitUntil: "domcontentloaded" });
    await waitForCards(page, 18);
    expect(await titles(page)).toEqual(discovery);
    expect(await page.evaluate(() => localStorage.getItem("kutadgu-books-visit-v1"))).toBeNull();
  });

  test("category pages stay on their own order and a failed catalog does not show demo books", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockCatalog(page, { books: catalog(6) });
    await page.goto("/books?category=romanlar.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#catSort option[value='discover']")).toHaveCount(0);
    const expected = catalog(6).filter((row) => row.source === "romanlar.html").sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map((row) => row.title);
    await expect.poll(async () => (await titles(page)).join("|"), { timeout: 15000 }).toBe(expected.join("|"));
    await page.goto("/books", { waitUntil: "domcontentloaded" });
    await waitForCards(page, 6);
  });

  test("a configured catalog error stays an error, and the order returns after a sort", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockCatalog(page, { books: catalog(8), fail: true });
    await page.goto("/books", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".kt-cat-state[role='alert']")).toBeVisible();
    await expect(page.locator("#catList")).not.toContainText("رومان كىتابى");
    state.fail = false;
    await page.locator(".kt-cat-retry").click();
    await waitForCards(page, 8);
    const order = await titles(page);
    await openSort(page, "priceLow");
    await expect.poll(async () => (await titles(page))[0]).toBe("كىتاب 01");
    await page.goBack({ waitUntil: "domcontentloaded" });
    await expect.poll(async () => (await titles(page)).join("|")).toBe(order.join("|"));
  });

  test("sessionStorage failure falls back without sticking the order in localStorage", async ({ page }) => {
    await page.addInitScript(() => {
      const setItem = Storage.prototype.setItem;
      const getItem = Storage.prototype.getItem;
      const blocked = (key) => key === "kutadgu-books-visit-v1" || key === "kutadgu-books-visit-probe";
      Storage.prototype.setItem = function (key, value) {
        if (this === window.sessionStorage && blocked(key)) throw new Error("denied");
        return setItem.call(this, key, value);
      };
      Storage.prototype.getItem = function (key) {
        if (this === window.sessionStorage && blocked(key)) throw new Error("denied");
        return getItem.call(this, key);
      };
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockCatalog(page, { books: catalog(30) });
    await page.goto("/books", { waitUntil: "domcontentloaded" });
    await waitForCards(page, 24);
    const order = await titles(page);
    // Paging inside the same document keeps the order held in module memory.
    await page.locator("#catPager a", { hasText: "كېيىنكى" }).click();
    await settleTitles(page, order);
    await page.locator("#catPager a", { hasText: "ئالدىنقى" }).click();
    await expect.poll(async () => (await titles(page)).join("|")).toBe(order.join("|"));
    expect(await page.evaluate(() => localStorage.getItem("kutadgu-books-visit-v1"))).toBeNull();
  });

  test("sort, search, and reset while a page is loading replace the results", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockCatalog(page, { books: catalog(30) });
    await page.goto("/books", { waitUntil: "domcontentloaded" });
    await waitForCards(page, 24);
    const discovery = await titles(page);

    // Page 2 is held in flight, then a sort arrives: the late page must not replace the sorted list.
    let release;
    state.heldRecord = false;
    state.holdNextRecord = new Promise((resolve) => { release = resolve; });
    const started = state.recordStarts;
    await page.locator("#catPager a", { hasText: "كېيىنكى" }).click();
    await expect.poll(() => state.recordStarts).toBe(started + 1);
    const titleRequest = page.waitForRequest((req) => req.url().includes("order=title.asc"));
    await openSort(page, "title");
    await titleRequest;
    release();
    const titled = catalog(30).slice().sort((a, b) => String(a.title).localeCompare(String(b.title), "ug") || a.id - b.id).map((row) => row.title);
    await expect.poll(async () => (await titles(page)).join("|")).toBe(titled.slice(0, 24).join("|"));
    await page.waitForTimeout(300);
    expect(await titles(page)).toEqual(titled.slice(0, 24));

    // A search during a held page replaces it too.
    await page.goto("/books", { waitUntil: "domcontentloaded" });
    await waitForCards(page, 24);
    expect(await titles(page)).toEqual(discovery);
    state.heldRecord = false;
    state.holdNextRecord = new Promise((resolve) => { release = resolve; });
    const searchStarted = state.recordStarts;
    await page.locator("#catPager a", { hasText: "كېيىنكى" }).click();
    await expect.poll(() => state.recordStarts).toBe(searchStarted + 1);
    await page.locator("#ktSearch").fill("كىتاب 07");
    await expect.poll(async () => await titles(page), { timeout: 10000 }).toEqual(["كىتاب 07"]);
    release();
    await page.waitForTimeout(300);
    expect(await titles(page)).toEqual(["كىتاب 07"]);

    // Reset to the default goes back to the discovery page.
    state.holdNextRecord = null;
    await page.goto("/books", { waitUntil: "domcontentloaded" });
    await waitForCards(page, 24);
    expect(await titles(page)).toEqual(discovery);
  });

  test("a capped full-record response lists every eligible snapshot id once", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const books = catalog(60);
    await mockCatalog(page, { books, recordCap: 4, omitIds: ["7", "19"] });
    await H.stubNumericBookDocuments(page, books.map((row) => row.id));
    await page.goto("/books", { waitUntil: "domcontentloaded" });
    const pages = await allPages(page);
    const all = pages.flat();
    const expected = books.filter((row) => row.id !== 7 && row.id !== 19).map((row) => row.title);
    expect(all).toHaveLength(58);
    expect(new Set(all).size).toBe(58);
    expect(all.slice().sort()).toEqual(expected.slice().sort());
    const lastPage = await titles(page);
    expect(lastPage).toEqual(pages[pages.length - 1]);
    await page.locator("#catList .kt-meta-link").first().click();
    await expect.poll(() => page.url(), { timeout: 15000 }).toMatch(/\/book\/\d+\/?$|book-shell\.html\?id=\d+/);
    await page.goBack({ waitUntil: "domcontentloaded" });
    await waitForCards(page, lastPage.length);
    expect(await titles(page)).toEqual(lastPage);
  });
});
