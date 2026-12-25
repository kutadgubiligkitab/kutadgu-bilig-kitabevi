const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// On a phone each reading book shows cover, full title (up to two lines) and author first, then the badges, then
// the buttons. On a wide screen the book
// is on the right, its badges on the left, and every button stands on one line under them.
const LONG = "ئۇيغۇر خەتتاتلىق قامۇسى ۋە ئۇنىڭ تارىخىي تەرەققىياتى";
const books = [{ ...BOOKS[0], title: LONG, author: "مۇھەممەد تۇرسۇن", locked: true }, BOOKS[1]];

for (const width of [320, 375, 430]) {
  test(`reading list row at ${width}px: title, author, badges, buttons`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installAdmin(page, { books });
    await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
    const row = page.locator('#readingQueue li[data-edition="' + books[0].editionId + '"]');
    await expect(row.locator(".rf-item-text strong")).toHaveText(LONG);
    await expect(row.locator(".rf-item-chips .rf-chip")).toHaveCount(4);
    const m = await row.evaluate((li) => {
      const box = (s) => li.querySelector(s).getBoundingClientRect();
      const title = li.querySelector(".rf-item-text strong");
      const lineHeight = parseFloat(getComputedStyle(title).lineHeight);
      return {
        cover: box(".rf-thumb"), title: box(".rf-item-text strong"), author: box(".rf-item-text small"),
        chips: box(".rf-item-chips"), actions: box(".rf-item-actions"), row: li.getBoundingClientRect(),
        lines: Math.round(box(".rf-item-text strong").height / lineHeight),
        wraps: getComputedStyle(title).whiteSpace,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    });
    expect(m.wraps).toBe("normal");
    expect(m.lines).toBeLessThanOrEqual(2);
    // the title has the whole row except the cover
    expect(m.title.width).toBeGreaterThan(m.row.width - m.cover.width - 24);
    expect(m.author.top).toBeGreaterThanOrEqual(m.title.bottom - 1);
    expect(m.chips.top).toBeGreaterThanOrEqual(Math.max(m.author.bottom, m.cover.bottom) - 1);
    expect(m.actions.top).toBeGreaterThanOrEqual(m.chips.bottom - 1);
    expect(m.chips.width).toBeGreaterThan(m.row.width - 2);
    expect(m.overflow).toBeLessThanOrEqual(1);
  });
}

for (const theme of ["day", "night"]) {
  test(`reading list on a wide screen, ${theme}: book on the right, one line of buttons under it, short rows`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript((value) => localStorage.setItem("kutadgu-theme", value), theme);
    await installAdmin(page, { books });
    await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
    const rows = page.locator("#readingQueue .rf-item");
    await expect(page.locator('#readingQueue li[data-edition="' + books[0].editionId + '"] .rf-chip')).toHaveCount(4);
    const all = await rows.evaluateAll((items) => items.map((li) => {
      const box = (s) => li.querySelector(s).getBoundingClientRect();
      const del = getComputedStyle(li.querySelector(".rf-del"));
      return {
        cover: box(".rf-thumb"), text: box(".rf-item-text"), chips: box(".rf-item-chips"), actions: box(".rf-item-actions"),
        note: box(".rf-lock-note"), lock: box('[data-row="lock"]'), height: li.getBoundingClientRect().height, del: del.backgroundColor,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    }));
    for (const m of all) {
      expect(m.cover.left).toBeGreaterThanOrEqual(m.text.right - 1);
      expect(m.chips.right).toBeLessThanOrEqual(m.text.left + 1);
      expect(m.actions.top).toBeGreaterThanOrEqual(Math.max(m.text.bottom, m.chips.bottom) - 1);
      // the note and the lock button share one line
      expect(Math.abs((m.note.top + m.note.height / 2) - (m.lock.top + m.lock.height / 2))).toBeLessThan(3);
      expect(m.height).toBeLessThan(120);
      // an outline, not a solid red button
      expect(m.del).toBe("rgba(0, 0, 0, 0)");
      expect(m.overflow).toBeLessThanOrEqual(1);
    }
  });
}

test("a shop book's row shows the shop cover; the edition's own cover stays only without one", async ({ page }) => {
  const rows = [
    { ...BOOKS[0], bookId: 690, cover: "https://www.kutadgubilik.com/pdf-page.webp" },
    { ...BOOKS[1], bookId: 691, cover: "https://www.kutadgubilik.com/pdf-only.webp" }
  ];
  await installAdmin(page, { books: rows, catalog: [{ id: 690, image_url: "https://www.kutadgubilik.com/shop-690.webp" }, { id: 691, image_url: "" }] });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  const thumb = (row) => page.locator('#readingQueue li[data-edition="' + row.editionId + '"] img.rf-thumb');
  await expect(thumb(rows[0])).toHaveAttribute("src", /shop-690\.webp/);
  await expect(thumb(rows[1])).toHaveAttribute("src", /pdf-only\.webp/);
});
