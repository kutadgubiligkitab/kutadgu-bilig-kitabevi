const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * Replacement for catalog-credits.spec.js and catalog-credit-link-persistence.spec.js.
 * Those tested legacy /author/<id>, /translator/<id> and /publisher/<id> credit pages. Production
 * redirects those routes to books.html?<role>=<name>, and the redesigned book page links the
 * author, translator and publisher names to the same catalog filter.
 */
test.describe("book page credit links", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
  });

  test("author, translator and publisher link to the catalog name filter", async ({ page }) => {
    const book = await H.discoverLiveBook(page);
    await H.openFresh(page, book.detailPath);
    await H.waitForDetailTitle(page, book.title);
    const links = page.locator(".book-detail-info a.book-credit-name");
    await expect(links.first()).toBeVisible({ timeout: 20_000 });
    const hrefs = await links.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("href") || ""));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(href).toMatch(/^\/books\.html\?(author|translator|publisher)=/);
      expect(href).not.toMatch(/\/(author|translator|publisher)\/\d+/);
    }
  });

  test("a credit link opens the catalog filtered by that name", async ({ page }) => {
    const book = await H.discoverLiveBook(page);
    await H.openFresh(page, book.detailPath);
    await H.waitForDetailTitle(page, book.title);
    const link = page.locator(".book-detail-info .book-author a.book-credit-name").first();
    await expect(link).toBeVisible({ timeout: 20_000 });
    const href = await link.getAttribute("href");
    await link.click();
    /* Preview servers 308 /books.html to the clean /books route, as production does. */
    await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/books(\.html)?$/);
    const url = new URL(page.url());
    expect(url.searchParams.get("author")).toBe(new URL(href, page.url()).searchParams.get("author"));
  });
});
