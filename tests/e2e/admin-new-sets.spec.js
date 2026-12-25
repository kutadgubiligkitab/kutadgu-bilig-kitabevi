const fs = require("fs");
const path = require("path");
const { test, expect } = require("./playwright-test");

// The multi-volume book screen of the new admin page, with a stand-in database. What the database does with the
// request (one transaction, no duplicates) is tested by scripts/stage158-isolated-run.sh.

const COVER = fs.readFileSync(path.join(__dirname, "..", "..", "sample-book-cover.png"));
// the same picture with a few extra bytes is a different file
const cover = (n) => ({ name: "cover-" + n + ".png", mimeType: "image/png", buffer: Buffer.concat([COVER, Buffer.from([n])]) });
const AUTHOR = "ئابدۇرېھىم ئۆتكۈر";
const TITLE = "ئىز";

function fakeDb() {
  window.__kutadguSkipAdminAuth = true;
  window.__kutadguAdminPreviewBooks = [];
  const image = "/sample-book-cover.png";
  const books = [1, 2, 3].map((n) => ({ id: 100 + n, title: "ئويغانغان زېمىن " + n + ". قىسىم", author: "ئابدۇرېھىم ئۆتكۈر", translator: null,
    publisher: n === 2 ? "باشقا نەشرىيات" : "تەكلىماكان", source: "history.html", category: "تارىخ", price: 100 * n, stock: 4, pages: 200 + n, isbn: "",
    publish_year: 2020, cover_type: "hardcover", book_size: "A5", interior_print_type: "bw", description: "تارىخىي رومان", is_recommended: false,
    is_new: false, image_url: image, gallery_images: [] }));
  const group = { id: 7, revision: 3, title: "ئويغانغان زېمىن", author: "ئابدۇرېھىم ئۆتكۈر", category: "تارىخ", source: "history.html",
    description: "تارىخىي رومان", is_public: true, is_active: true,
    members: books.map((b, i) => ({ book_id: b.id, position: i + 1, volume_label: (i + 1) + "-قىسىم" })) };
  window.__saves = [];
  // answers to give to the next saves; without one a save succeeds
  window.__saveResults = [];
  window.__kutadguAdminDb = {
    async rpc(name, args) {
      if (name === "admin_list_book_sets") {
        return { data: [{ id: 7, title: group.title, author: group.author, is_public: true, member_count: 3, book_ids: [101, 102, 103], price: 600, image_url: image }] };
      }
      if (name === "admin_get_book_volume_group") return { data: group };
      if (name === "admin_save_book_set") {
        window.__saves.push(JSON.parse(JSON.stringify(args)));
        await new Promise((resolve) => setTimeout(resolve, 300));
        const next = window.__saveResults.shift();
        if (next) return next;
        return { data: { id: 7, is_public: true, members: args.p_payload.volumes, created_book_ids: [301, 302, 303] } };
      }
      return { data: null, error: { code: "42883", message: "unknown function " + name } };
    },
    from(table) {
      let rows = table === "books" ? books.concat([{ id: 201, title: "يالغۇز كىتاب", author: "ئاپتور", price: 55, stock: 2, image_url: image, submission_status: "approved" }]) : [];
      const query = {
        select() { return query; },
        in(column, ids) { rows = rows.filter((r) => ids.map(Number).includes(Number(r.id || r.book_id))); return query; },
        ilike(column, pattern) { rows = rows.filter((r) => String(r[column]).includes(pattern.replace(/%/g, ""))); return query; },
        limit() { return query; },
        order() { return query; },
        range(from, to) { rows = rows.slice(from, to + 1); return query; },
        then(resolve, reject) { return Promise.resolve({ data: rows, error: null }).then(resolve, reject); }
      };
      return query;
    }
  };
}

async function open(page, { crop = false } = {}) {
  await page.addInitScript(fakeDb);
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  // the cropping screen has its own tests; one test here goes through it
  if (!crop) await page.evaluate(() => { window.KnPhoto.cropOne = async (file) => ({ file }); });
}
async function openSwitch(page) {
  await page.locator("#knNewBook").click();
  await page.locator("#knSingleSetOn").click();
  await expect(page.locator("#knSetBody .kn-vol")).toHaveCount(2);
}
const volume = (page, i) => page.locator("#knSetBody .kn-vol").nth(i);
const field = (page, i, name) => volume(page, i).locator(`[data-vol="${name}"]`);

