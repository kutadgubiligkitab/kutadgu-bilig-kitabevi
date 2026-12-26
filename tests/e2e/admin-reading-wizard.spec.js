const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");
const { makePdf, makeSheets } = require("./make-pdf");
const core = require("../../kutadgu-reading-admin-core.js");

const VERSION = "aaaaaaaa-3333-4333-8333-333333333333";
const EDITION = "33333333-3333-4333-8333-333333333333";
const progress = (audience, extra) => Object.assign({
  editionId: EDITION, status: "published", audience, published: true, intent: true, permissionConfirmed: true,
  version: { id: VERSION, status: "prepared", verified: true, isPublished: true, filename: "My_New_Book.pdf", pageCount: 3 }
}, extra || {});

async function start(page, answers) {
  const http = [];
  http.bodies = {};
  // the list shows the same book the database answers with
  await installAdmin(page, { answers, books: answers.reading_admin_progress ? [answers.reading_admin_progress] : undefined });
  await page.route("**/api/reading/**", (route) => {
    http.push(new URL(route.request().url()).pathname);
    http.bodies[new URL(route.request().url()).pathname] = route.request().postData();
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  return http;
}
// the form being filled in, the card of a book that is being sent, and the book's row in the list
const f = (page, name) => page.locator('#readingFlow [data-rf-form] > div:not([hidden]) [data-rf="' + name + '"]');
const card = (page, name) => page.locator('#readingFlow [data-rf-outbox] [data-rf="' + name + '"]');
const row = (page) => page.locator('#readingQueue li[data-edition="' + EDITION + '"]');
const setAnswer = (page, name, data) => page.evaluate(([n, d]) => { window.__reading.answers[n] = d; }, [name, data]);
const setBooks = (page, books) => page.evaluate((b) => { window.__reading.books = b; }, books);
const called = (page, name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n).map((c) => c.args), name);

async function toDetails(page) {
  await f(page, "file").setInputFiles({ name: "My_New_Book.pdf", mimeType: "application/pdf", buffer: makePdf(4) });
  // the upload page shows one line; the pages are in their own screen
  await expect(page.locator('#readingFlow [data-rp="summary"]')).toContainText("4 بەت");
  await page.locator('#readingFlow [data-rp="pick"]').click();
  const tiles = page.locator('#readingFlow [data-rp="grid"] .rp-tile');
  await expect(tiles).toHaveCount(4);
  await tiles.nth(0).locator('[data-rp="toggle"]').click();
  await page.locator('#readingFlow [data-rp="pdone"]').click();
  await expect(page.locator('#readingFlow [data-rp="summary"]')).toContainText("1 بەت چىقىرىۋېتىلدى");
  await f(page, "next").click();
}

test.describe("new admin: adding a reading book step by step", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  const splitAnswers = (version) => ({
    reading_admin_submit: { editionId: EDITION, audience: "preview", permissionConfirmed: true, version: null },
    reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
    reading_admin_bind_upload: {},
    reading_admin_progress: progress("preview", version ? { version } : undefined)
  });
  const choose = (page, name, buffer) => f(page, "file").setInputFiles({ name, mimeType: "application/pdf", buffer });
  const send = async (page) => {
    await f(page, "next").click();
    await f(page, "confirm").check();
    await f(page, "go").click();
  };

  test("doubled pages: split is on by itself, previewed, and «بىكار قىلىش» takes it back", async ({ page }) => {
    await start(page, splitAnswers());
    await choose(page, "Doubled.pdf", makeSheets([[1, 1], [2, 2], [3, 3], [4, 4], [5, 6]]));
    const box = page.locator('#readingFlow [data-rp="splitbox"]');
    const option = box.locator('input[data-rp="split"]');
    await expect(option).toBeChecked();
    await expect(box.locator(".rp-pair")).toHaveCount(4);
    const first = box.locator('.rp-pair[data-rp-sample="1"]');
    await expect(first.locator('img[data-rp="after"]')).toHaveAttribute("src", /^blob:/);
    // width / height of the picture shown; 0 while it is being drawn
    const shape = (locator) => locator.evaluate((img) => (img.complete && img.naturalWidth ? img.naturalWidth / img.naturalHeight : 0));
    const tall = (locator) => expect.poll(async () => { const r = await shape(locator); return r > 0 && r < 0.9; }).toBe(true);
    const wide = (locator) => expect.poll(() => shape(locator)).toBeGreaterThan(1.3);
    await wide(first.locator('img[data-rp="before"]'));
    await tall(first.locator('img[data-rp="after"]'));
    await expect(box.locator('[data-rp="splitnote"]')).toHaveText("ياتقۇزۇلغان بەتلەر ئوتتۇرىسىدىن كېسىلىپ، سول تەرىپى قالىدۇ");
    // a sheet with two different pages is cut like the others: nothing is flagged
    await tall(box.locator('.rp-pair[data-rp-sample="5"] img[data-rp="after"]'));
    await expect(box).not.toContainText("تەكشۈرۈڭ");
    // the page screen shows the pages as they will be, with the same number of pages
    await page.locator('#readingFlow [data-rp="pick"]').click();
    const tiles = page.locator('#readingFlow [data-rp="grid"] .rp-tile');
    await expect(tiles).toHaveCount(5);
    await tall(tiles.nth(0).locator("img"));
    await tall(tiles.nth(4).locator("img"));
    await expect(tiles.nth(4).locator(".rp-mark")).toHaveText("");
    await page.locator('#readingFlow [data-rp="pdone"]').click();
    // cancel: back to the original pages
    await box.locator('[data-rp="splitcancel"]').click();
    await expect(option).not.toBeChecked();
    await expect(box.locator(".rp-pair")).toHaveCount(0);
    await expect(box.locator('[data-rp="splitcancel"]')).toBeHidden();
    await page.locator('#readingFlow [data-rp="pick"]').click();
    await wide(tiles.nth(0).locator("img"));
    await page.locator('#readingFlow [data-rp="pdone"]').click();
    await option.check();
    await expect(box.locator(".rp-pair")).toHaveCount(4);
    const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
    expect(o.s).toBeLessThanOrEqual(o.c + 1);
    await send(page);
    await expect(row(page)).toBeVisible();
    await expect(page.locator("#readingFlow .rf-card")).toHaveCount(0);
    const bound = (await called(page, "reading_admin_bind_upload"))[0];
    // no page was marked: page 1 gives the cover picture and stays in the book
    expect([bound.p_split_pages, bound.p_cover_page, bound.p_cover_only, bound.p_exclude]).toEqual([true, 1, false, []]);
  });

  test("landscape pages, several PDFs: each is looked at on its own, different halves are switched on too", async ({ page }) => {
    await start(page, splitAnswers());
    await f(page, "file").setInputFiles([
      { name: "One.pdf", mimeType: "application/pdf", buffer: makeSheets([[1, 1], [2, 2]]) },
      { name: "Two.pdf", mimeType: "application/pdf", buffer: makeSheets([[1, 2], [3, 4]]) },
      { name: "Three.pdf", mimeType: "application/pdf", buffer: makePdf(3) }
    ]);
    const box = page.locator('#readingFlow [data-rf-form] > div:not([hidden]) [data-rp="splitbox"]');
    await expect(box.locator('input[data-rp="split"]')).toBeChecked();
    await box.locator('[data-rp="splitcancel"]').click();
    await send(page);
    await expect(box.locator('input[data-rp="split"]')).toBeChecked();
    await send(page);
    // the third is an ordinary book: no such option
    await expect(f(page, "next")).toBeEnabled();
    await expect(box).toBeHidden();
    await send(page);
    await expect.poll(async () => (await called(page, "reading_admin_bind_upload")).map((b) => b.p_split_pages)).toEqual([false, true, false]);
  });

  test("one landscape page anywhere in a long book is found, and an old flag is no longer shown", async ({ page }) => {
    await start(page, splitAnswers({ id: VERSION, status: "prepared", verified: true, isPublished: false, splitPages: true, reviewPages: [1, 57], filename: "a.pdf" }));
    await expect(row(page)).toBeVisible();
    await expect(row(page)).not.toContainText("تەكشۈرۈڭ");
    // page 29 of 40 is not among the pages looked at first
    await choose(page, "Mixed.pdf", makeSheets(Array.from({ length: 40 }, (_, i) => (i === 28 ? [1, 2] : [i + 1]))));
    const box = page.locator('#readingFlow [data-rp="splitbox"]');
    await expect(box.locator('input[data-rp="split"]')).toBeChecked();
    await expect(box.locator(".rp-pair")).toHaveCount(1);
    await expect(box.locator(".rp-pair figcaption")).toHaveText("29-بەت");
  });

  test("auto-fill, send, stays hidden, then the owner publishes it", async ({ page }) => {
    const http = await start(page, {
      reading_admin_submit: { editionId: EDITION, audience: "preview", permissionConfirmed: true, version: null },
      reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
      reading_admin_bind_upload: {},
      reading_admin_progress: progress("preview")
    });
    await expect(f(page, "step2")).toBeHidden();
    await toDetails(page);
    await expect(f(page, "title")).toHaveValue("My New Book");
    await expect(f(page, "autonote")).toBeVisible();
    await expect(f(page, "coverimg")).toBeVisible();
    await expect(f(page, "summary")).toContainText("3 بەت");
    await expect(f(page, "go")).toBeDisabled();
    await f(page, "confirm").check();
    await f(page, "go").click();
    // an empty form is ready at once, the card closes when the book is on the server, and the row has the buttons
    await expect(f(page, "step1")).toBeVisible();
    await expect(f(page, "title")).toHaveValue("");
    await expect(page.locator("#readingFlow .rf-card")).toHaveCount(0);
    await expect(row(page)).toContainText("خېرىدارلاردىن يوشۇرۇن");
    const bound = (await called(page, "reading_admin_bind_upload"))[0];
    expect([bound.p_version_id, bound.p_exclude, bound.p_cover_page]).toEqual([VERSION, [1], 2]);
    expect(bound.p_file_id).toMatch(/^s1-\d+-[0-9a-f]{64}$/);
    expect(await called(page, "reading_admin_cancel_publish")).toEqual([]);
    expect(http.some((p) => p.includes("/admin/publish/"))).toBe(false);
    const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
    expect(o.s).toBeLessThanOrEqual(o.c + 1);
    await row(page).locator('[data-row="publish"]').click();
    // the page's own confirmation box: nothing is published before the owner agrees
    await expect(page.locator("#knDialog")).toBeVisible();
    expect(http.some((p) => p.includes("/admin/publish/"))).toBe(false);
    await page.locator("#knDialogActions button", { hasText: "ھەئە" }).click();
    await expect.poll(() => http.includes("/api/reading/admin/publish/" + EDITION)).toBe(true);
    expect(JSON.parse(http.bodies["/api/reading/admin/publish/" + EDITION])).toEqual({ confirm: true, versionId: VERSION });
  });

  test("the page marked as the cover is not a reading page: counts, going back, and what is sent", async ({ page }) => {
    await start(page, splitAnswers());
    await choose(page, "Marked.pdf", makePdf(5));
    const rp = (name) => page.locator('#readingFlow [data-rp="' + name + '"]');
    const tiles = page.locator('#readingFlow [data-rp="grid"] .rp-tile');
    await rp("pick").click();
    // page 2 gives the cover picture by itself, but it is still in the book until the owner marks it
    await expect(tiles.nth(1).locator(".rp-mark")).toHaveText("مۇقاۋا");
    await expect(rp("count")).toHaveText("5 بەت قالىدۇ · 0 بەت ئۆچۈرۈلىدۇ");
    await tiles.nth(1).locator('[data-rp="cover"]').click();
    await expect(tiles.nth(1).locator(".rp-mark")).toHaveText("مۇقاۋا · چىقىرىۋېتىلدى");
    await expect(rp("count")).toHaveText("4 بەت قالىدۇ · 0 بەت ئۆچۈرۈلىدۇ · مۇقاۋا: 2-بەت");
    // «ئەسلىگە» puts it back into the book
    await expect(tiles.nth(1).locator('[data-rp="toggle"]')).toHaveText("ئەسلىگە");
    await tiles.nth(1).locator('[data-rp="toggle"]').click();
    await expect(tiles.nth(1).locator(".rp-mark")).toHaveText("مۇقاۋا");
    await expect(rp("count")).toHaveText("5 بەت قالىدۇ · 0 بەت ئۆچۈرۈلىدۇ");
    // another page can take over; only one page at a time is the cover
    await tiles.nth(1).locator('[data-rp="cover"]').click();
    await tiles.nth(2).locator('[data-rp="cover"]').click();
    await tiles.nth(4).locator('[data-rp="toggle"]').click();
    await expect(tiles.nth(1).locator(".rp-mark")).toHaveText("");
    await expect(rp("count")).toHaveText("3 بەت قالىدۇ · 1 بەت ئۆچۈرۈلىدۇ · مۇقاۋا: 3-بەت");
    await rp("pdone").click();
    await expect(rp("summary")).toHaveText("5 بەت، 1 بەت چىقىرىۋېتىلدى، مۇقاۋا: 3-بەت");
    await f(page, "next").click();
    await expect(f(page, "summary")).toContainText("3 بەت");
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect.poll(async () => (await called(page, "reading_admin_bind_upload")).length).toBe(1);
    const bound = (await called(page, "reading_admin_bind_upload"))[0];
    expect([bound.p_cover_page, bound.p_cover_only, bound.p_exclude]).toEqual([3, true, [5]]);
  });

  test("a book needs a page besides its cover, and the picker's cancel takes the mark back", async ({ page }) => {
    await start(page, splitAnswers());
    await choose(page, "Short.pdf", makePdf(2));
    const rp = (name) => page.locator('#readingFlow [data-rp="' + name + '"]');
    const tiles = page.locator('#readingFlow [data-rp="grid"] .rp-tile');
    await rp("pick").click();
    await tiles.nth(1).locator('[data-rp="cover"]').click();
    await tiles.nth(0).locator('[data-rp="toggle"]').click();
    await expect(rp("count")).toHaveText("ھېچ بولمىغاندا بىر بەت قېلىشى كېرەك.");
    await rp("pdone").click();
    await expect(f(page, "next")).toBeDisabled();
    await rp("pick").click();
    await tiles.nth(1).locator('[data-rp="toggle"]').click();
    await expect(rp("count")).toHaveText("1 بەت قالىدۇ · 1 بەت ئۆچۈرۈلىدۇ");
    await rp("pdone").click();
    await expect(f(page, "next")).toBeEnabled();
    await rp("pick").click();
    await tiles.nth(1).locator('[data-rp="cover"]').click();
    await rp("pcancel").click();
    await expect(rp("summary")).toHaveText("2 بەت، 1 بەت چىقىرىۋېتىلدى");
  });

  test("a new PDF of a public book never goes live by itself", async ({ page }) => {
    const http = await start(page, {
      reading_admin_submit: { editionId: EDITION, audience: "public", permissionConfirmed: true, version: null },
      reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
      reading_admin_bind_upload: {},
      reading_admin_progress: progress("public", { intent: false, version: { id: VERSION, status: "prepared", verified: true, isPublished: false, filename: "My_New_Book.pdf" } }),
      reading_admin_publish: {}
    });
    await toDetails(page);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(row(page)).toContainText("يېڭى نۇسخا تېخى ئېلان قىلىنمىدى");
    expect(await called(page, "reading_admin_show")).toEqual([]);
    expect(await called(page, "reading_admin_publish")).toEqual([]);
    await row(page).locator('[data-row="publish"]').click();
    await expect(page.locator("#knDialog")).toBeVisible();
    await page.locator("#knDialogActions button", { hasText: "ھەئە" }).click();
    await expect.poll(() => called(page, "reading_admin_publish")).toHaveLength(1);
    // its files were checked first, then exactly the previewed version was published, in one call
    expect(http).toContain("/api/reading/admin/check/" + EDITION);
    expect(await called(page, "reading_admin_publish")).toEqual([{ p_edition_id: EDITION, p_version_id: VERSION }]);
    expect(await called(page, "reading_admin_show")).toEqual([]);
  });

  const fileIdOf = (buffer) => core.fileIdentity({ size: buffer.length, slice: (a, b) => ({ arrayBuffer: async () => Uint8Array.from(buffer.subarray(a, b)).buffer }) });
  const unfinished = (over) => Object.assign({ uploadId: "u0", versionId: "v0", status: "open", partSize: 8388608, excludePages: [1], coverPage: 2, parts: [{ partNumber: 1, bytes: 1 }] }, over);
  const answersFor = (open) => ({
    reading_admin_submit: { editionId: EDITION, audience: "preview", permissionConfirmed: true, version: null },
    reading_admin_open_upload: open,
    reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
    reading_admin_bind_upload: {},
    reading_admin_progress: progress("preview")
  });

  test("an unfinished upload of the same file: the owner chooses, and «start new» discards it", async ({ page }) => {
    const pdf = makePdf(4);
    const http = await start(page, answersFor(unfinished({ declaredBytes: pdf.length, fileId: await fileIdOf(pdf) })));
    await toDetails(page);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(card(page, "resume")).toBeVisible();
    await expect(card(page, "fresh")).toBeVisible();
    expect(await called(page, "reading_admin_begin_version")).toEqual([]);
    expect(http.filter((p) => p.includes("/upload/"))).toEqual([]);
    await card(page, "fresh").click();
    await expect(row(page)).toBeVisible();
    await expect(page.locator("#readingFlow .rf-card")).toHaveCount(0);
    expect(http).toContain("/api/reading/upload/u0/abort");
    expect(http).toContain("/api/reading/upload/u1/complete");
    const bound = (await called(page, "reading_admin_bind_upload"))[0];
    expect([bound.p_version_id, bound.p_exclude, bound.p_cover_page]).toEqual([VERSION, [1], 2]);
    expect(bound.p_file_id).toBe(await fileIdOf(pdf));
  });

  test("an unfinished upload of another file of the same size cannot be resumed", async ({ page }) => {
    const pdf = makePdf(4);
    const http = await start(page, answersFor(unfinished({ declaredBytes: pdf.length, fileId: "s1-" + pdf.length + "-" + "0".repeat(64) })));
    await toDetails(page);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(card(page, "fresh")).toBeVisible();
    await expect(card(page, "resume")).toBeHidden();
    await expect(card(page, "text")).toContainText("باشقا ھۆججەتكە");
    await card(page, "cancel").click();
    await expect(card(page, "text")).toContainText("بىكار قىلىندى");
    expect(http.filter((p) => p.includes("/upload/"))).toEqual([]);
  });

  test("after a reload the same file can continue with the page choice stored with the upload", async ({ page }) => {
    const pdf = makePdf(4);
    const http = await start(page, answersFor(unfinished({ declaredBytes: pdf.length, fileId: await fileIdOf(pdf), excludePages: [3], parts: [] , coverPage: 4 })));
    await toDetails(page);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(card(page, "text")).toContainText("ئالدىنقى تاللاشنى ئىشلىتىدۇ (1 بەت");
    await card(page, "resume").click();
    await expect(row(page)).toBeVisible();
    await expect(page.locator("#readingFlow .rf-card")).toHaveCount(0);
    const bound = (await called(page, "reading_admin_bind_upload"))[0];
    expect([bound.p_version_id, bound.p_exclude, bound.p_cover_page]).toEqual(["v0", [3], 4]);
    expect(http).toContain("/api/reading/upload/u0/complete");
    expect(await called(page, "reading_admin_begin_version")).toEqual([]);
  });

  test("a missing page image stops a replacement from being published", async ({ page }) => {
    await start(page, {
      reading_admin_submit: { editionId: EDITION, audience: "public", permissionConfirmed: true, version: null },
      reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
      reading_admin_bind_upload: {},
      reading_admin_progress: progress("public", { intent: false, version: { id: VERSION, status: "prepared", verified: true, isPublished: false, filename: "My_New_Book.pdf" } })
    });
    await page.route("**/api/reading/admin/check/*", (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "source_incomplete" }) }));
    await toDetails(page);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await row(page).locator('[data-row="publish"]').click();
    await page.locator("#knDialogActions button", { hasText: "ھەئە" }).click();
    await expect(row(page)).toContainText("بەت رەسىملىرى تولۇق ئەمەس");
    expect(await called(page, "reading_admin_publish")).toEqual([]);
  });

  test("the shop picture wins over the PDF page unless the owner ticks the box", async ({ page }) => {
    await installAdmin(page, {
      books: [progress("preview")],
      catalog: [{ id: 7, title: "My New Book", author: "ئاپتور", image_url: "/favicon.ico" }],
      answers: {
        reading_admin_submit: { editionId: EDITION, audience: "preview", permissionConfirmed: true, version: null },
        reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
        reading_admin_bind_upload: {},
        reading_admin_progress: progress("preview")
      }
    });
    await page.route("**/api/reading/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
    await toDetails(page);
    await expect(f(page, "owncoverbox")).toBeHidden();
    await page.locator('#readingFlow [data-rf="pick"]').first().click();
    await expect(f(page, "covercap")).toContainText("دۇكاندىكى كىتاب رەسىمى");
    await expect(f(page, "summary")).toContainText("3 بەت");
    await f(page, "owncover").check();
    await expect(f(page, "summary")).toContainText("2 بەت");
    await expect(f(page, "covercap")).toContainText("PDF نىڭ تاللانغان بېتى");
    await expect(f(page, "coverimg")).toHaveAttribute("src", /^blob:/);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(row(page)).toBeVisible();
    await expect(page.locator("#readingFlow .rf-card")).toHaveCount(0);
    const bound = (await called(page, "reading_admin_bind_upload"))[0];
    expect([bound.p_cover_page, bound.p_own_cover, bound.p_cover_only]).toEqual([2, true, true]);
  });

  test("a permanent failure offers new page choices or a new PDF, never the same retry", async ({ page }) => {
    await start(page, {
      reading_admin_submit: { editionId: EDITION, audience: "preview", permissionConfirmed: true, version: null },
      reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
      reading_admin_bind_upload: {},
      reading_admin_progress: progress("preview", { status: "draft", published: false, version: { id: VERSION, status: "failed", retryable: false, sourceKept: true, error: "Every page was left out of the book", filename: "My_New_Book.pdf" } })
    });
    await toDetails(page);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(row(page)).toContainText("ھەممە بەت ئۆچۈرۈلگەن");
    await expect(row(page).locator('[data-row="retry"]')).toHaveCount(0);
    await expect(row(page).locator('[data-row="newpdf"]')).toBeVisible();
    // the next book may already be started: it waits behind the reopened one
    await f(page, "file").setInputFiles({ name: "Second.pdf", mimeType: "application/pdf", buffer: makePdf(2) });
    await row(page).locator('[data-row="editpages"]').click();
    await expect(f(page, "step2")).toBeVisible();
    await expect(page.locator('#readingFlow [data-rp="summary"]:visible')).toContainText("1 بەت چىقىرىۋېتىلدى");
    await page.locator('#readingFlow [data-rf="leave"]:visible').click();
    await expect(page.locator('#readingFlow [data-rp="summary"]:visible')).toContainText("2 بەت");
    await expect(page.locator("#readingFlow [data-rf-form] > div")).toHaveCount(1);
  });

  const DELETE = "/api/reading/admin/delete/" + EDITION;
  const emptyLine = { editionId: EDITION, status: "draft", audience: "preview", published: false, locked: false, totalReaders: 0, version: null };
  // an upload that hangs on its first part, so it can be cancelled
  async function uploading(page, answers) {
    const http = await start(page, answers);
    await page.route("**/api/reading/upload/u1/part/*", () => { /* a connection that never answers */ });
    await toDetails(page);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(card(page, "text")).toContainText("يۈكلىنىۋاتىدۇ");
    await expect.poll(() => http.includes("/api/reading/upload/u1/init")).toBe(true);
    return http;
  }
  const answer = (page, text) => page.locator("#knDialogActions button", { hasText: text }).click();

  test("cancel asks first, stops a running upload, discards it and leaves no empty line", async ({ page }) => {
    const http = await uploading(page, Object.assign(answersFor(null), { reading_admin_progress: emptyLine }));
    await card(page, "cancel").click();
    await expect(page.locator("#knDialog")).toContainText("راستتىنلا توختىتامسىز؟");
    expect(http).not.toContain("/api/reading/upload/u1/abort");
    await answer(page, "ھەئە");
    await expect(card(page, "text")).toContainText("تىزىمدا قۇرۇق قۇر قالمىدى");
    expect(http).toContain("/api/reading/upload/u1/abort");
    expect(http).not.toContain("/api/reading/upload/u1/complete");
    expect(JSON.parse(http.bodies[DELETE])).toEqual({ confirm: true, onlyEmpty: true });
  });

  test("answering no keeps the upload running", async ({ page }) => {
    const http = await uploading(page, answersFor(null));
    await card(page, "cancel").click();
    await answer(page, "ياق");
    await expect(card(page, "text")).toContainText("يۈكلىنىۋاتىدۇ");
    expect(http).not.toContain("/api/reading/upload/u1/abort");
    expect(await called(page, "reading_admin_cancel_publish")).toEqual([]);
  });

  test("cancel never removes a published book, or a line that still holds a finished upload", async ({ page }) => {
    for (const line of [Object.assign({}, emptyLine, { status: "published", publishedVersionId: VERSION }), Object.assign({}, emptyLine, { version: { id: VERSION, status: "prepared" } })]) {
      const http = await uploading(page, Object.assign(answersFor(null), { reading_admin_progress: line }));
      await card(page, "cancel").click();
      await answer(page, "ھەئە");
      await expect(card(page, "text")).toContainText("بىكار قىلىندى");
      expect(http).not.toContain(DELETE);
      await page.unrouteAll({ behavior: "ignoreErrors" });
    }
  });

  test("before anything is sent, cancel drops the PDF and saves nothing", async ({ page }) => {
    const http = await start(page, {});
    await expect(page.locator('#readingFlow [data-rf="leave"]:visible')).toHaveCount(1);
    await f(page, "file").setInputFiles({ name: "My_New_Book.pdf", mimeType: "application/pdf", buffer: makePdf(4) });
    await expect(page.locator('#readingFlow [data-rp="pick"]')).toBeVisible();
    await page.locator('#readingFlow [data-rf="leave"]:visible').click();
    await expect(f(page, "step1")).toBeVisible();
    await expect(page.locator('#readingFlow [data-rp="pick"]')).toHaveCount(0);
    await toDetails(page);
    await page.locator('#readingFlow [data-rf="leave"]:visible').click();
    await expect(f(page, "step1")).toBeVisible();
    await expect(f(page, "title")).toHaveValue("");
    expect(await called(page, "reading_admin_submit")).toEqual([]);
    expect(http.filter((p) => p.includes("/upload/"))).toEqual([]);
  });

  const preparing = (id, title, job, extra) => Object.assign({}, emptyLine, { editionId: id, title, intent: true, permissionConfirmed: true }, extra,
    { version: Object.assign({ id: VERSION, status: job ? "preparing" : "queued", job: job || { status: "queued", done: null, total: null } }, (extra || {}).version) });
  const E2 = "44444444-4444-4444-8444-444444444444";

  test("each row shows its own pages, and typing in the list is not lost", async ({ page }) => {
    await start(page, {});
    await setBooks(page, [preparing(EDITION, "بىرىنچى", { status: "running", done: 120, total: 300 }), preparing(E2, "ئىككىنچى")]);
    await page.reload();
    await page.evaluate(() => 1);
    await setBooks(page, [preparing(EDITION, "بىرىنچى", { status: "running", done: 120, total: 300 }), preparing(E2, "ئىككىنچى")]);
    await page.evaluate(() => window.KutadguAdminReading._api.afterChange());
    const second = page.locator('#readingQueue li[data-edition="' + E2 + '"]');
    await expect(row(page).locator(".rf-progress")).toHaveText("120 / 300 بەت");
    await expect(row(page).locator("progress")).toHaveJSProperty("value", 40);
    await expect(second.locator(".rf-progress")).toContainText("نۆۋەت كۈتۈلۈۋاتىدۇ");
    await row(page).locator('[data-row="lock-note"]').fill("ئىزاھ");
    await setBooks(page, [preparing(EDITION, "بىرىنچى", { status: "running", done: 125, total: 300 }), preparing(E2, "ئىككىنچى")]);
    await expect(row(page).locator(".rf-progress")).toHaveText("125 / 300 بەت", { timeout: 9000 });
    // the first is ready, the second starts: the rows are drawn again around the typed note
    await setBooks(page, [Object.assign(progress("preview"), { title: "بىرىنچى" }), preparing(E2, "ئىككىنچى", { status: "running", done: 5, total: 20 })]);
    await expect(second.locator(".rf-progress")).toHaveText("5 / 20 بەت", { timeout: 9000 });
    await expect(row(page).locator(".rf-progress")).toHaveCount(0);
    await expect(row(page).locator('[data-row="lock-note"]')).toHaveValue("ئىزاھ");
    await expect(row(page).locator('[data-row="lock-note"]')).toBeFocused();
  });

  test("a row's cancel stops a book that is being prepared and leaves no line", async ({ page }) => {
    const line = preparing(EDITION, "بىرىنچى", { status: "running", done: 120, total: 300 });
    const http = await start(page, { reading_admin_progress: line });
    // deleting is offered for every book, a waiting one too (it asks first)
    await expect(row(page).locator('[data-row="delete"]')).toHaveCount(1);
    await row(page).locator('[data-row="cancel"]').click();
    await answer(page, "ياق");
    expect(http.some((p) => p.includes("/prepare/cancel/"))).toBe(false);
    await setAnswer(page, "reading_admin_progress", emptyLine);
    await row(page).locator('[data-row="cancel"]').click();
    await setBooks(page, []);
    await answer(page, "ھەئە");
    await expect(page.locator("#readingQueue")).toContainText("تىزىمدا قۇرۇق قۇر قالمىدى");
    expect(http).toContain("/api/reading/prepare/cancel/" + EDITION);
    expect(JSON.parse(http.bodies[DELETE])).toEqual({ confirm: true, onlyEmpty: true });
    await expect(row(page)).toHaveCount(0);
  });

  test("a row's cancel never deletes a book that was ready in the meantime, or a public one", async ({ page }) => {
    const http = await start(page, { reading_admin_progress: preparing(EDITION, "بىرىنچى", { status: "running", done: 299, total: 300 }) });
    await page.route("**/api/reading/prepare/cancel/*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: '{"state":"prepared"}' }));
    await row(page).locator('[data-row="cancel"]').click();
    await answer(page, "ھەئە");
    await expect(page.locator("#readingQueue .rf-listmsg")).toContainText("تەييار بولۇپ بولدى");
    await page.unroute("**/api/reading/prepare/cancel/*");
    await setAnswer(page, "reading_admin_progress", Object.assign({}, emptyLine, { status: "published", audience: "public", published: true, publishedVersionId: "v-old" }));
    await row(page).locator('[data-row="cancel"]').click();
    await answer(page, "ھەئە");
    await expect(page.locator("#readingQueue .rf-listmsg")).toContainText("بىكار قىلىندى");
    expect(http).not.toContain(DELETE);
  });

  test("the next book can be sent at once: PDFs go one after another and each has its own cancel", async ({ page }) => {
    const http = await uploading(page, Object.assign(answersFor(null), { reading_admin_progress: emptyLine }));
    await f(page, "file").setInputFiles({ name: "Second_Book.pdf", mimeType: "application/pdf", buffer: makePdf(2) });
    await f(page, "next").click();
    await expect(f(page, "title")).toHaveValue("Second Book");
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(f(page, "step1")).toBeVisible();
    const cards = page.locator("#readingFlow .rf-card");
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toContainText("My New Book");
    await expect(cards.nth(1)).toContainText("Second Book");
    await expect(cards.nth(1)).toContainText("نۆۋەت كۈتۈلۈۋاتىدۇ");
    expect((await called(page, "reading_admin_submit")).map((a) => a.p_title)).toEqual(["My New Book"]);
    // the first is stopped: the second starts by itself
    await cards.nth(0).locator('[data-rf="cancel"]').click();
    await answer(page, "ھەئە");
    await expect(cards.nth(0)).toContainText("بىكار قىلىندى");
    await expect.poll(async () => (await called(page, "reading_admin_submit")).map((a) => a.p_title)).toEqual(["My New Book", "Second Book"]);
    await cards.nth(0).locator('[data-rf="close"]').click();
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText("Second Book");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(wide).toBeLessThanOrEqual(1);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
  });

  test("a waiting book that is cancelled never starts, and saves nothing", async ({ page }) => {
    const http = await uploading(page, Object.assign(answersFor(null), { reading_admin_progress: emptyLine }));
    await f(page, "file").setInputFiles({ name: "Second_Book.pdf", mimeType: "application/pdf", buffer: makePdf(2) });
    await f(page, "next").click();
    await expect(f(page, "title")).toHaveValue("Second Book");
    await f(page, "confirm").check();
    await f(page, "go").click();
    const second = page.locator("#readingFlow .rf-card").nth(1);
    await expect(second).toContainText("نۆۋەت كۈتۈلۈۋاتىدۇ");
    await second.locator('[data-rf="cancel"]').click();
    await answer(page, "ھەئە");
    await expect(second).toContainText("بىكار قىلىندى");
    expect((await called(page, "reading_admin_submit")).map((a) => a.p_title)).toEqual(["My New Book"]);
    expect(http).not.toContain("/api/reading/upload/u1/abort");
  });

  test("several PDFs chosen together: after the first is sent, the next is ready in the form", async ({ page }) => {
    await start(page, answersFor(null));
    await f(page, "file").setInputFiles(["One_Book", "Two_Book"].map((n) => ({ name: n + ".pdf", mimeType: "application/pdf", buffer: makePdf(2) })));
    await f(page, "next").click();
    await expect(f(page, "title")).toHaveValue("One Book");
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(f(page, "step2")).toBeVisible();
    await expect(f(page, "text")).toContainText("Two_Book.pdf");
    await f(page, "next").click();
    await expect(f(page, "title")).toHaveValue("Two Book");
  });

  test("the list marks a prepared book as hidden from customers", async ({ page }) => {
    await start(page, {});
    const hidden = page.locator('#readingQueue .rf-item[data-edition="22222222-2222-4222-8222-222222222222"]');
    await expect(hidden).toContainText("خېرىدارلاردىن يوشۇرۇن");
    await expect(hidden.locator('[data-row="publish"]')).toBeVisible();
    await expect(hidden.locator('[data-row="hide"]')).toHaveCount(0);
  });

  test("the list keeps publishing a new version and restoring a hidden book apart", async ({ page }) => {
    const OLD = "aaaaaaaa-5555-4555-8555-555555555555";
    const books = [{ editionId: EDITION, title: "سىناق", author: "", cover: null, status: "hidden", audience: "public", published: false, intent: false, permissionConfirmed: true, publishedVersionId: OLD, version: { id: VERSION, status: "prepared", verified: true, isPublished: false, pageCount: 3 } }];
    await installAdmin(page, { books, answers: { reading_admin_publish: {}, reading_admin_show: {} } });
    // the Worker's file check before a replacement is published
    await page.route("**/api/reading/admin/check/*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
    const row = page.locator("#readingQueue .rf-item");
    await expect(row).toContainText("يېڭى نۇسخا تېخى ئېلان قىلىنمىدى");
    await expect(row).toContainText("خېرىدارلار كۆرەلمەيدۇ");
    await expect(row.locator('[data-row="view"]')).toHaveText("كۆرۈش");
    await expect(row.locator('[data-row="publish"]')).toHaveText("ئېلان قىلىش");
    await expect(row.locator('[data-row="show"]')).toHaveText("كۆرسىتىش");
    await row.locator('[data-row="show"]').click();
    await expect.poll(() => called(page, "reading_admin_show")).toEqual([{ p_edition_id: EDITION, p_confirm: true }]);
    expect(await called(page, "reading_admin_publish")).toEqual([]);
    await row.locator('[data-row="publish"]').click();
    await page.locator("#knDialogActions button", { hasText: "ھەئە" }).click();
    await expect.poll(() => called(page, "reading_admin_publish")).toEqual([{ p_edition_id: EDITION, p_version_id: VERSION }]);
  });
});
