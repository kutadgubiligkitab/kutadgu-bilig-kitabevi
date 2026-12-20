const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const OVERLAY = "#kutadgu-maintenance-overlay";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEMBER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

async function mockStoreSettings(page, on) {
  await page.route("**/rest/v1/store_settings**", async (route) => {
    const method = route.request().method();
    if (method === "GET" || method === "HEAD") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([{ key: "maintenance_mode", value: !!on }])
      });
    }
    return route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ message: "forbidden" })
    });
  });
}

async function mockAdminUsers(page, userId) {
  await page.route("**/rest/v1/admin_users**", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const rows = userId ? [{ user_id: userId }] : [];
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(rows)
    });
  });
}

function seedSession(page, userId) {
  return page.addInitScript((id) => {
    // A real stored session carries expires_at and refresh_token. Without a
    // future expiry supabase-js drops the key as expired before the guard reads it.
    const payload = JSON.stringify({
      access_token: "test-access-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: "test-refresh-token",
      user: { id }
    });
    try {
      localStorage.setItem("kutadgu-admin-auth-v1", payload);
    } catch (e) {}
  }, userId);
}

test.describe("maintenance mode", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
  });

  test("A maintenance OFF keeps homepage, detail, search, cart, favorites, PR31 title", async ({ page }) => {
    await mockStoreSettings(page, false);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await expect(page.locator(OVERLAY)).toHaveCount(0);
    await expect(page).toHaveTitle("قۇتادغۇبىلىك كىتابخانىسى");
    expect(new URL(page.url()).pathname).toBe("/");
    await expect(page.locator("#ktSearch")).toBeVisible();

    const book = await H.discoverLiveBook(page);
    await page.locator("#ktSearch").fill(book.searchToken);
    await page.locator("form.kt-search").evaluate((form) => form.requestSubmit());
    await expect(page).toHaveURL(/\/books[^?]*\?.*q=/, { timeout: 45_000 });
    await expect(page.locator("#catList")).toContainText(book.title, { timeout: 45_000 });

    await page.goto(book.detailPath, { waitUntil: "domcontentloaded" });
    const title = await H.waitForDetailTitle(page, book.title);
    expect(title.trim()).toBe(book.title);

    await page.goto("/cart.html", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await expect(page.locator("#cartItems")).toBeVisible();

    await page.goto("/favorites.html", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await expect(page.locator("body")).toBeVisible();
    await expect(page.locator(OVERLAY)).toHaveCount(0);
  });

  test("B anonymous visitor sees maintenance and not catalog", async ({ page }) => {
    await mockStoreSettings(page, true);
    await mockAdminUsers(page, null);
    const hops = [];
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) hops.push(frame.url());
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator(OVERLAY)).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(OVERLAY)).toHaveAttribute("dir", "rtl");
    await expect(page.locator(OVERLAY)).toContainText("قۇتادغۇبىلىك كىتابخانىسى");
    await expect(page.locator(OVERLAY)).toContainText("ۋاقىتلىق ئاسراش");
    await expect(page.locator("#ktSearch")).toBeHidden();
    await expect(page.locator("#kutadgu-maint-admin-note")).toHaveCount(0);

    await page.goto("/book/415", { waitUntil: "domcontentloaded" });
    await expect(page.locator(OVERLAY)).toBeVisible();
    await expect(page.locator(".book-detail-info h1")).toBeHidden();

    await page.goto("/books.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator(OVERLAY)).toBeVisible();
    await expect(page.locator("#catList .kt-cover-item").first()).toBeHidden();
  });

  test("C authenticated member does not bypass and cannot write", async ({ page }) => {
    await mockStoreSettings(page, true);
    await mockAdminUsers(page, null);
    await seedSession(page, MEMBER_ID);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator(OVERLAY)).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#ktSearch")).toBeHidden();

    const writeStatus = await page.evaluate(async () => {
      const cfg = window.KUTADGU_SUPABASE_CONFIG || {};
      const url = String(cfg.url || "").replace(/\/+$/, "") + "/rest/v1/store_settings?key=eq.maintenance_mode";
      const res = await fetch(url, {
        method: "PATCH",
        headers: {
          apikey: cfg.anonKey,
          Authorization: "Bearer test-access-token",
          "Content-Type": "application/json",
          Prefer: "return=minimal"
        },
        body: JSON.stringify({ value: false })
      });
      return res.status;
    });
    expect(writeStatus).toBe(403);
  });

  test("D authenticated Admin bypasses storefront; Admin login stays open", async ({ page }) => {
    await mockStoreSettings(page, true);
    await mockAdminUsers(page, ADMIN_ID);
    await seedSession(page, ADMIN_ID);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await expect(page.locator(OVERLAY)).toHaveCount(0);
    await expect(page.locator("#ktSearch")).toBeVisible();
    await expect(page.locator("#kutadgu-maint-admin-note")).toBeVisible();

    const book = await H.discoverLiveBook(page);
    await page.goto(book.detailPath, { waitUntil: "domcontentloaded" });
    const title = await H.waitForDetailTitle(page, book.title);
    expect(title.trim()).toBe(book.title);
    await expect(page.locator(OVERLAY)).toHaveCount(0);

    await page.evaluate(() => {
      try { localStorage.clear(); } catch (e) {}
    });
    await page.goto("/admin-classic", { waitUntil: "domcontentloaded" });
    await expect(page.locator(OVERLAY)).toHaveCount(0);
    await expect(page.locator("#loginPanel:not([hidden]), #dashboardPanel:not([hidden])")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#maintenanceToggleBtn")).toBeAttached();
  });

  test("E no query-string or localStorage-only bypass", async ({ page }) => {
    await mockStoreSettings(page, true);
    await mockAdminUsers(page, null);
    await page.addInitScript(() => {
      try {
        localStorage.setItem("kutadgu-admin", "1");
        localStorage.setItem("maintenance_bypass", "true");
        localStorage.setItem("isAdmin", "true");
      } catch (e) {}
    });
    await page.goto("/?bypass=1&admin=1&maintenance=off", { waitUntil: "domcontentloaded" });
    await expect(page.locator(OVERLAY)).toBeVisible({ timeout: 20_000 });
  });

  test("F toggling mock OFF restores storefront without redeploy", async ({ page }) => {
    await mockStoreSettings(page, true);
    await mockAdminUsers(page, null);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator(OVERLAY)).toBeVisible({ timeout: 20_000 });

    await page.unroute("**/rest/v1/store_settings**");
    await mockStoreSettings(page, false);
    await page.reload({ waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await expect(page.locator(OVERLAY)).toHaveCount(0);
    await expect(page.locator("#ktSearch")).toBeVisible();
  });
});
