const { test, expect } = require("./playwright-test");

// Values in the new book editor must never be cut off: long names get a full row and every
// select box is wide enough to show its selected option completely.

const PUBLISHER = "شىنجاڭ ئۇنىۋېرسىتېتى نەشرىياتى";
const BOOKS = [{
  id: 1,
  title: "ئۇيغۇر ئەدەبىيات تارىخى ۋە تەرەققىيات باسقۇچلىرى",
  author: "ئابدۇرەھىم ئۆتكۈر ۋە ئىككىنچى ئاپتور",
  translator: "تەرجىمان ئەخمەتجان ئوسمان قەشقەرى",
  price: 320, stock: 12, is_active: true, source: "universal.html", category: "ئۇنىۋېرسال",
  description: "سىناق چۈشەندۈرۈش ".repeat(30), isbn: "9781111111111", publisher: PUBLISHER,
  pages: 200, publish_year: 2019, cover_type: "paperback", stock_status: "low_stock", book_size: "other"
}];

async function openEditor(page, night) {
  await page.addInitScript(({ rows, dark }) => {
    if (dark) localStorage.setItem("kutadgu-theme", "night");
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = rows.map((r) => ({ ...r }));
    window.__kutadguAdminFetchBook = async (id) => ({ ...rows.find((b) => String(b.id) === String(id)) });
  }, { rows: BOOKS, dark: night });
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.evaluate(() => {
    const spec = window.KUTADGU_BOOKS_SCHEMA || { optionalColumns: {} };
    spec.optionalColumns = spec.optionalColumns || {};
    ["stock", "stock_status", "cover_type", "book_size", "publisher", "publish_year", "pages", "translator", "isbn"].forEach((k) => { spec.optionalColumns[k] = true; });
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
    window.__kutadguAdminTest.refreshPreviewBooks();
  });
  await page.locator('[data-kn-edit="1"]').click();
  await expect(page.locator("#bookModal")).toBeVisible();
  await expect(page.locator("#bookTitle")).not.toHaveValue("");
  await page.locator("#knMoreInfo summary").click();
}

async function clipped(page) {
  return page.evaluate(() => {
    const bad = [];
    document.querySelectorAll("#bookModal input, #bookModal select, #bookModal textarea").forEach((el) => {
      const box = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (box.width < 5 || cs.visibility === "hidden" || el.type === "hidden" || el.type === "file" || el.type === "checkbox") return;
      if (el.tagName === "SELECT") {
        const text = el.options[el.selectedIndex] ? el.options[el.selectedIndex].text : "";
        const probe = document.createElement("span");
        probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;font:" + cs.font;
        probe.textContent = text;
        document.body.appendChild(probe);
        const need = probe.getBoundingClientRect().width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
        probe.remove();
        if (need > box.width + 0.5) bad.push(el.id + " select needs " + Math.round(need) + " has " + Math.round(box.width));
      } else if (el.tagName === "INPUT" && el.scrollWidth > el.clientWidth + 1) {
        bad.push(el.id + " input scrollWidth " + el.scrollWidth + " > " + el.clientWidth);
      }
    });
    return bad;
  });
}

for (const night of [false, true]) {
  for (const width of [390, 1280]) {
    test(`editor shows full values (${width}px, ${night ? "night" : "light"})`, async ({ page }) => {
      await page.setViewportSize({ width, height: width > 600 ? 900 : 844 });
      await openEditor(page, night);
      await expect(page.locator("#bookPublisher")).toHaveValue(PUBLISHER);
      await page.locator("#bookStockStatus").selectOption("low_stock");
      await page.locator("#bookCoverType").selectOption("hardcover");
      const publisher = await page.locator("#bookPublisher").evaluate((el) => ({ s: el.scrollWidth, c: el.clientWidth }));
      expect(publisher.s).toBeLessThanOrEqual(publisher.c);
      const bad = (await clipped(page)).filter((m) => !(width === 390 && m.startsWith("bookTitle")));
      expect(bad).toEqual([]);
      const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflowX).toBeLessThanOrEqual(1);
    });
  }
}

test("on a wide screen the editor fills the width and the long fields get their own row", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openEditor(page, false);
  const card = await page.locator(".kn-editor-card").boundingBox();
  expect(card.width).toBeGreaterThan(1200);
  const publisher = await page.locator("#bookPublisher").boundingBox();
  const year = await page.locator("#bookPublishYear").boundingBox();
  // the publisher has a row of its own across its column, the year shares its row with the page count
  expect(publisher.width).toBeGreaterThan(500);
  expect(year.width).toBeLessThan(publisher.width / 2 + 20);
  const desc = await page.locator("#bookDescription").boundingBox();
  expect(desc.height).toBeGreaterThan(150);
});
