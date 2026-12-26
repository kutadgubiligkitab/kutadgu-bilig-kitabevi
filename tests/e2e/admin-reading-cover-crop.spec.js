const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");
const { makeScan, makeSquare } = require("./make-pdf");

const VERSION = "aaaaaaaa-4444-4333-8333-444444444444";
const EDITION = "44444444-4444-4333-8333-444444444444";
// the frame the strips of makeScan() should give: the cover from x 70 to 470, y 30 to 720 of a 500x750 page
const COVER = [70 / 500, 30 / 750, 400 / 500, 690 / 750];
const progress = (extra) => Object.assign({
  editionId: EDITION, kind: "digital", status: "draft", audience: "preview", published: false, intent: true, permissionConfirmed: true,
  title: "My New Book", author: "", cover: null,
  version: { id: VERSION, status: "prepared", verified: true, isPublished: false, filename: "My_New_Book.pdf", pageCount: 3 }
}, extra || {});

async function start(page, options) {
  const o = options || {};
  const uploads = [];
  const submit = Object.assign({ editionId: EDITION, audience: "preview", permissionConfirmed: true, cover: null, title: "My New Book", author: "", version: null }, o.submit || {});
  await installAdmin(page, { books: o.books || [], catalog: o.catalog, answers: {
    reading_admin_submit: submit,
    reading_admin_begin_version: { uploadId: "u1", versionId: VERSION, partSize: 8388608 },
    reading_admin_bind_upload: {}, reading_admin_update_digital: {},
    reading_admin_progress: progress()
  } });
  await page.route("**/api/reading/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/__r2/**", (route) => route.abort());
  await page.route("**/api/r2-cover-upload", (route) => {
    const key = route.request().headers()["x-kutadgu-object-key"];
    // the picture itself; the smaller delivery copies made from it, as for shop photos, name their source
    if (/reading-crop/.test(key) && !route.request().headers()["x-kutadgu-source-key"]) uploads.push({ key, body: route.request().postDataBuffer() });
    if (o.uploadFails) return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ ok: false, error: "admin_required" }) });
    return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ ok: true, key, url: "https://www.kutadgubilik.com/__r2/" + key }) });
  });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  return uploads;
}
const f = (page, name) => page.locator('#readingFlow [data-rf-form] > div:not([hidden]) [data-rf="' + name + '"]');
const called = (page, name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n).map((c) => c.args), name);
const dialog = (page) => page.locator(".rc");
const frameRect = async (page) => (await dialog(page).locator(".rc-frame").getAttribute("data-rect")).split(",").map(Number);
const close = (got, want, tol) => want.forEach((v, i) => expect(Math.abs(got[i] - v), "value " + i + " of " + got + " vs " + want).toBeLessThan(tol || 0.015));

async function choose(page) {
  await f(page, "file").setInputFiles({ name: "My_New_Book.pdf", mimeType: "application/pdf", buffer: makeScan(3) });
  await expect(page.locator('#readingFlow [data-rp="summary"]')).toContainText("3 بەت");
  await expect(f(page, "next")).toBeEnabled();
}
async function openFromPicker(page) {
  await page.locator('#readingFlow [data-rp="pick"]').click();
  const cover = page.locator('#readingFlow [data-rp="grid"] .rp-tile.is-cover');
  await expect(cover).toHaveCount(1);
  await cover.locator('[data-rp="crop"]').click();
  await ready(page);
  return cover;
}
async function ready(page) {
  await expect(dialog(page)).toBeVisible();
  await expect.poll(() => dialog(page).locator("img").evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
  await expect.poll(async () => (await dialog(page).locator(".rc-wrap").boundingBox()).height).toBeGreaterThan(200);
}
// drags from a point of the frame (given as parts of the frame's own box) by (dx,dy) pixels
async function drag(page, px, py, dx, dy) {
  const box = await dialog(page).locator(".rc-frame").boundingBox();
  const x = box.x + box.width * px, y = box.y + box.height * py;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await page.mouse.up();
}
const picture = (locator) => locator.evaluate((img) => (img.complete && img.naturalWidth ? img.naturalWidth / img.naturalHeight : 0));
function jpegSize(buffer) {
  for (let i = 2; i < buffer.length - 9;) {
    const marker = buffer[i + 1], length = buffer.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) };
    i += 2 + length;
  }
  return null;
}
async function send(page) {
  await f(page, "confirm").check();
  await f(page, "go").click();
}

