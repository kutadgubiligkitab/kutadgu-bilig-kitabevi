const { test, expect } = require("./playwright-test");
const H = require("./helpers");
const path = require("path");

const MEMBER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const STUB = path.join(__dirname, "..", "fixtures", "ci-book-cover-stub.png");

function jwtFor(userId) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    sub: userId,
    role: "authenticated",
    aud: "authenticated",
    exp: Math.floor(Date.now() / 1000) + 3600
  })).toString("base64url");
  return header + "." + payload + ".sig";
}

function sessionFor(userId) {
  return {
    access_token: jwtFor(userId),
    refresh_token: "test-refresh-" + userId.slice(0, 8),
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: userId,
      aud: "authenticated",
      role: "authenticated",
      email: userId.slice(0, 8) + "@example.com",
      app_metadata: { provider: "email" },
      user_metadata: { full_name: "ئەزا" },
      created_at: "2026-10-13T00:00:00Z"
    }
  };
}

function profileFor(userId, status) {
  return {
    id: userId,
    full_name: "ئەزا",
    status: status || "active",
    email: userId.slice(0, 8) + "@example.com"
  };
}

function giftBook(id, title, extra) {
  return Object.assign({
    id: id,
    title: title,
    author: "سىناق ئاپتور",
    image_url: "/kutadgu-logo.png",
    stock: 4,
    stock_status: "in_stock",
    is_active: true,
    submission_status: "approved",
    price: 180
  }, extra || {});
}

function offerRow(book, enabled) {
  return {
    book_id: book.id,
    enabled: enabled !== false,
    updated_at: "2026-10-13T00:00:00.000Z",
    books: book
  };
}

async function installMemberBoundary(page, gates) {
  await page.addInitScript((seed) => {
    window.__giftOpens = [];
    window.open = (url) => {
      window.__giftOpens.push(String(url || ""));
      return { opener: null, closed: false };
    };
    const stored = seed.storedSession || seed.session;
    if (stored) localStorage.setItem("kutadgu-member-auth-v1", JSON.stringify(stored));
    else localStorage.removeItem("kutadgu-member-auth-v1");
    localStorage.setItem("kutadgu-shop-owner-v1", seed.owner || "guest");
    localStorage.setItem("kutadgu-cart-v1", "[]");
    localStorage.setItem("kutadgu-favorites-v1", "[]");
  }, { session: gates.session || null, storedSession: gates.storedSession || null, owner: gates.owner || "guest" });
  await page.route("**://*.supabase.co/**", async (route) => {
    const url = route.request().url();
    const method = route.request().method();
    if (method === "OPTIONS") return route.fulfill({ status: 204, body: "" });
    if (/\/auth\/v1\//.test(url)) {
      if (gates.holdAuth) await gates.holdAuth;
      if (url.includes("/logout")) {
        if (gates.holdLogout) await gates.holdLogout;
        gates.session = null;
        gates.userId = "";
        return route.fulfill({ status: 204, body: "" });
      }
      if (gates.failAuth) {
        return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "auth failed" }) });
      }
      const session = gates.session;
      if (!session) return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ message: "no session" }) });
      if (url.includes("/user")) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(session.user) });
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(session) });
    }
    if (/\/rest\/v1\/gift_book_offers/.test(url)) {
      gates.giftReads += 1;
      if (gates.failGifts) {
        return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "gift read failed", code: "gift_read_failed" }) });
      }
      const holdThisRead = gates.holdGiftRead == null ? gates.giftReads === 1 : gates.giftReads === gates.holdGiftRead;
      if (gates.holdGifts && holdThisRead) await gates.holdGifts;
      if (gates.rejectGifts) return route.abort("failed");
      const rows = typeof gates.offers === "function" ? gates.offers() : (gates.offers || []);
      if (url.includes("book_id=eq.")) {
        const id = decodeURIComponent((url.match(/book_id=eq\.([^&]+)/) || [])[1] || "");
        const hit = rows.find((row) => String(row.book_id) === id);
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(hit ? { book_id: hit.book_id, enabled: hit.enabled, updated_at: hit.updated_at } : null) });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(rows) });
    }
    if (/\/rest\/v1\/books/.test(url) && /[?&]id=in\./.test(url)) {
      if (gates.holdPublicBooks) await gates.holdPublicBooks;
      const raw = decodeURIComponent((url.match(/[?&]id=in\.([^&]+)/) || [])[1] || "");
      const ids = raw.replace(/^\(/, "").replace(/\)$/, "").split(",").filter(Boolean);
      const rows = (gates.publicBooks || []).filter((book) => ids.includes(String(book.id)));
      const last = Math.max(0, rows.length - 1);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "content-range": rows.length ? `0-${last}/${rows.length}` : "*/0" },
        body: JSON.stringify(rows)
      });
    }
    if (/\/rest\/v1\/books/.test(url) && /[?&]id=eq\./.test(url)) {
      if (gates.holdBookRead) await gates.holdBookRead;
      const id = decodeURIComponent((url.match(/id=eq\.([^&]+)/) || [])[1] || "");
      const rows = typeof gates.offers === "function" ? gates.offers() : (gates.offers || []);
      const hit = rows.find((row) => String(row.book_id) === id);
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(hit ? hit.books : null) });
    }
    if (/\/rest\/v1\/profiles/.test(url)) {
      if (!gates.session || gates.missingProfile) return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([profileFor(gates.session.user.id, gates.profileStatus || "active")]) });
    }
    if (/\/rest\/v1\/(member_cart_items|member_favorites|orders)/.test(url)) {
      return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    }
    if (/\/rest\/v1\/rpc\/(?:query_public_book_catalog|list_public_book_volume_discovery_unit_ids)(?:\?|$)/.test(url)) {
      return route.fallback();
    }
    if (/\/rest\/v1\/rpc\//.test(url)) {
      return route.fulfill({ status: 200, contentType: "application/json", body: "null" });
    }
    if (method === "GET" || method === "HEAD") {
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "content-range": "*/0" }, body: method === "HEAD" ? "" : "[]" });
    }
    return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ message: "unexpected supabase write" }) });
  });
}

