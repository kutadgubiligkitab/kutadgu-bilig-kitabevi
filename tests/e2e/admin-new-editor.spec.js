const { test, expect } = require("./playwright-test");
const path = require("path");
const STUB = path.join(__dirname, "..", "fixtures", "ci-book-cover-stub.png");

// The new book editor must save exactly what the old editor saves, never touch the gift table,
// and ask in-page (never with a browser pop-up) before hiding or deleting.

const BOOKS = [
  { id: 1, title: "Alpha Book", author: "Author A", price: 10, source: "universal.html", category: "ئۇنىۋېرسال", image_url: "https://cdn.example/a.webp", is_active: true, is_recommended: false, is_new: false, stock: 5, sales_count: 5, isbn: "9781111111111", description: "desc" },
  { id: 2, title: "Beta Book", author: "Author B", price: 12, source: "universal.html", category: "ئۇنىۋېرسال", image_url: "https://cdn.example/b.webp", is_active: true, is_recommended: false, is_new: false, stock: 0, sales_count: 0, isbn: "9782222222222", description: "desc" },
  { id: 3, title: "Gamma Book", author: "Author C", price: 8, source: "universal.html", category: "ئۇنىۋېرسال", image_url: "https://cdn.example/c.webp", is_active: false, is_recommended: false, is_new: false, stock: 3, sales_count: 1, isbn: "9783333333333", description: "desc" }
];

async function open(page, which) {
  await page.addInitScript((rows) => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = rows.map((r) => ({ ...r }));
    window.__kutadguBookSaves = [];
    window.__giftReads = 0;
    window.__giftWrites = 0;
    window.__kutadguAdminPersistBook = async (payload, operation, id) => {
      window.__kutadguBookSaves.push({ payload: { ...payload }, operation, id: String(id || "") });
      return { error: null, data: [{ id: id || 99 }] };
    };
    window.__kutadguAdminFetchBook = async (id) => {
      const row = (window.__kutadguAdminPreviewBooks || []).find((b) => String(b.id) === String(id));
      return row ? { ...row } : null;
    };
    window.__kutadguAdminFetchGiftOffer = async () => { window.__giftReads += 1; return { ok: true, present: false, enabled: false, updatedAt: null }; };
    window.__kutadguAdminPersistGiftOffer = async () => { window.__giftWrites += 1; return { ok: true, skipped: true }; };
  }, BOOKS);
  await page.goto(which === "new" ? "/admin-new.html" : "/admin-classic", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.evaluate(() => {
    const spec = window.KUTADGU_BOOKS_SCHEMA || { optionalColumns: {} };
    spec.optionalColumns = spec.optionalColumns || {};
    spec.optionalColumns.stock = true;
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
    window.__kutadguAdminTest.refreshPreviewBooks();
  });
}

async function openEditor(page, which, id) {
  if (which === "new") await page.locator(`[data-kn-edit="${id}"]`).click();
  else await page.locator(`article[data-book-id="${id}"] [data-edit]`).click();
  await expect(page.locator("#bookModal")).toBeVisible();
  await expect(page.locator("#bookTitle")).not.toHaveValue("");
}

async function editAndSave(page, which) {
  await openEditor(page, which, 1);
  if (which === "new") await page.locator("#knMoreInfo summary").click();
  await page.locator("#bookPrice").fill("25.5");
  await page.locator("#bookStock").fill("9");
  await page.locator("#bookDescription").fill("يېڭى چۈشەندۈرۈش");
  await page.locator("#bookIsbn").fill("9787546970042");
  await page.locator("#bookIsRecommended").check();
  await page.locator("#bookIsNew").check();
  await page.locator("#bookForm button[type='submit']").click();
  await expect.poll(() => page.evaluate(() => window.__kutadguBookSaves.length)).toBe(1);
  return page.evaluate(() => window.__kutadguBookSaves[0]);
}

