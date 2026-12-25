const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// What a book's row says while its preparation is tried again or has failed, and what the list asks for while it waits.
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const book = (n, version) => Object.assign({}, BOOKS[1], {
  editionId: id(n), kind: "digital", bookId: null, title: "ئەسەر " + n, audience: "preview", published: false, status: "draft", cover: null, intent: true,
  createdAt: "2026-12-25T10:00:" + String(n).padStart(2, "0") + "Z",
  version: Object.assign({ id: id(100 + n), status: "queued", verified: false, isPublished: false, filename: "a.pdf", sourceKept: true }, version)
});
const BUSY = "RuntimeError: rpc reading_runner_complete failed with HTTP 500: 57014 canceling statement due to statement timeout";

async function start(page, books) {
  await installAdmin(page, { books, catalog: [] });
  await page.route("**/api/reading/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item").first()).toBeVisible();
}
const row = (page, n) => page.locator('#readingQueue li[data-edition="' + id(n) + '"]');

test("a book waiting after a failed try says so; a failed book says why and can be tried again", async ({ page }, testInfo) => {
  await start(page, [
    book(1, { error: BUSY }),
    book(2, {}),
    Object.assign(book(3, { status: "failed", error: "RuntimeError: rpc reading_runner_complete failed with HTTP 500", retryable: true }), { intent: false })
  ]);
  await expect(row(page, 1).locator(".rf-failnote")).toHaveText("ئالدىنقى قېتىم مەغلۇپ بولدى، قايتا سىنىلىۋاتىدۇ.");
  await expect(row(page, 1).locator(".rf-progress small")).toHaveText("نۆۋەت كۈتۈلۈۋاتىدۇ…");
  await expect(row(page, 2).locator(".rf-failnote")).toHaveCount(0);
  await expect(row(page, 3).locator(".rf-chip").first()).toHaveText("تەييارلاش مەغلۇپ بولدى");
  await expect(row(page, 3).locator(".rf-failnote")).toHaveText("مۇلازىمېتىر ئالدىراش بولغاچقا ساقلىيالمىدى. «قايتا سىناش» نى بېسىڭ.");
  const retry = row(page, 3).getByRole("button", { name: "قايتا سىناش" });
  await expect(retry).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("rows.png"), fullPage: true });
  await retry.click();
  await expect.poll(() => page.evaluate(() => window.__calls.filter((c) => c.name === "reading_admin_retry_preparation").map((c) => c.args.p_version_id))).toEqual([id(103)]);
});

test("while books are prepared only the ones that can change are asked for, at most six", async ({ page }) => {
  const books = Array.from({ length: 9 }, (x, i) => book(i + 1, i === 8 ? { status: "preparing", job: { status: "running", done: 10, total: 100 } } : {}));
  await start(page, books);
  const asked = () => page.evaluate(() => ({
    list: window.__calls.filter((c) => c.name === "reading_admin_books").length,
    books: window.__calls.filter((c) => c.name === "reading_admin_progress").map((c) => c.args.p_edition_id)
  }));
  const before = (await asked()).list;
  // the page count of the book being prepared moves without the list being read again
  await page.evaluate((e) => { window.__reading.books = window.__reading.books.map((p) => p.editionId === e ? Object.assign({}, p, { version: Object.assign({}, p.version, { job: { status: "running", done: 60, total: 100 } }) }) : p); }, id(9));
  await expect(row(page, 9).locator(".rf-progress small")).toContainText("60 / 100", { timeout: 15000 });
  const after = await asked();
  expect(after.list).toBe(before);
  // the one being prepared and the five that have waited longest
  expect([...new Set(after.books)].sort()).toEqual([1, 2, 3, 4, 5, 9].map(id));
});
