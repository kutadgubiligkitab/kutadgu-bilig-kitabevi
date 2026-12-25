const { test, expect } = require("./playwright-test");
const { installAdmin, BOOKS } = require("./admin-reading-mock");

// «كىتاب تەلەپلىرى»: what members asked for, most asked first, closed only after a question that can be left.
const G1 = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", G2 = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const books = [
  { ...BOOKS[0], editionKey: "dg-one" },
  { ...BOOKS[0], editionId: "33333333-3333-4333-8333-333333333333", editionKey: "dg-ana", title: "ئانا يۇرت", author: "زوردۇن سابىر" },
  { ...BOOKS[1], editionKey: "dg-preview" }
];
const requests = { total: 2, items: [
  { id: G1, title: "انا يۇرت", author: "زوردۇن سابىر", count: 3, createdAt: "2026-12-20T10:00:00Z", spellings: ["ئانا يۇرتۇم"] },
  { id: G2, title: "<b>باشقا</b> كىتاب", author: "", count: 1, createdAt: "2026-12-21T10:00:00Z", spellings: [] }
] };
const open = async (page, answers) => {
  await installAdmin(page, { books, answers: { reading_admin_requests: requests, ...answers } });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await page.locator("#readingRequests .rq > summary").click();
};
const calls = (page, name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n).map((c) => c.args), name);
const row = (page, id) => page.locator('#readingRequests li.rq-item[data-id="' + id + '"]');
const dialog = (page) => page.locator("#knDialog");

test("the list shows how many asked, most first, and typed names are shown as text", async ({ page }) => {
  await open(page);
  await expect(page.locator("#readingRequests .rq > summary")).toContainText("كىتاب تەلەپلىرى");
  await expect(page.locator("#readingRequests [data-rq-count]")).toHaveText("2");
  await expect(page.locator("#readingRequests li.rq-item")).toHaveCount(2);
  await expect(page.locator("#readingRequests li.rq-item").first()).toContainText("3 ئەزا سورىدى");
  await expect(row(page, G1)).toContainText("ئانا يۇرتۇم");
  await expect(row(page, G2).locator("strong")).toHaveText("<b>باشقا</b> كىتاب");
});

test("«قوشۇلدى» picks a published book, asks first, and can be left at both steps", async ({ page }) => {
  await open(page, { reading_admin_request_added: { result: "ok", told: 3 } });
  await row(page, G1).locator('[data-rq="added"]').click();
  // only books customers can read, the nearest name first
  await expect(row(page, G1).locator(".rq-choice")).toHaveCount(2);
  await expect(row(page, G1).locator(".rq-choice").first()).toContainText("ئانا يۇرت");
  await row(page, G1).locator('[data-rq="close"]').click();
  await expect(row(page, G1).locator(".rq-panel")).toBeHidden();

  await row(page, G1).locator('[data-rq="added"]').click();
  await row(page, G1).locator("[data-rq-search]").fill("سىناق");
  await expect(row(page, G1).locator(".rq-choice")).toHaveCount(1);
  await row(page, G1).locator("[data-rq-search]").fill("انا");
  await row(page, G1).locator(".rq-choice").first().click();
  await expect(dialog(page)).toContainText("تەلەپ قىلغان كىتابىڭىز كەلدى");
  await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
  expect(await calls(page, "reading_admin_request_added")).toEqual([]);

  await row(page, G1).locator(".rq-choice").first().click();
  await dialog(page).getByRole("button", { name: "ئەۋەتىش" }).click();
  await expect.poll(() => calls(page, "reading_admin_request_added")).toEqual([{ p_id: G1, p_edition_key: "dg-ana" }]);
  await expect(page.locator("#readingRequests [data-rq-status]")).toContainText("خەۋەر قىلىندى");
});

test("rejecting and merging ask first, and «بىكار قىلىش» does nothing", async ({ page }) => {
  await open(page, { reading_admin_request_reject: { result: "ok" }, reading_admin_request_merge: { result: "gone" } });
  await row(page, G2).locator('[data-rq="reject"]').click();
  await expect(dialog(page)).toContainText("ئۇقتۇرۇش ئەۋەتىلمەيدۇ");
  await expect(row(page, G2).locator('[data-rq="reject"]')).toHaveText("يېپىش");
  await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
  expect(await calls(page, "reading_admin_request_reject")).toEqual([]);
  await row(page, G2).locator('[data-rq="reject"]').click();
  await dialog(page).getByRole("button", { name: "يېپىش" }).click();
  await expect.poll(() => calls(page, "reading_admin_request_reject")).toEqual([{ p_id: G2 }]);

  await row(page, G1).locator('[data-rq="merge"]').click();
  await expect(row(page, G1).locator(".rq-choice")).toHaveCount(1);
  await row(page, G1).locator(".rq-choice").click();
  await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
  expect(await calls(page, "reading_admin_request_merge")).toEqual([]);
  await row(page, G1).locator(".rq-choice").click();
  await dialog(page).getByRole("button", { name: "بىرلەشتۈرۈش" }).click();
  await expect.poll(() => calls(page, "reading_admin_request_merge")).toEqual([{ p_into: G1, p_from: G2 }]);
  await expect(page.locator("#readingRequests [data-rq-status]")).toContainText("ئاللىبۇرۇن يېپىلغان");
});

