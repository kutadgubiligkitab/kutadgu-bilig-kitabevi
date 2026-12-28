const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");
const { makePdf } = require("./make-pdf");

// Step 3 of adding a reading book: «ئاپتورى» suggests authors the website already has. Nothing is forced.
const AUTHORS = [
  { id: "a1", name: "زوردۇن سابىر", books: 7, merged: [{ id: "m1", name: "زوردۇن سابىرى" }] },
  { id: "a2", name: "ئابدۇرېھىم ئۆتكۈر", books: 3, merged: [{ id: "m2", name: "ئۆتكۈر ئەپەندى" }] },
  { id: "a3", name: "ئەلىشىر نەۋائىي", books: 2, merged: [] },
  ...Array.from({ length: 12 }, (_, i) => ({ id: "n" + i, name: "تەڭداش ئاپتور " + (i + 1), books: 1, merged: [] }))
];
// a digital-only book: its author is on the website but in no author list
const OWN = { ...BOOKS[0], editionId: "44444444-4444-4444-8444-444444444444", bookId: null, author: "سەييىد قۇتۇب" };

async function toAuthor(page, options = {}) {
  const sent = [];
  await installAdmin(page, { books: [OWN], catalog: [], answers: { reading_admin_authors: AUTHORS, reading_admin_submit: { editionId: OWN.editionId, audience: "preview", permissionConfirmed: true, version: null } } });
  await page.addInitScript((err) => { if (err) window.addEventListener("DOMContentLoaded", () => { window.__reading.errors = { reading_admin_authors: { message: "timeout" } }; }); }, !!options.fail);
  await page.route("**/api/reading/**", (route) => { sent.push(route.request().url()); return route.fulfill({ status: 200, contentType: "application/json", body: "{}" }); });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item").first()).toBeVisible();
  await field(page, "file").setInputFiles({ name: options.pdf || "Book.pdf", mimeType: "application/pdf", buffer: makePdf(3) });
  await expect(page.locator('#readingFlow [data-rp="summary"]')).toContainText("3 بەت");
  await field(page, "next").click();
  await expect(field(page, "author")).toBeVisible();
  await field(page, "title").fill("سىناق كىتاب");
  return sent;
}
const field = (page, name) => page.locator('#readingFlow [data-rf-form] > div:not([hidden]) [data-rf="' + name + '"]');
const list = (page) => page.locator("#readingFlow .kn-sg-list");
const names = (page) => list(page).locator(".kn-sg-text");
const calls = (page, name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n).map((c) => c.args), name);

test("typing shows up to 8 existing authors, anywhere in the name, whatever the spelling", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await toAuthor(page);
  const author = field(page, "author");
  await author.click();
  await expect(list(page)).toBeHidden();
  await author.pressSequentially("دۇن");
  await expect(names(page)).toHaveText(["زوردۇن سابىر"]);
  // ي for ى, extra spaces
  await author.fill("  سابير ");
  await expect(names(page)).toHaveText(["زوردۇن سابىر"]);
  // ه for ە
  await author.fill("هلىشىر");
  await expect(names(page)).toHaveText(["ئەلىشىر نەۋائىي"]);
  // a merged spelling finds the name that stays
  await author.fill("ئەپەندى");
  await expect(names(page)).toHaveText(["ئابدۇرېھىم ئۆتكۈر"]);
  // an author only a free-reading book carries
  await author.fill("قۇتۇب");
  await expect(names(page)).toHaveText(["سەييىد قۇتۇب"]);
  await author.fill("تەڭداش");
  await expect(names(page)).toHaveCount(8);
  const row = await list(page).locator('[role="option"]').first().boundingBox();
  expect(row.height).toBeLessThanOrEqual(38);
  // the list is asked for once, however much is typed
  expect(await calls(page, "reading_admin_authors")).toHaveLength(1);
});

