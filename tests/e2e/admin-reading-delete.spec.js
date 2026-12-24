const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// Deleting any reading book, the large cover view and the compact row buttons.
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const book = (n, title, extra) => Object.assign({}, BOOKS[1], { editionId: n.repeat(8) + "-" + n.repeat(4) + "-4" + n.repeat(3) + "-8" + n.repeat(3) + "-" + n.repeat(12), kind: "digital", bookId: null, title }, extra || {});
const PUBLIC = book("3", "ئوچۇق ئەسەر", { audience: "public", published: true, status: "published", cover: "/assets/test-cover.png" });
const HIDDEN = book("4", "يوشۇرۇلغان ئەسەر", { audience: "public", published: false, status: "hidden", cover: null });
const BROKEN = book("5", "مۇقاۋىسى بۇزۇق", { cover: "/assets/no-such-cover.png" });

async function start(page, options) {
  const o = options || {};
  const calls = [];
  await installAdmin(page, { books: o.books || [PUBLIC, HIDDEN, BROKEN], catalog: [] });
  await page.route("**/api/reading/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/assets/test-cover.png", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from(PIXEL.split(",")[1], "base64") }));
  await page.route("**/assets/no-such-cover.png", (route) => route.fulfill({ status: 404, body: "" }));
  await page.route("**/api/reading/admin/delete/**", async (route) => {
    const request = route.request();
    calls.push({ url: request.url(), body: request.postDataJSON() });
    const reply = o.reply || { status: 200, body: { ok: true } };
    if (reply.status === 200 || reply.body.code === "storage_cleanup_incomplete") {
      const id = request.url().split("/").pop();
      await page.evaluate((gone) => { window.__reading.books = window.__reading.books.filter((b) => b.editionId !== gone); }, id);
    }
    await route.fulfill({ status: reply.status, contentType: "application/json", body: JSON.stringify(reply.body) });
  });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item").first()).toBeVisible();
  return calls;
}
const row = (page, p) => page.locator('#readingQueue li[data-edition="' + p.editionId + '"]');
const dialog = (page) => page.locator(".rl");

test("every book has «ئۆچۈرۈش», and «بىكار قىلىش» in the red warning deletes nothing", async ({ page }) => {
  const calls = await start(page);
  for (const p of [PUBLIC, HIDDEN, BROKEN]) await expect(row(page, p).locator('[data-row="delete"]')).toHaveText("ئۆچۈرۈش");
  await row(page, PUBLIC).locator('[data-row="delete"]').click();
  await expect(dialog(page).locator("h3")).toHaveText("راستىنلا ئۆچۈرەمسىز؟");
  await expect(dialog(page)).toContainText("بۇ كىتاب ئوقۇرمەنلەردىن دەرھال يوقايدۇ، قايتۇرغىلى بولمايدۇ.");
  await expect(dialog(page)).toContainText("ئوچۇق ئەسەر");
  await expect(dialog(page).locator('[data-rl="ok"]')).toHaveClass(/kn-btn-danger/);
  await expect(dialog(page).locator('[data-rl="cancel"]')).toHaveText("بىكار قىلىش");
  await dialog(page).locator('[data-rl="cancel"]').click();
  await expect(dialog(page)).toHaveCount(0);
  await row(page, PUBLIC).locator('[data-row="delete"]').click();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(calls).toEqual([]);
  await expect(row(page, PUBLIC)).toBeVisible();
});

test("confirming deletes a published book and a hidden one, and the line disappears", async ({ page }) => {
  const calls = await start(page);
  for (const p of [PUBLIC, HIDDEN]) {
    await row(page, p).locator('[data-row="delete"]').click();
    await dialog(page).locator('[data-rl="ok"]').click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page, p)).toHaveCount(0);
  }
  expect(calls.map((c) => c.url.split("/").pop())).toEqual([PUBLIC.editionId, HIDDEN.editionId]);
  expect(calls[0].body).toEqual({ confirm: true });
  await expect(page.locator("#readingQueue .rf-listmsg")).toHaveText("ئەسەر ئۆچۈرۈلدى.");
});

