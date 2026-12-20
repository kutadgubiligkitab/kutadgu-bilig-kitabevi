const { test, expect } = require("./playwright-test");

// Bulk price screen of the new admin: choose books, preview the new prices. Nothing is saved here.

const P1 = "شىنجاڭ گۈزەل سەنئەت - فوتو سۈرەت نەشرىياتى";
const P2 = "شىنجاڭ ياشلار - ئۆسمۈرلەر نەشرىياتى";
const mk = (id, title, price, o) => ({
  id, title, author: "ئاپتور", price, original_price: price, is_active: true, source: "universal.html", category: "ئۇنىۋېرسال",
  cover_type: "paperback", book_size: "A5", is_color_print: false, publisher: P1, ...o
});
const BOOKS = [
  mk(1, "بىرىنچى كىتاب", 143.45, { is_color_print: true }),
  mk(2, "ئىككىنچى كىتاب", 220, { cover_type: "hardcover", book_size: "B5", publisher: P2 + "،" + P1, source: "history.html", category: "تارىخ" }),
  mk(3, "ئۈچىنچى كىتاب", 328.75, { is_active: false, cover_type: null, book_size: null, publisher: "" }),
  mk(4, "تۆتىنچى كىتاب ئۇزۇن ئىسىملىك شىنجاڭ", 0.05, { publisher: P2 })
];

async function open(page, night) {
  const writes = [];
  await page.addInitScript(({ rows, dark }) => {
    if (dark) localStorage.setItem("kutadgu-theme", "night");
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = rows.map((r) => ({ ...r }));
    window.__kutadguPriceBooks = rows.map((r) => ({ ...r }));
  }, { rows: BOOKS, dark: !!night });
  page.on("request", (r) => { if (/rpc\/apply_book_price_batch|rest\/v1\/books/.test(r.url()) && r.method() !== "GET") writes.push(r.url()); });
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.locator("#knPriceBtn").click();
  await expect(page.locator("#knPrice")).toBeVisible();
  await expect(page.locator("#knPrCount")).toContainText("4");
  return writes;
}

test("filters combine and show counts, publisher matches books with two publishers", async ({ page }) => {
  await open(page);
  await page.selectOption("#knPrPublisher", P1);
  await expect(page.locator("#knPrCount b")).toHaveText("2");
  await page.selectOption("#knPrCover", "paperback");
  await expect(page.locator("#knPrCount b")).toHaveText("1");
  await page.selectOption("#knPrColor", "yes");
  await expect(page.locator("#knPrCount b")).toHaveText("1");
  await page.selectOption("#knPrColor", "no");
  await expect(page.locator("#knPrCount b")).toHaveText("0");
  await page.selectOption("#knPrCover", "");
  await page.selectOption("#knPrColor", "");
  await page.selectOption("#knPrPublisher", P2);
  await expect(page.locator("#knPrCount b")).toHaveText("2");
  await page.selectOption("#knPrPublisher", "");
  await page.selectOption("#knPrVis", "hidden");
  await expect(page.locator("#knPrCount b")).toHaveText("1");
});

test("preview rounds to the kuruş, fixed amount follows direction, nothing is written", async ({ page }) => {
  const writes = await open(page);
  await page.selectOption("#knPrSource", "universal.html");
  await page.selectOption("#knPrVis", "visible");
  await page.fill("#knPrPercent", "10");
  const rows = page.locator(".kn-pr-row");
  await expect(rows.first()).toContainText("143,45 ₺");
  await expect(rows.first()).toContainText("157,80 ₺");
  await page.fill("#knPrFixed", "20");
  await expect(rows.first()).toContainText("177,80 ₺");
  await page.click('[data-pr-dir="down"]');
  await expect(rows.first()).toContainText("143,45 ₺");
  await expect(rows.first()).toContainText("109,11 ₺");
  expect(writes).toEqual([]);
  await expect(page.locator("#knPrice [id*='Save'],#knPrice [data-pr-save]")).toHaveCount(0);
});

test("zero or negative results are listed and block", async ({ page }) => {
  await open(page);
  await page.fill("#knPrFixed", "1");
  await page.click('[data-pr-dir="down"]');
  await expect(page.locator(".kn-pr-block")).toBeVisible();
  await expect(page.locator(".kn-pr-block")).toContainText("تۆتىنچى");
  await expect(page.locator(".kn-pr-row.is-bad")).toHaveCount(1);
});

test("pick by hand, search and invalid numbers", async ({ page }) => {
  await open(page);
  await page.click('[data-pr-mode="hand"]');
  await expect(page.locator("#knPrCount b")).toHaveText("0");
  await page.fill("#knPrSearch", "ئىككىنچى");
  await expect(page.locator(".kn-pr-pick")).toHaveCount(1);
  await page.locator('[data-pr-pick="2"]').check();
  await expect(page.locator("#knPrCount b")).toHaveText("1");
  await page.fill("#knPrPercent", "12.345");
  await expect(page.locator("#knPrPreview")).toContainText("پىرسەنت خاتا");
  await page.fill("#knPrPercent", "-5");
  await expect(page.locator("#knPrPreview")).toContainText("پىرسەنت خاتا");
  await page.fill("#knPrPercent", "12,5");
  await expect(page.locator(".kn-pr-row").first()).toContainText("247,50 ₺");
});

test("select mode hands its books to the price screen", async ({ page }) => {
  await open(page);
  await page.click("#knPrBack");
  await page.click("#knSelectBtn");
  await page.locator('[data-kn-pick="1"]').check();
  await page.locator('[data-kn-pick="2"]').check();
  await page.click("#knSelDo");
  await page.getByRole("button", { name: "باھانى ئۆزگەرتىش" }).click();
  await expect(page.locator("#knPrice")).toBeVisible();
  await expect(page.locator("#knPrCount b")).toHaveText("2");
});

for (const [name, night] of [["light", false], ["night", true]]) {
  for (const width of [390, 1280]) {
    test(`no clipping and no sideways scroll ${name} ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page, night);
      await page.fill("#knPrPercent", "10");
      const bad = await page.evaluate(() => {
        const out = [];
        document.querySelectorAll("#knPrice input,#knPrice select").forEach((el) => {
          if (el.type === "checkbox") return;
          const b = el.getBoundingClientRect();
          if (b.width < 5) return;
          if (el.tagName === "INPUT" && el.scrollWidth > el.clientWidth + 1) out.push(el.id);
          if (el.tagName === "SELECT") {
            const cs = getComputedStyle(el);
            const probe = document.createElement("span");
            probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;font:" + cs.font;
            probe.textContent = el.options[el.selectedIndex].text;
            document.body.appendChild(probe);
            const need = probe.getBoundingClientRect().width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
            probe.remove();
            if (need > b.width + 0.5) out.push(el.id);
          }
        });
        const doc = document.getElementById("knPrice");
        if (doc.scrollWidth > doc.clientWidth + 1) out.push("sideways");
        return out;
      });
      expect(bad).toEqual([]);
      await page.screenshot({ path: `${process.env.PRICE_SHOTS || "/tmp"}/price-${name}-${width}.png` });
    });
  }
}