async function pickCover(page, i, n) {
  const chooser = page.waitForEvent("filechooser");
  await volume(page, i).locator('[data-act="cover-pick"]').click();
  await (await chooser).setFiles(cover(n));
}
async function fillShared(page) {
  await page.locator("#knSetName").fill(TITLE);
  await page.locator('#knSetModal [data-names="authors"]').first().fill(AUTHOR);
  await page.locator('#knSetModal [data-shared="source"]').selectOption("universal.html");
}
async function fillVolume(page, i, price) {
  await pickCover(page, i, i + 1);
  await field(page, i, "price").fill(String(price));
  await field(page, i, "stock").fill("3");
}
async function fillThree(page) {
  await fillShared(page);
  await page.locator("#knSetAdd").click();
  await expect(page.locator("#knSetBody .kn-vol")).toHaveCount(3);
  for (let i = 0; i < 3; i += 1) await fillVolume(page, i, 100 + i * 10);
}
const saves = (page) => page.evaluate(() => window.__saves);
async function openSavedSet(page) {
  await page.locator('[data-kn-tab="volume-groups"]').click();
  await page.locator('#knSetList [data-set="7"]').click();
  await expect(page.locator("#knSetBody .kn-vol")).toHaveCount(3);
}
async function noOverflow(page) {
  const extra = await page.evaluate(() => {
    const modal = document.getElementById("knSetModal");
    return modal.scrollWidth - modal.clientWidth;
  });
  expect(extra).toBeLessThanOrEqual(1);
}