test("a refused delete keeps the book and says why; leftover files count as deleted", async ({ page }) => {
  await start(page, { reply: { status: 409, body: { code: "publish_busy" } } });
  await row(page, PUBLIC).locator('[data-row="delete"]').click();
  await dialog(page).locator('[data-rl="ok"]').click();
  await expect(dialog(page).locator(".rl-status")).toContainText("بىر نەچچە مىنۇت");
  await dialog(page).locator('[data-rl="cancel"]').click();
  await expect(row(page, PUBLIC)).toBeVisible();
});

test("files left behind: the book is gone and the message says they are cleared later", async ({ page }) => {
  await start(page, { reply: { status: 502, body: { code: "storage_cleanup_incomplete" } } });
  await row(page, HIDDEN).locator('[data-row="delete"]').click();
  await dialog(page).locator('[data-rl="ok"]').click();
  await expect(row(page, HIDDEN)).toHaveCount(0);
  await expect(page.locator("#readingQueue .rf-listmsg")).toContainText("كېيىن ئاپتوماتىك");
});

test("a list cover opens large and closes by X, the dark ground or Esc; a broken cover is an empty box", async ({ page }) => {
  await start(page);
  await expect(row(page, BROKEN).locator("span.rf-nocover")).toHaveCount(1);
  await expect(row(page, BROKEN).locator("img")).toHaveCount(0);
  await expect(row(page, HIDDEN).locator("span.rf-nocover")).toHaveCount(1);
  const open = row(page, PUBLIC).locator(".rf-zoom");
  await expect(open).toHaveCSS("cursor", "zoom-in");
  // the tap target adds nothing around the small picture
  expect((await open.locator("img").boundingBox()).width).toBeGreaterThanOrEqual(30);
  expect((await open.boundingBox()).width).toBeCloseTo((await open.locator("img").boundingBox()).width, 0);
  const view = page.locator(".rf-zoomview");
  await open.click();
  await expect(view.locator("img")).toHaveAttribute("src", "/assets/test-cover.png");
  await view.locator(".rf-zoomx").click();
  await expect(view).toHaveCount(0);
  await open.click();
  await view.click({ position: { x: 5, y: 200 } });
  await expect(view).toHaveCount(0);
  await open.click();
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
});

for (const width of [1100, 1440]) {
  test(`at ${width}px the row buttons stand on one line, «ئۆچۈرۈش» last`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const linked = book("6", "دۇكانغا باغلانغان ئۇزۇن ناملىق ئەسەر", { audience: "public", published: true, status: "published", bookId: 7 });
    await start(page, { books: [PUBLIC, linked, HIDDEN] });
    for (const p of [PUBLIC, linked, HIDDEN]) {
      const boxes = await row(page, p).locator(".rf-item-actions button").evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(); return { mid: Math.round(r.top + r.height / 2), h: r.height, x: r.left }; }));
      expect(new Set(boxes.map((b) => b.mid)).size, p.title).toBe(1);
      const del = await row(page, p).locator(".rf-del").boundingBox();
      expect(del.x).toBeLessThanOrEqual(Math.min(...boxes.map((b) => b.x)) + 1);
      const fits = await row(page, p).locator(".rf-item-actions").evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
      expect(fits, "nothing is scrolled out of sight").toBe(true);
    }
  });
}

test("on a phone the buttons stand on one line, stay at least 36px tall and nothing sticks out", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await start(page);
  const heights = await row(page, PUBLIC).locator(".rf-item-actions button").evaluateAll((all) => all.map((b) => b.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(36);
  const mids = await row(page, PUBLIC).locator(".rf-item-actions button").evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(); return Math.round(r.top + r.height / 2); }));
  expect(new Set(mids).size, "never a second line").toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
