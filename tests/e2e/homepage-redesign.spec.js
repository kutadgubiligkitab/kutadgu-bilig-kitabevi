const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/* Replacement for homepage-compact.spec.js. The redesigned homepage no longer has the old search panel,
   category dropdown, carousel, marquee or tabs; it has shelves, a header search and a table of contents. */

function installCategoryDirectory(page, rows) {
  return page.route("**/rest/v1/rpc/list_public_book_categories**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(rows) })
  );
}

async function expectNoHorizontalOverflow(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("homepage redesign", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
    await page.addInitScript(() => sessionStorage.removeItem("kutadgu-book-categories-v1"));
  });

  test("desktop shelves render book covers and do not overflow at 1440px", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#shelfNew .kt-cover").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#shelfNew .kt-cover-item, #shelfNew .kt-cover").first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("header search submits the query to the catalog", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await H.openFresh(page, "/");
    await page.locator("#ktSearch").fill("ئەدەبىيات");
    await page.locator("#ktSearch").press("Enter");
    await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/books(\.html)?$/);
    expect(new URL(page.url()).searchParams.get("q")).toBe("ئەدەبىيات");
  });

  test("table of contents lists only public categories", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installCategoryDirectory(page, [
      { source: "romanlar.html", label: "رومانلار", is_hidden: false, retired: false },
      { source: "tur-2.html", label: "ھىدسىز تۈر", is_hidden: true, retired: false },
      { source: "tur-3.html", label: "نازۇك تۈر", is_hidden: false, retired: true },
      { source: "tur-4.html", label: "تۈر تۆت", is_hidden: false, retired: false }
    ]);
    await H.openFresh(page, "/");
    const links = page.locator("#ktTocList a");
    await expect.poll(async () => links.count()).toBe(2);
    const hrefs = await links.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("href")));
    /* Production links to /books?category=<file>; the static preview host links to books.html?category=<file>. */
    expect(hrefs.map((h) => h.replace(/^\/?(books(\.html)?)/, "/books"))).toEqual(["/books?category=romanlar.html", "/books?category=tur-4.html"]);
  });

  test("mobile shows the bottom navigation and does not overflow at 390px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await H.openFresh(page, "/");
    await expect(page.locator("nav.kt-bottom-nav")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  for (const width of [390, 768, 1366]) {
    test(`shelf covers keep the uniform 1 / 1.45 frame in a row at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await H.openFresh(page, "/");
      const covers = page.locator("#shelfNew .kt-cover");
      await expect(covers.first()).toBeVisible({ timeout: 30_000 });
      const boxes = await covers.evaluateAll((nodes) => nodes
        .map((n) => { const r = n.getBoundingClientRect(); return { w: r.width, h: r.height, top: r.top }; })
        .filter((b) => b.w > 0 && b.h > 0)
        .slice(0, 6));
      expect(boxes.length).toBeGreaterThan(0);
      for (const box of boxes) {
        expect(box.h / box.w).toBeGreaterThan(1.42);
        expect(box.h / box.w).toBeLessThan(1.48);
      }
      const rowTops = [...new Set(boxes.map((b) => Math.round(b.top / 10)))];
      if (rowTops.length === 1) {
        const heights = new Set(boxes.map((b) => Math.round(b.h)));
        expect(heights.size).toBe(1);
      }
      await expectNoHorizontalOverflow(page);
    });
  }
});