test.describe("new admin: multi-volume books", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("author, translator and publisher offer known names after a few letters", async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      window.__kutadguSuggestionRows = [
        { id: 1, author: "ئابدۇرېھىم ئۆتكۈر", translator: "مەمتىلى توختى", publisher: "تەكلىماكان نەشرىياتى" },
        { id: 2, author: "زوردۇن سابىر", translator: "", publisher: "تەكلىماكان نەشرىياتى" }
      ];
    });
    await openSwitch(page);
    const options = page.locator("#knSetShared .kutadgu-combo-list:not([hidden]) .kutadgu-combo-option");
    const author = page.locator('#knSetShared [data-names="authors"]');
    await author.first().fill("ئۆتك");
    await expect(options).toHaveCount(1);
    await options.first().click();
    await expect(author.first()).toHaveValue("ئابدۇرېھىم ئۆتكۈر");
    // an added author line offers names too
    await page.locator('#knSetShared [data-add-name="authors"]').click();
    await author.nth(1).fill("زورد");
    await options.first().click();
    await expect(author.nth(1)).toHaveValue("زوردۇن سابىر");
    await page.locator('#knSetShared [data-names="translators"]').fill("مەم");
    await options.first().click();
    await page.locator('#knSetShared [data-shared="publisher"]').fill("تەك");
    await options.first().click();
    await expect(page.locator('#knSetShared [data-shared="publisher"]')).toHaveValue("تەكلىماكان نەشرىياتى");
    await noOverflow(page);
    await page.locator("#knSetName").fill(TITLE);
    await page.locator('#knSetModal [data-shared="source"]').selectOption("universal.html");
    for (let i = 0; i < 2; i += 1) await fillVolume(page, i, 100);
    await page.locator("#knSetSave").click();
    await expect(page.locator("#knSetModal")).toBeHidden();
    const credits = (await saves(page))[0].p_payload.volumes[0].credits;
    expect(credits.authors).toEqual(["ئابدۇرېھىم ئۆتكۈر", "زوردۇن سابىر"]);
    expect(credits.translators).toEqual(["مەمتىلى توختى"]);
    expect(credits.publisher).toBe("تەكلىماكان نەشرىياتى");
  });

  test("the switch turns the new-book form into a set, and one press saves three volumes", async ({ page }) => {
    await open(page, { crop: true });
    await openSwitch(page);
    await expect(page.locator("#bookModal")).toBeHidden();
    await fillShared(page);
    await page.locator("#knSetAdd").click();
    for (let i = 0; i < 3; i += 1) {
      await pickCover(page, i, i + 1);
      // the cropping screen opens above the set screen
      await page.locator("#knCropPlain").click();
      await expect(volume(page, i).locator("img.kn-cover")).toBeVisible();
      await field(page, i, "price").fill(String(100 + i * 10));
      await field(page, i, "stock").fill("3");
    }
    await expect(page.locator("#knSetTotal b")).toContainText("330");
    await expect(page.locator("#knSetModal input[id*='price' i]")).toHaveCount(0);
    await noOverflow(page);

    await page.evaluate(() => document.addEventListener("kutadgu:admin-set-saved", (e) => { window.__setSaved = e.detail; }));
    await page.locator("#knSetSave").dblclick();
    await expect(page.locator("#knSetModal")).toBeHidden();
    await expect(page.locator("#knDialog")).toContainText("3 قىسىم");
    // the new volumes are announced, so a reading copy with the same title can be offered
    expect((await page.evaluate(() => window.__setSaved)).bookIds).toEqual([301, 302, 303]);
    const sent = await saves(page);
    expect(sent).toHaveLength(1);
    const payload = sent[0].p_payload;
    expect(payload.group.title).toBe(TITLE);
    expect(payload.volumes.map((v) => v.label)).toEqual(["1-قىسىم", "2-قىسىم", "3-قىسىم"]);
    expect(payload.volumes.map((v) => v.fields.title)).toEqual([1, 2, 3].map((n) => `${TITLE} ${n}. قىسىم`));
    expect(payload.volumes.map((v) => v.fields.price)).toEqual([100, 110, 120]);
    expect(payload.volumes.map((v) => v.credits.authors)).toEqual([[AUTHOR], [AUTHOR], [AUTHOR]]);
    expect(new Set(payload.volumes.map((v) => v.fields.image_url)).size).toBe(3);
    expect(JSON.stringify(payload)).not.toContain("set_price");
  });

  test("«ئايرىم سېتىلمايدۇ» is off by default and is saved for a new set and for an existing one", async ({ page }) => {
    await open(page);
    await openSwitch(page);
    const whole = page.locator("#knSetWhole");
    await expect(page.locator("#knSetModal label.kn-switch", { has: whole })).toContainText("ئايرىم سېتىلمايدۇ");
    await expect(whole).not.toBeChecked();
    await fillThree(page);
    await whole.click();
    await page.locator("#knSetSave").click();
    await expect(page.locator("#knSetModal")).toBeHidden();
    expect((await saves(page))[0].p_payload.sold_as_set_only).toBe(true);
    await page.locator("#knDialog").getByRole("button", { name: "بولدى" }).click();

    await openSavedSet(page);
    await expect(whole).not.toBeChecked();
    await whole.click();
    await page.locator("#knSetSave").click();
    await expect(page.locator("#knSetModal")).toBeHidden();
    const payload = (await saves(page))[1].p_payload;
    expect(payload.sold_as_set_only).toBe(true);
    expect(payload.group).toEqual({});
    expect(payload.volumes.map((v) => v.fields)).toEqual([{}, {}, {}]);
  });

  test("a refused save keeps everything on the screen and names the volume", async ({ page }) => {
    await open(page);
    await openSwitch(page);
    await fillThree(page);
    await page.evaluate(() => window.__saveResults.push({ data: null, error: { code: "23505", message: "volume_cover_already_used", details: "position=2" } }));
    await page.locator("#knSetSave").click();
    await expect(page.locator("#knSetStatus")).toContainText("2-قىسىم:");
    await expect(page.locator("#knSetModal")).toBeVisible();
    await expect(page.locator("#knSetBody .kn-vol")).toHaveCount(3);
    await expect(field(page, 1, "price")).toHaveValue("110");
    await page.locator("#knSetSave").click();
    await expect(page.locator("#knSetModal")).toBeHidden();
    const sent = await saves(page);
    expect(sent).toHaveLength(2);
    expect(sent[1].p_request_id).toBe(sent[0].p_request_id);
  });

  test("after a lost connection the same request is sent again, also after reloading the page", async ({ page }) => {
    await open(page);
    await openSwitch(page);
    await fillThree(page);
    await page.evaluate(() => window.__saveResults.push({ data: null, error: { message: "TypeError: Load failed", code: "" } }));
    await page.locator("#knSetSave").click();
    await expect(page.locator("#knSetStatus")).toContainText("«ساقلاش» نى قايتا بېسىڭ");
    const first = (await saves(page))[0];

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await openSwitch(page);
    await page.locator("#knDialog").getByRole("button", { name: "داۋاملاشتۇرۇش" }).click();
    await expect(page.locator("#knSetBody .kn-vol")).toHaveCount(3);
    await expect(page.locator("#knSetName")).toHaveValue(TITLE);
    await expect(field(page, 2, "price")).toHaveValue("120");
    await page.locator("#knSetSave").click();
    await expect(page.locator("#knSetModal")).toBeHidden();
    const again = (await saves(page))[0];
    expect(again.p_request_id).toBe(first.p_request_id);
    expect(again.p_payload).toEqual(first.p_payload);
  });

  test("a volume is added to an existing set without rewriting the others", async ({ page }) => {
    await open(page);
    await openSavedSet(page);
    await expect(page.locator("#knSetSwitchCard")).toBeHidden();
    await page.locator("#knSetAdd").click();
    await expect(volume(page, 3).locator("[data-title-preview]")).toHaveText("ئويغانغان زېمىن 4. قىسىم");
    await fillVolume(page, 3, 400);
    await expect(page.locator("#knSetTotal b")).toContainText("1.000");
    await page.locator("#knSetSave").click();
    await expect(page.locator("#knSetModal")).toBeHidden();
    const payload = (await saves(page))[0].p_payload;
    expect(payload.group_id).toBe(7);
    expect(payload.expected_revision).toBe(3);
    expect(payload.visible).toBeUndefined();
    expect(payload.volumes.map((v) => v.book_id)).toEqual([101, 102, 103, undefined]);
    for (const old of payload.volumes.slice(0, 3)) expect(old).toEqual({ label: old.label, fields: {}, book_id: old.book_id });
    expect(payload.volumes[3].fields.title).toBe("ئويغانغان زېمىن 4. قىسىم");
    expect(payload.volumes[3].fields.price).toBe(400);
  });

  test("editing a shared field changes only that field, and a volume that differs keeps its own", async ({ page }) => {
    await open(page);
    await openSavedSet(page);
    await page.locator("#knSetSave").click();
    await expect(page.locator("#knDialog")).toContainText("ئۆزگىرىش يوق");
    expect(await saves(page)).toHaveLength(0);
    await page.locator("#knDialog").getByRole("button", { name: "بولدى" }).click();

    await openSavedSet(page);
    await page.locator('#knSetModal [data-shared="publisher"]').fill("يېڭى نەشرىيات");
    await page.locator("#knSetSave").click();
    await expect(page.locator("#knSetModal")).toBeHidden();
    const payload = (await saves(page))[0].p_payload;
    expect(payload.group).toEqual({});
    expect(payload.volumes.map((v) => v.credits)).toEqual([{ publisher: "يېڭى نەشرىيات" }, undefined, { publisher: "يېڭى نەشرىيات" }]);
    expect(payload.volumes.map((v) => v.fields)).toEqual([{}, {}, {}]);
  });

  test("volumes are reordered by dragging and by the arrows, removed, and an existing book is attached", async ({ page }) => {
    await open(page);
    await openSavedSet(page);
    await volume(page, 0).locator('[data-act="down"]').click();
    await expect(field(page, 0, "price")).toHaveValue("200");

    // drag the third volume to the top
    await volume(page, 2).scrollIntoViewIfNeeded();
    const handle = await volume(page, 2).locator(".kn-drag").boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    for (let step = 0; step < 200; step += 1) {
      await page.mouse.move(handle.x + handle.width / 2, 70 + (step % 2), { steps: 1 });
      const top = await volume(page, 0).locator('[data-vol="price"]').inputValue();
      if (top === "300") break;
    }
    await page.mouse.up();
    await expect(field(page, 0, "price")).toHaveValue("300");

    await volume(page, 2).locator('[data-act="remove"]').click();
    await page.locator("#knDialog").getByRole("button", { name: "چىقىرىش" }).click();
    await expect(page.locator("#knSetBody .kn-vol")).toHaveCount(2);

    await page.locator("#knSetAttach").click();
    await page.locator("#knSetPickQuery").fill("يالغۇز");
    await page.locator('#knSetPickList [data-pick="201"]').click();
    await expect(page.locator("#knSetBody .kn-vol")).toHaveCount(3);
    await expect(volume(page, 2)).toContainText("ئۇچۇرى ئۆزگەرمەيدۇ");

    await page.locator("#knSetSave").click();
    await expect(page.locator("#knSetModal")).toBeHidden();
    const payload = (await saves(page))[0].p_payload;
    expect(payload.volumes.map((v) => v.book_id)).toEqual([103, 102, 201]);
    expect(payload.volumes.map((v) => v.label)).toEqual(["1-قىسىم", "2-قىسىم", "3-قىسىم"]);
    expect(payload.volumes[2]).toEqual({ book_id: 201, label: "3-قىسىم" });
  });

  test("what was typed for one book is kept when switching to a set and back", async ({ page }) => {
    await open(page);
    await page.locator("#knNewBook").click();
    await page.locator("#bookTitle").fill(TITLE);
    await page.locator("#bookAuthor").fill(AUTHOR);
    await page.locator("#bookPrice").fill("90");
    await page.locator("#knSingleSetOn").click();
    await expect(page.locator("#knSetName")).toHaveValue(TITLE);
    await expect(field(page, 0, "price")).toHaveValue("90");

    await page.locator("#knSetOn").click();
    await expect(page.locator("#knSetModal")).toBeHidden();
    await expect(page.locator("#bookModal")).toBeVisible();
    await expect(page.locator("#bookTitle")).toHaveValue(TITLE);
    await expect(page.locator("#bookAuthor")).toHaveValue(AUTHOR);
    await expect(page.locator("#bookPrice")).toHaveValue("90");
  });
});

test.describe("new admin: multi-volume books on a desktop", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("shared fields and volumes stand side by side", async ({ page }) => {
    await open(page);
    await openSavedSet(page);
    const shared = await page.locator("#knSetShared").boundingBox();
    const first = await volume(page, 0).boundingBox();
    expect(Math.abs(shared.y - first.y)).toBeLessThan(40);
    expect(Math.abs(shared.x - first.x)).toBeGreaterThan(300);
    await noOverflow(page);
  });
});
