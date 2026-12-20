const { test, expect } = require("./playwright-test");

// Main flows of features that live on in the new admin (/admin), driven through the new screens.

const BOOKS = [
  { id: 1, title: "Alpha Book", author: "Author A", price: 10, source: "universal.html", category: "ئۇنىۋېرسال", image_url: "https://cdn.example/a.webp", is_active: true, is_recommended: false, is_new: false, stock: null, sales_count: 5, isbn: "9781111111111", description: "desc" },
  { id: 2, title: "Beta Book", author: "Author B", price: 12, source: "universal.html", category: "ئۇنىۋېرسال", image_url: "https://cdn.example/b.webp", is_active: true, is_recommended: false, is_new: false, stock: 0, sales_count: 0, isbn: "9782222222222", description: "desc" }
];

async function open(page) {
  await page.addInitScript((rows) => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = rows.map((r) => ({ ...r }));
    window.__kutadguBookSaves = [];
    window.__kutadguAdminPersistBook = async (payload, operation, id) => {
      window.__kutadguBookSaves.push({ payload: { ...payload }, operation, id: String(id || "") });
      return { error: null, data: [{ id: id || 99 }] };
    };
    window.__kutadguAdminFetchBook = async (id) => {
      const row = (window.__kutadguAdminPreviewBooks || []).find((b) => String(b.id) === String(id));
      return row ? { ...row } : null;
    };
  }, BOOKS);
  await page.goto("/admin", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.evaluate(() => {
    const spec = window.KUTADGU_BOOKS_SCHEMA || { optionalColumns: {} };
    spec.optionalColumns = spec.optionalColumns || {};
    spec.optionalColumns.stock = true;
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
    window.__kutadguAdminTest.refreshPreviewBooks();
  });
}

async function edit(page, id) {
  await page.locator(`[data-kn-edit="${id}"]`).click();
  await expect(page.locator("#bookModal")).toBeVisible();
  await expect(page.locator("#bookTitle")).not.toHaveValue("");
}

for (const [name, scheme] of [["light", "light"], ["night", "dark"]]) {
  test.describe(`new admin, stock rules and category tab (${name})`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: scheme });

    test("exact stock saves exactly; blank stock is refused in-page; the box takes whole numbers only", async ({ page }) => {
      const natives = [];
      page.on("dialog", async (d) => { natives.push(d.type()); await d.dismiss(); });
      await open(page);
      await edit(page, 1);
      await page.locator("#knMoreInfo summary").click();
      // The stock box takes whole numbers only: a minus sign or a decimal point never stays in it.
      for (const bad of ["-1", "1.5"]) {
        await page.locator("#bookStock").fill(bad);
        expect(await page.locator("#bookStock").inputValue()).toMatch(/^[0-9]+$/);
      }
      expect(await page.evaluate(() => window.__kutadguBookSaves.length)).toBe(0);
      await page.locator("#bookStock").fill("");
      await page.locator("#bookForm button[type='submit']").click();
      await expect(page.locator("#knDialog")).toBeVisible();
      await page.locator("#knDialogActions button").first().click();
      expect(await page.evaluate(() => window.__kutadguBookSaves.length)).toBe(0);
      await page.locator("#bookStock").fill("7");
      await expect(page.locator("#bookStockDerivedStatus")).toHaveText("ئامبار ھالىتى: ئامباردا بار");
      await page.locator("#bookForm button[type='submit']").click();
      await expect.poll(() => page.evaluate(() => window.__kutadguBookSaves.length)).toBe(1);
      const save = await page.evaluate(() => window.__kutadguBookSaves[0]);
      expect(save.payload.stock).toBe(7);
      expect("stock_status" in save.payload).toBe(false);
      expect(natives).toEqual([]);
    });

    test("a new book needs an explicit stock number", async ({ page }) => {
      await open(page);
      await page.locator("#knNewBook").click();
      await expect(page.locator("#bookModal")).toBeVisible();
      await page.locator("#bookTitle").fill("Needs Stock");
      await page.locator("#bookAuthor").fill("Author");
      await page.locator("#bookPrice").fill("20");
      await page.locator("#bookSource").selectOption("universal.html");
      await page.locator("#bookForm button[type='submit']").click();
      await expect(page.locator("#knDialog")).toBeVisible();
      expect(await page.evaluate(() => window.__kutadguBookSaves.length)).toBe(0);
    });

    test("the categories tab shows the category manager inside the new page", async ({ page }) => {
      await open(page);
      await page.locator('[data-kn-tab="categories"]').click();
      await expect(page.locator('[data-kn-pane="categories"]')).toBeVisible();
      await expect(page.locator('[data-kn-pane="categories"] .admin-card, [data-kn-pane="categories"] form').first()).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    });
  });
}