test.describe("new admin: cropping the cover of a new reading book", () => {
  test.use({ viewport: { width: 1100, height: 800 } });

  test("the frame starts on the cover; corners, sides and the inside drag it; cancel changes nothing", async ({ page }) => {
    await start(page);
    await choose(page);
    const tile = await openFromPicker(page);
    await expect(dialog(page)).toHaveAttribute("dir", "rtl");
    for (const name of ["ساقلاش", "بىكار قىلىش", "ئەسلىگە قايتۇرۇش"]) await expect(dialog(page).getByRole("button", { name, exact: true })).toBeVisible();
    close(await frameRect(page), COVER);
    const wrap = await dialog(page).locator(".rc-wrap").boundingBox();
    const step = (dx, dy) => [dx / wrap.width, dy / wrap.height];
    // a corner moves two sides
    let [x, y, w, h] = await frameRect(page);
    await drag(page, 0, 0, 30, 20);
    let [ex, ey] = step(30, 20);
    close(await frameRect(page), [x + ex, y + ey, w - ex, h - ey], 0.004);
    // a side is taken anywhere along it, not only in its middle
    [x, y, w, h] = await frameRect(page);
    await drag(page, 1, 0.2, -40, 33);
    close(await frameRect(page), [x, y, w - step(40, 0)[0], h], 0.004);
    [x, y, w, h] = await frameRect(page);
    await drag(page, 0.85, 1, 11, -25);
    close(await frameRect(page), [x, y, w, h - step(0, 25)[1]], 0.004);
    // the inside moves the frame whole, and it stays on the picture
    [x, y, w, h] = await frameRect(page);
    await drag(page, 0.5, 0.5, 12, 8);
    close(await frameRect(page), [x + step(12, 0)[0], y + step(0, 8)[1], w, h], 0.004);
    await drag(page, 0.5, 0.5, 900, -900);
    close(await frameRect(page), [1 - w, 0, w, h], 0.004);
    // never smaller than the minimum
    await drag(page, 0, 0.5, 900, 0);
    expect((await frameRect(page))[2]).toBeCloseTo(0.2, 3);
    // a finger reaches a side from further away
    [x, y, w, h] = await frameRect(page);
    const box = await dialog(page).locator(".rc-frame").boundingBox();
    const stage = dialog(page).locator(".rc-stage");
    const finger = (type, cx) => stage.dispatchEvent(type, { pointerId: 7, pointerType: "touch", button: 0, isPrimary: true, clientX: cx, clientY: box.y + box.height * 0.7, bubbles: true });
    await finger("pointerdown", box.x - 24);
    await finger("pointermove", box.x - 54);
    await finger("pointerup", box.x - 54);
    close(await frameRect(page), [x - step(30, 0)[0], y, w + step(30, 0)[0], h], 0.004);
    await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(tile.locator(".rp-mark")).toHaveText("مۇقاۋا");
    await expect.poll(() => picture(tile.locator("img"))).toBeLessThan(0.69);
  });

  test("save shows the cropped cover and uploads it from the page itself; reset brings the whole page back", async ({ page }) => {
    const uploads = await start(page);
    await choose(page);
    const tile = await openFromPicker(page);
    await dialog(page).getByRole("button", { name: "ساقلاش" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(tile.locator(".rp-mark")).toHaveText("مۇقاۋا · كېسىلدى · چىقىرىۋېتىلدى");
    // the cover's own shape (400x690) rather than the page's (500x750)
    await expect.poll(() => picture(tile.locator("img"))).toBeLessThan(0.6);
    await page.locator('#readingFlow [data-rp="pdone"]').click();
    await f(page, "next").click();
    const shown = f(page, "coverimg");
    await expect.poll(() => picture(shown)).toBeGreaterThan(0.55);
    await expect.poll(() => picture(shown)).toBeLessThan(0.6);
    // reset from the preview: the whole page is the cover again
    await f(page, "cropcover").click();
    await ready(page);
    close(await frameRect(page), COVER);
    await dialog(page).getByRole("button", { name: "ئەسلىگە قايتۇرۇش" }).click();
    close(await frameRect(page), [0, 0, 1, 1], 0.001);
    await dialog(page).getByRole("button", { name: "ساقلاش" }).click();
    await expect.poll(() => picture(shown)).toBeGreaterThan(0.65);
    // reset, then cancel, would have kept a crop; save one again
    await f(page, "cropcover").click();
    await ready(page);
    close(await frameRect(page), [0, 0, 1, 1], 0.001);
    await drag(page, 0, 0.5, 40, 0);
    const kept = await frameRect(page);
    await dialog(page).getByRole("button", { name: "ساقلاش" }).click();
    await expect.poll(() => picture(shown)).toBeLessThan(0.66);
    await f(page, "cropcover").click();
    await ready(page);
    close(await frameRect(page), kept, 0.001);
    await dialog(page).getByRole("button", { name: "ئەسلىگە قايتۇرۇش" }).click();
    await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
    await send(page);
    await expect.poll(async () => (await called(page, "reading_admin_bind_upload")).length).toBe(1);
    expect(uploads.length).toBe(1);
    expect(uploads[0].key).toMatch(/^book-covers\/reading-crop\/p1s0-[0-9a-f]{16}-[0-9a-f]{8}\.jpg$/);
    // full quality: far larger than any picture shown on this screen
    const size = jpegSize(uploads[0].body);
    expect(Math.max(size.width, size.height)).toBe(1600);
    expect(Math.abs(size.width / size.height - (kept[2] * 500) / (kept[3] * 750))).toBeLessThan(0.005);
    const submit = (await called(page, "reading_admin_submit"))[0];
    expect(submit.p_cover_url).toBe("https://www.kutadgubilik.com/__r2/" + uploads[0].key);
    const bound = (await called(page, "reading_admin_bind_upload"))[0];
    expect([bound.p_cover_page, bound.p_cover_only, bound.p_own_cover, bound.p_exclude]).toEqual([1, true, false, []]);
    expect(await called(page, "reading_admin_update_digital")).toEqual([]);
  });

  test("without a crop nothing new is uploaded or changed", async ({ page }) => {
    const uploads = await start(page);
    await choose(page);
    await f(page, "next").click();
    await send(page);
    await expect.poll(async () => (await called(page, "reading_admin_bind_upload")).length).toBe(1);
    expect(uploads.length).toBe(0);
    expect((await called(page, "reading_admin_submit"))[0].p_cover_url).toBe(null);
    expect(await called(page, "reading_admin_update_digital")).toEqual([]);
  });

  test("sending a book again: the new crop replaces the old cover, but not on a public book", async ({ page }) => {
    const uploads = await start(page, { submit: { cover: "https://www.kutadgubilik.com/__r2/book-covers/reading-crop/p2s0-0000000000000000-aaaaaaaa.jpg" } });
    await choose(page);
    await f(page, "next").click();
    // nothing cropped this time, and the old crop was cut from another file: the page cover shows again
    await send(page);
    await expect.poll(async () => (await called(page, "reading_admin_update_digital")).map((a) => a.p_cover_url)).toEqual([null]);
    expect(uploads.length).toBe(0);
  });

  test("a public book's cover is not changed by uploading it again", async ({ page }) => {
    const uploads = await start(page, { submit: { audience: "public", cover: "https://www.kutadgubilik.com/favicon.ico" } });
    await choose(page);
    await f(page, "next").click();
    await f(page, "cropcover").click();
    await ready(page);
    await dialog(page).getByRole("button", { name: "ساقلاش" }).click();
    await send(page);
    await expect.poll(async () => (await called(page, "reading_admin_bind_upload")).length).toBe(1);
    expect(uploads.length).toBe(1);
    expect(await called(page, "reading_admin_update_digital")).toEqual([]);
  });

  test("if the cover cannot be uploaded, nothing is created and the owner can cancel", async ({ page }) => {
    await start(page, { uploadFails: true });
    await choose(page);
    await f(page, "next").click();
    await f(page, "cropcover").click();
    await ready(page);
    await dialog(page).getByRole("button", { name: "ساقلاش" }).click();
    await send(page);
    const card = page.locator("#readingFlow [data-rf-outbox]");
    await expect(card).toContainText("كېسىلگەن مۇقاۋا يوللانمىدى");
    await expect(card.locator('[data-rf="cancel"]')).toBeVisible();
    expect(await called(page, "reading_admin_submit")).toEqual([]);
  });

  test("another cover page drops the crop; a shop book offers no crop", async ({ page }) => {
    await start(page, { catalog: [{ id: 7, title: "My New Book", author: "ئاپتور", image_url: "/favicon.ico" }] });
    await choose(page);
    const tile = await openFromPicker(page);
    await dialog(page).getByRole("button", { name: "ساقلاش" }).click();
    await expect(tile.locator(".rp-mark")).toHaveText("مۇقاۋا · كېسىلدى · چىقىرىۋېتىلدى");
    const tiles = page.locator('#readingFlow [data-rp="grid"] .rp-tile');
    await tiles.nth(1).locator('[data-rp="cover"]').click();
    await expect(tiles.nth(0).locator(".rp-mark")).toHaveText("");
    await expect(tiles.nth(1).locator(".rp-mark")).toHaveText("مۇقاۋا · چىقىرىۋېتىلدى");
    await expect.poll(() => picture(tiles.nth(0).locator("img"))).toBeGreaterThan(0.65);
    await expect(tiles.nth(1).locator('[data-rp="crop"]')).toBeVisible();
    await expect(tiles.nth(0).locator('[data-rp="crop"]')).toBeHidden();
    await page.locator('#readingFlow [data-rp="pdone"]').click();
    await f(page, "next").click();
    await expect(f(page, "cropcover")).toBeVisible();
    await page.locator('#readingFlow [data-rf="pick"]').first().click();
    await expect(f(page, "cropcover")).toBeHidden();
    await f(page, "owncover").check();
    await expect(f(page, "cropcover")).toBeHidden();
  });

  test("on a phone the crop screen fits, buttons and all", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await start(page);
    await choose(page);
    await f(page, "next").click();
    await f(page, "cropcover").click();
    await ready(page);
    close(await frameRect(page), COVER);
    for (const name of ["ساقلاش", "بىكار قىلىش", "ئەسلىگە قايتۇرۇش"]) await expect(dialog(page).getByRole("button", { name, exact: true })).toBeInViewport();
    const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
    expect(o.s).toBeLessThanOrEqual(o.c + 1);
    await page.screenshot({ path: process.env.CROP_SHOT || "test-results/cover-crop-phone.png" });
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  });
});

test.describe("new admin: looking at the cover large", () => {
  test.use({ viewport: { width: 1100, height: 800 } });

  test("step 3: a tap opens the cover as large as it is stored, the cropped one after «كېسىش», and closing changes nothing", async ({ page }) => {
    await start(page);
    await choose(page);
    await f(page, "next").click();
    const shown = f(page, "coverimg");
    const view = page.locator(".rf-zoomview");
    const size = () => view.locator("img").evaluate((img) => (img.complete && img.naturalWidth ? { w: img.naturalWidth, h: img.naturalHeight } : null));
    await expect(f(page, "zoomcover")).toHaveCSS("cursor", "zoom-in");
    await expect.poll(() => picture(shown)).toBeGreaterThan(0.6);
    // the small picture keeps its size inside the tap target
    expect((await shown.boundingBox()).width).toBeGreaterThan(125);
    await shown.click();
    // drawn again from the page, not the small picture blown up
    await expect.poll(async () => Math.max(...Object.values((await size()) || { w: 0 }))).toBeGreaterThan(900);
    expect((await size()).w / (await size()).h).toBeCloseTo(500 / 750, 2);
    const box = await view.locator("img").boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(800);
    await view.locator(".rf-zoomx").click();
    await expect(view).toHaveCount(0);
    await f(page, "cropcover").click();
    await ready(page);
    await dialog(page).getByRole("button", { name: "ساقلاش" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => picture(shown)).toBeLessThan(0.6);
    await shown.click();
    await expect.poll(async () => { const s = await size(); return s ? Math.round((s.w / s.h) * 100) : 0; }).toBe(Math.round((400 / 690) * 100));
    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect(shown).toBeVisible();
    await expect.poll(() => picture(shown)).toBeLessThan(0.6);
  });
});

test.describe("new admin: the list follows a book just sent", () => {
  test.use({ viewport: { width: 1100, height: 800 } });

  test("after sending, the list shows the page that holds the new book", async ({ page }) => {
    const row = (i) => progress({ editionId: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"), title: "Book " + i });
    const books = Array.from({ length: 25 }, (x, i) => (i === 22 ? progress() : row(i + 1)));
    await start(page, { books });
    const current = page.locator('#readingQueue .rf-pager [aria-current="page"]');
    await expect(current).toHaveText("1");
    await choose(page);
    await f(page, "next").click();
    await send(page);
    await expect(current).toHaveText("2");
    await expect(page.locator('#readingQueue li[data-edition="' + EDITION + '"]')).toBeVisible();
  });
});

test.describe("new admin: a square children's book", () => {
  test.use({ viewport: { width: 1100, height: 800 } });

  test("its pages are not cut in two and its cover can be cropped and sent square", async ({ page }) => {
    const uploads = await start(page);
    // scanned a little wider than tall: still one page each
    await f(page, "file").setInputFiles({ name: "My_New_Book.pdf", mimeType: "application/pdf", buffer: makeSquare(3, 606, 600) });
    await expect(page.locator('#readingFlow [data-rp="summary"]')).toContainText("3 بەت");
    await expect(f(page, "next")).toBeEnabled();
    await expect(page.locator('#readingFlow [data-rp="splitbox"]')).toBeHidden();
    const tile = await openFromPicker(page);
    await expect(dialog(page).getByRole("button", { name: "بىكار قىلىش" })).toBeVisible();
    // the frame can be set to the whole square page
    await drag(page, 0, 0, -900, -900);
    await drag(page, 1, 1, 900, 900);
    close(await frameRect(page), [0, 0, 1, 1], 0.004);
    await drag(page, 0, 0.5, 12, 0);
    await drag(page, 1, 0.5, -12, 0);
    await dialog(page).getByRole("button", { name: "ساقلاش" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => picture(tile.locator("img"))).toBeGreaterThan(0.9);
    await page.locator('#readingFlow [data-rp="pdone"]').click();
    await f(page, "next").click();
    await send(page);
    await expect.poll(() => uploads.length).toBeGreaterThan(0);
    const size = jpegSize(uploads[0].body);
    expect(Math.abs(size.width / size.height - 1)).toBeLessThan(0.08);
  });
});