async function createAndSave(page, which) {
  if (which === "new") await page.locator("#knNewBook").click();
  else await page.locator("#newBookBtn").click();
  await expect(page.locator("#bookModal")).toBeVisible();
  await page.locator("#bookTitle").fill("Created Book");
  await page.locator("#bookAuthor").fill("Created Author");
  await page.locator("#bookPrice").fill("33");
  await page.locator("#bookStock").fill("4");
  await page.locator("#bookSource").selectOption("universal.html");
  await page.locator("#bookCover").setInputFiles(STUB);
  await page.locator("#knCropPlain").click({ timeout: 4000 }).catch(() => {}); // the crop screen opens first; use the picture as it is
  await expect(page.locator("#bookCoverPickStatus")).toHaveText("مۇقاۋا رەسىمى تاللاندى");
  await page.locator("#bookForm button[type='submit']").click();
  await expect.poll(() => page.evaluate(() => window.__kutadguBookSaves.length)).toBe(1);
  return page.evaluate(() => window.__kutadguBookSaves[0]);
}

function stable(save) {
  const copy = JSON.parse(JSON.stringify(save));
  if (copy.payload && copy.payload.image_url) copy.payload.image_url = copy.payload.image_url.replace(/book-[0-9a-z]+/g, "book-X").replace(/[0-9a-z]{6,}-[0-9a-z]{4,}/g, "X").replace(/\/admin-preview-covers\/[^/]+\//, "/admin-preview-covers/T/");
  if (copy.payload && Array.isArray(copy.payload.gallery_images)) copy.payload.gallery_images = copy.payload.gallery_images.map((u) => u.replace(/\/admin-preview-covers\/[^/]+\//, "/admin-preview-covers/T/").replace(/[0-9a-z]{6,}-[0-9a-z]{4,}/g, "X"));
  return copy;
}

test.describe("new book editor", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("editing a book sends exactly the same data as the old editor", async ({ browser }) => {
    const saves = {};
    for (const which of ["old", "new"]) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ug" });
      const page = await ctx.newPage();
      await open(page, which);
      saves[which] = await editAndSave(page, which);
      await ctx.close();
    }
    expect(saves.new.operation).toBe("UPDATE");
    expect(saves.new.id).toBe("1");
    expect(saves.new.payload.price).toBe(25.5);
    expect(saves.new.payload.stock).toBe(9);
    expect(saves.new.payload.is_recommended).toBe(true);
    expect(saves.new).toEqual(saves.old);
  });

  test("adding a book sends the same data as the old editor", async ({ browser }) => {
    const saves = {};
    for (const which of ["old", "new"]) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ug" });
      const page = await ctx.newPage();
      await open(page, which);
      saves[which] = await createAndSave(page, which);
      await ctx.close();
    }
    expect(saves.new.operation).toBe("INSERT");
    expect(saves.new.payload.title).toBe("Created Book");
    expect(stable(saves.new)).toEqual(stable(saves.old));
  });

  test("the editor shows the main fields first and folds the rest; no gift switch, no emojis", async ({ page }) => {
    await open(page, "new");
    await openEditor(page, "new", 1);
    await expect(page.locator("#bookModalTitle")).toHaveText("كىتابنى تەھرىرلەش");
    for (const id of ["#bookCoverPickBtn", "#bookTitle", "#bookAuthor", "#bookSource", "#bookPrice", "#bookStock", "#bookIsActive", "#bookIsRecommended", "#bookIsNew"]) {
      await expect(page.locator(id)).toBeVisible();
    }
    await expect(page.locator("#bookCoverPickBtn")).toHaveText("مۇقاۋىنى ئالماشتۇرۇش");
    await expect(page.locator("#bookDescription")).toBeHidden();
    await expect(page.locator("#bookIsbn")).toBeVisible();
    await expect(page.locator("#bookPublisher")).toBeVisible();
    await page.locator("#knMoreInfo summary").click();
    await expect(page.locator("#bookDescription")).toBeVisible();
    await expect(page.locator("#bookIsbn")).toBeVisible();
    expect(await page.locator("#bookIsGift").count()).toBe(0);
    const text = await page.locator("#bookModal").innerText();
    expect(text).not.toContain("ھەدىيە");
    expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}]/u);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
    expect(overflow).toBe(false);
    await expect(page.locator("#bookSaveBtn")).toBeVisible();
    await expect(page.locator("#cancelBookEdit")).toBeVisible();
  });

  test("editing and adding never read or write the gift table", async ({ page }) => {
    await open(page, "new");
    await openEditor(page, "new", 1);
    await page.locator("#bookPrice").fill("11");
    await page.locator("#bookForm button[type='submit']").click();
    await expect.poll(() => page.evaluate(() => window.__kutadguBookSaves.length)).toBe(1);
    expect(await page.evaluate(() => ({ r: window.__giftReads, w: window.__giftWrites }))).toEqual({ r: 0, w: 0 });
  });

  test("the old editor still reads the gift offer (so the check above is meaningful)", async ({ page }) => {
    await open(page, "old");
    await openEditor(page, "old", 1);
    await expect.poll(() => page.evaluate(() => window.__giftReads)).toBeGreaterThan(0);
  });

  test("the cover button picks a new picture and the save sends it", async ({ page }) => {
    await open(page, "new");
    await openEditor(page, "new", 2);
    await page.locator("#bookCover").setInputFiles(STUB);
    await page.locator("#knCropPlain").click({ timeout: 4000 }).catch(() => {});
    await expect(page.locator("#bookCoverPickStatus")).toHaveText("مۇقاۋا رەسىمى تاللاندى");
    await page.locator("#bookForm button[type='submit']").click();
    await expect.poll(() => page.evaluate(() => window.__kutadguBookSaves.length)).toBe(1);
    const save = await page.evaluate(() => window.__kutadguBookSaves[0]);
    expect(save.id).toBe("2");
    expect(save.payload.image_url).not.toBe("https://cdn.example/b.webp");
  });

  test("cancel closes the editor without saving", async ({ page }) => {
    await open(page, "new");
    await openEditor(page, "new", 1);
    await page.locator("#bookPrice").fill("99");
    await page.locator("#cancelBookEdit").click();
    await expect(page.locator("#bookModal")).toBeHidden();
    expect(await page.evaluate(() => window.__kutadguBookSaves.length)).toBe(0);
  });

  test("a missing required field is explained in an in-page box, not a browser pop-up", async ({ page }) => {
    const natives = [];
    page.on("dialog", async (d) => { natives.push(d.type()); await d.dismiss(); });
    await open(page, "new");
    await openEditor(page, "new", 1);
    await page.locator("#bookStock").fill("");
    await page.locator("#bookForm button[type='submit']").click();
    await expect(page.locator("#knDialog")).toBeVisible();
    await page.locator("#knDialogActions button").click();
    expect(natives).toEqual([]);
    expect(await page.evaluate(() => window.__kutadguBookSaves.length)).toBe(0);
  });
});

