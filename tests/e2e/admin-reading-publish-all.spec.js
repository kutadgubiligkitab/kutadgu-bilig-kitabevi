const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// «ھەممىسىنى ئېلان قىلىش» publishes every book that is prepared and kept from customers, and nothing else.
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const V = BOOKS[1].version;
const ready = (n, more) => Object.assign({}, BOOKS[1], { editionId: id(n), title: "تەييار " + n, version: { ...V, id: "v-" + n } }, more);
const OTHERS = [
  { ...BOOKS[0], editionId: id(20), title: "ئوچۇق كىتاب" },
  ready(21, { title: "ئۆچرەتتە", published: false, status: "draft", version: { id: "v-21", status: "queued", verified: false, isPublished: false } }),
  ready(22, { title: "تەييارلىنىۋاتىدۇ", published: false, status: "draft", version: { id: "v-22", status: "preparing", verified: false, isPublished: false } }),
  ready(23, { title: "مەغلۇپ بولغان", published: false, status: "draft", version: { id: "v-23", status: "failed", verified: false, isPublished: false } }),
  ready(24, { title: "يوشۇرۇلغان", published: false, status: "hidden" }),
  ready(25, { title: "ئىجازەتسىز", permissionConfirmed: false }),
  { ...BOOKS[0], editionId: id(26), title: "يېڭى نەشرى", version: { ...BOOKS[0].version, id: "v-26", isPublished: false } }
];
const LABEL = "ھەممىسىنى ئېلان قىلىش";

const button = (page) => page.locator("#readingQueue .rf-bulk button");
const dialog = (page) => page.locator("#knDialog");

// Publishing a book makes it public, as the server would. `fail` names books the server refuses.
async function start(page, books, fail = []) {
  const asked = [];
  let release = null;
  const gate = { hold() { this.wait = new Promise((r) => { release = r; }); }, open() { this.wait = null; release(); }, wait: null };
  await installAdmin(page, { books, catalog: [] });
  await page.route("**/api/reading/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/api/reading/admin/publish/**", async (route) => {
    const edition = route.request().url().split("/").pop();
    asked.push({ edition, body: route.request().postDataJSON() });
    if (gate.wait) await gate.wait;
    if (fail.includes(edition)) return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "publish_busy" }) });
    await page.evaluate((e) => { window.__reading.books = window.__reading.books.map((b) => b.editionId === e ? Object.assign({}, b, { audience: "public" }) : b); }, edition);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item").first()).toBeVisible();
  return { asked, gate };
}

test("no button when no book is ready and hidden", async ({ page }) => {
  await start(page, OTHERS);
  await expect(page.locator("#readingQueue .rf-total")).toHaveText("جەمئىي 7 كىتاب");
  await expect(button(page)).toHaveCount(0);
});

test("small, at the left end of the count line; «بىكار قىلىش» changes nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { asked } = await start(page, [ready(1), ready(2), ...OTHERS]);
  await expect(button(page)).toHaveText(LABEL);
  const total = await page.locator("#readingQueue .rf-total").boundingBox();
  const box = await button(page).boundingBox();
  const line = await page.locator("#readingQueue .rf-totalrow").boundingBox();
  expect(box.x + box.width).toBeLessThan(total.x);
  expect(box.x - line.x).toBeLessThanOrEqual(1);
  expect(Math.abs((box.y + box.height / 2) - (total.y + total.height / 2))).toBeLessThanOrEqual(3);
  expect(box.height).toBeLessThanOrEqual(34);
  await button(page).click();
  await expect(page.locator("#knDialogTitle")).toHaveText("2 كىتاب ئېلان قىلىنامدۇ؟");
  await expect(page.locator("#knDialogActions button")).toHaveText(["ئېلان قىلىش", "بىكار قىلىش"]);
  await page.locator("#knDialogActions button", { hasText: "بىكار قىلىش" }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(button(page)).toBeEnabled();
  expect(asked).toEqual([]);
  // every ready book keeps its own button
  await expect(page.locator('#readingQueue li[data-edition="' + id(1) + '"] [data-row="publish"]')).toHaveText("ئېلان قىلىش");
});

test("publishes exactly the ready books, one by one, and names the ones that failed", async ({ page }) => {
  const { asked, gate } = await start(page, [ready(1), ready(2), ready(3), ...OTHERS], [id(2)]);
  // a search does not narrow what the button publishes
  await page.locator("#readingQueue [data-search]").fill("ئوچۇق");
  await expect(page.locator("#readingQueue .rf-total")).toHaveText("تېپىلدى: 1");
  await button(page).click();
  await expect(page.locator("#knDialogTitle")).toHaveText("3 كىتاب ئېلان قىلىنامدۇ؟");
  gate.hold();
  await page.locator("#knDialogActions button", { hasText: "ئېلان قىلىش" }).click();
  await expect(button(page)).toBeDisabled();
  await expect(page.locator("#readingQueue .rf-bulk small")).toContainText("0 / 3");
  gate.open();
  await expect(page.locator("#readingQueue .rf-bulkfail li")).toHaveCount(1);
  await expect(page.locator("#readingQueue .rf-bulkfail li strong")).toHaveText("تەييار 2");
  expect(asked.map((a) => a.edition)).toEqual([id(1), id(2), id(3)]);
  expect(asked[0].body).toEqual({ confirm: true, versionId: "v-1" });
  // the one that failed is still ready, so the button stays for it
  await expect(button(page)).toBeEnabled();
  await expect(page.locator("#readingQueue .rf-bulk small")).toHaveCount(0);
  await button(page).click();
  await expect(page.locator("#knDialogTitle")).toHaveText("1 كىتاب ئېلان قىلىنامدۇ؟");
  await page.locator("#knDialogActions button", { hasText: "بىكار قىلىش" }).click();
  await page.locator('#readingQueue .rf-bulkfail [data-bulk="close"]').click();
  await expect(page.locator("#readingQueue .rf-bulkfail")).toHaveCount(0);
});

test("the button goes once all are published; a book hidden since the question is passed over", async ({ page }) => {
  const { asked } = await start(page, [ready(1), ready(2)]);
  await button(page).click();
  await expect(page.locator("#knDialogTitle")).toHaveText("2 كىتاب ئېلان قىلىنامدۇ؟");
  await page.evaluate((e) => { window.__reading.books = window.__reading.books.map((b) => b.editionId === e ? Object.assign({}, b, { published: false, status: "hidden" }) : b); }, id(2));
  await page.locator("#knDialogActions button", { hasText: "ئېلان قىلىش" }).click();
  await expect(button(page)).toHaveCount(0);
  await expect(page.locator("#readingQueue .rf-bulkfail")).toHaveCount(0);
  expect(asked.map((a) => a.edition)).toEqual([id(1)]);
});
