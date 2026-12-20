const { test, expect } = require("./playwright-test");

// Site content, statistics and settings in the new admin page. They show the working panels of the old
// admin, arranged for a phone; nothing about how they save has changed.

const ADMIN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

async function install(page) {
  await page.addInitScript((adminId) => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = [];
    window.__calls = [];
    window.__cartShare = { global: false, grants: {} };
    const token = (aal) => "e30." + btoa(JSON.stringify({ aal, sub: adminId })).replace(/=+$/g, "") + ".sig";
    window.__kutadguAnalyticsDb = {
      auth: {
        getSession: async () => ({ data: { session: { access_token: token("aal2"), user: { id: adminId } } }, error: null }),
        mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal2", nextLevel: "aal2" }, error: null }), listFactors: async () => ({ data: { all: [], totp: [] }, error: null }) }
      },
      rpc(name, args) {
        window.__calls.push({ name, args });
        if (name === "get_kutadgu_analytics") {
          return Promise.resolve({ data: { page_views: 40, book_views: 25, cart_adds: 6, whatsapp_clicks: 3, unknown_result_searches: 0 }, error: null });
        }
        if (name === "get_kutadgu_analytics_activity") {
          const zero = args.p_category === "zero_search";
          return Promise.resolve({ data: { status: "complete", scope: args.p_scope, category: args.p_category, kind: zero ? "phrase" : "book", sort: args.p_sort, started_at: "2026-10-16T20:18:04Z", range_start: "2026-10-01", range_end: "2026-10-16", offset: 0, limit: 20, total: 1, total_events: 3, rows: [zero ? { key: "NO-RESULT-WORD", label: "NO-RESULT-WORD", kind: "phrase", count: 3, last_at: "2026-10-16T09:30:00Z" } : { key: "7", label: "MOST-VIEWED-BOOK", kind: "book", count: 9, last_at: "2026-10-16T09:30:00Z" }] }, error: null });
        }
        if (name === "admin_cart_share_state") return Promise.resolve({ data: { global_enabled: window.__cartShare.global, self_id: adminId, self_granted: false, self_eligible: true, grants: [] }, error: null });
        if (name === "admin_set_cart_share_global") { window.__cartShare.global = args.p_enabled === true; return Promise.resolve({ data: { global_enabled: window.__cartShare.global }, error: null }); }
        if (name === "admin_member_directory_page") return Promise.resolve({ data: { total: 0, page: 0, page_size: 20, rows: [], stats: { members: 0, visits: 0, orders: 0, revenue: 0 } }, error: null });
        return Promise.resolve({ data: null, error: null });
      },
      from() {
        const q = {};
        ["select", "eq", "order", "limit", "in", "range", "is", "gte", "lte", "neq", "or", "maybeSingle", "single"].forEach((m) => { q[m] = () => q; });
        q.then = (r, j) => Promise.resolve({ data: [], error: null, count: 0 }).then(r, j);
        return q;
      }
    };
  }, ADMIN);
}
async function noOverflow(page) {
  const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(o.s, JSON.stringify(o)).toBeLessThanOrEqual(o.c + 1);
}
const NO_PICTURES = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}]/u;

test.describe("new admin: site content", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("announcement, pictures, shop hours and the reading notice are folded cards", async ({ page }) => {
    await install(page);
    await page.goto("/admin-new.html#storefront", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    const titles = await page.locator("#knSiteHost > details > summary").allInnerTexts();
    expect(titles).toEqual(expect.arrayContaining(["ئېلان بالدىقى", "باش بەت رەسىملىرى", "دۇكان ۋاقتى", "ھەقسىز ئوقۇش ئۇقتۇرۇشى"]));
    await expect(page.locator("#announcementCard")).toBeVisible();
    await expect(page.locator("#announceMessage")).toBeVisible();
    await expect(page.locator("#heroAdminCard")).toBeHidden();
    await page.locator("#knSiteHost > details", { hasText: "باش بەت رەسىملىرى" }).locator("summary").click();
    await expect(page.locator("#heroAdminCard")).toBeVisible();
    await page.locator("#knSiteHost > details", { hasText: "دۇكان ۋاقتى" }).locator("summary").click();
    await expect(page.locator("#shopHoursCard")).toBeVisible();
    await noOverflow(page);
    expect(await page.locator("#knMain").innerText()).not.toMatch(NO_PICTURES);
  });
});

