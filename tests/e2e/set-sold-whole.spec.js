const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
  A set sold only as a whole («ئايرىم سېتىلمايدۇ»). With the switch on, a single volume has no cart button
  on cards or on its own page, an older cart keeps it outside the total, and the set card adds the whole set.
  Also: a set card shows the same currency estimate over the lira price as a single book.
  The database side (quote, order and cart refusal) is tested by scripts/stage160-isolated-run.sh.
*/

const NOTE = "بۇ قىسىم ئايرىم سېتىلمايدۇ، پۈتۈن يۈرۈش بىلەن سېتىلىدۇ";
const CAD = { enabled: true, local: "CAD", rates: { CAD: 0.0324, USD: 0.0235, EUR: 0.0201 }, asof: "2026-12-20T06:00:00Z" };

function volume(id, price, label) {
  return {
    kind: "book", id, unit_key: "book:" + id, title: "قىسىم " + id, author: "A", category: "رومانلار",
    source: "romanlar.html", price, image_url: "/volume-cover-1.svg", is_active: true, stock: 5,
    stock_status: "in_stock", created_at: "2026-01-01T00:00:00Z", label
  };
}
const VOLUMES = [volume("901", 100, "1-قىسىم"), volume("902", 120, "2-قىسىم"), volume("950", 280)];
const SET_UNIT = {
  kind: "group", id: "900", group_id: "900", group_slug: "set-900", unit_key: "group:900",
  representative_book_id: "901", member_book_ids: ["901", "902"], member_count: 2, member_prices: [100, 120],
  title: "ئىككى قىسىملىق يۈرۈش", author: "A", category: "رومانلار", source: "romanlar.html",
  image_url: "/volume-cover-2.svg", price: 100, complete_set_price: null, effective_set_price: null,
  is_active: true, stock: 5, stock_status: "in_stock"
};
const group = (soldWhole) => ({
  id: 900, slug: "set-900", public_slug: "set-900", title: SET_UNIT.title, author: "A", category: "رومانلار",
  source: "romanlar.html", description: "", complete_set_price: null, quote_revision: "r1", member_count: 2,
  sold_as_set_only: soldWhole,
  members: VOLUMES.slice(0, 2).map((v, i) => ({
    book_id: v.id, position: i + 1, volume_label: v.label, title: v.title, author: "A", price: v.price,
    image_url: v.image_url, stock: 5, stock_status: "in_stock", is_active: true
  }))
});
const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function setup(page, { soldWhole }) {
  const bodyOf = (route) => route.request().postDataJSON() || {};
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  await page.route("**/api/currency", (route) => route.fulfill(json(CAD)));
  await page.route("**/volume-cover-*.svg", (route) => route.fulfill({
    status: 200, contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="360"><rect width="240" height="360" fill="#70503d"/></svg>'
  }));
  await page.route("**/auth/v1/**", (route) => route.fulfill(json({ user: null })));
  await page.route("**/rest/v1/books**", (route) => {
    const idParam = new URL(route.request().url()).searchParams.get("id") || "";
    const match = idParam.match(/^in\.\((.*)\)$/);
    const wanted = match ? match[1].split(",") : idParam ? [idParam.replace(/^eq\./, "")] : null;
    const rows = wanted ? VOLUMES.filter((v) => wanted.includes(v.id)) : VOLUMES;
    return route.fulfill({ ...json(rows), headers: { "content-range": `0-${Math.max(0, rows.length - 1)}/${rows.length}` } });
  });
  await page.route("**/rest/v1/rpc/**", (route) => {
    const name = new URL(route.request().url()).pathname.split("/rpc/")[1];
    if (name === "list_public_set_only_volumes") {
      return route.fulfill(json(soldWhole ? ["901", "902"].map((id) => ({
        book_id: Number(id), group_id: 900, title: SET_UNIT.title, public_slug: "set-900"
      })) : []));
    }
    if (name === "query_public_book_catalog") {
      const query = bodyOf(route).p_query || {};
      let rows = [SET_UNIT, VOLUMES[0], VOLUMES[2]];
      if (Array.isArray(query.ids) && query.ids.length) {
        const wanted = query.ids.map(String);
        rows = [SET_UNIT, ...VOLUMES].filter((u) => wanted.includes(u.unit_key) || (u.kind === "book" && wanted.includes(u.id)));
      }
      return route.fulfill(json({ items: rows, total: rows.length, has_more: false }));
    }
    if (name === "list_public_book_series_routes") return route.fulfill(json([{ group_id: 900, legacy_slug: "set-900", public_slug: "set-900" }]));
    if (name === "get_public_book_volume_group_storefront") return route.fulfill(json(group(soldWhole)));
    if (name === "resolve_public_book_volume_context") {
      return route.fulfill(json({ book: VOLUMES[0], group: group(soldWhole), selected_book_id: "901", canonical_path: "/book/901" }));
    }
    return route.fulfill(json([]));
  });
  await H.mockCartQuote(page, VOLUMES);
}

