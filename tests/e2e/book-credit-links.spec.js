const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const CREDIT_ADDRESS = /^\/(author|translator|publisher)\/[a-z0-9]+(-[a-z0-9]+)*$/;

/*
 * Replacement for catalog-credits.spec.js and catalog-credit-link-persistence.spec.js.
 * Those tested legacy /author/<id>, /translator/<id> and /publisher/<id> credit pages. Production
 * redirects those routes to books.html?<role>=<name>, and the redesigned book page links the
 * author, translator and publisher names to the same catalog filter, at its short address
 * /author/<name>, /translator/<name> or /publisher/<name>.
 */
test.describe("book page credit links", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
    /* The page later redraws the names from the credit records, and on 127.0.0.1 that redraw writes the file form
       (books.html?author=…), which has no short address. Hold that redraw back so the first drawing is what is checked. */
    await page.route(/\/rest\/v1\/book_credits\?/, (route) => route.abort());
  });

  test("author, translator and publisher link to the catalog name filter", async ({ page }) => {
    const book = await H.discoverLiveBook(page);
    await H.openFresh(page, book.detailPath);
    await H.waitForDetailTitle(page, book.title);
    const links = page.locator(".book-detail-info a.book-credit-name");
    await expect(links.first()).toBeVisible({ timeout: 20_000 });
    /* The names are turned into the short address just after the page is drawn. */
    await expect.poll(async () => {
      const hrefs = await links.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("href") || ""));
      return hrefs.filter((href) => !CREDIT_ADDRESS.test(href));
    }, { timeout: 20_000 }).toEqual([]);
  });

  test("a credit link opens the catalog filtered by that name", async ({ page }) => {
    const book = await H.discoverLiveBook(page);
    await H.openFresh(page, book.detailPath);
    await H.waitForDetailTitle(page, book.title);
    const link = page.locator(".book-detail-info .book-author a.book-credit-name").first();
    await expect(link).toBeVisible({ timeout: 20_000 });
    await expect(link).toHaveAttribute("href", CREDIT_ADDRESS, { timeout: 20_000 });
    const href = await link.getAttribute("href");
    await link.click();
    await expect.poll(() => new URL(page.url()).pathname).toBe(href);
    await expect(page.locator("#catTitle")).toContainText("نىڭ كىتابلىرى", { timeout: 30_000 });
    await expect(page.locator("#catList .kt-cover").first()).toBeVisible({ timeout: 30_000 });
  });
});
