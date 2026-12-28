const { test, expect } = require("./playwright-test");
const fs = require("fs");
const path = require("path");
const api = require("../../kutadgu-cover-meta.js");

// Every book cover is stretched to fill its frame: no bands, nothing cut. Inner pages keep their own shape.
// Everything here is read from the repository: no database, no real pictures.
const ROOT = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

const COVER_RULES = {
  "kt-home.css": [".kt-cover img", ".kt-fly img"],
  "kt-book.css": [".book-cover-box img", ".kt-buy-thumb img", ".kt-interior-thumb.is-cover img"],
  "kt-cart.css": [".cart-item-cover img"],
  "kt-tote.css": [".kt-tote-cover img"],
  "kt-pages.css": [".favorite-cover img"],
  "kt-scan.css": [".kt-scan-list img"],
  "covers.css": [".book-card .book-image img", ".book-cover-box img", ".cart-item img", ".shop-mini-card a > img"],
  "shop.css": [".shop-mini-card img", ".cart-item-cover img", ".favorite-cover img", ".volume-member-option img"]
};

const rulesFor = (file, selector) => [...read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter((block) => block[1].split(",").some((part) => part.trim().endsWith(selector)))
  .map((block) => block[2]);

test("every cover style fills the frame", () => {
  for (const [file, selectors] of Object.entries(COVER_RULES)) {
    for (const selector of selectors) {
      const fits = rulesFor(file, selector).join(" ").match(/object-fit\s*:\s*[a-z-]+/g) || [];
      expect(fits.length, file + " " + selector).toBeGreaterThan(0);
      for (const fit of fits) expect(fit, file + " " + selector).toMatch(/fill$/);
    }
  }
});

test("on the book page the cover thumbnail fills and the inner pages are not stretched", async ({ page }) => {
  const picture = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="700"><rect width="100%" height="100%" fill="#888"/></svg>');
  await page.setContent(`<style>${read("kt-book.css")}</style><ul class="kt-interior-thumbs">
    <li><button class="kt-interior-thumb is-cover"><img id="cover" src="${picture}"></button></li>
    <li><button class="kt-interior-thumb"><img id="inner" src="${picture}"></button></li></ul>`);
  const fit = (id) => page.locator("#" + id).evaluate((img) => getComputedStyle(img).objectFit);
  expect(await fit("cover")).toBe("fill");
  expect(await fit("inner")).toBe("contain");
});

test("shop pages no longer load or ask for edge colors; the upload pages still measure them", () => {
  const pages = fs.readdirSync(ROOT).filter((file) => file.endsWith(".html"));
  const uploads = ["admin-new.html", "book-staff.html"];
  for (const file of pages.filter((name) => !uploads.includes(name))) {
    expect(read(file), file).not.toMatch(/kutadgu-cover-meta|kt-cover-fit/);
  }
  for (const file of uploads) expect(read(file), file).toContain("kutadgu-cover-meta.js");
  expect(fs.existsSync(path.join(ROOT, "kt-cover-fit.js"))).toBe(false);
});

test("the upload still measures a cover's size and edge colors", () => {
  const pixels = new Uint8ClampedArray(100 * 100 * 4);
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) pixels.set([x < 2 ? 255 : 0, x > 97 ? 255 : 0, 0, 255], (y * 100 + x) * 4);
  expect(api.metaFromPixels(pixels, 100, 100, 1000, 1000)).toMatchObject({ w: 1000, h: 1000, l: "#ff0000", r: "#00ff00" });
});