const cartIds = (page) => page.evaluate(() => window.kutadguShop.cart().map((line) => String(line.id)));
const setLines = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("kutadgu-set-cart-v1") || "[]").map((line) => String(line.group_id)));

test.describe("a set sold only as a whole", () => {
  test("cards: the volume has no cart button and the set card adds the complete set", async ({ page }) => {
    await setup(page, { soldWhole: true });
    await H.openFresh(page, "/books.html?q=x");
    const setButton = page.locator('[data-set-cart="900"]').first();
    await expect(setButton).toBeAttached({ timeout: 45_000 });
    await expect(page.locator('[data-shelf-cart="950"]').first()).toBeAttached();
    await expect(page.locator('[data-shelf-cart="901"]').first()).toHaveAttribute("data-set-only", "");
    await expect(page.locator('[data-shelf-cart="901"]:visible')).toHaveCount(0);

    await page.evaluate(() => window.kutadguShop.add("901", 1));
    await expect(page.locator(".shop-toast")).toHaveText(NOTE);
    expect(await cartIds(page)).toEqual([]);

    await setButton.click({ force: true });
    await expect.poll(() => setLines(page)).toEqual(["900"]);
    expect(await cartIds(page)).toEqual([]);
    await expect(setButton).toHaveClass(/is-on/);
    // both volumes are counted, also after the page is opened again
    await expect(page.locator("[data-cart-count]").first()).toHaveText("2");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-set-cart="900"]').first()).toHaveClass(/is-on/, { timeout: 45_000 });
    await expect(page.locator("[data-cart-count]").first()).toHaveText("2");
  });

  test("a set card shows the estimate over the lira price, like a single book, and keeps it", async ({ page }) => {
    await setup(page, { soldWhole: false });
    await H.openFresh(page, "/books.html?q=x");
    const setPrice = page.locator('li.kt-meta-item[data-set-id="900"] .kt-meta-price');
    const bookPrice = page.locator("li.kt-meta-item:not([data-set-id]) .kt-meta-price").first();
    // 100 + 120 = 220 ₺ x 0.0324 = 7.128, cut down to 7.12
    await expect(setPrice.locator(".kc-main")).toHaveText(/^تەخمىنەن\s+C\$7\.12$/, { timeout: 45_000 });
    await expect(setPrice.locator(".kc-sub")).toHaveText(/220\s*₺/);
    await expect(bookPrice.locator(".kc-main")).toContainText("تەخمىنەن");
    const rewrites = await setPrice.evaluate((el) => new Promise((resolve) => {
      let count = 0;
      const watcher = new MutationObserver((list) => { count += list.length; });
      watcher.observe(el, { childList: true, subtree: true, characterData: true });
      setTimeout(() => { watcher.disconnect(); resolve(count); }, 1500);
    }));
    expect(rewrites).toBe(0);
  });

  test("the volume page shows the quiet line with the set link instead of its own buttons", async ({ page }) => {
    await setup(page, { soldWhole: true });
    await H.openFresh(page, "/book-shell.html?id=901");
    const note = page.locator("#ktSetOnlyNote");
    await expect(note.locator(".set-only-note")).toHaveText(NOTE, { timeout: 45_000 });
    await expect(note.locator(".set-only-note a")).toHaveCount(0);
    const go = note.getByRole("link", { name: "پۈتۈن يۈرۈشنى كۆرۈش" });
    await expect(go).toHaveAttribute("href", "/series/set-900");
    // same style and size as the «ياقتۇرۇش» button
    const look = (el) => {
      const s = getComputedStyle(el);
      return [s.height, s.fontSize, s.fontWeight, s.borderTopWidth, s.borderTopStyle, s.borderTopColor, s.borderRadius, s.color, s.textDecorationLine];
    };
    await expect(page.locator("#ktFavorite")).toBeVisible();
    expect(await go.evaluate(look)).toEqual(await page.locator("#ktFavorite").evaluate(look));
    await expect(page.locator("#ktAddCart")).toBeHidden();
    await expect(page.locator("#ktWhatsapp")).toBeHidden();
    await expect(page.locator("#ktBuyBar")).toBeHidden();
    const panel = page.locator(".volume-group-purchase-panel");
    await expect(panel.locator(".volume-add-set")).toBeVisible();
    await expect(panel.locator(".volume-add-selected")).toHaveCount(0);
    await expect(panel.locator("input[type=checkbox]")).toHaveCount(0);
    await expect(panel.locator(".volume-member-price").first().locator(".kc-main")).toContainText("تەخمىنەن");
    await page.waitForTimeout(600);
    await expect(panel.locator(".volume-member-price .kc-wrap")).toHaveCount(2);
    await panel.locator(".volume-add-set").click();
    await expect.poll(() => setLines(page)).toEqual(["900"]);
    expect(await cartIds(page)).toEqual([]);
  });

  test("switch off: the volume keeps its button and can be chosen in the set box", async ({ page }) => {
    await setup(page, { soldWhole: false });
    await H.openFresh(page, "/book-shell.html?id=901");
    await expect(page.locator("#ktAddCart")).toBeVisible({ timeout: 45_000 });
    const panel = page.locator(".volume-group-purchase-panel");
    await expect(panel.locator("input[type=checkbox]")).toHaveCount(2);
    await expect(panel.locator(".volume-add-selected")).toBeVisible();
    await expect(panel.locator(".volume-member-price").first().locator(".kc-main")).toContainText("تەخمىنەن");
    await expect(page.locator("#ktSetOnlyNote")).toHaveCount(0);
    // one estimate per volume price, also inside the tick-box labels, and it is not converted again
    await page.waitForTimeout(600);
    await expect(panel.locator(".volume-member-price .kc-wrap")).toHaveCount(2);
    await page.locator("#ktAddCart").click();
    await expect.poll(() => cartIds(page)).toEqual(["901"]);
  });

  test("an older cart keeps the volume outside the total and offers the whole set", async ({ page }) => {
    await setup(page, { soldWhole: true });
    await page.addInitScript(() => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("kutadgu-cart-v1", JSON.stringify([{ id: "901", qty: 1 }, { id: "950", qty: 1 }]));
    });
    await page.goto("/cart.html", { waitUntil: "domcontentloaded" });
    const held = page.locator('[data-set-only-line="901"]');
    await expect(held).toContainText(NOTE, { timeout: 45_000 });
    await expect(held.locator(".set-only-note a")).toHaveCount(0);
    const go = held.getByRole("link", { name: "پۈتۈن يۈرۈشنى كۆرۈش" });
    await expect(go).toHaveAttribute("href", "/series/set-900");
    expect(await go.evaluate((el) => [getComputedStyle(el).height, getComputedStyle(el).textDecorationLine])).toEqual(["50px", "none"]);
    await expect(held.locator("[data-qty-change], .qty-control")).toHaveCount(0);
    // only the 280 ₺ book is counted
    await expect(page.locator(".cart-total strong")).toContainText("280");
    await expect(page.locator(".cart-total strong")).not.toContainText("380");
    await held.locator("[data-set-only-add]").click();
    await expect.poll(() => setLines(page)).toEqual(["900"]);
    await expect(page.locator('[data-set-only-line="901"]')).toContainText("تولۇق يۈرۈشلۈك سېۋەتتە بار");
  });
});
