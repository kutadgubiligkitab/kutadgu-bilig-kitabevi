const { test, expect } = require("./playwright-test");

// The new admin page (admin-new.html) must be as protected as admin.html: real login, real two-step
// code, staff roles from admin_users. These tests mirror the old page's gate tests on the new page.

const VERIFIED = [{ id: "factor-v", factor_type: "totp", status: "verified" }];

async function installAuth(page, opts = {}) {
  const isAdmin = opts.isAdmin !== false;
  const currentLevel = opts.currentLevel || (isAdmin ? "aal2" : "aal1");
  const factors = opts.factors || [];
  const userId = opts.userId || (isAdmin ? "admin-1" : "member-1");
  await page.addInitScript(({ isAdmin, currentLevel, factors, userId }) => {
    const now = Math.floor(Date.now() / 1000);
    const user = { id: userId, email: "test@example.com" };
    window.__kutadguAuthCalls = { signOut: 0 };
    try { localStorage.setItem("kutadgu-admin-idle-v1", JSON.stringify({ lastActivity: Date.now(), locked: false })); } catch (e) {}
    window.__kutadguAuthCbs = [];
    window.__kutadguMockSession = { access_token: "a", refresh_token: "r", expires_at: now + 3600, user };
    window.__kutadguAal = { currentLevel };
    window.__kutadguMfaApi = {
      async listFactors() {
        const all = factors.map((f) => ({ ...f }));
        return { data: { all, totp: all.filter((f) => f.factor_type === "totp" && f.status === "verified"), phone: [] }, error: null };
      },
      async getAuthenticatorAssuranceLevel() {
        return { data: { currentLevel: window.__kutadguAal.currentLevel, nextLevel: "aal2" }, error: null };
      },
      async challengeAndVerify({ code }) {
        if (String(code) !== "123456") return { data: null, error: { message: "Invalid code" } };
        window.__kutadguAal.currentLevel = "aal2";
        return { data: { access_token: "t" }, error: null };
      },
      async enroll() { return { data: null, error: { message: "not used" } }; },
      async unenroll() { return { data: null, error: { message: "not used" } }; }
    };
    const books = [
      { id: "101", title: "سىناق كىتاب بىر", author: "سىناق ئاپتور", price: 320, stock: 12, is_active: true },
      { id: "102", title: "سىناق كىتاب ئىككى", author: "ئىككىنچى ئاپتور", price: 180, stock: 0, is_active: true },
      { id: "103", title: "يوشۇرۇن سىناق كىتاب", author: "ئۈچىنچى ئاپتور", price: 150, stock: 3, is_active: false }
    ];
    function chain(table, result) {
      const q = {};
      ["select", "eq", "in", "or", "order", "range", "is", "limit", "gte", "lte", "neq", "not", "ilike", "abortSignal"].forEach((m) => { q[m] = () => q; });
      q.maybeSingle = async () => result;
      q.single = async () => result;
      q.update = () => q;
      q.insert = () => q;
      q.delete = () => q;
      q.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      return q;
    }
    function client() {
      return {
        auth: {
          initialize: async () => {},
          getSession: async () => ({ data: { session: window.__kutadguMockSession }, error: null }),
          getUser: async () => ({ data: { user: window.__kutadguMockSession && window.__kutadguMockSession.user }, error: null }),
          refreshSession: async () => ({ data: { session: window.__kutadguMockSession, user }, error: null }),
          onAuthStateChange: (cb) => {
            window.__kutadguAuthCbs.push(cb);
            return { data: { subscription: { unsubscribe() {} } } };
          },
          signOut: async () => {
            window.__kutadguAuthCalls.signOut += 1;
            window.__kutadguMockSession = null;
            return { error: null };
          },
          signInWithPassword: async () => ({ error: null }),
          mfa: window.__kutadguMfaApi
        },
        from(table) {
          if (table === "admin_users") return chain(table, isAdmin ? { data: { user_id: userId }, error: null } : { data: null, error: null });
          if (table === "books") return chain(table, { data: books, error: null, count: books.length });
          return chain(table, { data: [], error: null, count: 0 });
        },
        rpc: async () => ({ data: null, error: null }),
        storage: { from() { return { upload: async () => ({ error: null }), getPublicUrl() { return { data: { publicUrl: "" } }; } }; } }
      };
    }
    let supabaseValue;
    Object.defineProperty(window, "supabase", {
      configurable: true,
      enumerable: true,
      get() { return supabaseValue; },
      set(v) {
        if (v && typeof v.createClient === "function") v.createClient = function () { return client(); };
        supabaseValue = v;
      }
    });
  }, { isAdmin, currentLevel, factors, userId });
}

async function openNative(page) {
  const dialogs = [];
  page.on("dialog", async (d) => { dialogs.push(d.type()); await d.dismiss(); });
  return dialogs;
}

