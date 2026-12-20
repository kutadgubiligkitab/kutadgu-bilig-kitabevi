const { test, expect } = require("./playwright-test");
const fs = require("fs");
const path = require("path");

// Save and add next: the same save runs, then a fresh form keeps only the shared fields.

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
    ["stock", "stock_status", "cover_type", "book_size", "publisher", "publish_year", "pages", "translator", "isbn", "language", "interior_print_type"].forEach((k) => { spec.optionalColumns[k] = true; });
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
  });
}
async function fillFirst(page) {
  await page.locator("#knNewBook").click();
  await expect(page.locator("#bookModal")).toBeVisible();
  await page.locator("#bookTitle").fill("بىرىنچى كىتاب");
  await page.locator("#bookAuthor").fill("سىناق ئاپتور");
  await page.locator("#bookPrice").fill("45");
  await page.locator("#bookStock").fill("7");
  await page.locator("#bookIsbn").fill("9787228000011");
  await page.locator("#bookPublisher").fill("شىنجاڭ ياشلار - ئۆسمۈرلەر نەشرىياتى");
  await page.locator("#bookSource option").nth(1).waitFor({ state: "attached" });
  await page.locator("#bookSource").selectOption({ index: 1 });
  await page.locator("#knMoreInfo summary").click();
  await page.locator("#bookSize").selectOption("A5");
  await page.locator("#bookCoverType").selectOption("hardcover");
  await page.locator("#bookLanguage").fill("ئۇيغۇرچە");
  await page.evaluate(() => { const el = document.getElementById("bookInteriorPrintType"); if (el) { el.closest("label").hidden = false; el.value = "color"; el.dispatchEvent(new Event("change", { bubbles: true })); } });
}
// the real save needs the database; stand in for the submit and announce a successful save
async function fakeSave(page) {
  await page.evaluate(() => {
    const form = document.getElementById("bookForm");
    window.__submits = 0;
    form.requestSubmit = () => { window.__submits += 1; };
  });
  await page.locator("#knSaveNext").click();
  expect(await page.evaluate(() => window.__submits)).toBe(1);
  await page.evaluate(() => {
    document.getElementById("bookModal").hidden = true;
    document.dispatchEvent(new CustomEvent("kutadgu:admin-book-saved", { detail: { id: "9001", mode: "create" } }));
  });
}

test("the button shows only for a new book and uses the normal save", async ({ page }) => {
  await boot(page);
  await page.locator("#knNewBook").click();
  await expect(page.locator("#knSaveNext")).toBeVisible();
  await expect(page.locator("#knSaveNext")).toHaveText("ساقلاپ كېيىنكىسىنى قوشۇش");
  await expect(page.locator("#bookSaveBtn")).toBeVisible();
  await page.evaluate(() => document.getElementById("bookForm").setAttribute("data-save-mode", "edit"));
  await expect(page.locator("#knSaveNext")).toBeHidden();
});

test("after saving, only the shared fields are kept and the rest is cleared", async ({ page }) => {
  await boot(page);
  await fillFirst(page);
  await fakeSave(page);
  await expect(page.locator("#bookModal")).toBeVisible();
  await expect(page.locator("#bookTitle")).toHaveValue("");
  await expect(page.locator("#bookAuthor")).toHaveValue("");
  await expect(page.locator("#bookPrice")).toHaveValue("");
  await expect(page.locator("#bookStock")).toHaveValue("");
  await expect(page.locator("#bookIsbn")).toHaveValue("");
  await expect(page.locator("#bookPublisher")).toHaveValue("شىنجاڭ ياشلار - ئۆسمۈرلەر نەشرىياتى");
  await expect(page.locator("#bookSize")).toHaveValue("A5");
  await expect(page.locator("#bookCoverType")).toHaveValue("hardcover");
  await expect(page.locator("#bookLanguage")).toHaveValue("ئۇيغۇرچە");
  await expect(page.locator("#bookInteriorPrintType")).toHaveValue("color");
  expect(await page.locator("#bookSource").evaluate((el) => el.selectedIndex)).toBeGreaterThan(0);
  await expect(page.locator("#knCarry")).toBeVisible();
  await expect(page.locator("#knCarry .kn-carry-chip")).toHaveCount(6);
  await expect(page.locator("#bookModalTitle")).toContainText("2-كىتاب");
  // carried values alone are not a draft
  await page.evaluate(() => window.KnDraft.flush());
  expect(await page.evaluate(() => localStorage.getItem("kutadgu-admin-draft-v1"))).toBeNull();
});

test("clear all empties the kept fields, and cancel ends the series", async ({ page }) => {
  await boot(page);
  await fillFirst(page);
  await fakeSave(page);
  await page.locator("#knCarryClear").click();
  await expect(page.locator("#knCarry")).toHaveCount(0);
  await expect(page.locator("#bookPublisher")).toHaveValue("");
  await expect(page.locator("#bookSize")).toHaveValue("");
  await page.locator("#cancelBookEdit").click();
  await page.locator("#knNewBook").click();
  await expect(page.locator("#knCarry")).toHaveCount(0);
  await expect(page.locator("#bookModalTitle")).not.toContainText("-كىتاب");
});

test("change jumps to the first kept field and a plain save does not chain", async ({ page }) => {
  await boot(page);
  await fillFirst(page);
  await fakeSave(page);
  await page.locator("#knCarryChange").click();
  await expect(page.locator("#bookPublisher")).toBeFocused();
  // a plain save afterwards must not open another form
  await page.evaluate(() => {
    document.getElementById("bookModal").hidden = true;
    document.dispatchEvent(new CustomEvent("kutadgu:admin-book-saved", { detail: { id: "9002", mode: "create" } }));
  });
  await expect(page.locator("#bookModal")).toBeHidden();
});

test("the save payload code is untouched by the new button", async () => {
  const src = fs.readFileSync(path.join(__dirname, "../../admin-new-add.js"), "utf8");
  expect(src).toContain("form.requestSubmit()");
  expect(src).not.toMatch(/from\("books"\)/);
});

for (const theme of ["light", "night"]) {
  test("save and add next fits a phone in " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await boot(page);
    if (theme === "night") await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "night"); });
    await fillFirst(page);
    await fakeSave(page);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
    for (const sel of ["#knSaveNext", "#knCarryChange", "#knCarryClear"]) {
      const b = await page.locator(sel).boundingBox();
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(391);
    }
    if (process.env.CROP_SHOTS) await page.screenshot({ path: path.join(process.env.CROP_SHOTS, "next-" + theme + "-390.png") });
  });
}
