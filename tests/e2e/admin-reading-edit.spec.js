const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// The «تەھرىرلەش» window of a reading book (Stage 202): the details of a book that is not linked to a shop book, the
// previous version, who is refused, linked books, and the list of books that need attention. The database and the Worker
// are stand-ins; scripts/stage202- and stage205-isolated-postgres.sh and scripts/reading-cover-edit-tests.js test the real rules.
const id = (n) => n + "4444444-4444-4444-8444-444444444444";
const V = BOOKS[0].version;
const GOOD = "https://www.kutadgubilik.com/__r2/book-covers/good.jpg";
const STORED = "https://www.kutadgubilik.com/__r2/book-covers/reading-edit/x/new.jpg";
const book = (n, more) => ({ ...BOOKS[0], editionId: id(n), editionKey: "dg-edit0000" + n, kind: "digital", cover: GOOD, ...more });
const BOOKS_HERE = [
  book(1, { title: "ياخشى كىتاب", author: "ئاپتور بىر" }),
  book(2, { title: "ئسلام ھەرىكەتلىرى", author: "ئاپتور بىر" }),
  book(3, { title: "ئاپتورسىز كىتاب", author: "نامەلۇم" }),
  book(4, { title: "مۇقاۋىسى تاللانمىغان", author: "ئاپتور بىر", cover: "/api/reading/asset/dg-edit00004/v1/cover/cover.webp" }),
  book(5, { title: "دۇكانغا باغلانغان", author: "ئاپتور بىر", cover: null, bookId: 7 })
];
const SOURCE = { versionId: V.id, hasCover: true };
const DETAILS = { id: id(1), stage205: true, linked: false, title: "ياخشى كىتاب", author: "ئاپتور بىر", cover: GOOD, own: [], source: SOURCE, previous: null };
const LINKED = { ...DETAILS, id: id(5), linked: true, bookId: 7, shop: { title: "دۇكاندىكى نامى", author: "دۇكاندىكى ئاپتور" }, title: "كونا نامى", author: "" };
const ANSWERS = {
  reading_admin_kids: { kids: [], recommended: [] }, reading_admin_recommended: [],
  reading_admin_details: DETAILS,
  reading_admin_preview_manifest: { pages: [{ id: "p1", number: 1 }, { id: "p2", number: 2 }] },
  reading_admin_authors: [{ id: "a", name: "ئەلى تەنتاۋى", books: 3, merged: [] }]
};
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const row = (page, editionId) => page.locator('#readingQueue li[data-edition="' + editionId + '"]');
const dialog = (page) => page.locator(".kn-dialog.rl");
const part = (page, name) => dialog(page).locator('[data-re="' + name + '"]');
const ok = (page) => dialog(page).locator('[data-rl="ok"]');
const calls = (page, name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n).map((c) => c.args), name);
const core = require("../../kutadgu-reading-admin-core");
const text = (page, key) => page.evaluate((k) => window.KutadguReadingEdit.TXT[k], key);

async function open(page, o = {}) {
  const sent = [], shown = [];
  await page.setViewportSize({ width: o.width || 1280, height: 900 });
  await installAdmin(page, { books: BOOKS_HERE, answers: { ...ANSWERS, ...o.answers }, catalog: [{ id: 7, title: "دۇكاندىكى نامى", image_url: GOOD }] });
  await page.route("**/api/reading/admin/cover/**", (route) => {
    const r = route.request();
    const entry = { url: r.url(), auth: r.headers().authorization, type: r.headers()["content-type"], body: r.postDataBuffer() };
    // a preview of a PDF picture stores nothing; anything else is an upload
    if (entry.type === "application/json" && JSON.parse(entry.body.toString()).preview) {
      shown.push(entry);
      return o.previewStatus ? route.fulfill({ status: o.previewStatus, contentType: "application/json", body: '{"error":"not_found"}' })
        : route.fulfill({ status: 200, contentType: "image/png", body: PNG });
    }
    sent.push(entry);
    return route.fulfill({ status: o.coverStatus || 201, contentType: "application/json", body: JSON.stringify(o.coverStatus ? { error: "forbidden" } : { url: STORED }) });
  });
  await page.route("**/api/reading/admin/sign-covers", (route) => route.fulfill({ status: 200, contentType: "application/json", body: '{"urls":{}}' }));
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(BOOKS_HERE.length);
  return Object.defineProperty(sent, "shown", { value: shown });
}
const edit = async (page, n) => { await row(page, id(n)).locator('[data-row="edit"]').click(); await expect(dialog(page)).toBeVisible(); };
const pick = (page, name, mimeType, buffer) => part(page, "input").setInputFiles({ name, mimeType, buffer });

