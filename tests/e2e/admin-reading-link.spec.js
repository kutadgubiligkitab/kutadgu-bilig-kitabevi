const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// Linking a reading book that was added on its own to its printed copy in the shop (Stage 170).
const edition = (n, title, extra) => Object.assign({}, BOOKS[1], { editionId: n.repeat(8) + "-" + n.repeat(4) + "-4" + n.repeat(3) + "-8" + n.repeat(3) + "-" + n.repeat(12), kind: "digital", bookId: null, title, author: "مەھمۇد" }, extra || {});
const SAME = edition("3", "ئانا يۇرت");
const OTHER = edition("4", "باشقا ئەسەر");
const FROM_SHOP = edition("5", "دۇكان ئەسىرى", { kind: "book", bookId: 7 });
const SHOP = [
  { id: 9001, title: "انا  يۇرت!", author: "زوردۇن سابىر", image_url: "", submission_status: "approved" },
  { id: 7, title: "دۇكان ئەسىرى", author: "", image_url: "", submission_status: "approved" }
];

async function start(page, books, options) {
  const o = options || {};
  await installAdmin(page, { books: books || [SAME, OTHER, FROM_SHOP], catalog: o.catalog || SHOP });
  await page.route("**/api/reading/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item").first()).toBeVisible();
}
const dialog = (page) => page.locator(".rl");
const links = (page) => page.evaluate(() => window.__calls.filter((c) => c.name === "reading_admin_link_book").map((c) => c.args));
const reads = (page) => page.evaluate(() => window.__calls.filter((c) => c.name === "reading_admin_books").length);
const announce = (page, name, detail) => page.evaluate(([n, d]) => document.dispatchEvent(new CustomEvent(n, { detail: d })), [name, detail]);
const saved = (page, id, mode) => announce(page, "kutadgu:admin-book-saved", { id: String(id), mode: mode || "create" });
const row = (page, p) => page.locator('#readingQueue li[data-edition="' + p.editionId + '"]');

test("a new shop book with the same title is offered, and nothing is linked without a press", async ({ page }) => {
  await start(page);
  await saved(page, 9001);
  await expect(dialog(page).locator("h3")).toHaveText("بۇ كىتابنىڭ ئوقۇش نۇسخىسى بار، باغلايمۇ؟");
  await expect(dialog(page).locator(".rl-item")).toHaveCount(1);
  await expect(dialog(page).locator(".rl-item")).toContainText("ئانا يۇرت");
  // both authors are shown so the owner can judge
  await expect(dialog(page).locator(".rl-item")).toContainText("مەھمۇد");
  await expect(dialog(page).locator(".rl-shop")).toContainText("زوردۇن سابىر");
  await expect(dialog(page).locator(".rl-cover")).toHaveCount(1);
  await expect(dialog(page).locator('[data-rl="ok"]')).toHaveText("باغلاش");
  await expect(dialog(page).locator('[data-rl="cancel"]')).toHaveText("بىكار قىلىش");
  expect(await links(page)).toEqual([]);
  await dialog(page).locator('[data-rl="cancel"]').click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await links(page)).toEqual([]);
  // Escape cancels too
  await saved(page, 9001);
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await links(page)).toEqual([]);
});

test("«باغلاش» links that reading book and the row shows the shop book", async ({ page }) => {
  await start(page);
  await saved(page, 9001);
  await dialog(page).locator('[data-rl="ok"]').click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await links(page)).toEqual([{ p_edition_id: SAME.editionId, p_book_id: 9001 }]);
  await expect(row(page, SAME).locator(".rf-shoplink")).toContainText("انا  يۇرت!");
  await expect(row(page, SAME).locator('[data-row="unlink"]')).toHaveText("ئايرىۋېتىش");
});

test("several matches: nothing is chosen until the owner picks one", async ({ page }) => {
  const second = edition("6", "ئانا يۇرت", { author: "ئىككىنچى" });
  await start(page, [SAME, second]);
  await saved(page, 9001);
  await expect(dialog(page).locator(".rl-item")).toHaveCount(2);
  await expect(dialog(page).locator('[data-rl="ok"]')).toBeDisabled();
  await dialog(page).locator(".rl-item", { hasText: "ئىككىنچى" }).click();
  await dialog(page).locator('[data-rl="ok"]').click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await links(page)).toEqual([{ p_edition_id: second.editionId, p_book_id: 9001 }]);
});

test("no question without a match, for a linked reading book, or when a book is only edited", async ({ page }) => {
  await start(page, [OTHER, edition("3", "ئانا يۇرت", { bookId: 5 })]);
  const before = await reads(page);
  await saved(page, 9001);
  await expect.poll(() => reads(page)).toBeGreaterThan(before);
  await expect(dialog(page)).toHaveCount(0);
  const after = await reads(page);
  await saved(page, 9001, "edit");
  await page.waitForTimeout(300);
  expect(await reads(page)).toBe(after);
  await expect(dialog(page)).toHaveCount(0);
});

test("the volumes of a new set are offered too", async ({ page }) => {
  await start(page);
  await announce(page, "kutadgu:admin-set-saved", { id: 3, bookIds: [9001] });
  await expect(dialog(page).locator(".rl-item")).toContainText("ئانا يۇرت");
  expect(await links(page)).toEqual([]);
});

