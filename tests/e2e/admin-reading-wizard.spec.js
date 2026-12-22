const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");
const { makePdf } = require("./make-pdf");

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
  await expect(page.locator("#readingFlow .rp-tile")).toHaveCount(4);
  await page.locator("#readingFlow .rp-tile").nth(0).locator('[data-rp="toggle"]').click();
  await f(page, "next").click();
}

test.describe("new admin: adding a reading book step by step", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("auto-fill, send, stays hidden, then the owner publishes it", async ({ page }) => {
    const http = await start(page, {
      reading_admin_submit: { editionId: EDITION, audience: "preview", permissionConfirmed: true, version: null },
      reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
      reading_admin_set_prep_params: {},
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
    expect((await called(page, "reading_admin_set_prep_params"))[0]).toEqual({ p_version_id: VERSION, p_exclude: [1], p_cover_page: null });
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
    await start(page, {
      reading_admin_submit: { editionId: EDITION, audience: "public", permissionConfirmed: true, version: null },
      reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
      reading_admin_set_prep_params: {},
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
    // exactly the previewed version, in one call
    expect(await called(page, "reading_admin_publish")).toEqual([{ p_edition_id: EDITION, p_version_id: VERSION }]);
    expect(await called(page, "reading_admin_show")).toEqual([]);
  });

  test("shows a page count while the book is being prepared", async ({ page }) => {
    await start(page, {
      reading_admin_submit: { editionId: EDITION, audience: "preview", permissionConfirmed: true, version: null },
      reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
      reading_admin_set_prep_params: {},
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