test("an unlinked book: nothing is uploaded or saved before «ساقلاش», and every choice can be dropped", async ({ page }) => {
  const sent = await open(page);
  await edit(page, 1);
  await expect(part(page, "title")).toHaveValue("ياخشى كىتاب");
  await expect(part(page, "author")).toHaveValue("ئاپتور بىر");
  await expect(dialog(page).locator(".re-next")).toBeHidden();
  await pick(page, "a.png", "image/png", PNG);
  await expect(dialog(page).locator(".re-next img")).toBeVisible();
  await part(page, "drop").click();
  await expect(dialog(page).locator(".re-next")).toBeHidden();
  await pick(page, "a.png", "image/png", PNG);
  await part(page, "title").fill("يېڭى نامى");
  await dialog(page).locator('[data-rl="cancel"]').click();
  await expect(dialog(page)).toHaveCount(0);
  expect(sent).toEqual([]);
  expect(await calls(page, "reading_admin_save_details")).toEqual([]);

  await edit(page, 1);
  await part(page, "title").fill("  يېڭى نامى ");
  await pick(page, "a.png", "image/png", PNG);
  await ok(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toContain("/api/reading/admin/cover/" + id(1));
  expect(sent[0].auth).toBe("Bearer a");
  expect(sent[0].type).toBe("image/png");
  expect(sent[0].body.equals(PNG)).toBe(true);
  expect(await calls(page, "reading_admin_save_details")).toEqual([{ p_edition_id: id(1), p_title: "يېڭى نامى", p_author: "ئاپتور بىر",
    p_cover_url: STORED, p_seen: { title: "ياخشى كىتاب", author: "ئاپتور بىر", cover: GOOD, own: [] }, p_kids: false, p_recommended: false }]);
  // one transaction: the switches are not sent a second time
  expect(await calls(page, "reading_admin_kids_set")).toEqual([]);
});

test("a cover can be a page of the book's PDF: the preview and the save name the same version", async ({ page }) => {
  const sent = await open(page);
  await edit(page, 1);
  await part(page, "pdf").click();
  await expect(dialog(page).locator(".re-at")).toContainText("1 / 2");
  await part(page, "next").click();
  await expect(dialog(page).locator(".re-at")).toContainText("2 / 2");
  await expect(dialog(page).locator(".re-next img")).toBeVisible();
  expect(sent.shown.at(-1).auth).toBe("Bearer a");
  expect(JSON.parse(sent.shown.at(-1).body.toString())).toEqual({ preview: true, versionId: V.id, page: "p2" });
  await part(page, "pdfcover").click();
  await expect(dialog(page).locator(".re-next img")).toBeVisible();
  expect(JSON.parse(sent.shown.at(-1).body.toString())).toEqual({ preview: true, versionId: V.id, page: null });
  await part(page, "next").click();
  await expect(ok(page)).toBeEnabled();
  expect(sent).toHaveLength(0);
  await ok(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(sent[0].type).toBe("application/json");
  expect(JSON.parse(sent[0].body.toString())).toEqual({ versionId: V.id, page: "p2" });
});

test("a PDF picture that cannot be shown cannot be saved", async ({ page }) => {
  const sent = await open(page, { previewStatus: 404 });
  await edit(page, 1);
  await part(page, "pdf").click();
  await expect(dialog(page).locator(".rl-status")).toHaveText(await text(page, "pageFailed"));
  await expect(ok(page)).toBeDisabled();
  await part(page, "title").fill("يېڭى نامى");
  await expect(ok(page)).toBeDisabled();
  await part(page, "drop").click();
  await expect(ok(page)).toBeEnabled();
  expect(sent).toHaveLength(0);
  expect(await calls(page, "reading_admin_save_details")).toEqual([]);
});

test("a stored picture the server no longer holds is sent again on the next press", async ({ page }) => {
  const sent = await open(page);
  await page.evaluate(() => { window.__reading.errors = { reading_admin_save_details: { code: "55006", message: "cover_not_stored" } }; });
  await edit(page, 1);
  await pick(page, "a.png", "image/png", PNG);
  await ok(page).click();
  await expect(dialog(page).locator(".rl-status")).toHaveText(await text(page, "uploadFailed"));
  await page.evaluate(() => { window.__reading.errors = {}; });
  await ok(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(sent).toHaveLength(2);
});

test("only the switches changed: they are saved alone; a refused details save leaves them unsaved too", async ({ page }) => {
  await open(page);
  await edit(page, 1);
  await dialog(page).locator('[data-rl="kids"]').check();
  await ok(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await calls(page, "reading_admin_kids_set")).toEqual([{ p_edition_id: id(1), p_kids: true, p_recommended: false }]);
  expect(await calls(page, "reading_admin_save_details")).toEqual([]);

  await page.evaluate(() => { window.__calls.length = 0; window.__reading.errors = { reading_admin_save_details: { code: "55006", message: "state_changed" } }; });
  await edit(page, 1);
  await part(page, "title").fill("باشقا نامى");
  await dialog(page).locator('[data-rl="kids"]').check();
  await ok(page).click();
  await expect(dialog(page).locator(".rl-status")).toHaveText(await text(page, "stale"));
  expect((await calls(page, "reading_admin_save_details"))[0].p_kids).toBe(true);
  expect(await calls(page, "reading_admin_kids_set")).toEqual([]);
});

test("only JPEG, PNG and WebP of a sensible size can be chosen", async ({ page }) => {
  const sent = await open(page);
  await edit(page, 1);
  await pick(page, "a.svg", "image/svg+xml", Buffer.from("<svg/>"));
  await expect(dialog(page).locator(".rl-status")).toHaveText(await text(page, "badType"));
  await pick(page, "big.png", "image/png", Buffer.alloc(10 * 1024 * 1024 + 1));
  await expect(dialog(page).locator(".rl-status")).toHaveText(await text(page, "tooBig"));
  await expect(dialog(page).locator(".re-next")).toBeHidden();
  await part(page, "title").fill("  ");
  await expect(ok(page)).toBeDisabled();
  expect(sent).toEqual([]);
});

test("before Stage 205 is in the database the window changes and restores nothing, and the switches still save", async ({ page }) => {
  const previous = { eventId: 41, title: "ئالدىنقى نامى", author: "x", cover: null };
  const { stage205, ...older } = DETAILS;
  const sent = await open(page, { answers: { reading_admin_details: { ...older, previous } } });
  await edit(page, 1);
  const shown = await page.evaluate(() => window.KutadguReadingAdminCore.dbErrorText({ code: "55006" }));
  await expect(dialog(page).locator(".rl-status")).toHaveText(shown);
  for (const name of ["title", "author", "file", "pdf", "restore"]) await expect(part(page, name)).toBeDisabled();
  await dialog(page).locator('[data-rl="kids"]').check();
  await ok(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await calls(page, "reading_admin_kids_set")).toEqual([{ p_edition_id: id(1), p_kids: true, p_recommended: false }]);
  expect(await calls(page, "reading_admin_save_details")).toEqual([]);
  expect(await calls(page, "reading_admin_restore_details")).toEqual([]);
  expect(sent).toEqual([]);
});

test("the previous version comes back with one press", async ({ page }) => {
  const previous = { eventId: 41, at: "2027-01-01T00:00:00Z", title: "ئالدىنقى نامى", author: "ئالدىنقى ئاپتور", cover: GOOD };
  await open(page, { answers: { reading_admin_details: { ...DETAILS, previous } } });
  await edit(page, 1);
  await expect(dialog(page).locator(".re-previous")).toContainText("ئالدىنقى نامى — ئالدىنقى ئاپتور");
  await part(page, "restore").click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await calls(page, "reading_admin_restore_details")).toEqual([{ p_edition_id: id(1), p_event_id: 41 }]);
  await expect(page.locator("#readingQueue .rf-listmsg")).toHaveText(await text(page, "restored"));
  expect(await calls(page, "reading_admin_save_details")).toEqual([]);
  expect(await calls(page, "reading_admin_kids_set")).toEqual([]);
});

test("a person the database refuses as not an admin saves and restores nothing", async ({ page }) => {
  await open(page, { coverStatus: 403 });
  const previous = { eventId: 41, title: "x", author: "y", cover: null };
  await page.evaluate((d) => {
    window.__reading.answers.reading_admin_details = d;
    window.__reading.errors = { reading_admin_save_details: { code: "42501", message: "Admin permission required" },
      reading_admin_restore_details: { code: "42501", message: "Admin permission required" } };
  }, { ...DETAILS, previous });
  await edit(page, 1);
  const refused = await page.evaluate(() => window.KutadguReadingAdminCore.dbErrorText({ code: "42501" }));
  await part(page, "restore").click();
  await expect(dialog(page).locator(".rl-status")).toHaveText(refused);
  await part(page, "title").fill("باشقا نامى");
  await ok(page).click();
  await expect(dialog(page).locator(".rl-status")).toHaveText(refused);
  // the cover upload is refused by the Worker as well, and then nothing is saved
  await page.evaluate(() => { window.__calls.length = 0; });
  await pick(page, "a.png", "image/png", PNG);
  await ok(page).click();
  await expect(dialog(page).locator(".rl-status")).toHaveText(await text(page, "uploadFailed"));
  expect(await calls(page, "reading_admin_save_details")).toEqual([]);
  expect(await calls(page, "reading_admin_kids_set")).toEqual([]);
});

test("a linked book's title and author are only shown, with the shop's values", async ({ page }) => {
  const sent = await open(page, { answers: { reading_admin_details: LINKED } });
  await edit(page, 5);
  await expect(part(page, "title")).toHaveValue("دۇكاندىكى نامى");
  await expect(part(page, "author")).toHaveValue("دۇكاندىكى ئاپتور");
  await expect(part(page, "title")).toHaveAttribute("readonly", "");
  await expect(part(page, "author")).toHaveAttribute("readonly", "");
  await expect(dialog(page).locator(".re-note")).toHaveText(await text(page, "linkedNote"));
  for (const name of ["file", "pdf", "input", "restore"]) await expect(part(page, name)).toHaveCount(0);
  await ok(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(sent).toEqual([]);
  expect(await calls(page, "reading_admin_save_details")).toEqual([]);
  expect(await calls(page, "reading_admin_kids_set")).toHaveLength(1);
});

test("the author box suggests known names; typing a new one stays possible", async ({ page }) => {
  await open(page);
  await edit(page, 1);
  await part(page, "author").fill("ئەلى");
  const suggestion = dialog(page).getByRole("option", { name: "ئەلى تەنتاۋى" });
  await expect(suggestion).toBeVisible();
  await part(page, "author").press("Escape");
  await expect(suggestion).toBeHidden();
  await expect(dialog(page)).toBeVisible();
  await part(page, "author").fill("ئەلى");
  await suggestion.click();
  await expect(part(page, "author")).toHaveValue("ئەلى تەنتاۋى");
  await part(page, "author").fill("تامامەن يېڭى ئاپتور");
  await ok(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await calls(page, "reading_admin_save_details"))[0].p_author).toBe("تامامەن يېڭى ئاپتور");
});

test("the needs-attention filter shows odd titles, missing authors and covers that were never chosen", async ({ page }) => {
  await open(page);
  const tab = page.locator("#readingQueue [data-attention]");
  await expect(tab).toContainText("(3)");
  await expect(page.locator("#readingQueue .rf-reason")).toHaveCount(0);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(3);
  for (const [n, reason] of [[2, "title"], [3, "author"], [4, "cover"]]) {
    await expect(row(page, id(n)).locator(".rf-reason")).toHaveAttribute("data-reason", reason);
  }
  // pressed again, the whole list is back
  await tab.click();
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(BOOKS_HERE.length);
  await expect(page.locator("#readingQueue .rf-reason")).toHaveCount(0);
});

test("on a narrow phone the edit window fits the screen", async ({ page }) => {
  await open(page, { width: 360 });
  await edit(page, 1);
  await part(page, "pdf").click();
  expect(await dialog(page).locator(".rl-card").evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
});

test("what counts as an odd title, a missing author or a missing cover", () => {
  const why = (more) => core.attention({ title: "ئانا يۇرت", author: "ئاپتور", cover: "https://x/c.jpg", ...more });
  expect(why({})).toEqual([]);
  for (const title of ["", "  ", "123", "ئسلام", "book_final.pdf", "ﺋﺎﻧﺎ", "نامى\uFFFD"]) expect(why({ title }), title).toEqual(["title"]);
  for (const title of ["ئۇيغۇر", "قۇرئان كەرىم", "ﷺ ھەدىسلىرى"]) expect(why({ title }), title).toEqual([]);
  for (const author of ["", null, "نامەلۇم", "يېزىلمىغان"]) expect(why({ author })).toEqual(["author"]);
  const pdf = "/api/reading/asset/dg-a/v1/cover/cover.webp";
  expect(why({ cover: null })).toEqual(["cover"]);
  expect(why({ cover: pdf })).toEqual(["cover"]);
  // the admin chose the PDF page, or the shop has a picture: a cover is there
  expect(why({ cover: pdf, version: { isPublished: true, ownCover: true } })).toEqual([]);
  expect(why({ cover: pdf, shopImage: "https://x/s.jpg" })).toEqual([]);
  expect(why({ cover: "https://x/signed", rawCover: pdf })).toEqual(["cover"]);
});

test("nothing can be chosen while a cover is being stored: what was on screen is what is saved", async ({ page }) => {
  const sent = await open(page);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/reading/admin/cover/**", async (route) => {
    const r = route.request();
    if (r.headers()["content-type"] !== "image/png") return route.fallback();
    await held;
    return route.fallback();
  });
  await edit(page, 1);
  await pick(page, "a.png", "image/png", PNG);
  await ok(page).click();
  for (const name of ["file", "pdf", "drop", "title", "author", "input"]) await expect(part(page, name)).toBeDisabled();
  await expect(dialog(page).locator('[data-rl="cancel"]')).toBeDisabled();
  release();
  await expect(dialog(page)).toHaveCount(0);
  expect(sent.map((s) => s.type)).toEqual(["image/png"]);
});

test("a file the browser cannot draw cannot be saved", async ({ page }) => {
  const sent = await open(page);
  await edit(page, 1);
  await pick(page, "broken.png", "image/png", Buffer.from("not a picture"));
  await expect(dialog(page).locator(".rl-status")).toHaveText(await text(page, "badType"));
  await expect(dialog(page).locator(".re-next")).toBeHidden();
  await part(page, "title").fill("يېڭى نامى");
  await expect(ok(page)).toBeEnabled();
  await ok(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(sent).toHaveLength(0);
  expect((await calls(page, "reading_admin_save_details"))[0].p_cover_url).toBeNull();
});
