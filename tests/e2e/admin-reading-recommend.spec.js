const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// «تەۋسىيە» is an on and off switch on every row of the reading list. The rows stay one line of buttons on a desktop.
const V = BOOKS[0].version;
const id = (n) => n + "3333333-3333-4333-8333-333333333333";
const books = [
  { ...BOOKS[0] },
  // the fullest row: a new version waiting, the rights tick still missing, a book that can be linked
  { ...BOOKS[0], editionId: id(3), title: "يېڭى نەشرى كۈتۈۋاتقان كىتاب", permissionConfirmed: false, version: { ...V, isPublished: false }, kind: "digital" },
  { ...BOOKS[0], editionId: id(4), title: "دۇكانغا باغلانغان كىتاب", kind: "digital", bookId: 7, locked: true },
  { ...BOOKS[1], editionId: id(5), title: "سىناق", kind: "digital" }
];
const open = async (page, answers) => {
  await installAdmin(page, { books, answers });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(4);
};
const calls = (page) => page.evaluate(() => window.__calls.filter((c) => c.name === "reading_admin_recommend_set").map((c) => c.args));
const row = (page, editionId) => page.locator('#readingQueue li[data-edition="' + editionId + '"]');

test("the switch shows what is recommended and turns it on and off", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page, { reading_admin_recommended: [BOOKS[0].editionId] });
  await expect(page.locator("#readingQueue .rf-rec")).toHaveCount(4);
  const on = row(page, BOOKS[0].editionId).locator(".rf-rec"), off = row(page, id(5)).locator(".rf-rec");
  await expect(on).toHaveAttribute("aria-pressed", "true");
  await expect(off).toHaveAttribute("aria-pressed", "false");
  await expect(on).toHaveText("تەۋسىيە");
  await off.click();
  await expect.poll(() => calls(page)).toEqual([{ p_edition_id: id(5), p_on: true }]);
  await row(page, BOOKS[0].editionId).locator(".rf-rec").click();
  await expect.poll(async () => (await calls(page)).at(-1)).toEqual({ p_edition_id: BOOKS[0].editionId, p_on: false });
});

test("when the recommended list cannot be read, the switch is left out and the rows still work", async ({ page }) => {
  await installAdmin(page, { books });
  await page.addInitScript(() => { window.__reading.errors = { reading_admin_recommended: { message: "missing", code: "PGRST202" } }; });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(4);
  await expect(page.locator("#readingQueue .rf-rec")).toHaveCount(0);
  await expect(page.locator('#readingQueue [data-row="delete"]')).toHaveCount(4);
});

for (const width of [1100, 1280, 1440]) {
  test(`every row's buttons stand on one line at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, { reading_admin_recommended: [BOOKS[0].editionId] });
    await expect(page.locator("#readingQueue .rf-rec")).toHaveCount(4);
    const rows = await page.locator("#readingQueue .rf-item-actions").evaluateAll((all) => all.map((a) => {
      const boxes = [...a.querySelectorAll("button,[data-row='lock-note']")].map((b) => b.getBoundingClientRect());
      const mids = boxes.map((b) => b.top + b.height / 2);
      const overlap = boxes.some((x, i) => boxes.some((y, j) => i < j && x.left < y.right - 1 && y.left < x.right - 1));
      return { spread: Math.max(...mids) - Math.min(...mids), hidden: a.scrollWidth - a.clientWidth, overlap };
    }));
    for (const r of rows) {
      expect(r.spread).toBeLessThan(3);
      expect(r.hidden).toBeLessThanOrEqual(1);
      expect(r.overlap).toBe(false);
    }
  });
}