test("linking by hand: search, cancel, then link and unlink", async ({ page }) => {
  await start(page);
  await expect(row(page, OTHER).locator('[data-row="link"]')).toHaveText("دۇكان كىتابىغا باغلاش");
  await row(page, OTHER).locator('[data-row="link"]').click();
  const search = dialog(page).locator(".rl-search input");
  await expect(search).toBeVisible();
  await expect(dialog(page).locator('[data-rl="ok"]')).toBeDisabled();
  await search.fill("دۇكان ئەسىر");
  // a shop book that already has a reading book cannot be picked
  await expect(dialog(page).locator('.rl-item[data-book="7"]')).toBeDisabled();
  await search.fill("انايۇرت");
  await dialog(page).locator('.rl-item[data-book="9001"]').click();
  await dialog(page).locator('[data-rl="cancel"]').click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await links(page)).toEqual([]);

  await row(page, OTHER).locator('[data-row="link"]').click();
  await dialog(page).locator(".rl-search input").fill("يۇرت");
  await dialog(page).locator('.rl-item[data-book="9001"]').click();
  await dialog(page).locator('[data-rl="ok"]').click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(row(page, OTHER).locator(".rf-shoplink")).toContainText("انا  يۇرت!");

  await row(page, OTHER).locator('[data-row="unlink"]').click();
  await expect(dialog(page).locator("h3")).toHaveText("دۇكان كىتابىدىن ئايرىۋېتەمسىز؟");
  await dialog(page).locator('[data-rl="cancel"]').click();
  expect((await links(page)).length).toBe(1);
  await row(page, OTHER).locator('[data-row="unlink"]').click();
  await dialog(page).locator('[data-rl="ok"]').click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await links(page))[1]).toEqual({ p_edition_id: OTHER.editionId, p_book_id: null });
  await expect(row(page, OTHER).locator('[data-row="link"]')).toBeVisible();
  await expect(row(page, OTHER).locator(".rf-shoplink")).toHaveCount(0);
});

test("a reading book made from a shop book shows it and cannot be separated", async ({ page }) => {
  await start(page);
  await expect(row(page, FROM_SHOP).locator(".rf-shoplink")).toContainText("دۇكان ئەسىرى");
  await expect(row(page, FROM_SHOP).locator('[data-row="link"], [data-row="unlink"]')).toHaveCount(0);
});

test("a refusal from the database is shown and can be cancelled", async ({ page }) => {
  await start(page);
  await page.evaluate(() => { window.__reading.errors = { reading_admin_link_book: { code: "23505", message: "That shop book already has a reading book" } }; });
  await saved(page, 9001);
  await dialog(page).locator('[data-rl="ok"]').click();
  await expect(dialog(page).locator(".rl-status")).toHaveText("بۇ دۇكان كىتابىغا باشقا ئوقۇش كىتابى باغلانغان.");
  await dialog(page).locator('[data-rl="cancel"]').click();
  await expect(dialog(page)).toHaveCount(0);
});

test("the dialog fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await start(page);
  await row(page, OTHER).locator('[data-row="link"]').click();
  await dialog(page).locator(".rl-search input").fill("يۇرت");
  const card = await dialog(page).locator(".rl-card").boundingBox();
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(375);
  for (const name of ["ok", "cancel"]) await expect(dialog(page).locator('[data-rl="' + name + '"]')).toBeInViewport();
});

test("a shop book whose reading copy was unlinked is not offered for another reading book", async ({ page }) => {
  const former = edition("6", "كونا نۇسخا", { editionKey: "bk-9001" });
  await start(page, [SAME, former]);
  await saved(page, 9001);
  await expect.poll(() => reads(page)).toBeGreaterThan(1);
  await page.waitForTimeout(300);
  await expect(dialog(page)).toHaveCount(0);
  expect(await links(page)).toEqual([]);
});

// The list of reading books holds at most 500; which shop books are taken is asked of the database itself.
test("a shop book taken by a reading book that is not in the list is neither offered nor selectable", async ({ page }) => {
  await start(page, [SAME, OTHER]);
  await page.evaluate(() => { window.__reading.answers.reading_admin_reserved_books = [{ editionId: "99999999-9999-4999-8999-999999999999", editionKey: "bk-9001", bookId: null }]; });
  await saved(page, 9001);
  await expect.poll(() => page.evaluate(() => window.__calls.filter((c) => c.name === "reading_admin_reserved_books").length)).toBe(1);
  await page.waitForTimeout(300);
  await expect(dialog(page)).toHaveCount(0);
  await row(page, OTHER).locator('[data-row="link"]').click();
  await dialog(page).locator("input").fill("انايۇرت");
  await expect(dialog(page).locator('.rl-item[data-book="9001"]')).toBeDisabled();
});

test("the shop book picker marks a book whose reading copy was unlinked as taken", async ({ page }) => {
  await start(page, [OTHER, edition("6", "كونا نۇسخا", { editionKey: "bk-9001" })]);
  await row(page, OTHER).locator('[data-row="link"]').click();
  await dialog(page).locator("input").fill("انايۇرت");
  await expect(dialog(page).locator('.rl-item[data-book="9001"]')).toBeDisabled();
  await dialog(page).locator("input").fill("دۇكان ئەسىر");
  await expect(dialog(page).locator('.rl-item[data-book="7"]')).toBeEnabled();
});