test("a click fills the exact name, and that name is what is saved", async ({ page }) => {
  await toAuthor(page);
  await field(page, "author").pressSequentially("سا");
  await list(page).locator('[role="option"]', { hasText: "زوردۇن سابىر" }).click();
  await expect(field(page, "author")).toHaveValue("زوردۇن سابىر");
  await expect(list(page)).toBeHidden();
  await field(page, "confirm").check();
  await field(page, "go").click();
  await expect.poll(async () => (await calls(page, "reading_admin_submit")).length).toBeGreaterThan(0);
  expect((await calls(page, "reading_admin_submit"))[0].p_author).toBe("زوردۇن سابىر");
});

test("a new name stays as typed: Enter closes the list without picking or sending", async ({ page }) => {
  const sent = await toAuthor(page);
  const author = field(page, "author");
  await field(page, "confirm").check();
  await author.pressSequentially("ئەلى");
  await expect(names(page)).toHaveText(["ئەلىشىر نەۋائىي"]);
  await expect(list(page).locator('[aria-selected="true"]')).toHaveCount(0);
  await author.press("Enter");
  await expect(list(page)).toBeHidden();
  await expect(author).toHaveValue("ئەلى");
  expect(await calls(page, "reading_admin_submit")).toEqual([]);
  expect(sent.filter((u) => u.includes("/upload"))).toEqual([]);
  await author.fill("يېڭى بىر ئاپتور");
  await expect(list(page)).toBeHidden();
  await field(page, "go").click();
  await expect.poll(async () => (await calls(page, "reading_admin_submit")).length).toBeGreaterThan(0);
  expect((await calls(page, "reading_admin_submit"))[0].p_author).toBe("يېڭى بىر ئاپتور");
});

test("arrows move, Enter picks, Escape and leaving the field close the list", async ({ page }) => {
  await toAuthor(page);
  const author = field(page, "author");
  await author.pressSequentially("تەڭداش");
  await author.press("ArrowDown");
  await author.press("ArrowDown");
  const second = await names(page).nth(1).textContent();
  await expect(list(page).locator('[aria-selected="true"] .kn-sg-text')).toHaveText(second);
  await author.press("ArrowUp");
  await author.press("ArrowDown");
  await author.press("Enter");
  await expect(author).toHaveValue(second);
  await expect(list(page)).toBeHidden();

  await author.fill("سابىر");
  await expect(list(page)).toBeVisible();
  await author.press("Escape");
  await expect(list(page)).toBeHidden();
  await expect(author).toHaveValue("سابىر");

  await author.press("ArrowDown");
  await expect(list(page)).toBeVisible();
  await field(page, "summary").click();
  await expect(list(page)).toBeHidden();

  await author.focus();
  await expect(list(page)).toBeVisible();
  await author.press("Tab");
  await expect(list(page)).toBeHidden();
  // «بىكار قىلىش» still leaves the form
  await field(page, "step3").locator('[data-rf="leave"]').click();
  await expect(field(page, "file")).toBeAttached();
  await expect(field(page, "step1")).toBeVisible();
});

test("a name filled from the PDF shows its matches when the field is focused", async ({ page }) => {
  await toAuthor(page, { pdf: "سابىر.pdf" });
  const author = field(page, "author");
  await author.fill("سابىر");
  await field(page, "summary").click();
  await expect(list(page)).toBeHidden();
  // set as the autofill sets it: no typing
  await author.evaluate((el) => { el.value = "ئۆتكۈر"; });
  await author.focus();
  await expect(names(page)).toHaveText(["ئابدۇرېھىم ئۆتكۈر"]);
});

test("if the author list cannot be read the field works as before", async ({ page }) => {
  await toAuthor(page, { fail: true });
  const author = field(page, "author");
  await author.pressSequentially("سابىر");
  await expect(list(page)).toBeHidden();
  await author.fill("قۇتۇب");
  await expect(names(page)).toHaveText(["سەييىد قۇتۇب"]);
});