test.describe("new admin: statistics", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("four numbers, the daily chart, most viewed books and searches with no results; no countries", async ({ page }) => {
    await install(page);
    await page.goto("/admin-new.html#insights", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await expect(page.locator("#analyticsBookViews")).toHaveText("25");
    await expect(page.locator("#analyticsCartAdds")).toHaveText("6");
    await expect(page.locator("#analyticsWhatsapp")).toHaveText("3");
    for (const id of ["#analyticsVisitorsPeriod", "#analyticsBookViews", "#analyticsCartAdds", "#analyticsWhatsapp", "#analyticsVisitorChart"]) {
      await expect(page.locator(id)).toBeVisible();
    }
    await expect(page.locator("#analyticsVisitCountries")).toBeHidden();
    await expect(page.locator("#analyticsVisitCountryToggle")).toBeHidden();
    await expect(page.locator("#analyticsActivityResults")).toContainText("MOST-VIEWED-BOOK");
    await page.locator('[data-kn-statlist="zero_search"]').click();
    await expect(page.locator("#analyticsActivityResults")).toContainText("NO-RESULT-WORD");
    const text = await page.locator("#knMain").innerText();
    expect(text).not.toMatch(/دۆلەت/);
    expect(text).not.toMatch(NO_PICTURES);
    expect(text).not.toContain("Europe/Istanbul");
    await noOverflow(page);
  });

  test("the period buttons ask for today, 7 days and 30 days", async ({ page }) => {
    await install(page);
    await page.goto("/admin-new.html#insights", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#analyticsBookViews")).toHaveText("25");
    for (const [days, preset] of [[1, "today"], [7, "last_7"], [30, "last_30"]]) {
      await page.evaluate(() => { window.__calls.length = 0; });
      await page.locator(`[data-kn-period="${days}"]`).click();
      await expect.poll(() => page.evaluate((d) => window.__calls.some((c) => c.name === "get_kutadgu_analytics" && c.args.p_days === d), days)).toBe(true);
      await expect(page.locator(`[data-kn-period="${days}"]`)).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#analyticsActivityPreset")).toHaveValue(preset);
    }
    const sort = await page.evaluate(() => window.__calls.filter((c) => c.name === "get_kutadgu_analytics_activity").map((c) => c.args.p_sort));
    expect(sort.length).toBeGreaterThan(0);
    expect(sort.every((x) => x === "count_desc")).toBe(true);
  });
});

test.describe("new admin: settings", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("maintenance, two-step login, staff accounts and the cart link switch live here", async ({ page }) => {
    await install(page);
    await page.goto("/admin-new.html#system", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await expect(page.locator("#maintenanceCard")).toBeVisible();
    await page.locator("#knSettingsHost > details", { hasText: "ئىككى باسقۇچلۇق كىرىش" }).locator("summary").click();
    await expect(page.locator("#mfaCard")).toBeVisible();
    await page.locator("#knSettingsHost > details", { hasText: "كىتاب قوشۇش خادىملىرى" }).locator("summary").click();
    await expect(page.locator("#bookStaffCard")).toBeVisible();
    await expect(page.locator("#bookStaffEmail")).toBeVisible();
    await expect(page.locator("#knShareCard #cartShareGlobal")).toBeVisible();
    await noOverflow(page);
    expect(await page.locator("#knMain").innerText()).not.toMatch(NO_PICTURES);
  });

  test("the global cart link switch is in Settings and saves through the same call", async ({ page }) => {
    await install(page);
    await page.goto("/admin-new.html#customers", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await page.locator("#knMemberRefresh").click();
    await expect(page.locator("#cartShareStatus")).toContainText("ئومۇمىي ئىجازەت تاقاق");
    await page.locator('.kn-bar [data-kn-nav="settings"]').click();
    await expect(page.locator("#knShareCard #cartShareGlobal")).toBeVisible();
    await page.locator("#cartShareGlobal").click();
    await expect.poll(() => page.evaluate(() => window.__calls.filter((c) => c.name === "admin_set_cart_share_global").length)).toBe(1);
    await expect(page.locator("#cartShareStatus")).toContainText("ئومۇمىي ئىجازەت ئوچۇق");
  });
});
