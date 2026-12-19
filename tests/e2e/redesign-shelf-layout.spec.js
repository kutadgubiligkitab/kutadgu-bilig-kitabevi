const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * Replacement for the retired card-spacing and same-row card specs. The redesign
 * lays books out as covers over a meta line (#catList .kt-cat-row), not as the
 * old card grid, so these checks cover the redesign's own shelf layout: no
 * overflow, meta text inside its row, equal cover heights in a row, a two-line
 * title clamp for a long Uyghur title, in light and night themes.
 */

const LONG_TITLE = "سوغۇق يۈكلەش ئۈچۈن بەك ئۇزۇن ئۇيغۇرچە كىتاب نامى بولۇپ قېلىش ۋە قىسقارتماسلىق سىنىقى ئۈچۈن يەنە بىر قۇر تېكىست قوشۇلدى";

function fixtureBooks() {
  return Array.from({ length: 8 }, (_, i) => ({
    id: 7000 + i,
    title: i === 0 ? LONG_TITLE : `كىتاب ${i + 1}`,
    author: i === 0 ? "بەك ئۇزۇن ئاپتور ئىسمى بولغان سىناق يازغۇچى" : `ئاپتور ${i + 1}`,
    isbn: String(800 + i),
    category: "رومانلار",
    price: 40 + i,
    source: "romanlar.html",
    image_url: "/kutadgu-logo.png",
    is_active: true,
    created_at: `2026-0${(i % 9) + 1}-01T00:00:00Z`
  }));
}

async function mockCatalog(page) {
  const all = fixtureBooks();
  await page.route("**/rest/v1/books**", async (route) => {
    const req = route.request();
    if (!["GET", "HEAD"].includes(req.method())) {
      return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    }
    const url = new URL(req.url());
    const limit = Number(url.searchParams.get("limit") || 24);
    const offset = Number(url.searchParams.get("offset") || 0);
    const rows = [...all].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const slice = rows.slice(offset, offset + limit);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": `${offset}-${offset + Math.max(slice.length - 1, 0)}/${rows.length}` },
      body: req.method() === "HEAD" ? "" : JSON.stringify(slice)
    });
  });
}

async function useDirectCatalog(page) {
  await page.route("**/app-config.js*", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("multiVolumeBooks:true", "multiVolumeBooks:false");
    return route.fulfill({ status: 200, contentType: "application/javascript; charset=utf-8", body });
  });
}

async function openShelf(page, width, theme) {
  await page.setViewportSize({ width, height: 900 });
  await H.installCategoryDirectoryFixture(page);
  await useDirectCatalog(page);
  await H.openFresh(page, "/books.html");
  await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 20000 });
  await page.evaluate((t) => {
    document.documentElement.setAttribute("data-theme", t);
  }, theme);
}

async function measure(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const rows = Array.from(document.querySelectorAll("#catList .kt-cat-row"));
    const overflowRows = [];
    const unequalCovers = [];
    rows.forEach((row, index) => {
      const r = row.getBoundingClientRect();
      row.querySelectorAll(".kt-meta-item").forEach((item) => {
        const b = item.getBoundingClientRect();
        if (b.left < r.left - 1 || b.right > r.right + 1) overflowRows.push(index);
      });
      const heights = Array.from(row.querySelectorAll(".kt-cover")).map((c) => Math.round(c.getBoundingClientRect().height));
      if (heights.length > 1 && Math.max(...heights) - Math.min(...heights) > 2) unequalCovers.push(index);
    });
    const titles = Array.from(document.querySelectorAll("#catList .kt-meta-title"));
    const longTitle = titles.find((t) => t.textContent.indexOf("سوغۇق") === 0) || titles[0];
    const style = longTitle ? getComputedStyle(longTitle) : null;
    const lineHeight = style ? parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.4 : 0;
    const titleLines = longTitle && lineHeight ? Math.round(longTitle.getBoundingClientRect().height / lineHeight) : 0;
    return {
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      rowCount: rows.length,
      overflowRows,
      unequalCovers,
      titleLines
    };
  });
}

test.describe("Redesign shelf layout: covers, meta and titles", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await mockCatalog(page);
  });

  for (const width of [390, 768, 1366]) {
    test(`light shelves at ${width} px: no page overflow, meta inside rows, equal covers`, async ({ page }) => {
      await openShelf(page, width, "light");
      const m = await measure(page);
      expect(m.rowCount).toBeGreaterThan(0);
      expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth + 1);
      expect(m.overflowRows).toEqual([]);
      expect(m.unequalCovers).toEqual([]);
    });

    test(`night shelves at ${width} px keep the same layout`, async ({ page }) => {
      await openShelf(page, width, "night");
      const m = await measure(page);
      expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth + 1);
      expect(m.overflowRows).toEqual([]);
      expect(m.unequalCovers).toEqual([]);
    });
  }

  test("a long Uyghur title clamps to at most two lines", async ({ page }) => {
    await openShelf(page, 390, "light");
    const m = await measure(page);
    expect(m.titleLines).toBeLessThanOrEqual(2);
  });
});
