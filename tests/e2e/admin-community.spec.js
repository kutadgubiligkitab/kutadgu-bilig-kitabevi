const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");

const EDITION = "11111111-1111-4111-8111-111111111111";
const report = (id, extra) => Object.assign({
  id, author: "تۇرسۇن", body: "<img src=x onerror=window.__xss=1> ناچار سۆز", reason: "abuse", status: "open",
  createdAt: "2026-12-20T10:00:00Z", editionKey: "bk-460", title: "باھادىرنامە", commentExists: true, authorExists: true, authorBanned: false
}, extra || {});

const answers = () => ({
  reading_admin_community_counts: { openReports: 2 },
  reading_admin_reports: [report("r1"), report("r2", { reason: "blocked" })],
  reading_admin_bans: [{ userId: "u9", name: "ئەزا", createdAt: "2026-12-20T10:00:00Z" }],
  reading_admin_words: [{ id: 1, word: "siktir*" }],
  reading_admin_resolve_report: { result: "removed" },
  reading_admin_word_add: { added: 2 },
  reading_admin_quotes: { items: [{ id: 3, body: "بىلىم بەخت", source: "قۇتادغۇبىلىك" }], today: { body: "بىلىم بەخت", source: "قۇتادغۇبىلىك" } },
  reading_admin_quote_save: { id: 4 },
  reading_admin_new_book_preview: { ready: true, title: "يېڭى كىتاب", body: "«سىناق ئەسەر بىر» ھەقسىز ئوقۇشقا قوشۇلدى.", devices: 3, sentAt: null },
  reading_admin_new_book_send: { result: "queued" }
});
const called = (page, name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n).map((c) => c.args), name);
const open = async (page, hash, extra) => {
  await installAdmin(page, { answers: Object.assign(answers(), extra || {}) });
  await page.goto("/admin-new.html#" + hash, { waitUntil: "domcontentloaded" });
};
const dialog = (page) => page.locator("#knDialog");

