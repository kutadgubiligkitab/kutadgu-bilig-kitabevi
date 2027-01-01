const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// A reading book that has a cover always shows it in the admin list: the one rule of kutadgu-reading-cover.js.
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const pdf = (key) => "/api/reading/asset/" + key + "/2/cover/cover.webp";
const book = (n, key, extra, version) => Object.assign({}, BOOKS[0], {
  editionId: n.repeat(8) + "-" + n.repeat(4) + "-4" + n.repeat(3) + "-8" + n.repeat(3) + "-" + n.repeat(12), editionKey: key, title: key,
  kind: "book", bookId: null, cover: pdf(key), version: Object.assign({ id: "v" + n, version: "2", status: "prepared", verified: true, isPublished: true, pageCount: 3, ownCover: false }, version)
}, extra);
const SHOP_GONE = book("1", "bk-11", { bookId: 11, cover: "/assets/shop-gone.png" });
const OWN = book("2", "bk-12", { bookId: 12 }, { ownCover: true });
const PDF_ONLY = book("3", "dg-13", { kind: "digital" });

test("covers in the list: the PDF page for a PDF-only book, the chosen own cover, and the next picture when one fails", async ({ page }) => {
  const asked = [];
  await installAdmin(page, { books: [SHOP_GONE, OWN, PDF_ONLY], catalog: [{ id: 11, title: "a", image_url: "/assets/shop-gone.png" }, { id: 12, title: "b", image_url: "/assets/shop-own.png" }] });
  await page.route("**/api/reading/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/admin/sign-covers")) {
      const urls = route.request().postDataJSON().urls;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ urls: Object.fromEntries(urls.map((u) => [u, u + "?exp=9999999999&sig=ok"])) }) });
    }
    if (url.pathname.endsWith("/cover.webp")) {
      asked.push(url.pathname + url.search);
      return url.search ? route.fulfill({ status: 200, contentType: "image/png", body: PIXEL }) : route.fulfill({ status: 403, body: "" });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.route("**/assets/shop-gone.png", (route) => route.fulfill({ status: 404, body: "" }));
  await page.route("**/assets/shop-own.png", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PIXEL }));
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  const img = (b) => page.locator('#readingQueue li[data-edition="' + b.editionId + '"] img.rf-thumb');
  for (const b of [SHOP_GONE, OWN, PDF_ONLY]) {
    // the pictures load lazily, and the list is drawn again as its parts arrive
    await expect(async () => {
      await img(b).scrollIntoViewIfNeeded({ timeout: 1000 });
      await expect(img(b)).toHaveAttribute("src", pdf(b.editionKey) + "?exp=9999999999&sig=ok", { timeout: 1000 });
      expect(await img(b).evaluate((el) => el.complete && el.naturalWidth > 0)).toBe(true);
    }).toPass();
  }
  await expect(page.locator("#readingQueue span.rf-nocover")).toHaveCount(0);
  expect(asked.filter((u) => !u.includes("?"))).toEqual([]);
});
