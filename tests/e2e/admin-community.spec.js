const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");

const EDITION = "11111111-1111-4111-8111-111111111111";
const card = (target, extra) => Object.assign({
  kind: "comment", target, reportId: "r-" + target, author: "تۇرسۇن", body: "<img src=x onerror=window.__xss=1> ناچار سۆز", status: "open",
  createdAt: "2026-12-20T10:00:00Z", title: "باھادىرنامە", exists: true, hidden: false, image: null, photo: null, hasBio: false, authorExists: true, banned: null,
  reasons: [{ reason: "political", note: "", reporter: "گۈلى", createdAt: "2026-12-20T10:00:00Z" }]
}, extra || {});

const answers = () => ({
  reading_admin_community_counts: { openReports: 2 },
  reading_admin_report_cards: [card("c1"), card("c2", { reasons: [{ reason: "other", note: "<b>سەۋەب</b>", reporter: null, createdAt: "2026-12-20T10:00:00Z" },
    { reason: "insult", note: "", reporter: "ئالىم", createdAt: "2026-12-19T10:00:00Z" }] })],
  reading_admin_bans: [{ userId: "u9", name: "ئەزا", createdAt: "2026-12-20T10:00:00Z", until: null }],
  reading_admin_words: [{ id: 1, word: "siktir*" }],
  reading_admin_resolve_report: { result: "removed" },
  reading_admin_moderate: { result: "hidden" },
  reading_admin_ban: { result: "banned", until: "2026-12-27T10:00:00Z" },
  reading_admin_forum_settings: { features: { types: "admin", long_text: "admin", drafts: "admin", selected: "admin", quotes: "admin", rules: "admin", style: "admin", requests: "admin", notes: "admin" }, rules: { body: "بىرىنچى قائىدە\nئىككىنچى قائىدە", version: 1 } },
  reading_admin_feature_set: { result: "ok" },
  reading_admin_rules_save: { result: "ok", version: 2 },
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

  const actionsOnOneLine = async (locator) => {
    const tops = await locator.evaluate((el) => Array.from(el.children).map((c) => Math.round(c.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);
  };
  const cancel = async (page) => dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
  const confirm = async (page, label) => dialog(page).getByRole("button", { name: label, exact: true }).click();

  test("reports: reasons and reporters as text, each action asked first with «بىكار قىلىش»", async ({ page }) => {
    await open(page, "community");
    const cards = page.locator("#knCommunityHost .cm-report");
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText("<img src=x");
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    await expect(cards.first().locator(".cm-reasons li")).toHaveText([/سىياسىي — گۈلى/]);
    await expect(cards.nth(1).locator(".cm-reasons li")).toHaveText([/باشقا — ئۆچۈرۈلگەن ھېساب: <b>سەۋەب<\/b>/, /ھاقارەت — ئالىم/]);
    await expect(page.locator('.kn-bar [data-kn-badge="members"]')).toHaveText("2");
    await expect(cards.first().locator(".cm-actions button")).toHaveText(["يوشۇرۇش", "ئۆچۈرۈش", "مەسىلە يوق", "توسۇش"]);
    await actionsOnOneLine(cards.first().locator(".cm-actions"));
    for (const action of ["hide", "delete", "ok", "ban"]) {
      await cards.first().locator('[data-cm="' + action + '"]').click();
      await cancel(page);
    }
    expect(await called(page, "reading_admin_moderate")).toEqual([]);
    expect(await called(page, "reading_admin_ban")).toEqual([]);
    for (const [action, label] of [["hide", "يوشۇرۇش"], ["delete", "ئۆچۈرۈش"], ["ok", "مەسىلە يوق"]]) {
      await cards.first().locator('[data-cm="' + action + '"]').click();
      await confirm(page, label);
      await expect.poll(async () => (await called(page, "reading_admin_moderate")).at(-1)).toEqual({ p_kind: "comment", p_target: "c1", p_action: action });
    }
    for (const [label, days] of [["7 كۈن توسۇش", 7], ["30 كۈن توسۇش", 30], ["مەڭگۈ توسۇش", null]]) {
      await cards.first().locator('[data-cm="ban"]').click();
      await confirm(page, label);
      await expect.poll(async () => (await called(page, "reading_admin_ban")).at(-1)).toEqual({ p_kind: "comment", p_target: "c1", p_days: days });
    }
    await expect(page.locator('#knCommunityHost [data-cm="unban"]')).toHaveCount(1);
    await expect(page.locator("#knCommunityHost [data-cm-bans]")).toContainText("مەڭگۈ");
  });

  test("a hidden post, and a reported member with their own actions", async ({ page }) => {
    await open(page, "community", { reading_admin_report_cards: [
      card("p1", { kind: "post", title: "سۆھبەت يازمىسى", hidden: true, image: "p/a.jpg", banned: { until: null }, reasons: [] }),
      card("m1", { kind: "member", title: "ئەزا بېتى", photo: "k/photo.jpg", hasBio: true })
    ] });
    const cards = page.locator("#knCommunityHost .cm-report");
    await expect(cards).toHaveCount(2);
    await expect(cards.first().locator(".cm-hidden").first()).toContainText("يوشۇرۇلغان");
    await expect(cards.first().locator(".cm-picture img")).toHaveAttribute("src", /post=p\/a\.jpg/);
    await expect(cards.first().locator(".cm-actions button")).toHaveText(["ئۆچۈرۈش", "مەسىلە يوق"]);
    await expect(cards.nth(1).locator(".cm-actions button")).toHaveText(["رەسىمنى ئۆچۈرۈش", "تونۇشتۇرۇشنى ئۆچۈرۈش", "مەسىلە يوق", "توسۇش"]);
    await actionsOnOneLine(cards.nth(1).locator(".cm-actions"));
    for (const [action, label] of [["remove_photo", "رەسىمنى ئۆچۈرۈش"], ["clear_bio", "تونۇشتۇرۇشنى ئۆچۈرۈش"]]) {
      await cards.nth(1).locator('[data-cm="' + action + '"]').click();
      await confirm(page, label);
      await expect.poll(async () => (await called(page, "reading_admin_resolve_report")).at(-1)).toEqual({ p_report_id: "r-m1", p_action: action });
    }
  });

  test("a reported note on a book: labelled, read whole, removed only after asking", async ({ page }) => {
    await open(page, "community", { reading_admin_report_cards: [card("n1", { kind: "note", title: "باھادىرنامە", body: "خاتىرە", long: true })],
      reading_admin_report_text: { found: true, text: "خاتىرىنىڭ ھەممىسى" } });
    const note = page.locator("#knCommunityHost .cm-report");
    await expect(note.locator(".cm-meta")).toContainText("ئەرز قىلىنغان كىتاب خاتىرىسى");
    await expect(note.locator(".cm-meta")).toContainText("باھادىرنامە");
    await expect(note.locator(".cm-actions button")).toHaveText(["يوشۇرۇش", "ئۆچۈرۈش", "مەسىلە يوق", "توسۇش"]);
    await actionsOnOneLine(note.locator(".cm-actions"));
    await note.locator('[data-cm="full"]').click();
    await expect(note.locator(".cm-body")).toHaveText("خاتىرىنىڭ ھەممىسى");
    expect(await called(page, "reading_admin_report_text")).toEqual([{ p_report_id: "r-n1" }]);
    expect(await called(page, "reading_admin_text")).toEqual([]);
    await note.locator('[data-cm="delete"]').click();
    await cancel(page);
    expect(await called(page, "reading_admin_moderate")).toEqual([]);
    await note.locator('[data-cm="delete"]').click();
    await confirm(page, "ئۆچۈرۈش");
    await expect.poll(async () => (await called(page, "reading_admin_moderate")).at(-1)).toEqual({ p_kind: "note", p_target: "n1", p_action: "delete" });
  });

  test("a long text is sent short and read whole on request, in reports and in topics", async ({ page }) => {
    const whole = "بىرىنچى قۇر\n".repeat(400) + "ئاخىرقى قۇر";
    await open(page, "community", { reading_admin_report_cards: [card("p1", { kind: "post", body: "بىرىنچى قۇر", long: true }), card("c1")], reading_admin_report_text: { found: true, text: whole } });
    const cards = page.locator("#knCommunityHost .cm-report");
    await expect(cards.nth(1).locator('[data-cm="full"]')).toHaveCount(0);
    const full = cards.first().locator('[data-cm="full"]');
    await full.click();
    await expect(cards.first().locator(".cm-body")).toHaveText(whole);
    expect(await called(page, "reading_admin_report_text")).toEqual([{ p_report_id: "r-p1" }]);
    await expect(full).toHaveText("قىسقارتىش");
    await full.click();
    await expect(cards.first().locator(".cm-body")).toHaveText("بىرىنچى قۇر");
    await actionsOnOneLine(cards.first().locator(".cm-actions"));
  });

  test("closed reports: «read in full» asks for the copy of the card shown, and a member page is named once", async ({ page }) => {
    await open(page, "community");
    await expect(page.locator("#knCommunityHost .cm-report")).toHaveCount(2);
    // from here the answers are those of the closed tab
    await page.evaluate((closed) => {
      window.__reading.answers.reading_admin_report_cards = closed;
      window.__reading.answers.reading_admin_report_text = { found: true, text: "تاقالغان ئەرزنىڭ نۇسخىسى" };
    }, [card("p1", { kind: "post", reportId: "r-closed", status: "dismissed", long: true, body: "تاقالغان" }),
      card("m1", { kind: "member", status: "dismissed", title: "ئوقۇرمەن بېتى" })]);
    await page.locator('#knCommunityHost [data-cm="closed"]').click();
    const post = page.locator('#knCommunityHost .cm-report[data-kind="post"]');
    await post.locator('[data-cm="full"]').click();
    await expect(post.locator(".cm-body")).toHaveText("تاقالغان ئەرزنىڭ نۇسخىسى");
    expect(await called(page, "reading_admin_report_text")).toEqual([{ p_report_id: "r-closed" }]);
    expect(await called(page, "reading_admin_text")).toEqual([]);
    const meta = page.locator('#knCommunityHost .cm-report[data-kind="member"] .cm-meta');
    await expect(meta.getByText("ئوقۇرمەن بېتى")).toHaveCount(1);
    await expect(meta).not.toContainText("ئەزا بېتى");
  });

  test("the notes switch is set like the others", async ({ page }) => {
    await open(page, "forum", { reading_admin_posts: { items: [], more: false } });
    const fold = page.locator('#knForumHost [data-cm-fold="features"]');
    await fold.locator("summary").click();
    const notes = fold.locator('[data-feature="notes"]');
    await expect(notes.locator('[data-mode="admin"]')).toHaveAttribute("aria-pressed", "true");
    await notes.locator('[data-mode="all"]').click();
    await confirm(page, "ئۆزگەرتىش");
    await expect.poll(() => called(page, "reading_admin_feature_set")).toEqual([{ p_feature: "notes", p_mode: "all" }]);
  });

  test("a switch the database does not list is not offered", async ({ page }) => {
    const features = Object.assign({}, answers().reading_admin_forum_settings.features);
    delete features.notes;
    await open(page, "forum", { reading_admin_posts: { items: [], more: false },
      reading_admin_forum_settings: { features, rules: { body: "x", version: 1 } } });
    await page.locator('#knForumHost [data-cm-fold="features"] summary').click();
    await expect(page.locator("#knForumHost [data-feature]")).toHaveCount(8);
    await expect(page.locator('#knForumHost [data-feature="notes"]')).toHaveCount(0);
  });

  test("forum rules: loaded, cancelled without saving, saved only after confirming", async ({ page }) => {
    await open(page, "forum", { reading_admin_posts: { items: [], more: false } });
    const fold = page.locator('#knForumHost [data-cm-fold="rules"]');
    await fold.locator("summary").click();
    await expect(fold.locator("textarea")).toHaveValue("بىرىنچى قائىدە\nئىككىنچى قائىدە");
    await fold.locator("textarea").fill("باشقا قائىدە");
    await fold.getByRole("button", { name: "بىكار قىلىش" }).click();
    await fold.locator("summary").click();
    await expect(fold.locator("textarea")).toHaveValue("بىرىنچى قائىدە\nئىككىنچى قائىدە");
    await fold.locator("textarea").fill("يېڭى قائىدە");
    await fold.locator('input[name="askAgain"]').check();
    await fold.getByRole("button", { name: "ساقلاش" }).click();
    await cancel(page);
    expect(await called(page, "reading_admin_rules_save")).toEqual([]);
    await fold.getByRole("button", { name: "ساقلاش" }).click();
    await confirm(page, "ساقلاش");
    await expect.poll(() => called(page, "reading_admin_rules_save")).toEqual([{ p_body: "يېڭى قائىدە", p_ask_again: true }]);
  });

  test("new parts of «سۆھبەت»: off, the shop only, or everyone, asked first", async ({ page }) => {
    await open(page, "forum", { reading_admin_posts: { items: [], more: false } });
    const fold = page.locator('#knForumHost [data-cm-fold="features"]');
    await fold.locator("summary").click();
    await expect(fold.locator("[data-feature]")).toHaveCount(9);
    await expect(fold.locator('[data-feature="notes"]')).toContainText("كىتاب خاتىرىلىرىم");
    await expect(fold.locator('[data-feature="requests"]')).toContainText("كىتاب تەلەپلىرى (يېڭى)");
    const style = fold.locator('[data-feature="style"]');
    await expect(style).toContainText("خەت نۇسخىسى ۋە قەغەز رەڭگى");
    await actionsOnOneLine(style.locator(".cm-actions"));
    await expect(fold.locator('[data-feature="drafts"]')).toContainText("داۋاملىشىۋاتقان يازمىلار");
    const row = fold.locator('[data-feature="drafts"]');
    await expect(row.locator('[data-mode="admin"]')).toHaveAttribute("aria-pressed", "true");
    await actionsOnOneLine(row.locator(".cm-actions"));
    await row.locator('[data-mode="all"]').click();
    await cancel(page);
    expect(await called(page, "reading_admin_feature_set")).toEqual([]);
    await row.locator('[data-mode="all"]').click();
    await confirm(page, "ئۆزگەرتىش");
    await expect.poll(() => called(page, "reading_admin_feature_set")).toEqual([{ p_feature: "drafts", p_mode: "all" }]);
  });

  test("a post's font and paper colour are shown in topics, and nothing while the choice is off", async ({ page }) => {
    const post = (id, extra) => Object.assign({ id, author: "تۇرسۇن", topic: "poem", text: "شېئىر " + id, createdAt: "2026-12-20T10:00:00Z", hidden: false, closed: false, replyCount: 0 }, extra);
    await open(page, "forum", { reading_admin_posts: { items: [post("s1", { style: { font: null, color: "green", topic: "poem" } }),
      post("s2", { topic: "article", style: { font: "book", color: "gold", topic: "article" } }), post("s3", { style: null })], more: false } });
    const bodies = page.locator("#knForumHost .cm-body");
    await expect(bodies).toHaveCount(3);
    await expect(bodies.nth(0)).toHaveClass("cm-body cm-look cm-font-calligraphy cm-paper-green cm-centred");
    await expect(bodies.nth(1)).toHaveClass("cm-body cm-look cm-font-book cm-paper-gold");
    await expect(bodies.nth(2)).toHaveClass("cm-body");
  });

  test("no button or chip sits on its frame: inner space in the fold cards, one neat group of modes", async ({ page }) => {
    // the smallest distance from any of these to the left and right edge of the frame around it
    const room = (items, frame) => page.locator(items).evaluateAll((els, sel) => Math.min(...els.map((el) => {
      const a = el.getBoundingClientRect(), b = el.closest(sel).getBoundingClientRect();
      return Math.min(a.left - b.left, b.right - a.right);
    })), frame);
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, "forum", { reading_admin_posts: { items: [], more: false } });
      await page.locator('#knForumHost [data-cm-fold="features"] summary').click();
      expect(await room('#knForumHost .cm-feature .cm-actions', ".kn-fold")).toBeGreaterThanOrEqual(12);
      const boxes = await page.locator('[data-feature="types"] .cm-actions button').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height), parseFloat(getComputedStyle(el).paddingLeft)]; }));
      expect(new Set(boxes.map((b) => b[0] + "/" + b[1])).size).toBe(1);
      expect(Math.min(...boxes.map((b) => b[2]))).toBeGreaterThanOrEqual(12);

      await page.evaluate(() => { location.hash = "community"; });
      await page.locator('#knCommunityHost [data-cm-fold="words"] summary').click();
      expect(await room('#knCommunityHost [data-cm-words] li, #knCommunityHost [data-cm-words-form] button', ".kn-fold")).toBeGreaterThanOrEqual(12);
      expect(await room('#knCommunityHost [data-cm-words] li bdi, #knCommunityHost [data-cm-words] li button', "li")).toBeGreaterThanOrEqual(12);
      const gap = await page.locator("#knCommunityHost [data-cm-words] li").first().evaluate((li) => {
        const a = li.querySelector("bdi").getBoundingClientRect(), b = li.querySelector("button").getBoundingClientRect();
        return a.left - b.right;
      });
      expect(gap).toBeGreaterThanOrEqual(8);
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

  test("forum topics: hide, delete or stop the writer without a report, the buttons on one line", async ({ page }) => {
    await open(page, "forum", { reading_admin_posts: { items: [topic("p1"), topic("p2", { hidden: true })], more: false } });
    const cards = page.locator("#knForumHost [data-post]");
    await expect(cards.first().locator(".cm-actions button")).toHaveText(["ئىنكاسنى تاقاش", "تاللاش", "يوشۇرۇش", "ئۆچۈرۈش", "توسۇش"]);
    await expect(cards.nth(1).locator(".cm-actions button")).toHaveText(["ئىنكاسنى تاقاش", "ئەسلىگە قايتۇرۇش", "ئۆچۈرۈش", "توسۇش"]);
    await actionsOnOneLine(cards.first().locator(".cm-actions"));
    await cards.first().locator('[data-cm="delete"]').click();
    await cancel(page);
    expect(await called(page, "reading_admin_moderate")).toEqual([]);
    await cards.nth(1).locator('[data-cm="restore"]').click();
    await confirm(page, "ئەسلىگە قايتۇرۇش");
    await expect.poll(() => called(page, "reading_admin_moderate")).toEqual([{ p_kind: "post", p_target: "p2", p_action: "ok" }]);
  });

  test("forum topics: a post is marked «تاللانغان» and unmarked, each asked first with «بىكار قىلىش»", async ({ page }) => {
    await open(page, "forum", { reading_admin_posts: { items: [topic("p1"), topic("p2", { selected: true }), topic("p3", { hidden: true })], more: false }, reading_admin_post_select: { selected: true } });
    const cards = page.locator("#knCommunityHost .cm-report, #knForumHost .cm-report");
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(1).locator(".cm-selected")).toHaveText("تاللانغان");
    await expect(cards.nth(2).locator('[data-cm="select"]')).toHaveCount(0);
    await actionsOnOneLine(cards.first().locator(".cm-actions"));
    await cards.first().locator('[data-cm="select"]').click();
    await cancel(page);
    expect(await called(page, "reading_admin_post_select")).toEqual([]);
    await cards.first().locator('[data-cm="select"]').click();
    await confirm(page, "تاللاش");
    await expect(cards.first().locator(".cm-selected")).toHaveCount(1);
    await cards.first().locator('[data-cm="unselect"]').click();
    await confirm(page, "تاللانغاننى ئېلىش");
    await expect(cards.first().locator(".cm-selected")).toHaveCount(0);
    expect(await called(page, "reading_admin_post_select")).toEqual([{ p_post_id: "p1", p_on: true }, { p_post_id: "p1", p_on: false }]);
  });

  test("forum topics: older ones are read after the last one shown", async ({ page }) => {
    await open(page, "forum", { reading_admin_posts: { items: [topic("p1", { createdAt: "2026-12-19T10:00:00Z" })], more: true } });
    const more = page.locator('#knForumHost [data-cm="posts-more"]');
    await more.click();
    await expect.poll(async () => (await called(page, "reading_admin_posts")).at(-1)).toEqual({ p_before: "2026-12-19T10:00:00Z", p_limit: 20 });
    await expect(page.locator("#knForumHost [data-post]")).toHaveCount(2);
  });
});