test("linking can carry a short note; deleting asks first", async ({ page }) => {
  await open(page, { reading_admin_request_added: { result: "ok", told: 3 }, reading_admin_request_delete: { result: "ok" } });
  await row(page, G1).locator('[data-rq="added"]').click();
  await row(page, G1).locator("[data-rq-note]").fill("  ياخشى ئوقۇڭ.  ");
  await row(page, G1).locator(".rq-choice").first().click();
  await expect(dialog(page)).toContainText("ئىزاھات: ياخشى ئوقۇڭ.");
  await dialog(page).getByRole("button", { name: "ئەۋەتىش" }).click();
  await expect.poll(() => calls(page, "reading_admin_request_added")).toEqual([{ p_id: G1, p_edition_key: "dg-ana", p_note: "ياخشى ئوقۇڭ." }]);

  await row(page, G2).locator('[data-rq="delete"]').click();
  await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
  expect(await calls(page, "reading_admin_request_delete")).toEqual([]);
  await row(page, G2).locator('[data-rq="delete"]').click();
  await dialog(page).getByRole("button", { name: "ئۆچۈرۈش" }).click();
  await expect.poll(() => calls(page, "reading_admin_request_delete")).toEqual([{ p_id: G2 }]);
});

test("linked and closed requests are folded away, and a cover photo opens large", async ({ page }) => {
  await open(page, { reading_admin_requests: {
    total: 1,
    items: [{ ...requests.items[0], image: "r/11111111-1111-4111-8111-111111111111.jpg", lastAt: "2026-12-24T10:00:00Z" }],
    done: [{ id: G2, title: "كونا تەلەپ", author: "", status: "added", note: "كەلدى.", bookTitle: "ئانا يۇرت", count: 2, createdAt: "2026-12-01T10:00:00Z", lastAt: "2026-12-02T10:00:00Z", image: null }]
  } });
  const done = page.locator("#readingRequests .rq-done");
  await expect(done.locator("summary")).toHaveText("تاماملانغانلار");
  await expect(done.locator("li")).toBeHidden();
  await done.locator("summary").click();
  await expect(done.locator("li")).toContainText("باغلاندى: ئانا يۇرت");
  await expect(done.locator("li")).toContainText("كەلدى.");
  await row(page, G1).locator(".rq-thumb").click();
  await expect(page.locator("#rqZoom img")).toHaveAttribute("src", /post=r\/1111/);
  await page.locator("#rqZoom button").click();
  await expect(page.locator("#rqZoom")).toHaveCount(0);
});

for (const width of [360, 1100, 1440]) {
  test(`a row's buttons stand on one line at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    const tops = await row(page, G1).locator(".rq-actions button").evaluateAll((all) => all.map((b) => {
      const r = b.getBoundingClientRect(); return { mid: r.top + r.height / 2, over: b.scrollWidth - b.clientWidth, left: r.left, right: r.right };
    }));
    expect(tops).toHaveLength(4);
    expect(Math.max(...tops.map((t) => t.mid)) - Math.min(...tops.map((t) => t.mid))).toBeLessThan(3);
    for (const t of tops) { expect(t.over).toBeLessThanOrEqual(1); expect(t.left).toBeGreaterThanOrEqual(0); expect(t.right).toBeLessThanOrEqual(width); }
  });
}

test("without the table the block is not shown, and an empty list says so", async ({ page }) => {
  await installAdmin(page, { books });
  await page.addInitScript(() => { window.__reading.errors = { reading_admin_requests: { message: "missing", code: "PGRST202" } }; });
  await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#readingQueue .rf-item")).toHaveCount(3);
  await expect(page.locator("#readingRequests")).toBeHidden();
});

test("an empty list says there are none", async ({ page }) => {
  await open(page, { reading_admin_requests: { total: 0, items: [] } });
  await expect(page.locator("#readingRequests .kn-empty")).toHaveText("ھازىر كىتاب تەلىپى يوق.");
});
