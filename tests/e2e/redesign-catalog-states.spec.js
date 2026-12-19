const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * Replacement for the retired catalog probe, recovery, cover-retry and listing
 * cold-load specs. These pin the customer-visible states of the redesigned
 * catalog (kt-catalog.js): an error with a retry control and no demo books, a
 * retry that reads again, an empty shelf that stays empty, and a cover that
 * falls back to its title after one retry.
 */

const TITLE = "ھالەتلىك سىناق كىتابى";

function book(id, extra = {}) {
  return {
    id,
    title: TITLE,
    author: "سىناق ئاپتور",
    price: 42,
    source: "romanlar.html",
    category: "رومانلار",
    image_url: "https://example.invalid/missing-cover.jpg",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    ...extra
  };
}

async function useDirectCatalog(page) {
  await page.route("**/app-config.js*", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("multiVolumeBooks:true", "multiVolumeBooks:false");
    return route.fulfill({ status: 200, contentType: "application/javascript; charset=utf-8", body });
  });
}

async function mockRows(page, handler) {
  await page.route("**/rest/v1/books**", async (route) => {
    const req = route.request();
    if (!["GET", "HEAD"].includes(req.method())) {
      return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    }
    return handler(route);
  });
}

async function openCatalog(page) {
  await H.installCategoryDirectoryFixture(page);
  await useDirectCatalog(page);
  await H.openFresh(page, "/books.html");
}

test.describe("Redesign catalog: error, retry, empty and cover states", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
  });

  test("a failed read shows the error without demo books, and retry reads again", async ({ page }) => {
    let reads = 0;
    await mockRows(page, (route) => {
      reads += 1;
      if (reads === 1) return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "content-range": "0-0/1" },
        body: JSON.stringify([book(81001)])
      });
    });
    await openCatalog(page);
    const alert = page.locator("#catList [role='alert']");
    await expect(alert).toContainText("خاتالىق", { timeout: 20000 });
    await expect(page.locator("#catList .kt-cover-item")).toHaveCount(0);
    await page.locator("#catList .kt-cat-retry").click();
    await expect(page.locator("#catList .kt-meta-title").first()).toContainText(TITLE, { timeout: 20000 });
    expect(reads).toBeGreaterThanOrEqual(2);
  });

  test("an empty remote page stays empty with the no-book message", async ({ page }) => {
    await mockRows(page, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "content-range": "*/0" },
        body: "[]"
      })
    );
    await openCatalog(page);
    await expect(page.locator("#catList")).toContainText("كىتاب يوق", { timeout: 20000 });
    await expect(page.locator("#catList .kt-cover-item")).toHaveCount(0);
    await expect(page.locator("#catPager")).toBeHidden();
  });

  test("a book whose cover fails falls back to its title placeholder", async ({ page }) => {
    await mockRows(page, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "content-range": "0-0/1" },
        body: JSON.stringify([book(81002)])
      })
    );
    await page.route("**/missing-cover.jpg", (route) => route.abort());
    await openCatalog(page);
    const cover = page.locator("#catList .kt-cover").first();
    await expect(cover).toHaveClass(/kt-cover--blank/, { timeout: 20000 });
    await expect(cover).toContainText(TITLE);
    await expect(cover).toHaveAttribute("aria-label", TITLE);
  });
});
