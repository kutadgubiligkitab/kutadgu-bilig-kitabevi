const { test, expect } = require("./playwright-test");

// Adding books from a phone: number fields, the always-visible common fields, and the draft kept on the phone.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

async function boot(page) {
  await page.addInitScript(() => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = [];
  });
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.evaluate(() => {
    const spec = window.KUTADGU_BOOKS_SCHEMA || { optionalColumns: {} };
    spec.optionalColumns = spec.optionalColumns || {};
    ["stock", "stock_status", "cover_type", "book_size", "publisher", "publish_year", "pages", "translator", "isbn"].forEach((k) => { spec.optionalColumns[k] = true; });
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
  });
}
async function openNew(page) {
  await page.locator("#knNewBook").click();
  await expect(page.locator("#bookModal")).toBeVisible();
}
const keyPresent = (page) => page.evaluate(() => localStorage.getItem("kutadgu-admin-draft-v1") !== null);

test("number fields take comma and Uyghur digits and show the right keypad", async ({ page }) => {
  await boot(page);
  await openNew(page);
  await expect(page.locator("#bookPrice")).toHaveAttribute("inputmode", "decimal");
  await expect(page.locator("#bookPages")).toHaveAttribute("inputmode", "numeric");
  await expect(page.locator("#bookPublishYear")).toHaveAttribute("inputmode", "numeric");
  await page.locator("#bookPrice").fill("12,5");
  await expect(page.locator("#bookPrice")).toHaveValue("12.5");
  await page.locator("#bookPrice").fill("١٢٣،٤٥");
  await expect(page.locator("#bookPrice")).toHaveValue("123.45");
  await page.locator("#knMoreInfo summary").click();
  await page.locator("#bookPages").fill("۲۰۰ab");
  await expect(page.locator("#bookPages")).toHaveValue("200");
  await page.locator("#bookPublishYear").pressSequentially("20x24");
  await expect(page.locator("#bookPublishYear")).toHaveValue("2024");
});

test("ISBN and publisher are in the always-visible group", async ({ page }) => {
  await boot(page);
  await openNew(page);
  await expect(page.locator("#knMoreInfo")).not.toHaveAttribute("open", "");
  await expect(page.locator("#bookIsbn")).toBeVisible();
  await expect(page.locator("#bookPublisher")).toBeVisible();
  const order = await page.evaluate(() => ["bookTitle", "bookAuthor", "bookIsbn", "bookPublisher", "bookSource", "bookPrice"].map((id) => document.getElementById(id).getBoundingClientRect().top));
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test("a draft survives a reload and can be restored with its photo", async ({ page }) => {
  await boot(page);
  await openNew(page);
  await page.locator("#bookTitle").fill("سىناق كىتاب");
  await page.locator("#bookAuthor").fill("سىناق ئاپتور");
  await page.locator("#bookIsbn").fill("9787228012345");
  await page.locator("#bookPrice").fill("120,5");
  await page.locator("#bookCover").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG });
  await page.evaluate(() => window.KnDraft.flush());
  await page.waitForTimeout(400);
  expect(await keyPresent(page)).toBe(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.evaluate(() => {
    const spec = window.KUTADGU_BOOKS_SCHEMA || { optionalColumns: {} };
    ["isbn", "publisher", "pages", "publish_year", "stock"].forEach((k) => { spec.optionalColumns[k] = true; });
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
  });
  await openNew(page);
  await expect(page.locator("#knDialogTitle")).toContainText("ساقلانمىغان كىتاب بار");
  await expect(page.locator("#knDialogText")).toContainText("سىناق كىتاب");
  await expect(page.locator("#knDialogText")).toContainText("1 رەسىم");
  await page.locator("#knDialogActions button", { hasText: "داۋاملاشتۇرۇش" }).click();
  await expect(page.locator("#bookTitle")).toHaveValue("سىناق كىتاب");
  await expect(page.locator("#bookAuthor")).toHaveValue("سىناق ئاپتور");
  await expect(page.locator("#bookIsbn")).toHaveValue("9787228012345");
  await expect(page.locator("#bookPrice")).toHaveValue("120.5");
  await expect.poll(() => page.evaluate(() => (document.getElementById("bookCover").files || []).length)).toBe(1);
});

test("discarding removes the draft and it is not offered again", async ({ page }) => {
  await boot(page);
  await openNew(page);
  await page.locator("#bookTitle").fill("ئۆچۈرۈلىدىغان");
  await page.evaluate(() => window.KnDraft.flush());
  await page.locator("#closeBookModal").click();
  await openNew(page);
  await expect(page.locator("#knDialogTitle")).toContainText("ساقلانمىغان كىتاب بار");
  await page.locator("#knDialogActions button", { hasText: "ئۆچۈرۈۋېتىش" }).click();
  expect(await keyPresent(page)).toBe(false);
  await page.locator("#closeBookModal").click();
  await openNew(page);
  await expect(page.locator("#knDialog")).toBeHidden();
});

test("a saved book clears the draft, and an almost empty form leaves none", async ({ page }) => {
  await boot(page);
  await openNew(page);
  await page.locator("#bookPublisher").fill("سىناق نەشرىيات");
  await page.evaluate(() => window.KnDraft.flush());
  expect(await keyPresent(page)).toBe(false);
  await page.locator("#bookTitle").fill("ساقلىنىدىغان");
  await page.evaluate(() => window.KnDraft.flush());
  expect(await keyPresent(page)).toBe(true);
  await page.evaluate(() => document.dispatchEvent(new CustomEvent("kutadgu:admin-book-saved", { detail: { id: "1", mode: "create" } })));
  expect(await keyPresent(page)).toBe(false);
});

test("the save code announces a successful save", async ({ page }) => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "../../admin.js"), "utf8");
  expect(src).toContain('new CustomEvent("kutadgu:admin-book-saved"');
});

test("the draft sheet fits a phone in night mode", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("kutadgu-theme", "night"));
  await boot(page);
  await openNew(page);
  await page.locator("#bookTitle").fill("ئۇزۇن نامىلىق سىناق كىتاب ".repeat(3));
  await page.evaluate(() => window.KnDraft.flush());
  await page.locator("#closeBookModal").click();
  await openNew(page);
  await expect(page.locator("#knDialog")).toBeVisible();
  const box = await page.locator("#knDialog .kn-dialog-card").boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390.5);
});
