const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// «بالىلار كىتابى» (Stage 176): the two switches of a reading book in its «تەھرىرلەش» dialog, the small label and the
// filter on the reading list, and the switch and filter for shop books.
const V = BOOKS[0].version;
const id = (n) => n + "3333333-3333-4333-8333-333333333333";
const books = [
  { ...BOOKS[0] },
  // the fullest row: a new version waiting, the rights tick still missing, a book that can be linked
  { ...BOOKS[0], editionId: id(3), title: "يېڭى نەشرى كۈتۈۋاتقان كىتاب", permissionConfirmed: false, version: { ...V, isPublished: false }, kind: "digital" },
  { ...BOOKS[0], editionId: id(4), title: "دۇكانغا باغلانغان كىتاب", kind: "digital", bookId: 7, locked: true },
  { ...BOOKS[1], editionId: id(5), title: "سىناق", kind: "digital" }
];
const KIDS = { reading_admin_kids: { kids: [BOOKS[0].editionId, id(4)], recommended: [id(4)] }, reading_admin_recommended: [] };
const row = (page, editionId) => page.locator('#readingQueue li[data-edition="' + editionId + '"]');
const saved = (page) => page.evaluate(() => window.__calls.filter((c) => c.name === "reading_admin_kids_set").map((c) => c.args));
const dialog = (page) => page.locator(".kn-dialog.rl");
async function open(page, answers, width = 1280) {
  await page.setViewportSize({ width, height: 900 });
  await installAdmin(page, { books, answers: answers || KIDS });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(4);
}

test("kids books carry a small «بالىلار» label, and the list is filtered by it", async ({ page }) => {
  await open(page);
  await expect(page.locator("#readingQueue .rf-kids")).toHaveCount(2);
  await expect(row(page, id(4)).locator(".rf-kids")).toHaveText("بالىلار");
  await expect(row(page, id(5)).locator(".rf-kids")).toHaveCount(0);
  const filter = page.locator("#readingQueue select[data-kids]");
  await filter.selectOption("yes");
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(2);
  await expect(page.locator("#readingQueue .rf-kids")).toHaveCount(2);
  await filter.selectOption("no");
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(2);
  await expect(page.locator("#readingQueue .rf-kids")).toHaveCount(0);
  await filter.selectOption("");
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(4);
});

test("«تەھرىرلەش» holds both switches; «بىكار قىلىش» saves nothing", async ({ page }) => {
  await open(page);
  await row(page, id(5)).locator('[data-row="edit"]').click();
  const kids = dialog(page).locator('[data-rl="kids"]'), pick = dialog(page).locator('[data-rl="kidspick"]');
  await expect(dialog(page)).toContainText("بالىلار كىتابى");
  await expect(dialog(page)).toContainText("بالىڭىزغا تەۋسىيە");
  await expect(kids).not.toBeChecked();
  await expect(pick).toBeDisabled();
  await kids.check();
  await expect(pick).toBeEnabled();
  await pick.check();
  await dialog(page).locator('[data-rl="cancel"]').click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await saved(page)).toEqual([]);
});

test("saving sends both switches; turning «بالىلار كىتابى» off turns the recommendation off", async ({ page }) => {
  await open(page);
  await row(page, id(5)).locator('[data-row="edit"]').click();
  await dialog(page).locator('[data-rl="kids"]').check();
  await dialog(page).locator('[data-rl="kidspick"]').check();
  await dialog(page).locator('[data-rl="ok"]').click();
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(() => saved(page)).toEqual([{ p_edition_id: id(5), p_kids: true, p_recommended: true }]);
  // the book that is recommended now: off takes both away
  await row(page, id(4)).locator('[data-row="edit"]').click();
  await expect(dialog(page).locator('[data-rl="kidspick"]')).toBeChecked();
  await dialog(page).locator('[data-rl="kids"]').uncheck();
  await expect(dialog(page).locator('[data-rl="kidspick"]')).not.toBeChecked();
  await expect(dialog(page).locator('[data-rl="kidspick"]')).toBeDisabled();
  await dialog(page).locator('[data-rl="ok"]').click();
  await expect.poll(async () => (await saved(page)).at(-1)).toEqual({ p_edition_id: id(4), p_kids: false, p_recommended: false });
});

