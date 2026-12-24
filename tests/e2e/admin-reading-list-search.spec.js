const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");
const core = require("../../kutadgu-reading-admin-core.js");

// The free-reading list: alphabetical order, search by title or author, status tabs.
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const book = (n, title, extra) => Object.assign({}, BOOKS[1], {
  editionId: id(n), kind: "digital", bookId: null, title, author: "", audience: "public", published: true, status: "published", locked: false, cover: null,
  publishedVersionId: id(900 + n), permissionConfirmed: true
}, extra || {});

const SET = [
  book(1, "يىپەك يولى", { author: "ئەختەم ئۆمەر" }),
  book(2, "ئانا يۇرت", { author: "زوردۇن سابىر" }),
  book(3, "بەيتۇللانىڭ تارىخى", { status: "hidden", published: false }),
  book(4, "10 ھېكايە", { locked: true }),
  book(5, "2 ھېكايە"),
  book(6, "ئىز", { author: "ئابدۇرەھىم ئۆتكۈر", status: "hidden", published: false, locked: true }),
  book(7, "تارىم", { audience: "preview", published: false, status: "draft", publishedVersionId: null })
];
// numbers first, then the Uyghur alphabet: a, b, t, i, y
const ORDER = ["2 ھېكايە", "10 ھېكايە", "ئانا يۇرت", "بەيتۇللانىڭ تارىخى", "تارىم", "ئىز", "يىپەك يولى"];

async function start(page, books) {
  await installAdmin(page, { books: books || SET, catalog: [] });
  await page.route("**/api/reading/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item").first()).toBeVisible();
}
const titles = (page) => page.locator("#readingQueue .rf-item-text strong").allTextContents();
const box = (page) => page.locator("#readingQueue [data-search]");
const tab = (page, key) => page.locator('#readingQueue [data-tab="' + key + '"]');
const total = (page) => page.locator("#readingQueue .rf-total");
const reads = (page) => page.evaluate(() => window.__calls.filter((c) => c.name === "reading_admin_books").length);
const counts = (page) => page.locator("#readingQueue [data-tab]").allTextContents();

test("the order is Uyghur alphabetical, numbers first", () => {
  const letters = ["ئا", "ئە", "ب", "پ", "ت", "ج", "چ", "خ", "د", "ر", "ز", "ژ", "س", "ش", "غ", "ف", "ق", "ك", "گ", "ڭ", "ل", "م", "ن", "ھ", "ئو", "ئۇ", "ئۆ", "ئۈ", "ۋ", "ئې", "ئى", "ي"];
  const sorted = letters.slice().reverse().map((title) => ({ title })).sort(core.compareBooks).map((b) => b.title);
  expect(sorted).toEqual(letters);
  expect(["ئانىلار", "«ئانا» يۇرت", "ئانا", "3. قىسىم", "١٢ قىسىم"].map((title) => ({ title })).sort(core.compareBooks).map((b) => b.title))
    .toEqual(["3. قىسىم", "١٢ قىسىم", "ئانا", "«ئانا» يۇرت", "ئانىلار"]);
});

test("books stand in that order, and hiding or locking one does not move it", async ({ page }) => {
  await start(page);
  expect(await titles(page)).toEqual(ORDER);
  const row = page.locator('#readingQueue li[data-edition="' + id(1) + '"]');
  for (const act of ["lock", "hide"]) {
    const before = await reads(page);
    await row.locator('[data-row="' + act + '"]').click();
    await expect.poll(() => reads(page)).toBeGreaterThan(before);
    await expect(row.locator('[data-row="' + (act === "lock" ? "lock" : "show") + '"]')).toBeVisible();
    expect(await titles(page)).toEqual(ORDER);
  }
});

test("each tab shows its books and its count, and the counts follow a row action", async ({ page }) => {
  await start(page);
  await expect(tab(page, "all")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => counts(page)).toEqual(["ھەممىسى (7)", "ئېلان قىلىنغان (4)", "يوشۇرۇلغان (2)", "قۇلۇپلانغان (2)", "تەييارلىنىۋاتقان (1)"]);
  const inTab = {
    published: ["2 ھېكايە", "10 ھېكايە", "ئانا يۇرت", "يىپەك يولى"],
    hidden: ["بەيتۇللانىڭ تارىخى", "ئىز"],
    locked: ["10 ھېكايە", "ئىز"],
    preparing: ["تارىم"],
    all: ORDER
  };
  for (const [key, want] of Object.entries(inTab)) {
    await tab(page, key).click();
    await expect(tab(page, key)).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => titles(page)).toEqual(want);
    await expect(total(page)).toHaveText("جەمئىي " + want.length + " كىتاب");
  }
  // hiding inside «published»: the book leaves that tab and both counts change
  await tab(page, "published").click();
  await page.locator('#readingQueue li[data-edition="' + id(2) + '"] [data-row="hide"]').click();
  await expect.poll(() => titles(page)).toEqual(["2 ھېكايە", "10 ھېكايە", "يىپەك يولى"]);
  await expect(tab(page, "published")).toHaveText("ئېلان قىلىنغان (3)");
  await expect(tab(page, "hidden")).toHaveText("يوشۇرۇلغان (3)");
  await expect(tab(page, "published")).toHaveAttribute("aria-pressed", "true");
});

