const { test, expect } = require("./playwright-test");

// "Pick from existing values" in the new admin editor: matches anywhere in the word, tolerates
// spelling variants, shows the most used values first, fills the field when tapped and still
// lets the admin type a brand-new value. The previous admin keeps its own behaviour.

function rowsFor() {
  const rows = [];
  const add = (author, translator, publisher, n) => { for (let i = 0; i < n; i += 1) rows.push({ id: 1000 + rows.length, author, translator, publisher }); };
  add("ئابدۇرەھىم ئۆتكۈر", "", "شىنجاڭ ئۇنىۋېرسىتېتى نەشرىياتى", 5);
  add("ئابدۇرېھىم ئۆتكۈر", "تەرجىمان ئەخمەتجان", "شىنجاڭ ئۇنىۋېرسىتىتى نەشرىياتى", 2);
  add("ئابدۇرەھىم ئوتكۈر", "", "مىللەتلەر نەشرىياتى", 9);
  add("مەمەتىمىن ئابدۇللا", "ئابلىكىم   ئوسمان", "شىنجاڭ خەلق نەشرىياتى", 3);
  return rows;
}

async function openEditor(page, night) {
  await page.addInitScript(({ rows, dark }) => {
    if (dark) localStorage.setItem("kutadgu-theme", "night");
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguSuggestionRows = rows;
    window.__kutadguAdminPreviewBooks = [{ id: 101, title: "سىناق كىتاب", author: "", price: 10, stock: 1, is_active: true, source: "universal.html" }];
    window.__kutadguAdminFetchBook = async () => ({ ...window.__kutadguAdminPreviewBooks[0] });
  }, { rows: rowsFor(), dark: night });
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.evaluate(() => {
    const spec = window.KUTADGU_BOOKS_SCHEMA || { optionalColumns: {} };
    spec.optionalColumns = spec.optionalColumns || {};
    ["publisher", "translator"].forEach((k) => { spec.optionalColumns[k] = true; });
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
    window.__kutadguAdminTest.refreshPreviewBooks();
  });
  await page.locator('[data-kn-edit="101"]').click();
  await expect(page.locator("#bookModal")).toBeVisible();
  await page.locator("#knMoreInfo summary").click();
}

const options = (page, id) => page.locator(`#${id} ~ ul [role=option]`);

for (const [width, night] of [[390, false], [1280, false], [390, true], [1280, true]]) {
  test(`suggestions in the editor (${width}px${night ? ", night" : ""})`, async ({ page }) => {
    await page.setViewportSize({ width, height: width > 600 ? 900 : 844 });
    await openEditor(page, night);

    // Spelling variant (no hamza, و instead of ۇ) still finds the names, most used first, with counts.
    await page.locator("#bookAuthor").fill("ابدور");
    await expect(options(page, "bookAuthor")).toHaveCount(3);
    const texts = await options(page, "bookAuthor").allInnerTexts();
    expect(texts.map((t) => t.replace(/\s+/g, " ").trim().split(" ").pop())).toEqual(["9", "5", "2"]);
    // The list stays inside the visible screen.
    const box = await page.locator("#bookAuthor ~ ul").boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height + 1);

    // Match in the middle of a word; tap fills the field.
    await page.locator("#bookPublisher").fill("نەشرىيات");
    await expect(options(page, "bookPublisher")).toHaveCount(4);
    await options(page, "bookPublisher").first().click();
    await expect(page.locator("#bookPublisher")).toHaveValue("مىللەتلەر نەشرىياتى");
    await expect(page.locator("#bookPublisher ~ ul")).toBeHidden();

    // Extra spaces in the stored value and in the typed text do not matter.
    await page.locator("#bookTranslator").fill("ئابلىكىم ئوسمان");
    await expect(options(page, "bookTranslator")).toHaveCount(1);

    // A brand-new value is kept as typed.
    await page.locator("#bookAuthor").fill("پۈتۈنلەي يېڭى ئىسىم");
    await expect(page.locator("#bookAuthor ~ ul")).toBeHidden();
    await expect(page.locator("#bookAuthor")).toHaveValue("پۈتۈنلەي يېڭى ئىسىم");
  });
}

test("the extra author and translator rows get the same lists, keyboard works", async ({ page }) => {
  await openEditor(page, false);
  await page.locator("#bookTranslatorAdd").click();
  const extra = page.locator("#bookTranslatorExtras input").first();
  await extra.fill("ئەخمەتجان");
  await expect(page.locator("#bookTranslatorExtras ul [role=option]")).toHaveCount(1);
  await extra.press("Enter");
  await expect(extra).toHaveValue("تەرجىمان ئەخمەتجان");
});

test("the previous admin does not load the new suggestion script", async ({ request }) => {
  const old = await (await request.get("/admin-classic")).text();
  expect(old).not.toContain("admin-new-suggest");
  const fresh = await (await request.get("/admin")).text();
  expect(fresh).toContain("admin-new-suggest.js");
});