// Hide and delete go through the old code with a recording database.
async function openWithDb(page) {
  await page.addInitScript((rows) => {
    const now = Math.floor(Date.now() / 1000);
    const user = { id: "admin-1", email: "t@example.com" };
    window.__calls = [];
    window.__kutadguMockSession = { access_token: "a", refresh_token: "r", expires_at: now + 3600, user };
    try { localStorage.setItem("kutadgu-admin-idle-v1", JSON.stringify({ lastActivity: Date.now(), locked: false })); } catch (e) {}
    window.__kutadguMfaApi = {
      async listFactors() { return { data: { all: [], totp: [], phone: [] }, error: null }; },
      async getAuthenticatorAssuranceLevel() { return { data: { currentLevel: "aal2", nextLevel: "aal2" }, error: null }; }
    };
    function chain(table, result) {
      const rec = { table };
      const q = {};
      ["select", "eq", "in", "or", "order", "range", "is", "limit", "gte", "lte", "neq", "not", "ilike", "abortSignal"].forEach((m) => { q[m] = (...a) => { if (m === "eq") (rec.eq = rec.eq || []).push(a); return q; }; });
      q.maybeSingle = async () => table === "admin_users" ? result : ({ data: rows.find((b) => String(b.id) === String((rec.eq || []).find((x) => x[0] === "id") && (rec.eq.find((x) => x[0] === "id")[1]))) || null, error: null });
      q.single = q.maybeSingle;
      q.update = (payload) => { rec.op = "update"; rec.payload = payload; window.__calls.push(rec); return q; };
      q.insert = (payload) => { rec.op = "insert"; rec.payload = payload; window.__calls.push(rec); return q; };
      q.delete = () => { rec.op = "delete"; window.__calls.push(rec); return q; };
      q.then = (resolve, reject) => {
        const writing = rec.op === "update" || rec.op === "delete";
        const res = writing ? { data: [{ id: (rec.eq || [[0, 0]])[0][1] }], error: null } : result;
        return Promise.resolve(res).then(resolve, reject);
      };
      return q;
    }
    function client() {
      return {
        auth: {
          initialize: async () => {},
          getSession: async () => ({ data: { session: window.__kutadguMockSession }, error: null }),
          getUser: async () => ({ data: { user }, error: null }),
          refreshSession: async () => ({ data: { session: window.__kutadguMockSession, user }, error: null }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          signOut: async () => ({ error: null }),
          mfa: window.__kutadguMfaApi
        },
        from(table) {
          if (table === "admin_users") return chain(table, { data: { user_id: "admin-1" }, error: null });
          if (table === "books") return chain(table, { data: rows, error: null, count: rows.length });
          return chain(table, { data: [], error: null, count: 0 });
        },
        rpc: async () => ({ data: null, error: null }),
        storage: { from() { return { upload: async () => ({ error: null }) }; } }
      };
    }
    let v;
    Object.defineProperty(window, "supabase", { configurable: true, enumerable: true, get() { return v; }, set(x) { if (x && typeof x.createClient === "function") x.createClient = () => client(); v = x; } });
  }, BOOKS);
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#knBookList .kn-row")).toHaveCount(3);
}

const writes = (page) => page.evaluate(() => window.__calls.filter((c) => c.table === "books").map((c) => ({ op: c.op, payload: c.payload || null, id: String(c.eq && c.eq[0] && c.eq[0][1]) })));

test.describe("new book editor: hide and delete", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("hiding a book from the three-dots sheet changes only its visibility", async ({ page }) => {
    const natives = [];
    page.on("dialog", async (d) => { natives.push(d.type()); await d.dismiss(); });
    await openWithDb(page);
    await page.locator('[data-kn-more="1"]').click();
    await expect(page.locator("#knDialogTitle")).toHaveText("Alpha Book");
    await page.locator("#knDialogActions button", { hasText: "يوشۇرۇش" }).click();
    await expect.poll(() => writes(page)).toEqual([{ op: "update", payload: { is_active: false }, id: "1" }]);
    expect(natives).toEqual([]);
  });

  test("a hidden book offers 'show again' and restores visibility", async ({ page }) => {
    await openWithDb(page);
    await page.locator('[data-kn-more="3"]').click();
    await page.locator("#knDialogActions button", { hasText: "قايتا كۆرسىتىش" }).click();
    await expect.poll(() => writes(page)).toEqual([{ op: "update", payload: { is_active: true }, id: "3" }]);
  });

  test("delete offers 'hide' first, and cancelling deletes nothing", async ({ page }) => {
    await openWithDb(page);
    await page.locator('[data-kn-more="2"]').click();
    await page.locator("#knDialogActions button", { hasText: "ئۆچۈرۈش" }).click();
    await expect(page.locator("#knDialogTitle")).toHaveText("«Beta Book» نى ئۆچۈرەمسىز؟");
    await expect(page.locator("#knDialogText")).toContainText("قايتۇرغىلى بولمايدۇ");
    const labels = await page.locator("#knDialogActions button").allTextContents();
    expect(labels).toEqual(["يوشۇرۇش", "ئۆچۈرۈش", "ۋاز كېچىش"]);
    await page.locator("#knDialogActions button", { hasText: "ۋاز كېچىش" }).click();
    await expect(page.locator("#knDialog")).toBeHidden();
    expect(await writes(page)).toEqual([]);
  });

  test("choosing 'hide' in the delete box only hides", async ({ page }) => {
    await openWithDb(page);
    await page.locator('[data-kn-more="2"]').click();
    await page.locator("#knDialogActions button", { hasText: "ئۆچۈرۈش" }).click();
    await page.locator("#knDialogActions button", { hasText: "يوشۇرۇش" }).click();
    await expect.poll(() => writes(page)).toEqual([{ op: "update", payload: { is_active: false }, id: "2" }]);
  });

  test("confirming delete removes exactly that book after one question only", async ({ page }) => {
    const natives = [];
    page.on("dialog", async (d) => { natives.push(d.type()); await d.dismiss(); });
    await openWithDb(page);
    await page.locator('[data-kn-more="2"]').click();
    await page.locator("#knDialogActions button", { hasText: "ئۆچۈرۈش" }).click();
    await page.locator("#knDialogActions button.kn-btn-danger").click();
    await expect.poll(() => writes(page)).toEqual([{ op: "delete", payload: null, id: "2" }]);
    await expect(page.locator("#knDialog")).toBeHidden();
    expect(natives).toEqual([]);
  });
});
