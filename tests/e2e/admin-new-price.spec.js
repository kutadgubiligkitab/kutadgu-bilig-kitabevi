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

// ---- saving and undo (the database functions are replaced by a recording stand-in; no real writes) ----
async function openWithRpc(page, behaviour, count) {
  const rows = count ? Array.from({ length: count }, (_, i) => mk(100 + i, "كىتاب " + (i + 1), 100 + i)) : BOOKS;
  await page.addInitScript(({ rows }) => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = rows.map((r) => ({ ...r }));
    window.__kutadguPriceBooks = rows.map((r) => ({ ...r }));
    window.__rpcCalls = [];
    window.__batches = [];
    window.__kutadguPriceHistory = async () => window.__batches.slice();
    window.__kutadguPriceRpc = async (name, args) => {
      window.__rpcCalls.push({ name, args: JSON.parse(JSON.stringify(args)) });
      await new Promise((r) => setTimeout(r, 150));
      if (window.__failNext) { const m = window.__failNext; window.__failNext = null; throw new Error(m); }
      if (name === "apply_book_price_batch") {
        const byId = new Map(window.__kutadguPriceBooks.map((b) => [b.id, b]));
        args.p_items.forEach((it) => { byId.get(it.book_id).price = it.new_price; });
        window.__batches.unshift({ id: "b1", created_at: new Date().toISOString(), rule_text: args.p_rule.text, book_count: args.p_items.length, status: "applied" });
        return { batch_id: "b1", book_count: args.p_items.length, duplicate: false };
      }
      window.__batches[0].status = "undone";
      return { batch_id: "b1", restored: window.__batches[0].book_count, skipped: [] };
    };
  }, { rows });
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.locator("#knPriceBtn").click();
  await expect(page.locator("#knPrice")).toBeVisible();
}
const calls = (page) => page.evaluate(() => window.__rpcCalls);

test("nothing is saved until the in-page box is confirmed, then one batch is saved and can be undone", async ({ page }) => {
  const dialogs = [];
  page.on("dialog", (d) => { dialogs.push(d.type()); d.dismiss(); });
  await openWithRpc(page);
  await page.selectOption("#knPrSource", "universal.html");
  await page.selectOption("#knPrVis", "visible");
  await page.fill("#knPrPercent", "10");
  await expect(page.locator("#knPrSave")).toBeEnabled();
  await page.click("#knPrSave");
  await expect(page.locator("#knDialog")).toBeVisible();
  await expect(page.locator("#knDialogTitle")).toContainText("2");
  await page.locator("#knDialogActions button", { hasText: "بىكار قىلىش" }).click();
  expect(await calls(page)).toEqual([]);
  await page.click("#knPrSave");
  await page.locator("#knDialogActions button", { hasText: "ساقلاش" }).click();
  await page.locator("#knDialogActions button", { hasText: "بولدى" }).click();
  const c = await calls(page);
  expect(c.length).toBe(1);
  expect(c[0].name).toBe("apply_book_price_batch");
  expect(c[0].args.p_request_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(c[0].args.p_rule).toMatchObject({ direction: "up", percent: 10, fixed: 0 });
  expect(c[0].args.p_items).toEqual([
    { book_id: 1, old_price: 143.45, new_price: 157.8 },
    { book_id: 4, old_price: 0.05, new_price: 0.06 }
  ]);
  // the history tab shows the batch and offers the undo, which also asks first
  await expect(page.locator(".kn-pr-batch")).toHaveCount(1);
  await page.locator("[data-pr-undo]").click();
  await page.locator("#knDialogActions button", { hasText: "بىكار قىلىش" }).click();
  expect((await calls(page)).length).toBe(1);
  await page.locator("[data-pr-undo]").click();
  await page.locator("#knDialogActions button", { hasText: "قايتۇرۇش" }).click();
  await page.locator("#knDialogActions button", { hasText: "بولدى" }).click();
  const c2 = await calls(page);
  expect(c2.map((x) => x.name)).toEqual(["apply_book_price_batch", "undo_book_price_batch"]);
  await expect(page.locator(".kn-pr-status")).toContainText("قايتۇرۇلغان");
  expect(dialogs).toEqual([]);
});

test("above 20 books the count must be typed before saving", async ({ page }) => {
  await openWithRpc(page, null, 25);
  await page.fill("#knPrPercent", "5");
  await page.click("#knPrSave");
  const save = page.locator("#knDialogActions button", { hasText: "ساقلاش" });
  await expect(page.locator("#knDialogInput input")).toBeVisible();
  await expect(save).toBeDisabled();
  await page.fill("#knDialogInput input", "24");
  await expect(save).toBeDisabled();
  await page.fill("#knDialogInput input", "25");
  await expect(save).toBeEnabled();
  await save.click();
  await page.locator("#knDialogActions button", { hasText: "بولدى" }).click();
  expect((await calls(page)).length).toBe(1);
});

test("a double press saves once", async ({ page }) => {
  await openWithRpc(page);
  await page.fill("#knPrPercent", "10");
  await page.click("#knPrSave");
  const yes = page.locator("#knDialogActions button", { hasText: "ساقلاش" });
  await yes.dblclick();
  await page.locator("#knDialogActions button", { hasText: "بولدى" }).click();
  expect((await calls(page)).length).toBe(1);
});

test("a failed save says nothing was changed and a retry reuses the same request id", async ({ page }) => {
  await openWithRpc(page);
  await page.fill("#knPrPercent", "10");
  await page.evaluate(() => { window.__failNext = "network down"; });
  await page.click("#knPrSave");
  await page.locator("#knDialogActions button", { hasText: "ساقلاش" }).click();
  await expect(page.locator("#knDialogText")).toContainText("ھېچ باھا ئۆزگەرمىدى");
  await page.locator("#knDialogActions button", { hasText: "بولدى" }).click();
  await expect(page.locator(".kn-pr-block")).toHaveCount(0);
  await page.click("#knPrSave");
  await page.locator("#knDialogActions button", { hasText: "ساقلاش" }).click();
  await page.locator("#knDialogActions button", { hasText: "بولدى" }).click();
  const c = await calls(page);
  expect(c.length).toBe(2);
  expect(c[1].args.p_request_id).toBe(c[0].args.p_request_id);
});

test("a blocked row disables saving", async ({ page }) => {
  await openWithRpc(page);
  await page.fill("#knPrFixed", "1");
  await page.click('[data-pr-dir="down"]');
  await expect(page.locator("#knPrSave")).toBeDisabled();
  expect(await calls(page)).toEqual([]);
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