test.describe("new admin page: protection", () => {
  test("signed-out visitor sees the login form only", async ({ page }) => {
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#loginPanel")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#dashboardPanel")).toBeHidden();
    await expect(page.locator("#mfaGatePanel")).toBeHidden();
    await expect(page.locator("#knBookList")).toBeHidden();
  });

  test("the page is marked noindex and is not linked from the public site", async ({ page, request }) => {
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    for (const url of ["/", "/books"]) {
      const res = await request.get(url);
      const html = await res.text();
      expect(html).not.toContain("admin-new");
    }
  });

  test("a signed-in member who is not an admin is turned away", async ({ page }) => {
    await installAuth(page, { isAdmin: false, userId: "member-9" });
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#loginPanel")).toBeVisible();
    await expect(page.locator("#dashboardPanel")).toBeHidden();
    await expect(page.locator("#loginStatus")).toHaveText("بۇ ھېسابات باشقۇرغۇچى ھېسابى ئەمەس.");
    expect(await page.evaluate(() => window.__kutadguAuthCalls.signOut)).toBe(0);
  });

  test("an admin with a two-step code set up must enter the code first", async ({ page }) => {
    await installAuth(page, { currentLevel: "aal1", factors: VERIFIED });
    await page.goto("/admin-new.html#books", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#mfaGatePanel")).toBeVisible();
    await expect(page.locator("#dashboardPanel")).toBeHidden();
    await expect(page.locator("#knBookList")).toBeHidden();
    await expect(page.locator("#mfaGateOtp")).toBeVisible();
  });

  test("a wrong code keeps the gate closed; the right code opens the page", async ({ page }) => {
    await installAuth(page, { currentLevel: "aal1", factors: VERIFIED });
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await page.locator("#mfaGateOtp").fill("000000");
    await page.locator("#mfaGateForm").evaluate((f) => f.requestSubmit());
    await expect(page.locator("#mfaGateStatus")).toContainText("كود توغرا ئەمەس");
    await expect(page.locator("#dashboardPanel")).toBeHidden();
    await page.locator("#mfaGateOtp").fill("123456");
    await page.locator("#mfaGateForm").evaluate((f) => f.requestSubmit());
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await expect(page.locator("#mfaGatePanel")).toBeHidden();
  });

  test("a locked page (idle) asks for the code again", async ({ page }) => {
    await installAuth(page, { currentLevel: "aal2", factors: VERIFIED });
    await page.addInitScript(() => {
      try { localStorage.setItem("kutadgu-admin-idle-v1", JSON.stringify({ lastActivity: Date.now() - 3600_000, locked: true })); } catch (e) {}
    });
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#idleLockPanel")).toBeVisible();
    await expect(page.locator("#dashboardPanel")).toBeHidden();
  });

  test("logout returns to the login form", async ({ page }) => {
    await installAuth(page);
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await page.locator("#adminLogout").click();
    await expect(page.locator("#loginPanel")).toBeVisible();
    await expect(page.locator("#dashboardPanel")).toBeHidden();
    expect(await page.evaluate(() => window.__kutadguAuthCalls.signOut)).toBeGreaterThan(0);
  });
});

test.describe("new admin page: shell", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("six sections in the bottom bar, no overflow, no emojis, no browser pop-ups", async ({ page }) => {
    const dialogs = await openNative(page);
    await installAuth(page);
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await expect(page.locator(".kn-bar .kn-nav")).toHaveCount(6);
    await expect(page.locator(".kn-side")).toBeHidden();
    const labels = await page.locator(".kn-bar .kn-nav span").allTextContents();
    expect(labels.length).toBe(6);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
    expect(overflow).toBe(false);
    const visibleText = await page.evaluate(() => document.querySelector("#dashboardPanel").innerText);
    expect(visibleText).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}]/u);
    // Every tap target in the bar is at least 44px.
    const small = await page.locator(".kn-bar .kn-nav").evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 44).length);
    expect(small).toBe(0);
    expect(dialogs).toEqual([]);
  });

  test("the books list shows title, author, price and stock; hidden books are marked", async ({ page }) => {
    await installAuth(page);
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#knBookList .kn-row")).toHaveCount(3);
    await expect(page.locator("#knBookList")).toContainText("سىناق كىتاب بىر");
    await expect(page.locator("#knBookList")).toContainText("سىناق ئاپتور");
    await expect(page.locator("#knBookList")).toContainText("320");
    await expect(page.locator('#knBookList [data-kn-book="102"] .is-out')).toHaveText("تۈگەپ كەتتى");
    await expect(page.locator('#knBookList [data-kn-book="103"]')).toHaveClass(/is-hidden/);
    await expect(page.locator('#knBookList [data-kn-book="103"]')).toContainText("يوشۇرۇلغان");
    await expect(page.locator("#knBookSummary")).toContainText("3");
  });

  test("the other five sections open from the bar and the title follows", async ({ page }) => {
    await installAuth(page);
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    const names = { orders: "زاكازلار", members: "ئەزالار", site: "تور بەت مەزمۇنى", stats: "ستاتىستىكا", settings: "تەڭشەكلەر", books: "كىتابلار" };
    for (const [key, title] of Object.entries(names)) {
      await page.locator(`.kn-bar [data-kn-nav="${key}"]`).click();
      await expect(page.locator(`[data-kn-screen="${key}"]`)).toBeVisible();
      await expect(page.locator("#knTitle")).toHaveText(title);
      await expect(page.locator(`.kn-bar [data-kn-nav="${key}"]`)).toHaveAttribute("aria-current", "page");
    }
  });

  test("night mode can be switched on and keeps the page readable", async ({ page }) => {
    await installAuth(page);
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await page.evaluate(() => localStorage.removeItem("kutadgu-theme"));
    await page.locator("[data-theme-toggle]").click();
    const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    expect(["day", "night"]).toContain(theme);
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("waiting numbers appear on the menu when the counts arrive", async ({ page }) => {
    await installAuth(page);
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await page.evaluate(() => document.dispatchEvent(new CustomEvent("kutadgu:admin-approval-counts", { detail: { submissions: 2, reviews: 1, replies: 3 } })));
    await expect(page.locator('.kn-bar [data-kn-badge="books"]')).toHaveText("2");
    await expect(page.locator('.kn-bar [data-kn-badge="members"]')).toHaveText("4");
    await page.evaluate(() => document.dispatchEvent(new CustomEvent("kutadgu:admin-approval-counts", { detail: null })));
    await expect(page.locator('.kn-bar [data-kn-badge="books"]')).toBeHidden();
  });
});

