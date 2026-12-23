const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const TITLE = "ئىخچام بەت سىناق كىتابى";

const BOOK = {
  id: 91001,
  title: TITLE,
  author: "ھاجى مىرزاھىد كېرىمى، ساۋۇت داۋۇت",
  publisher: "شىنجاڭ خەلق نەشرىياتى",
  isbn: "9787537244503",
  pages: 462,
  price: 435.4,
  source: "romanlar.html",
  category: "رومانلار",
  image_url: "/kutadgu-logo.png",
  gallery_images: ["/hero-brand-logo.png"],
  is_active: true,
  stock: 5,
  stock_status: "in_stock",
  created_at: "2026-08-01T00:00:00Z"
};

async function openBook(page, width) {
  await page.setViewportSize({ width, height: 844 });
  await page.goto("/book/91001", { waitUntil: "domcontentloaded" });
  await H.waitForDetailTitle(page, TITLE);
  await page.locator(".kt-interior-thumb").first().waitFor({ state: "attached" });
  await page.locator(".book-meta-row").first().waitFor({ state: "visible" });
}

test.describe("compact book page", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await H.stubNumericBookDocuments(page, ["91001"]);
    await page.route("**/rest/v1/books**", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": "0-0/1", "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" },
      body: JSON.stringify([BOOK])
    }));
  });

  for (const width of [320, 390]) {
    test(`label and value share a row, nothing on the cover, no overflow at ${width}px`, async ({ page }) => {
      await openBook(page, width);
      await expect(page.locator("#ktCoverPeek")).toHaveCount(0);
      const geo = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".book-meta-row")]
          .filter((row) => row.getClientRects().length)
          .map((row) => {
            const label = row.firstElementChild.getBoundingClientRect();
            const value = row.querySelector(".book-meta-value").getBoundingClientRect();
            /* right-to-left: the label sits to the right of the value, on the same line */
            return { beside: label.left >= value.right - 1, sameLine: value.top < label.bottom };
          });
        return { rows, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      expect(geo.rows.length).toBeGreaterThan(2);
      expect(geo.rows.filter((row) => !row.beside || !row.sameLine)).toEqual([]);
      expect(geo.overflow).toBeLessThanOrEqual(0);
    });
  }

  test("the sample pages still open the viewer from a thumbnail", async ({ page }) => {
    await openBook(page, 390);
    await page.locator(".kt-interior-thumb").last().click();
    await expect(page.locator(".kt-interior-thumb").last()).toHaveClass(/is-active/);
  });
});
