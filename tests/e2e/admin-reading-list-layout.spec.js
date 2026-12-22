const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// Each reading book shows cover, full title (up to two lines) and author first, then the badges, then the buttons.
const LONG = "ئۇيغۇر خەتتاتلىق قامۇسى ۋە ئۇنىڭ تارىخىي تەرەققىياتى";
const books = [{ ...BOOKS[0], title: LONG, author: "مۇھەممەد تۇرسۇن", locked: true }, BOOKS[1]];

for (const width of [320, 375, 430, 1280]) {
  test(`reading list row at ${width}px: title, author, badges, buttons`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installAdmin(page, { books });
    await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
    const row = page.locator("#readingQueue .rf-item").first();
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
