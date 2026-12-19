const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
  The heart on a multi-volume set card (kt-set-cart.js). A set is favourited through its
  representative book, so the heart stores that one id. The favourites page then shows one set
  card for it, not a single volume and not every volume. Other volumes of the set are not saved.
  Untoggling removes the set card again.
*/

const FAV_KEY = "kutadgu-favorites-v1";

const SET = {
  kind: "group", id: "900", group_id: "900", group_slug: "set-900", unit_key: "group:900",
  representative_book_id: "901", member_book_ids: ["901", "902"], member_count: 2,
  member_prices: [10, 12], title: "ئۈچ قىسىملىق يۈرۈش", author: "A", category: "رومانلار",
  source: "romanlar.html", image_url: "/volume-cover-1.svg", price: 10, complete_set_price: null,
  effective_set_price: null, is_active: true, stock: 5, stock_status: "in_stock"
};

function volume(id, price) {
  return {
    kind: "book", id, unit_key: "book:" + id, title: "قىسىم " + id, author: "A", category: "رومانلار",
    source: "romanlar.html", price, image_url: "/volume-cover-1.svg", is_active: true, stock: 5,
    stock_status: "in_stock", isbn: "978000000" + id, created_at: "2026-01-01T00:00:00Z"
  };
}
const VOLUMES = [volume("901", 10), volume("902", 12)];

async function mockSets(page) {
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  await page.route("**/rest/v1/books**", (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": `0-${VOLUMES.length - 1}/${VOLUMES.length}`, "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" },
      body: JSON.stringify(VOLUMES)
    });
  });
  await page.route("**/rpc/list_public_book_series_routes", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await page.route("**/rpc/list_public_book_volume_discovery_unit_ids", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify([{ unit_key: "group:900" }])
  }));
  await page.route("**/rpc/map_public_books_to_catalog_units", (route) => {
    const ids = ((route.request().postDataJSON() || {}).p_book_ids || []).map(String);
    const rows = ids.includes("901") ? [SET] : [];
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(rows) });
  });
  await page.route("**/rpc/query_public_book_catalog", (route) => {
    const query = (route.request().postDataJSON() || {}).p_query || {};
    let rows;
    if (Array.isArray(query.ids) && query.ids.length) {
      const wanted = new Set(query.ids.map(String));
      rows = [SET, ...VOLUMES].filter((u) => wanted.has(u.unit_key) || (u.kind === "book" && wanted.has(String(u.id))));
    } else {
      rows = [SET];
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: rows, total: rows.length, has_more: false }) });
  });
}

async function savedIds(page) {
  return page.evaluate((key) => {
    try { return JSON.parse(localStorage.getItem(key) || "[]").map(String); } catch (e) { return []; }
  }, FAV_KEY);
}

test.describe("set card favourite heart", () => {
  test("toggling the heart on a set card saves the set; the favourites page shows one set card; untoggling removes it", async ({ page }) => {
    await mockSets(page);
    await H.openFresh(page, "/books.html");
    const heart = page.locator('[data-set-fav="901"]').first();
    await expect(heart).toBeAttached({ timeout: 45_000 });
    await expect(heart).toHaveAttribute("aria-label", "ياقتۇرۇش");
    await expect(heart).toHaveAttribute("aria-pressed", "false");

    await heart.click({ force: true });
    await expect(heart).toHaveAttribute("aria-label", "ياقتۇرۇلدى", { timeout: 10_000 });
    await expect(heart).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => savedIds(page)).toEqual(["901"]);

    await page.goto("/favorites.html");
    const favList = page.locator("#favoritesList");
    /* One set card: one cover item and one meta item, both for the representative id. */
    await expect(favList.locator('.kt-cover-item[data-set-id="900"]')).toHaveCount(1, { timeout: 45_000 });
    await expect(favList.locator('.kt-cover-item')).toHaveCount(1, { timeout: 10_000 });
    await expect(favList.locator('.kt-cover-item').first()).toHaveAttribute("data-book-id", "901");
    await expect(favList).toContainText(SET.title);
    await expect(favList.locator('a[href*="set-900"]').first()).toBeAttached();
    await expect(favList.locator('[data-book-id="902"]')).toHaveCount(0);
    await expect(favList.locator('[data-set-id="900"]').first()).toBeAttached();
    expect(await savedIds(page)).toEqual(["901"]);

    await favList.locator('[data-set-fav="901"]').first().click({ force: true });
    await expect(favList.locator('.kt-cover-item[data-set-id="900"]')).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(() => savedIds(page)).toEqual([]);
  });
});