test.describe("new admin page: in-page boxes", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a question from the old code opens an in-page box, and agreeing runs the same action once", async ({ page }) => {
    const dialogs = await openNative(page);
    await installAuth(page);
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await page.evaluate(() => {
      window.__ran = 0;
      const b = document.createElement("button");
      b.id = "probe";
      b.type = "button";
      b.textContent = "سىناق";
      b.addEventListener("click", () => { if (window.confirm("بۇ كىتابنى ئۆچۈرەمسىز؟\nقايتۇرغىلى بولمايدۇ.")) window.__ran += 1; });
      document.querySelector("#knMain").appendChild(b);
    });
    await page.locator("#probe").click();
    await expect(page.locator("#knDialog")).toBeVisible();
    await expect(page.locator("#knDialogTitle")).toHaveText("بۇ كىتابنى ئۆچۈرەمسىز؟");
    await expect(page.locator("#knDialogText")).toContainText("قايتۇرغىلى بولمايدۇ");
    expect(await page.evaluate(() => window.__ran)).toBe(0);
    await page.locator("#knDialogActions button", { hasText: "ۋاز كېچىش" }).click();
    await expect(page.locator("#knDialog")).toBeHidden();
    expect(await page.evaluate(() => window.__ran)).toBe(0);
    await page.locator("#probe").click();
    await page.locator("#knDialogActions button", { hasText: "ھەئە" }).click();
    await expect(page.locator("#knDialog")).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.__ran)).toBe(1);
    expect(dialogs).toEqual([]);
  });

  test("messages become an in-page box and Escape closes a question without agreeing", async ({ page }) => {
    const dialogs = await openNative(page);
    await installAuth(page);
    await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await page.evaluate(() => { window.alert("سىناق ئۇچۇرى"); });
    await expect(page.locator("#knDialog")).toBeVisible();
    await expect(page.locator("#knDialogText")).toHaveText("سىناق ئۇچۇرى");
    await page.locator("#knDialogActions button").click();
    await expect(page.locator("#knDialog")).toBeHidden();
    await page.evaluate(() => { window.__answer = window.confirm("سىناق سوئال\nتەپسىلات"); });
    await expect(page.locator("#knDialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#knDialog")).toBeHidden();
    expect(await page.evaluate(() => window.__answer)).toBe(false);
    expect(dialogs).toEqual([]);
  });
});

test.describe("new admin page: the old admin is untouched", () => {
  test("the previous admin still opens and does not load the new page's files", async ({ page, request }) => {
    const res = await request.get("/admin-classic");
    expect(res.ok()).toBeTruthy();
    const html = await res.text();
    expect(html).not.toContain("admin-new");
    await page.goto("/admin-classic", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#loginPanel")).toBeVisible({ timeout: 30_000 });
  });
});

test.describe("switch-over: addresses", () => {
  test("/admin opens the new page, /admin-classic the previous one, and Settings links to it", async ({ page, request }) => {
    const fresh = await (await request.get("/admin")).text();
    expect(fresh).toContain("admin-new.js");
    const old = await (await request.get("/admin-classic")).text();
    expect(old).not.toContain("admin-new");
    expect(old).toContain('id="loginPanel"');
    const link = await (await request.get("/admin-new.html")).text();
    expect(link).toContain('href="/admin-classic"');
  });
});

test.describe("switch-over: public page helpers stay off every admin address", () => {
  for (const address of ["/admin", "/admin-classic", "/admin-new.html"]) {
    test(`${address} loads no maintenance or announcement script`, async ({ page }) => {
      await page.goto(address, { waitUntil: "domcontentloaded" });
      await expect(page.locator("#loginPanel")).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(800);
      expect(await page.locator('script[data-kutadgu-maintenance], script[data-kutadgu-announcements]').count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.classList.contains("kutadgu-maint-pending"))).toBe(false);
    });
  }
});