test("search by title or author, inside a tab too; × shows everything again", async ({ page }) => {
  await start(page);
  const clear = page.locator("#readingQueue [data-clear]");
  await expect(box(page)).toHaveAttribute("placeholder", "كىتاب ياكى ئاپتور ئىزدەش");
  await expect(clear).toBeHidden();
  const before = await reads(page);
  // punctuation, spaces and spelling variants do not matter
  await box(page).pressSequentially("انا-يۇرت");
  await expect.poll(() => titles(page)).toEqual(["ئانا يۇرت"]);
  await expect(total(page)).toHaveText("تېپىلدى: 1");
  await expect(box(page)).toBeFocused();
  await box(page).fill("ئابدۇرەھىم");
  await expect.poll(() => titles(page)).toEqual(["ئىز"]);
  await tab(page, "published").click();
  await expect(page.locator("#readingQueue")).toContainText("ھېچقانداق كىتاب تېپىلمىدى");
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(0);
  await expect(box(page)).toHaveValue("ئابدۇرەھىم");
  await tab(page, "locked").click();
  await expect.poll(() => titles(page)).toEqual(["ئىز"]);
  await clear.click();
  await expect(box(page)).toHaveValue("");
  await expect(box(page)).toBeFocused();
  await expect(clear).toBeHidden();
  await expect.poll(() => titles(page)).toEqual(["10 ھېكايە", "ئىز"]);
  await tab(page, "all").click();
  await expect.poll(() => titles(page)).toEqual(ORDER);
  expect(await reads(page), "searching and changing tabs reads nothing again").toBe(before);
});

test("paging works on the found books and starts again at page 1", async ({ page }) => {
  const many = Array.from({ length: 45 }, (x, i) => book(i + 1, (i < 23 ? "تارىخ " : "شېئىر ") + (i + 1), i < 22 ? { locked: true } : {}));
  await start(page, many);
  const current = page.locator('#readingQueue .rf-pager [aria-current="page"]');
  await page.getByRole("button", { name: "كېيىنكى بەت" }).click();
  await expect(current).toHaveText("2");
  await tab(page, "locked").click();
  await expect(current).toHaveText("1");
  await expect(total(page)).toHaveText("جەمئىي 22 كىتاب");
  await page.getByRole("button", { name: "كېيىنكى بەت" }).click();
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(2);
  // unlocking the two on the last page empties it, so the list steps back
  for (let left = 1; left >= 0; left -= 1) {
    await page.locator('#readingQueue [data-row="lock"]').first().click();
    if (left) await expect(page.locator("#readingQueue .rf-item")).toHaveCount(left);
  }
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(20);
  await expect(page.locator("#readingQueue .rf-pager")).toHaveCount(0);
  await expect(total(page)).toHaveText("جەمئىي 20 كىتاب");
  await tab(page, "all").click();
  await page.getByRole("button", { name: "كېيىنكى بەت" }).click();
  await expect(current).toHaveText("2");
  await box(page).fill("تارىخ");
  await expect(total(page)).toHaveText("تېپىلدى: 23");
  await expect(current).toHaveText("1");
  await page.getByRole("button", { name: "كېيىنكى بەت" }).click();
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(3);
  await expect(box(page)).toHaveValue("تارىخ");
});

for (const width of [1100, 1440]) {
  test(`at ${width}px the search box and the tabs share a line, and each row's buttons stay on one`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await start(page, SET.map((b) => (b.editionId === id(1) ? Object.assign({}, b, { title: "دۇكانغا باغلانمىغان ئۇزۇن ناملىق ئەسەر" }) : b)));
    const mids = await page.locator("#readingQueue .rf-search input, #readingQueue [data-tab]").evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2); }));
    expect(Math.max(...mids) - Math.min(...mids)).toBeLessThanOrEqual(2);
    expect((await box(page).boundingBox()).width).toBeGreaterThanOrEqual(140);
    for (const li of await page.locator("#readingQueue .rf-item").all()) {
      const rows = await li.locator(".rf-item-actions button").evaluateAll((all) => new Set(all.map((b) => { const r = b.getBoundingClientRect(); return Math.round(r.top + r.height / 2); })).size);
      expect(rows).toBe(1);
    }
  });
}

test("on a phone the box and the tabs wrap and nothing sticks out", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await start(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  const heights = await page.locator("#readingQueue [data-tab]").evaluateAll((all) => all.map((b) => b.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(36);
});
