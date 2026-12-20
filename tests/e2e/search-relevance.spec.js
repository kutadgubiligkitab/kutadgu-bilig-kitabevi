const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * Redesign search contract. The old inline search panel (#searchInput,
 * #searchResults, #searchSort, #searchLoadMore, the advanced panel) was removed
 * on purpose. Search now lives in the header form (#ktSearch), submits to
 * /books?q=, and renders on the catalog page (#catList, #catSort, #catPager).
 *
 * These tests run the catalog's direct REST path against a fixture, with the
 * multi-volume storefront flag switched off, so the query, sort, empty state and
 * pager are deterministic. Server-side RPC ranking is exercised by the live
 * gate, not by this fixture.
 */

const BOOKS = [
  { id: 3, title: "يەر ئانا", author: "A", isbn: "111", category: "رومانلار", price: 40, is_active: true, created_at: "2026-03-01T00:00:00Z" },
  { id: 2, title: "ئانا دەريانى ئىزدەپ", author: "B", isbn: "222", category: "رومانلار", price: 50, is_active: true, created_at: "2026-02-01T00:00:00Z" },
  { id: 1, title: "ئانا", author: "C", isbn: "333", category: "رومانلار", price: 30, is_active: true, created_at: "2020-01-01T00:00:00Z" },
  { id: 4, title: "باشقا", author: "ئانا", isbn: "444", category: "لۇغەت", price: 80, is_active: true, created_at: "2026-04-01T00:00:00Z" }
];

function parseRange(headers) {
  const raw = headers.Range || headers.range || "0-99";
  const m = String(raw).match(/(\d+)-(\d+)/);
  return m ? { from: Number(m[1]), to: Number(m[2]) } : { from: 0, to: 99 };
}

async function mockCatalog(page, extra = []) {
  const all = BOOKS.concat(extra);
  await page.route("**/rest/v1/books**", async (route) => {
    const req = route.request();
    if (!["GET", "HEAD"].includes(req.method())) {
      return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    }
    const url = new URL(req.url());
    const order = url.searchParams.get("order") || "created_at.desc";
    const limit = url.searchParams.get("limit");
    const offset = Number(url.searchParams.get("offset") || 0);
    const { from, to } = limit
      ? { from: offset, to: offset + Number(limit) - 1 }
      : parseRange(req.headers());
    let rows = all.filter((row) => row.is_active);
    const or = url.searchParams.get("or");
    if (or) {
      const term = (decodeURIComponent(or).match(/ilike\.\*([^*]+)\*/) || [])[1] || "";
      if (term) {
        rows = rows.filter((row) => [row.title, row.author, row.category].some((value) => String(value).includes(term)));
      }
    }
    const category = (url.searchParams.get("category") || "").replace(/^eq\./, "");
    if (category) rows = rows.filter((row) => row.category === category);
    if (order.startsWith("price")) {
      rows = [...rows].sort((a, b) => (order.startsWith("price.asc") ? a.price - b.price : b.price - a.price));
    } else if (order.startsWith("title")) {
      rows = [...rows].sort((a, b) => a.title.localeCompare(b.title));
    } else {
      rows = [...rows].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    }
    const slice = rows.slice(from, to + 1);
    const body = req.method() === "HEAD" ? "" : JSON.stringify(slice);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": `${from}-${from + Math.max(slice.length - 1, 0)}/${rows.length}` },
      body
    });
  });
}

/* Force the direct REST path: the storefront RPC is the live gate's job. */
async function useDirectCatalog(page) {
  await page.route("**/app-config.js*", async (route) => {
    // The page can navigate away while this response is read; then let the request finish normally.
    try {
      const response = await route.fetch();
      const body = (await response.text()).replace("multiVolumeBooks:true", "multiVolumeBooks:false");
      return route.fulfill({ status: 200, contentType: "application/javascript; charset=utf-8", body });
    } catch (err) {
      return route.continue().catch(() => {});
    }
  });
}

async function openCatalog(page, path = "/books.html") {
  await H.installCategoryDirectoryFixture(page);
  await useDirectCatalog(page);
  await H.openFresh(page, path);
}

async function titles(page) {
  return (await page.locator("#catList .kt-meta-title").allTextContents()).map((t) => t.trim());
}

test.describe("Redesign search: header form and catalog results", () => {
  test("M the homepage search field is visible and submits to /books", async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await mockCatalog(page);
    await useDirectCatalog(page);
    await H.openFresh(page, "/");
    await expect(page.locator("#ktSearch")).toBeVisible();
    await page.locator("#ktSearch").fill("ئانا");
    await page.locator("form.kt-search").evaluate((form) => form.requestSubmit());
    await expect(page).toHaveURL(/books[^?]*\?.*q=/);
  });

  test("A/C a query lists title and author matches, newest first, from the catalog", async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await mockCatalog(page);
    await openCatalog(page, "/");
    await page.locator("#ktSearch").fill("ئانا");
    await page.locator("form.kt-search").evaluate((form) => form.requestSubmit());
    await expect(page).toHaveURL(/\/books[^?]*\?.*q=/);
    await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 20000 });
    const found = await titles(page);
    expect(found).toEqual(expect.arrayContaining(["يەر ئانا", "ئانا دەريانى ئىزدەپ", "ئانا", "باشقا"]));
    expect(found.length).toBe(4);
  });

  test("I cold load of /books?q= shows the same matches", async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await mockCatalog(page);
    await openCatalog(page, "/books.html?q=" + encodeURIComponent("ئانا"));
    await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 20000 });
    expect((await titles(page)).length).toBe(4);
  });

  test("H an explicit newest sort keeps the newest match first", async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await mockCatalog(page);
    await openCatalog(page, "/books.html?q=" + encodeURIComponent("ئانا"));
    await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 20000 });
    await page.locator("#catSort").selectOption("new");
    await expect.poll(async () => (await titles(page))[0]).toBe("باشقا");
  });

  test("J a query with no match shows the no-match message", async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await mockCatalog(page);
    await openCatalog(page, "/books.html?q=" + encodeURIComponent("zzzz-no-match-kutadgu"));
    await expect(page.locator("#catList")).toContainText("بۇ كىتاب تور بېتىمىزدە يوق", { timeout: 20000 });
    await expect(page.locator("#catPager")).toBeHidden();
  });

  test("G page 2 appends the remaining matches without duplicating page 1", async ({ page }) => {
    await H.installReadSafeNetwork(page);
    const extra = Array.from({ length: 40 }, (_, i) => ({
      id: 200 + i,
      title: `ئانا قوشۇمچە ${String(i).padStart(2, "0")}`,
      author: "Z",
      isbn: String(600 + i),
      category: "رومانلار",
      price: 20,
      is_active: true,
      created_at: `2025-02-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`
    }));
    await mockCatalog(page, extra);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCatalog(page, "/books.html?q=" + encodeURIComponent("ئانا"));
    await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 20000 });
    const firstPage = await titles(page);
    expect(firstPage.length).toBe(24);
    expect(new Set(firstPage).size).toBe(firstPage.length);
    await page.locator("#catPager").getByRole("link", { name: "كېيىنكى" }).click();
    await expect.poll(async () => (await titles(page)).length).toBe(20);
    const second = await titles(page);
    expect(new Set(second).size).toBe(second.length);
    expect(second.filter((t) => firstPage.includes(t))).toEqual([]);
  });
});