test.describe("new admin: reading community", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("reported comments: shown as text, counted on the menu, nothing happens on «بىكار قىلىش»", async ({ page }) => {
    await open(page, "community");
    const cards = page.locator("#knCommunityHost .cm-report");
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText("<img src=x");
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    await expect(cards.nth(1)).toContainText("ئەزا بۇ يازغۇچىنى توسقان");
    await expect(page.locator('.kn-bar [data-kn-badge="members"]')).toHaveText("2");
    await cards.first().locator('[data-cm="remove"]').click();
    await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
    expect(await called(page, "reading_admin_resolve_report")).toEqual([]);
    for (const [action, label] of [["remove", "ئۆچۈرۈش"], ["ban", "توسۇش"], ["dismiss", "ساقلاپ قېلىش"]]) {
      await cards.first().locator('[data-cm="' + action + '"]').click();
      await dialog(page).getByRole("button", { name: label, exact: true }).click();
      await expect.poll(async () => (await called(page, "reading_admin_resolve_report")).at(-1)).toEqual({ p_report_id: "r1", p_action: action });
    }
  });

  test("reported posts and members show their own actions", async ({ page }) => {
    await open(page, "community", { reading_admin_reports: [
      report("p1", { kind: "post", title: "سۆھبەت يازمىسى" }),
      report("m1", { kind: "member", title: "ئەزا بېتى", commentExists: false, photo: "k/photo.jpg", hasBio: true })
    ] });
    const cards = page.locator("#knCommunityHost .cm-report");
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText("سۆھبەت يازمىسى");
    await expect(cards.first().locator('[data-cm="remove_photo"]')).toHaveCount(0);
    await expect(cards.nth(1).locator('[data-cm="remove"]')).toHaveCount(0);
    for (const [action, label] of [["remove_photo", "رەسىمنى ئۆچۈرۈش"], ["clear_bio", "تونۇشتۇرۇشنى ئۆچۈرۈش"]]) {
      await cards.nth(1).locator('[data-cm="' + action + '"]').click();
      await dialog(page).getByRole("button", { name: label, exact: true }).click();
      await expect.poll(async () => (await called(page, "reading_admin_resolve_report")).at(-1)).toEqual({ p_report_id: "m1", p_action: action });
    }
  });

  test("a post hidden by reports: its picture, «ئەسلىگە قايتۇرۇش» and «ئۆچۈرۈش», each with «بىكار قىلىش»", async ({ page }) => {
    await open(page, "community", { reading_admin_reports: [
      report("h1", { kind: "post", title: "سۆھبەت يازمىسى", hidden: true, image: "p/a.jpg" }),
      report("v1", { kind: "reply", title: "سۆھبەت ئىنكاسى", hidden: false })
    ] });
    const cards = page.locator("#knCommunityHost .cm-report");
    await expect(cards).toHaveCount(2);
    await expect(cards.first().locator(".cm-hidden")).toContainText("يوشۇرۇلغان");
    await expect(cards.first().locator(".cm-picture img")).toHaveAttribute("src", /post=p\/a\.jpg/);
    await expect(cards.first().locator('[data-cm="dismiss"]')).toHaveCount(0);
    await expect(cards.nth(1).locator('[data-cm="restore"], .cm-hidden, .cm-picture')).toHaveCount(0);
    await cards.first().locator('[data-cm="restore"]').click();
    await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
    expect(await called(page, "reading_admin_resolve_report")).toEqual([]);
    for (const [action, label] of [["restore", "ئەسلىگە قايتۇرۇش"], ["remove", "ئۆچۈرۈش"]]) {
      await cards.first().locator('[data-cm="' + action + '"]').click();
      await dialog(page).getByRole("button", { name: label, exact: true }).click();
      await expect.poll(async () => (await called(page, "reading_admin_resolve_report")).at(-1)).toEqual({ p_report_id: "h1", p_action: action });
    }
  });

  test("blocked words can be added, and the add form has «بىكار قىلىش»", async ({ page }) => {
    await open(page, "community");
    const fold = page.locator('#knCommunityHost [data-cm-fold="words"]');
    await fold.locator("summary").click();
    await fold.locator("textarea").fill("سۆز1, سۆز2");
    await fold.getByRole("button", { name: "بىكار قىلىش" }).click();
    await expect(fold.locator("textarea")).toHaveValue("");
    expect(await called(page, "reading_admin_word_add")).toEqual([]);
    await fold.locator("summary").click();
    await fold.locator("textarea").fill("سۆز1, سۆز2");
    await fold.getByRole("button", { name: "قوشۇش" }).click();
    await expect.poll(() => called(page, "reading_admin_word_add")).toEqual([{ p_words: "سۆز1, سۆز2" }]);
    await expect(page.locator("#knCommunityHost [data-cm-status]")).toHaveText("2 سۆز قوشۇلدى.");
  });

  test("daily quote: add, edit, cancel", async ({ page }) => {
    await open(page, "quotes");
    const host = page.locator("#knQuotesHost");
    await expect(host.locator("[data-quote]")).toHaveCount(1);
    await host.locator('[data-cm="quote-edit"]').click();
    await expect(host.locator("textarea")).toHaveValue("بىلىم بەخت");
    await host.getByRole("button", { name: "بىكار قىلىش" }).click();
    await expect(host.locator("textarea")).toHaveValue("");
    await host.locator("textarea").fill("يېڭى سۆز");
    await host.locator('input[name="source"]').fill("مەنبە");
    await host.getByRole("button", { name: "ساقلاش" }).click();
    await expect.poll(() => called(page, "reading_admin_quote_save")).toEqual([{ p_id: null, p_body: "يېڭى سۆز", p_source: "مەنبە" }]);
    await host.locator('[data-cm="quote-delete"]').click();
    await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
    expect(await called(page, "reading_admin_quote_delete")).toEqual([]);
  });

  test("new-book notification: preview first, sent only after confirming", async ({ page }) => {
    await open(page, "reading");
    const button = page.locator('#readingQueue li[data-edition="' + EDITION + '"] [data-row="notify"]');
    await button.click();
    await expect(dialog(page)).toContainText("سىناق ئەسەر بىر");
    await expect(dialog(page)).toContainText("تېلېفون سانى: 3");
    await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
    expect(await called(page, "reading_admin_new_book_send")).toEqual([]);
    await button.click();
    await dialog(page).getByRole("button", { name: "ئەۋەتىش" }).click();
    await expect.poll(() => called(page, "reading_admin_new_book_send")).toEqual([{ p_edition_id: EDITION }]);
  });

  test("with no phone to receive it there is no send button", async ({ page }) => {
    await open(page, "reading", { reading_admin_new_book_preview: { ready: true, title: "يېڭى كىتاب", body: "x", devices: 0, sentAt: null } });
    await page.locator('#readingQueue li[data-edition="' + EDITION + '"] [data-row="notify"]').click();
    await expect(dialog(page)).toContainText("تېلېفون تېخى يوق");
    await expect(dialog(page).getByRole("button")).toHaveText(["بىكار قىلىش"]);
  });

  const topic = (id, extra) => Object.assign({ id, author: "تۇرسۇن", topic: "history", text: "<b>تېما</b> تېكىستى " + id, createdAt: "2026-12-20T10:00:00Z", hidden: false, closed: false, replyCount: 3 }, extra || {});

  test("forum topics: close and reopen a topic, each asked first with «بىكار قىلىش»", async ({ page }) => {
    await open(page, "forum", { reading_admin_posts: { items: [topic("p1"), topic("p2", { closed: true, hidden: true })], more: false }, reading_admin_post_close: { closed: true } });
    const cards = page.locator("#knForumHost [data-post]");
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText("<b>تېما</b>");
    await expect(cards.first()).toContainText("تارىخ");
    await expect(cards.nth(1)).toContainText("بۇ تېمىغا ئىنكاس يېزىش تاقالدى");
    await expect(page.locator('#knForumHost [data-cm="posts-more"]')).toBeHidden();
    await cards.first().getByRole("button", { name: "ئىنكاسنى تاقاش" }).click();
    await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
    expect(await called(page, "reading_admin_post_close")).toEqual([]);
    await cards.first().getByRole("button", { name: "ئىنكاسنى تاقاش" }).click();
    await dialog(page).getByRole("button", { name: "ئىنكاسنى تاقاش", exact: true }).click();
    await expect.poll(() => called(page, "reading_admin_post_close")).toEqual([{ p_post_id: "p1", p_closed: true }]);
    await expect(cards.first().getByRole("button", { name: "قايتا ئېچىش" })).toBeVisible();
    await cards.nth(1).getByRole("button", { name: "قايتا ئېچىش" }).click();
    await dialog(page).getByRole("button", { name: "قايتا ئېچىش", exact: true }).click();
    await expect.poll(async () => (await called(page, "reading_admin_post_close")).at(-1)).toEqual({ p_post_id: "p2", p_closed: false });
    await expect(cards.nth(1).getByRole("button", { name: "ئىنكاسنى تاقاش" })).toBeVisible();
  });

  test("forum topics: older ones are read after the last one shown", async ({ page }) => {
    await open(page, "forum", { reading_admin_posts: { items: [topic("p1", { createdAt: "2026-12-19T10:00:00Z" })], more: true } });
    const more = page.locator('#knForumHost [data-cm="posts-more"]');
    await more.click();
    await expect.poll(async () => (await called(page, "reading_admin_posts")).at(-1)).toEqual({ p_before: "2026-12-19T10:00:00Z", p_limit: 20 });
    await expect(page.locator("#knForumHost [data-post]")).toHaveCount(2);
  });
});