test("when the switches cannot be read, the list works as before", async ({ page }) => {
  await installAdmin(page, { books });
  await page.addInitScript(() => { window.__reading.errors = { reading_admin_kids: { message: "missing", code: "PGRST202" } }; });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(4);
  await expect(page.locator('#readingQueue [data-row="edit"]')).toHaveCount(0);
  await expect(page.locator("#readingQueue select[data-kids]")).toBeHidden();
  await expect(page.locator('#readingQueue [data-row="delete"]')).toHaveCount(4);
});

for (const width of [320, 390, 768, 1100, 1279, 1280, 1440]) {
  test(`with «تەھرىرلەش», every row's buttons stand on one line at ${width}px`, async ({ page }) => {
    await open(page, { ...KIDS, reading_admin_recommended: [BOOKS[0].editionId] }, width);
    await expect(page.locator('#readingQueue [data-row="edit"]')).toHaveCount(4);
    const rows = await page.locator("#readingQueue .rf-item-actions").evaluateAll((all) => all.map((a) => {
      const boxes = [...a.querySelectorAll("button,[data-row='lock-note']")].map((b) => b.getBoundingClientRect());
      const mids = boxes.map((b) => b.top + b.height / 2);
      const overlap = boxes.some((x, i) => boxes.some((y, j) => i < j && x.left < y.right - 1 && y.left < x.right - 1));
      return { spread: Math.max(...mids) - Math.min(...mids), hidden: a.scrollWidth - a.clientWidth, overlap,
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    }));
    for (const r of rows) {
      expect(r.spread).toBeLessThan(3);
      expect(r.overlap).toBe(false);
      expect(r.page).toBeLessThanOrEqual(1);
      // on a desktop nothing is scrolled out of sight
      if (width >= 1100) expect(r.hidden).toBeLessThanOrEqual(1);
    }
  });
}

// ---------------------------------------------------------------- shop books

const SHOP = [
  { id: 1, title: "Kids Book", author: "A", price: 10, source: "children.html", category: "بالىلار كىتابلىرى", image_url: "https://cdn.example/a.webp", is_active: true, is_recommended: false, is_new: false, is_kids: true, stock: 5 },
  { id: 2, title: "Other Book", author: "B", price: 12, source: "universal.html", category: "ئۇنىۋېرسال", image_url: "https://cdn.example/b.webp", is_active: true, is_recommended: false, is_new: false, is_kids: false, stock: 2 }
];
async function openShop(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await installAdmin(page, { catalog: SHOP });
  await page.addInitScript((rows) => {
    window.__kutadguAdminFetchBook = async (bookId) => Object.assign({}, rows.find((b) => String(b.id) === String(bookId)));
    window.__kutadguBookSaves = [];
    window.__kutadguAdminPersistBook = async (payload, operation, bookId) => {
      window.__kutadguBookSaves.push({ ...payload });
      return { error: null, data: [{ id: bookId || 99 }] };
    };
    window.__kutadguAdminFetchGiftOffer = async () => ({ ok: true, present: false, enabled: false, updatedAt: null });
    window.__kutadguAdminPersistGiftOffer = async () => ({ ok: true, skipped: true });
  }, SHOP);
  await page.goto("/admin-new.html#books", { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-kn-edit="2"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.querySelector("#bookIsKids").closest("label").hidden)).toBe(false);
}

test("a shop book has the «بالىلار كىتابى» switch: it shows the book's value and is saved with it", async ({ page }) => {
  await openShop(page);
  await page.locator('[data-kn-edit="1"]').click();
  await expect(page.locator("#bookTitle")).toHaveValue("Kids Book");
  await expect(page.locator("#bookIsKids")).toBeChecked();
  await page.locator("#cancelBookEdit").click();
  await expect(page.locator("#bookModal")).toBeHidden();
  expect(await page.evaluate(() => window.__kutadguBookSaves)).toEqual([]);
  await page.locator('[data-kn-edit="2"]').click();
  await expect(page.locator("#bookTitle")).toHaveValue("Other Book");
  await expect(page.locator("#bookIsKids")).not.toBeChecked();
  await page.locator("#bookIsKids").check();
  await page.locator("#bookForm button[type='submit']").click();
  await expect.poll(() => page.evaluate(() => window.__kutadguBookSaves.length)).toBe(1);
  const save = await page.evaluate(() => window.__kutadguBookSaves[0]);
  expect(save.is_kids).toBe(true);
  expect(save.price).toBe(12);
  expect(save.stock).toBe(2);
});

test("the shop list is filtered by «بالىلار كىتابى»: all, yes, no", async ({ page }) => {
  await openShop(page);
  const select = page.locator("#adminFilterKids");
  await expect(select.locator("option")).toHaveText(["بالىلار كىتابى: ھەممىسى", "بالىلار كىتابى: ھەئە", "بالىلار كىتابى: ياق"]);
  const asked = (value) => page.evaluate((v) => {
    const api = window.__kutadguAdminTest, seen = [];
    const q = new Proxy({}, { get: (t, name) => (...args) => { if (name === "eq") seen.push(args); return q; } });
    const before = api.listFilters.kids;
    api.listFilters.kids = v;
    api.applyListFilters(q);
    api.listFilters.kids = before;
    return seen;
  }, value);
  expect(await asked("yes")).toEqual([["is_kids", true]]);
  expect(await asked("no")).toEqual([["is_kids", false]]);
  expect(await asked("")).toEqual([]);
  await page.locator("#knFilterBtn").click();
  await select.selectOption("yes");
  await expect.poll(() => page.evaluate(() => window.__kutadguAdminTest.listFilters.kids)).toBe("yes");
  await page.locator("#knFilterDone").click();
  await expect(page.locator("#knFilterCount")).toHaveText("1");
  await page.locator("#knFilterBtn").click();
  await page.locator("#knFilterClear").click();
  await expect.poll(() => page.evaluate(() => window.__kutadguAdminTest.listFilters.kids)).toBe("");
});

// ---------------------------------------------------------------- square covers in the two lists

const SQUARE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300"><rect width="300" height="300" fill="#2a6"/></svg>';
const serveCovers = (page) => page.route("https://cdn.example/**", (route) => route.fulfill({ contentType: "image/svg+xml", body: SQUARE_SVG }));
const thumbStyle = (img) => img.evaluate((el) => ({ fit: getComputedStyle(el).objectFit, w: el.offsetWidth, h: el.offsetHeight, loaded: el.naturalWidth > 0 }));

test("the reading list shows a square cover whole, in the same size of box as before", async ({ page }) => {
  await serveCovers(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await installAdmin(page, { books: [{ ...BOOKS[0], cover: "https://cdn.example/square.svg" }], answers: KIDS });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  const thumb = page.locator("#readingQueue img.rf-thumb");
  await expect.poll(async () => (await thumbStyle(thumb)).loaded).toBe(true);
  expect(await thumbStyle(thumb)).toMatchObject({ fit: "contain", w: 40, h: 56 });
});

test("the shop list shows a square cover whole, in the same size of box as before", async ({ page }) => {
  await serveCovers(page);
  await openShop(page);
  const thumb = page.locator("#knBookList img.kn-cover").first();
  await expect.poll(async () => (await thumbStyle(thumb)).loaded).toBe(true);
  expect(await thumbStyle(thumb)).toMatchObject({ fit: "contain", w: 40, h: 56 });
});
