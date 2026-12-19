const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
  The detail page's related shelf fills from the same category, then the same author, then the same
  publisher, then other in-stock books. It shows as many books as the shelf fits at this width (5 at
  1280px), never repeats the current book, and centers a short shelf.
*/
const CURRENT = { id: 931, title: "ئېنىقلانغان كىتاب", author: "ئاپتور ئالفا", publisher: "نەشرىيات ئالفا", category: "رومانلار", source: "romanlar.html" };

function book(id, overrides = {}) {
  return {
    id,
    title: `كىتاب ${id}`,
    author: `ئاپتور ${id}`,
    publisher: `نەشرىيات ${id}`,
    price: 100 + id,
    source: "romanlar.html",
    category: "باشقا",
    image_url: "/kutadgu-logo.png",
    is_active: true,
    stock: 4,
    stock_status: "in_stock",
    created_at: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

async function mockRelated(page, pools) {
  await H.installReadSafeNetwork(page);
  await H.stubNumericBookDocuments(page, ["931"]);
  await page.route("**/rest/v1/books**", async (route) => {
    const url = decodeURIComponent(route.request().url());
    const json = (rows) => route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": `0-${Math.max(0, rows.length - 1)}/${rows.length}` },
      body: JSON.stringify(rows)
    });
    if (url.includes("id=eq.931")) return json([{ ...CURRENT, is_active: true, stock: 4, stock_status: "in_stock", image_url: "/kutadgu-logo.png", created_at: "2026-02-01T00:00:00Z" }]);
    if (url.includes("category=eq.")) return json(pools.category);
    if (url.includes("author=eq.")) return json(pools.author);
    if (url.includes("publisher=eq.")) return json(pools.publisher);
    return json(pools.recent);
  });
}

async function relatedIds(page) {
  return page.locator("#ktRelatedCovers > li a[href]").evaluateAll((links) => links.map((a) => {
    const href = a.getAttribute("href") || "";
    const m = href.match(/\/book\/(\d+)|[?&]id=(\d+)/);
    return m ? String(m[1] || m[2]) : href;
  }));
}

test.describe("book page related shelf fills the row", () => {
  test("fills by category, author, publisher, then other in-stock books, with no repeats", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockRelated(page, {
      category: [book(932, { category: CURRENT.category }), book(933, { category: CURRENT.category }), book(931, { category: CURRENT.category })],
      author: [book(934, { author: CURRENT.author }), book(933, { category: CURRENT.category })],
      publisher: [book(936, { publisher: CURRENT.publisher }), book(934, { author: CURRENT.author })],
      recent: [book(937), book(938), book(939, { stock: 0, stock_status: "out_of_stock" }), book(940)]
    });
    await page.goto("/book-shell.html?id=931", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#ktRelated")).toBeVisible();
    await expect(page.locator("#ktRelatedCovers > li")).toHaveCount(5);
    expect(await relatedIds(page)).toEqual(["932", "933", "934", "936", "937"]);
    await expect(page.locator("#ktRelated")).not.toHaveClass(/is-few/);
  });

  test("a short shelf is centered and never shows the current book", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockRelated(page, {
      category: [book(932, { category: CURRENT.category }), book(931, { category: CURRENT.category })],
      author: [],
      publisher: [],
      recent: []
    });
    await page.goto("/book-shell.html?id=931", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#ktRelatedCovers > li")).toHaveCount(1);
    expect(await relatedIds(page)).toEqual(["932"]);
    await expect(page.locator("#ktRelated")).toHaveClass(/is-few/);
    const centered = await page.locator("#ktRelatedCovers").evaluate((ul) => {
      const r = ul.getBoundingClientRect();
      const li = ul.querySelector("li").getBoundingClientRect();
      return Math.abs((li.left + li.width / 2) - (r.left + r.width / 2)) < 40;
    });
    expect(centered).toBe(true);
  });
});
