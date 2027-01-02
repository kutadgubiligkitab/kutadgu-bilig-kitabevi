// Every place that picks a shop book shows all the matches, in order, in a box of a modest height.
const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");
const { makePdf } = require("./make-pdf");

const PARTS = [10, 2, 1, 11, 3, 4, 5, 6, 7, 8, 9, 12];
const BOOKS = [{ id: 500, title: "چوڭ مىڭ ئۆي", author: "باشقا" }]
  .concat(PARTS.map((n, i) => ({ id: 100 + i, title: "مىڭ بىر كېچە " + n, author: "خەلق" })))
  .map((b) => Object.assign({ image_url: "/sample-book-cover.png", submission_status: "approved" }, b));
const IN_ORDER = Array.from({ length: 12 }, (_, i) => "مىڭ بىر كېچە " + (i + 1)).concat("چوڭ مىڭ ئۆي");

async function openForm(page) {
  await installAdmin(page, { catalog: BOOKS });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  const f = (name) => page.locator('#readingFlow [data-rf-form] > div:not([hidden]) [data-rf="' + name + '"]');
  await f("file").setInputFiles({ name: "book.pdf", mimeType: "application/pdf", buffer: makePdf(3) });
  await expect(page.locator('#readingFlow [data-rp="summary"]')).toContainText("3 بەت");
  await f("next").click();
  return f;
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe("shop books for a reading book at " + viewport.width + "px", () => {
    test.use({ viewport });

    test("all of them, parts in number order, scrolling inside the box", async ({ page }) => {
      const f = await openForm(page);
      await f("title").fill("مىڭ");
      await expect(f("matchlist").locator("li strong")).toHaveText(IN_ORDER);
      await expect(f("matchcount")).toHaveText("13 كىتاب تېپىلدى");
      const size = await f("matchlist").evaluate((ul) => ({ shown: ul.clientHeight, all: ul.scrollHeight, rows: Array.from(ul.children, (li) => li.getBoundingClientRect().height), wide: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
      expect(size.shown).toBeLessThanOrEqual(Math.min(440, viewport.height * 0.55) + 1);
      expect(size.all).toBeGreaterThan(size.shown);
      expect(Math.min(...size.rows)).toBeGreaterThanOrEqual(40);
      expect(size.wide).toBeLessThanOrEqual(1);
      // the last one can be reached and picked
      await f("matchlist").locator('li:last-child [data-rf="pick"]').click();
      await expect(f("matches")).toBeHidden();
      await expect(f("picked")).toContainText("چوڭ مىڭ ئۆي");
    });
  });
}

test("nothing found is said quietly, and a cleared title puts the box away", async ({ page }) => {
  const f = await openForm(page);
  await f("title").fill("مىڭ");
  await expect(f("matchlist").locator("li")).toHaveCount(13);
  await page.evaluate(() => { window.__reading.catalog = []; });
  await f("title").fill("يوق كىتاب");
  await expect(f("matchcount")).toHaveText("تېپىلمىدى");
  await expect(f("matchlist").locator("li")).toHaveCount(0);
  await f("title").fill("");
  await expect(f("matches")).toBeHidden();
});

test("the link dialog of a reading book lists every match too", async ({ page }) => {
  await installAdmin(page, { catalog: BOOKS, books: [{ editionId: "11111111-1111-4111-8111-111111111111", kind: "digital", bookId: null, title: "سىناق", author: "", status: "published", audience: "public", published: true, permissionConfirmed: true, totalReaders: 0, locked: false, version: { id: "aaaaaaaa-1111-4111-8111-111111111111", status: "prepared", verified: true, isPublished: true, pageCount: 10 } }] });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await page.locator('#readingQueue [data-row="link"]').click();
  const dialog = page.locator(".rl-card");
  await dialog.locator(".rl-search input").fill("مىڭ");
  await expect(dialog.locator(".rl-item strong")).toHaveText(IN_ORDER);
  await expect(dialog.locator(".pick-count")).toHaveText("13 كىتاب تېپىلدى");
  await dialog.locator(".rl-search input").fill("يوقيوقيوق");
  await expect(dialog.locator(".pick-count")).toHaveText("تېپىلمىدى");
  await dialog.locator('[data-rl="cancel"]').click();
  await expect(dialog).toHaveCount(0);
});

// A shop book whose reading copy was once unlinked still owns that copy's key, so it cannot have a second one.
test("a shop book that already has a reading copy of its own is not offered for another", async ({ page }) => {
  // the database names it among the taken ones, although the (capped) list of reading books does not hold it
  await installAdmin(page, { catalog: BOOKS, books: [], answers: { reading_admin_reserved_books: [{ editionId: "99999999-9999-4999-8999-999999999999", editionKey: "bk-500", bookId: null }] } });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  const f = (name) => page.locator('#readingFlow [data-rf-form] > div:not([hidden]) [data-rf="' + name + '"]');
  await f("file").setInputFiles({ name: "book.pdf", mimeType: "application/pdf", buffer: makePdf(3) });
  await expect(page.locator('#readingFlow [data-rp="summary"]')).toContainText("3 بەت");
  await f("next").click();
  await f("title").fill("مىڭ");
  await expect(f("matchlist").locator("li strong")).toHaveText(IN_ORDER.slice(0, 12));
});
