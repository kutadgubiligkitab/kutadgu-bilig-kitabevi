const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// The free-reading list shows 20 books a page.
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const books = (count) => Array.from({ length: count }, (x, i) => Object.assign({}, BOOKS[1], {
  editionId: id(i + 1), kind: "digital", bookId: null, title: "ئەسەر " + (i + 1), audience: "public", published: true, status: "published", cover: null
}));

async function start(page, count) {
  await installAdmin(page, { books: books(count), catalog: [] });
  await page.route("**/api/reading/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/api/reading/admin/delete/**", async (route) => {
    const gone = route.request().url().split("/").pop();
    await page.evaluate((g) => { window.__reading.books = window.__reading.books.filter((b) => b.editionId !== g); }, gone);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item").first()).toBeVisible();
}
const titles = (page) => page.locator("#readingQueue .rf-item-text strong").allTextContents();
const pager = (page) => page.locator("#readingQueue .rf-pager button");
const range = (from, to) => Array.from({ length: to - from + 1 }, (x, i) => "ئەسەر " + (from + i));

test("20 books a page in the same order, with the total above and the controls below", async ({ page }) => {
  await start(page, 45);
  await expect(page.locator("#readingQueue .rf-total")).toHaveText("جەمئىي 45 كىتاب");
  expect(await titles(page)).toEqual(range(1, 20));
  await expect(pager(page)).toHaveText(["1", "2", "3", "كېيىنكى بەت"]);
  await expect(page.locator('#readingQueue .rf-pager [aria-current="page"]')).toHaveText("1");
  expect(await page.evaluate(() => window.__calls.find((c) => c.name === "reading_admin_books").args)).toEqual({ p_limit: 500 });
  // from the foot of the list to the top of the next page
  await page.getByRole("button", { name: "كېيىنكى بەت" }).click();
  await expect(page.locator("#readingQueue .rf-item-text strong").first()).toHaveText("ئەسەر 21");
  expect(await titles(page)).toEqual(range(21, 40));
  await expect(pager(page)).toHaveText(["ئالدىنقى بەت", "1", "2", "3", "كېيىنكى بەت"]);
  await expect(page.locator("#readingQueue .rf-queue-title")).toBeInViewport();
  await expect(page.locator("#readingQueue .rf-total")).toBeInViewport();
  await pager(page).filter({ hasText: /^3$/ }).click();
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(5);
  await expect(pager(page)).toHaveText(["ئالدىنقى بەت", "1", "2", "3"]);
  await page.getByRole("button", { name: "ئالدىنقى بەت" }).click();
  await expect(page.locator("#readingQueue .rf-item-text strong").first()).toHaveText("ئەسەر 21");
});

test("20 books or fewer: the total and no page controls", async ({ page }) => {
  await start(page, 20);
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(20);
  await expect(page.locator("#readingQueue .rf-total")).toHaveText("جەمئىي 20 كىتاب");
  await expect(page.locator("#readingQueue .rf-pager")).toHaveCount(0);
});

test("an action keeps the page; deleting the last book of the last page goes back one", async ({ page }) => {
  await start(page, 22);
  await page.getByRole("button", { name: "كېيىنكى بەت" }).click();
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(2);
  for (const act of ["hide", "lock"]) {
    const reads = await page.evaluate(() => window.__calls.filter((c) => c.name === "reading_admin_books").length);
    await page.locator('#readingQueue [data-row="' + act + '"]').first().click();
    await expect.poll(() => page.evaluate(() => window.__calls.filter((c) => c.name === "reading_admin_books").length)).toBeGreaterThan(reads);
    await expect(page.locator('#readingQueue .rf-pager [aria-current="page"]')).toHaveText("2");
    await expect(page.locator("#readingQueue .rf-item")).toHaveCount(2);
  }
  for (const left of [1, 20]) {
    await page.locator("#readingQueue .rf-del").first().click();
    await page.locator('.rl [data-rl="ok"]').click();
    await expect(page.locator("#readingQueue .rf-item")).toHaveCount(left);
  }
  await expect(page.locator("#readingQueue .rf-total")).toHaveText("جەمئىي 20 كىتاب");
  await expect(page.locator("#readingQueue .rf-pager")).toHaveCount(0);
});
