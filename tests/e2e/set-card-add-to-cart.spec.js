const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
  The cart button on a multi-volume set card (kt-set-cart.js). One click adds every in-stock volume
  that is not already in the cart, one shop add per volume, each as its own cart line. Sold-out and
  already-in-cart volumes are skipped. One toast reports the result, the bag flies once, and a set
  whose volumes are all sold out gets the disabled sold-out button. A single volume is not changed.
*/

const SET_A = {
  kind: "group", id: "900", group_id: "900", group_slug: "set-900", unit_key: "group:900",
  representative_book_id: "901", member_book_ids: ["901", "902", "903", "904"], member_count: 4,
  member_prices: [10, 12, 11, 20], title: "ئۈچ قىسىملىق يۈرۈش", author: "A", category: "رومانلار",
  source: "romanlar.html", image_url: "/volume-cover-1.svg", price: 10, complete_set_price: null,
  effective_set_price: null, is_active: true, stock: 5, stock_status: "in_stock"
};
const SET_B = {
  kind: "group", id: "910", group_id: "910", group_slug: "set-910", unit_key: "group:910",
  representative_book_id: "911", member_book_ids: ["911", "912"], member_count: 2,
  member_prices: [10, 12], title: "تۈگىگەن يۈرۈش", author: "B", category: "رومانلار",
  source: "romanlar.html", image_url: "/volume-cover-2.svg", price: 10, complete_set_price: null,
  effective_set_price: null, is_active: true, stock: 0, stock_status: "out_of_stock"
};
function volume(id, price, stock, stockStatus) {
  return {
    kind: "book", id, unit_key: "book:" + id, title: "قىسىم " + id, author: "A", category: "رومانلار",
    source: "romanlar.html", price, image_url: "/volume-cover-1.svg", is_active: true, stock,
    stock_status: stockStatus, isbn: "978000000" + id, created_at: "2026-01-01T00:00:00Z"
  };
}
const VOLUMES = [
  volume("901", 10, 5, "in_stock"),
  volume("902", 12, 3, "in_stock"),
  volume("903", 11, 0, "out_of_stock"),
  volume("904", 20, 2, "in_stock"),
  volume("911", 10, 0, "out_of_stock"),
  volume("912", 12, 0, "out_of_stock")
];

async function mockSets(page) {
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  await mockVolumeRows(page);
  await page.route("**/rpc/list_public_book_series_routes", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await page.route("**/rpc/list_public_book_volume_discovery_unit_ids", (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify([{ unit_key: "group:900" }, { unit_key: "group:910" }])
  }));
  await page.route("**/rpc/query_public_book_catalog", async (route) => {
    const query = (route.request().postDataJSON() || {}).p_query || {};
    let rows;
    if (Array.isArray(query.ids) && query.ids.length) {
      const wanted = new Set(query.ids.map(String));
      rows = [SET_A, SET_B, ...VOLUMES].filter((u) => wanted.has(u.unit_key) || (u.kind === "book" && wanted.has(String(u.id))));
    } else {
      const offset = Number(query.offset) || 0;
      const limit = Math.max(1, Number(query.limit) || 24);
      rows = [SET_A, SET_B].slice(offset, offset + limit);
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: rows, total: 2, has_more: false })
    });
  });
}

async function mockVolumeRows(page) {
  await page.route("**/rest/v1/books**", (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    const idParam = new URL(route.request().url()).searchParams.get("id") || "";
    const match = idParam.match(/^in\.\((.*)\)$/);
    const wanted = match ? new Set(match[1].split(",")) : new Set(idParam ? [idParam.replace(/^eq\./, "")] : []);
    const rows = wanted.size ? VOLUMES.filter((v) => wanted.has(v.id)) : VOLUMES;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": `0-${Math.max(0, rows.length - 1)}/${rows.length}`, "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" },
      body: JSON.stringify(rows)
    });
  });
}

async function openBooks(page) {
  await H.openFresh(page, "/books.html");
  await expect(page.locator('li.kt-cover-item[data-set-id="900"]')).toBeAttached({ timeout: 45_000 });
  await expect(page.locator('li.kt-cover-item[data-set-id="910"]')).toBeAttached({ timeout: 15_000 });
  await page.waitForFunction(() => !!(window.kutadguShop && window.kutadguShop.find && window.kutadguShop.find("912")), null, { timeout: 20_000 });
  await expect(page.locator('[data-set-cart="900"]').first()).toBeAttached({ timeout: 15_000 });
}

async function countCovers(page) {
  await page.evaluate(() => {
    window.__coverSeen = 0;
    const seen = new WeakSet();
    /* Count each book cover element once, wherever it is added (its slot is moved between the layers). */
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => {
      if (n.nodeType !== 1) return;
      const covers = n.classList.contains("kt-tote-cover") ? [n] : Array.from(n.querySelectorAll(".kt-tote-cover"));
      covers.forEach((c) => { if (!seen.has(c)) { seen.add(c); window.__coverSeen += 1; } });
    }))).observe(document.body, { childList: true, subtree: true });
  });
}

test.describe("set card cart button", () => {
  test("one click adds every in-stock volume, skips sold-out and in-cart volumes, and shows one toast", async ({ page }) => {
    await mockSets(page);
    await openBooks(page);
    await page.evaluate(() => window.kutadguShop.add("904", 1));
    await expect.poll(() => page.evaluate(() => window.kutadguShop.cartHas("904"))).toBe(true);
    await countCovers(page);

    await page.locator('[data-set-cart="900"]').first().click({ force: true });

    await expect(page.locator(".shop-toast")).toHaveText("2 قىسىم سېۋەتكە قوشۇلدى · 1 قىسىم تۈگەپ كەتكەن", { timeout: 10_000 });
    const lines = await page.evaluate(() => window.kutadguShop.cart().map((line) => ({ id: String(line.id), qty: Number(line.qty) || 1 })));
    expect(lines.map((line) => line.id).sort()).toEqual(["901", "902", "904"]);
    expect(lines.every((line) => line.qty === 1)).toBe(true);
    await expect(page.locator('li.kt-meta-item[data-set-id="900"] .kt-meta-price').first()).toHaveText("42 ₺", { timeout: 10_000 });
    await expect(page.locator('[data-set-cart="900"]').first()).toHaveClass(/is-on/, { timeout: 10_000 });
    await expect.poll(() => page.evaluate(() => window.__coverSeen), { timeout: 10_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => window.__coverSeen)).toBe(1);
    await expect(page.locator(".kt-tote")).toHaveCount(0, { timeout: 10_000 });
  });

  test("a set whose volumes are all sold out shows the disabled sold-out button", async ({ page }) => {
    await mockSets(page);
    await openBooks(page);
    const soldOut = page.locator('[data-set-cart="910"]').first();
    await expect(soldOut).toBeDisabled({ timeout: 10_000 });
    await expect(soldOut).toHaveAttribute("aria-label", "تۈگەپ كەتتى");
    expect(await page.evaluate(() => window.kutadguShop.cart().length)).toBe(0);
  });

  test("reduced motion: the set click adds the volumes and shows no bag", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockSets(page);
    await openBooks(page);
    await countCovers(page);
    await page.locator('[data-set-cart="900"]').first().click({ force: true });
    await expect(page.locator(".shop-toast")).toContainText("قىسىم سېۋەتكە قوشۇلدى", { timeout: 10_000 });
    await expect.poll(() => page.evaluate(() => window.kutadguShop.cartHas("901"))).toBe(true);
    expect(await page.evaluate(() => window.__coverSeen)).toBe(0);
    await expect(page.locator(".kt-tote")).toHaveCount(0);
  });
});
