const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");
const { makePdf } = require("./make-pdf");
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
  await installAdmin(page, { answers });
  await page.route("**/api/reading/**", (route) => {
    http.push(new URL(route.request().url()).pathname);
    http.bodies[new URL(route.request().url()).pathname] = route.request().postData();
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  return http;
}
const f = (page, name) => page.locator('#readingFlow [data-rf="' + name + '"]');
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
    await expect(f(page, "text")).toContainText("خېرىدارلار تېخى كۆرەلمەيدۇ");
    const bound = (await called(page, "reading_admin_bind_upload"))[0];
    expect([bound.p_version_id, bound.p_exclude, bound.p_cover_page]).toEqual([VERSION, [1], 2]);
    expect(bound.p_file_id).toMatch(/^s1-\d+-[0-9a-f]{64}$/);
    expect(await called(page, "reading_admin_cancel_publish")).toEqual([]);
    expect(http.some((p) => p.includes("/admin/publish/"))).toBe(false);
    const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
    expect(o.s).toBeLessThanOrEqual(o.c + 1);
    await f(page, "publish").click();
    // the page's own confirmation box: nothing is published before the owner agrees
    await expect(page.locator("#knDialog")).toBeVisible();
    expect(http.some((p) => p.includes("/admin/publish/"))).toBe(false);
    await page.locator("#knDialogActions button", { hasText: "ھەئە" }).click();
    await expect(f(page, "text")).toContainText("كىتاب ئېلان قىلىندى");
    expect(http).toContain("/api/reading/admin/publish/" + EDITION);
    expect(JSON.parse(http.bodies["/api/reading/admin/publish/" + EDITION])).toEqual({ confirm: true, versionId: VERSION });
    await f(page, "another").click();
    await expect(f(page, "step1")).toBeVisible();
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
    await expect(f(page, "text")).toContainText("كونا نۇسخىنى");
    expect(await called(page, "reading_admin_show")).toEqual([]);
    expect(await called(page, "reading_admin_publish")).toEqual([]);
    await f(page, "publish").click();
    await expect(page.locator("#knDialog")).toBeVisible();
    await page.locator("#knDialogActions button", { hasText: "ھەئە" }).click();
    await expect(f(page, "text")).toContainText("كىتاب ئېلان قىلىندى");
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
    await expect(f(page, "resume")).toBeVisible();
    await expect(f(page, "fresh")).toBeVisible();
    expect(await called(page, "reading_admin_begin_version")).toEqual([]);
    expect(http.filter((p) => p.includes("/upload/"))).toEqual([]);
    await f(page, "fresh").click();
    await expect(f(page, "text")).toContainText("خېرىدارلار تېخى كۆرەلمەيدۇ");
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
    await expect(f(page, "fresh")).toBeVisible();
    await expect(f(page, "resume")).toBeHidden();
    await expect(f(page, "text")).toContainText("باشقا ھۆججەتكە");
    await f(page, "cancel").click();
    await expect(f(page, "text")).toContainText("بىكار قىلىندى");
    expect(http.filter((p) => p.includes("/upload/"))).toEqual([]);
  });

  test("after a reload the same file can continue with the page choice stored with the upload", async ({ page }) => {
    const pdf = makePdf(4);
    const http = await start(page, answersFor(unfinished({ declaredBytes: pdf.length, fileId: await fileIdOf(pdf), excludePages: [3], parts: [] , coverPage: 4 })));
    await toDetails(page);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(f(page, "text")).toContainText("ئالدىنقى تاللاشنى ئىشلىتىدۇ (1 بەت");
    await f(page, "resume").click();
    await expect(f(page, "text")).toContainText("خېرىدارلار تېخى كۆرەلمەيدۇ");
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
    await f(page, "publish").click();
    await page.locator("#knDialogActions button", { hasText: "ھەئە" }).click();
    await expect(f(page, "text")).toContainText("بەت رەسىملىرى تولۇق ئەمەس");
    expect(await called(page, "reading_admin_publish")).toEqual([]);
  });

  test("the shop picture wins over the PDF page unless the owner ticks the box", async ({ page }) => {
    await installAdmin(page, {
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
    await f(page, "owncover").check();
    await expect(f(page, "covercap")).toContainText("PDF نىڭ تاللانغان بېتى");
    await expect(f(page, "coverimg")).toHaveAttribute("src", /^blob:/);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(f(page, "text")).toContainText("خېرىدارلار تېخى كۆرەلمەيدۇ");
    const bound = (await called(page, "reading_admin_bind_upload"))[0];
    expect([bound.p_cover_page, bound.p_own_cover]).toEqual([2, true]);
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
    await expect(f(page, "text")).toContainText("ھەممە بەت ئۆچۈرۈلگەن");
    await expect(f(page, "retry")).toBeHidden();
    await expect(f(page, "newpdf")).toBeVisible();
    await f(page, "editpages").click();
    await expect(f(page, "step2")).toBeVisible();
    await expect(page.locator('#readingFlow [data-rp="summary"]')).toContainText("1 بەت چىقىرىۋېتىلدى");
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
    await expect(f(page, "text")).toContainText("يۈكلىنىۋاتىدۇ");
    await expect.poll(() => http.includes("/api/reading/upload/u1/init")).toBe(true);
    return http;
  }
  const answer = (page, text) => page.locator("#knDialogActions button", { hasText: text }).click();

  test("cancel asks first, stops a running upload, discards it and leaves no empty line", async ({ page }) => {
    const http = await uploading(page, Object.assign(answersFor(null), { reading_admin_progress: emptyLine }));
    await f(page, "cancel").click();
    await expect(page.locator("#knDialog")).toContainText("راستتىنلا توختىتامسىز؟");
    expect(http).not.toContain("/api/reading/upload/u1/abort");
    await answer(page, "ھەئە");
    await expect(f(page, "text")).toContainText("تىزىمدا قۇرۇق قۇر قالمىدى");
    expect(http).toContain("/api/reading/upload/u1/abort");
    expect(http).not.toContain("/api/reading/upload/u1/complete");
    expect(JSON.parse(http.bodies[DELETE])).toEqual({ confirm: true, onlyEmpty: true });
  });

  test("answering no keeps the upload running", async ({ page }) => {
    const http = await uploading(page, answersFor(null));
    await f(page, "cancel").click();
    await answer(page, "ياق");
    await expect(f(page, "text")).toContainText("يۈكلىنىۋاتىدۇ");
    expect(http).not.toContain("/api/reading/upload/u1/abort");
    expect(await called(page, "reading_admin_cancel_publish")).toEqual([]);
  });

  test("cancel never removes a published book, or a line that still holds a finished upload", async ({ page }) => {
    for (const line of [Object.assign({}, emptyLine, { status: "published", publishedVersionId: VERSION }), Object.assign({}, emptyLine, { version: { id: VERSION, status: "prepared" } })]) {
      const http = await uploading(page, Object.assign(answersFor(null), { reading_admin_progress: line }));
      await f(page, "cancel").click();
      await answer(page, "ھەئە");
      await expect(f(page, "text")).toContainText("بىكار قىلىندى");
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

  test("shows a page count while the book is being prepared", async ({ page }) => {
    await start(page, {
      reading_admin_submit: { editionId: EDITION, audience: "preview", permissionConfirmed: true, version: null },
      reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
      reading_admin_bind_upload: {},
      reading_admin_progress: progress("preview", { status: "draft", published: false, version: { id: VERSION, status: "preparing", filename: "My_New_Book.pdf" } }),
      reading_admin_job_progress: { status: "running", done: 150, total: 300 }
    });
    await toDetails(page);
    await f(page, "confirm").check();
    await f(page, "go").click();
    await expect(f(page, "text")).toContainText("150 / 300");
    await expect(f(page, "bar")).toHaveJSProperty("value", 50);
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