function hold() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

function publicGiftBook(id, title, price) {
  return {
    id: id,
    title: title,
    author: "سىناق ئاپتور",
    price: price,
    stock: 4,
    stock_status: "in_stock",
    is_active: true,
    submission_status: "approved",
    image_url: "/kutadgu-logo.png"
  };
}

async function openHome(page, width) {
  await page.setViewportSize({ width: width || 1280, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#shelfGifts")).toBeAttached();
}

test.describe("the homepage has no gift shelf", () => {
  test("no gift shelf, no gift script and no gift offer read", async ({ page }) => {
    const gates = { giftReads: 0, offers: [offerRow(giftBook(91001, "يوشۇرۇن سوۋغا"), true)] };
    await H.installCarouselCatalogStub(page, { recommended: true, newest: true, bestseller: false });
    await installMemberBoundary(page, gates);
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#shelfRecommended")).toContainText("Recommended Stub");
    await expect(page.locator("#shelfGifts")).toHaveCount(0);
    await expect(page.locator("script[src*='kt-gift-shelf']")).toHaveCount(0);
    expect(await page.evaluate(() => typeof window.kutadguGifts)).toBe("undefined");
    const text = await page.locator("body").innerText();
    expect(text).not.toContain("ھەدىيەلىك كىتابلار");
    expect(text).not.toContain("WhatsApp ئارقىلىق سوراش");
    expect(gates.giftReads).toBe(0);
  });
});

function adminToken(aal) {
  const body = Buffer.from(JSON.stringify({ aal: aal })).toString("base64url");
  return "e30." + body + ".sig";
}

async function expectHiddenSaveDiag(page) {
  const diag = page.locator("#bookSaveDiag");
  await expect(diag).toBeHidden();
  await expect(diag).toHaveText("");
  await expect(page.locator("label:has(#bookIsGift) > span")).toHaveText("🎁 ھەدىيەلىك كىتاب");
}

test.describe("admin gift selection", () => {
  test("aal1 cannot write, a failed read is not saved as off, and a new book can skip the offer", async ({ page }) => {
    const writes = [];
    await page.addInitScript((token) => {
      window.__kutadguSkipAdminAuth = true;
      window.__kutadguSkipSuggestFetch = true;
      window.__kutadguSuggestionRows = [];
      window.__kutadguAdminPreviewBooks = [{
        id: 7, title: "تەھرىر كىتاب", author: "ئاپتور", price: 20, source: "universal.html",
        category: "ئۇنىۋېرسال", image_url: "https://cdn.example/cover.webp", is_active: true, stock: 3
      }];
      window.__giftWrites = [];
      window.__kutadguBookSaves = [];
      window.__kutadguAdminPersistBook = async (payload, operation, id) => {
        window.__kutadguBookSaves.push({ payload: Object.assign({}, payload), operation: operation, id: String(id || "") });
        return { error: null, data: [{ id: id || 44 }] };
      };
      window.__kutadguAdminFetchGiftOffer = async () => ({ ok: false, error: new Error("read failed") });
      window.__kutadguAdminPersistGiftOffer = async (id, snapshot) => {
        const row = { id: id, want: snapshot.want };
        window.__giftWrites.push(row);
        return { ok: true, enabled: snapshot.want, updatedAt: "2026-10-13T00:00:00Z", present: true };
      };
      function quietTable() {
        const api = {
          select() { return api; },
          eq() { return api; },
          neq() { return api; },
          or() { return api; },
          limit() { return api; },
          abortSignal() { return api; },
          maybeSingle() { return Promise.resolve({ data: null, error: null }); },
          then(ok, bad) { return Promise.resolve({ data: [], error: null }).then(ok, bad); }
        };
        return api;
      }
      window.__kutadguAnalyticsDb = {
        rpc() { return Promise.resolve({ data: null, error: null }); },
        auth: { getSession: async () => ({ data: { session: { user: { id: "admin" }, access_token: token } } }) },
        from() { return quietTable(); }
      };
    }, adminToken("aal1"));
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto("/admin-classic", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => window.__kutadguAdminTest.openEdit(7));
    await expect(page.locator("#bookModal")).toBeVisible();
    await expectHiddenSaveDiag(page);
    await expect(page.locator("#bookGiftStatus")).toContainText("سوۋغا تەڭشىكى ئوقۇلمىدى");
    await expect(page.locator("#bookIsGift")).toBeDisabled();
    await page.locator("#bookSaveBtn").click();
    await expect(page.locator("#bookModal")).toBeHidden();
    const failedWrites = await page.evaluate(() => window.__giftWrites.slice());
    expect(failedWrites).toEqual([]);
    expect(await page.evaluate(() => window.__kutadguBookSaves.length)).toBeGreaterThan(0);

    await page.evaluate((token) => {
      window.__kutadguAnalyticsDb.auth.getSession = async () => ({ data: { session: { user: { id: "admin" }, access_token: token } } });
      window.__kutadguAdminFetchGiftOffer = async () => ({ ok: true, present: true, enabled: false, updatedAt: "2026-10-01T00:00:00.000Z" });
    }, adminToken("aal2"));
    await page.evaluate(() => window.__kutadguAdminTest.openEdit(7));
    await expect(page.locator("#bookIsGift")).toBeEnabled();
    await page.locator("#bookIsGift").check();
    await page.locator("#bookSaveBtn").click();
    await expect(page.locator("#bookModal")).toBeHidden();
    const saved = await page.evaluate(() => window.__giftWrites.slice());
    expect(saved.map((row) => ({ id: String(row.id), want: row.want }))).toEqual([{ id: "7", want: true }]);
    expect((await page.evaluate(() => window.__kutadguBookSaves.at(-1).payload)).price).toBe(20);
    expect(await page.evaluate(() => Object.prototype.hasOwnProperty.call(window.__kutadguBookSaves.at(-1).payload, "enabled"))).toBe(false);
    await page.evaluate(() => {
      window.__kutadguAdminPersistGiftOffer = async () => ({ ok: false, message: "كىتاب ساقلاندى، لېكىن سوۋغا تەڭشىكى يېزىلمىدى." });
      return window.__kutadguAdminTest.openEdit(7);
    });
    await expect(page.locator("#bookIsGift")).toBeEnabled();
    await page.locator("#bookIsGift").check();
    await page.locator("#bookSaveBtn").click();
    await expect(page.locator("#bookSaveStatus")).toContainText("كىتاب ساقلاندى، لېكىن سوۋغا تەڭشىكى يېزىلمىدى");
    await expect(page.locator("#bookModal")).toBeVisible();
    await expectHiddenSaveDiag(page);
  });

  test("new unchecked books do not write an offer, and a failed offer write stays partial", async ({ page }) => {
    await page.addInitScript((token) => {
      window.__kutadguSkipAdminAuth = true;
      window.__kutadguSkipSuggestFetch = true;
      window.__kutadguSuggestionRows = [];
      window.__kutadguAdminPreviewBooks = [];
      window.__kutadguBookSaves = [];
      window.__giftWrites = [];
      window.__kutadguAdminPersistBook = async (payload, operation, id) => {
        window.__kutadguBookSaves.push({ operation: operation, id: String(id || ""), title: payload.title });
        return { error: null, data: [{ id: 44 }] };
      };
      window.__giftWrites = [];
      window.__kutadguAdminPersistGiftOffer = async (id, snapshot) => {
        window.__giftWrites.push({ id: id, want: snapshot.want });
        return { ok: true, enabled: snapshot.want, updatedAt: "2026-10-13T00:00:00Z", present: true };
      };
    }, adminToken("aal2"));
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto("/admin-classic", { waitUntil: "domcontentloaded" });
    await page.locator("#newBookBtn").click();
    await expectHiddenSaveDiag(page);
    await page.locator("#bookTitle").fill("يېڭى كىتاب");
    await page.locator("#bookAuthor").fill("يېڭى ئاپتور");
    await page.locator("#bookPrice").fill("12");
    await page.locator("#bookSource").selectOption("universal.html");
    await page.locator("#bookCover").setInputFiles(STUB);
    await page.locator("#bookSaveBtn").click();
    await expect(page.locator("#bookModal")).toBeHidden();
    expect(await page.evaluate(() => window.__giftWrites.slice())).toEqual([]);

    await page.locator("#newBookBtn").click();
    await page.locator("#bookTitle").fill("سوۋغالىق يېڭى كىتاب");
    await page.locator("#bookAuthor").fill("يېڭى ئاپتور");
    await page.locator("#bookPrice").fill("12");
    await page.locator("#bookSource").selectOption("universal.html");
    await page.locator("#bookCover").setInputFiles(STUB);
    await page.locator("#bookIsGift").check();
    await page.locator("#bookSaveBtn").click();
    await expect(page.locator("#bookSaveStatus")).toContainText("ئىككىنچى دەلىللەش");
    await expect(page.locator("#bookModal")).toBeVisible();
    await expectHiddenSaveDiag(page);
    expect(await page.evaluate(() => window.__giftWrites.slice())).toEqual([]);
  });

  test("a delayed offer read does not mark a different book", async ({ page }) => {
    await page.addInitScript((token) => {
      window.__kutadguSkipAdminAuth = true;
      window.__kutadguSkipSuggestFetch = true;
      const books = {
        7: { id: 7, title: "بىرىنچى", author: "ئاپتور", price: 10, source: "universal.html", image_url: "https://cdn.example/a.webp", is_active: true, stock: 2 },
        8: { id: 8, title: "ئىككىنچى", author: "ئاپتور", price: 11, source: "universal.html", image_url: "https://cdn.example/b.webp", is_active: true, stock: 2 }
      };
      window.__kutadguAdminPreviewBooks = Object.values(books);
      window.__kutadguAdminFetchBook = async (id) => books[String(id)];
      let releaseFirst;
      window.__releaseFirstGift = () => releaseFirst && releaseFirst();
      window.__kutadguAdminFetchGiftOffer = (id) => {
        if (String(id) === "7") {
          return new Promise((resolve) => {
            releaseFirst = () => resolve({ ok: true, present: true, enabled: true, updatedAt: "2026-10-01T00:00:00.000Z" });
          });
        }
        return Promise.resolve({ ok: true, present: true, enabled: false, updatedAt: "2026-10-02T00:00:00.000Z" });
      };
      window.__kutadguAnalyticsDb = {
        rpc() { return Promise.resolve({ data: null, error: null }); },
        auth: { getSession: async () => ({ data: { session: { user: { id: "admin" }, access_token: token } } }) }
      };
    }, adminToken("aal2"));
    await page.goto("/admin-classic", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => window.__kutadguAdminTest.openEdit(7));
    await expect(page.locator("#bookGiftStatus")).toContainText("يۈكلىنىۋاتىدۇ");
    await expectHiddenSaveDiag(page);
    await page.evaluate(() => window.__kutadguAdminTest.openEdit(8));
    await expect(page.locator("#bookTitle")).toHaveValue("ئىككىنچى");
    await expect(page.locator("#bookIsGift")).not.toBeChecked();
    await page.evaluate(() => window.__releaseFirstGift());
    await page.waitForTimeout(300);
    await expect(page.locator("#bookTitle")).toHaveValue("ئىككىنچى");
    await expect(page.locator("#bookIsGift")).not.toBeChecked();
    await expectHiddenSaveDiag(page);
  });

});
