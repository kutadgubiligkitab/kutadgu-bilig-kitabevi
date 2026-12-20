const { test, expect } = require("./legacy-engine-test");
const http = require("http");

test("a cached analytics.js?v=8 stays reusable while the new homepage runs v=12", async ({ browser }) => {
  const oldBody = "window.__kutadguOldAnalytics = true;";
  const hits = { v8: 0, v12: 0 };
  const origin = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/analytics-cache-old.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end("<!DOCTYPE html><html><body><script src=\"/analytics.js?v=8\"></script></body></html>");
        return;
      }
      if (url.pathname === "/analytics.js" && url.searchParams.get("v") === "8") {
        hits.v8 += 1;
        res.writeHead(200, {
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "public, max-age=300, immutable",
          "content-length": Buffer.byteLength(oldBody)
        });
        res.end(oldBody);
        return;
      }
      if (url.pathname === "/analytics.js" && url.searchParams.get("v") === "12") hits.v12 += 1;
      const proxy = http.request({
        hostname: "127.0.0.1",
        port: 4173,
        path: req.url,
        method: req.method,
        headers: Object.assign({}, req.headers, { host: "127.0.0.1:4173" })
      }, (upstream) => {
        res.writeHead(upstream.statusCode || 502, upstream.headers);
        upstream.pipe(res);
      });
      proxy.on("error", () => {
        if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
        res.end("proxy failed");
      });
      req.pipe(proxy);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, origin: "http://127.0.0.1:" + server.address().port }));
    server.on("error", reject);
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(origin.origin + "/analytics-cache-old.html", { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => window.__kutadguOldAnalytics === true)).toBe(true);
    expect(hits.v8).toBe(1);
    expect(hits.v12).toBe(0);
    const cached = await page.evaluate(async () => {
      const res = await fetch("/analytics.js?v=8", { cache: "only-if-cached", mode: "same-origin" });
      if (!res.ok) throw new Error("cached recorder missed");
      return res.text();
    });
    expect(cached).toContain("__kutadguOldAnalytics");
    expect(cached).not.toContain("/api/analytics-event");
    await page.goto(origin.origin + "/analytics-cache-old.html", { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => window.__kutadguOldAnalytics === true)).toBe(true);
    expect(hits.v8).toBe(1);
    const reused = await page.evaluate(() => performance.getEntriesByType("resource")
      .filter((entry) => entry.name.includes("analytics.js?v=8"))
      .map((entry) => ({ transferSize: entry.transferSize, decodedBodySize: entry.decodedBodySize })));
    expect(reused.some((entry) => entry.transferSize === 0 && entry.decodedBodySize > 0)).toBe(true);
    await page.goto(origin.origin + "/index.html", { waitUntil: "domcontentloaded" });
    await expect.poll(() => hits.v12).toBe(1);
    expect(hits.v8).toBe(1);
    expect(await page.evaluate(() => window.__kutadguOldAnalytics === true)).toBe(false);
    const ran = await page.evaluate(async () => {
      const res = await fetch("/analytics.js?v=12", { cache: "no-store" });
      return res.text();
    });
    expect(ran).toContain("/api/analytics-event");
    expect(hits.v12).toBe(2);
  } finally {
    await context.close();
    await new Promise((resolve) => origin.server.close(resolve));
  }
});

const viewports = [
  { width: 390, height: 800, label: "phone" },
  { width: 1280, height: 900, label: "desktop" }
];

function countryPayload(code, visits, latestCountry, latestAt) {
  return {
    page_views: 10,
    book_views: 4,
    cart_adds: 1,
    whatsapp_clicks: 0,
    top_books: [],
    zero_searches: [],
    top_cart_books: [],
    verified_visit_countries: {
      version: 1,
      status: "complete",
      started_at: "2026-10-01T00:00:00Z",
      countries: code ? [{ code, visits }] : [],
      unknown_visits: code ? 0 : visits,
      latest: [{
        country: latestCountry,
        counted_at: latestAt
      }]
    }
  };
}

async function openInsights(page) {
  await page.addInitScript(() => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = [];
    window.__kutadguExposeAnalyticsRender = true;
  });
  await page.goto("/admin", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  const select = page.locator("#adminSectionSelect");
  if (await select.isVisible()) await select.selectOption("insights");
  else await page.locator('[data-admin-section="insights"]').click();
  await expect(page.locator("#analyticsVisitCountries")).toBeVisible();
  await expect(page.locator("#analyticsVisitCountryToggle")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#analyticsVisitCountryPanel")).toBeHidden();
}

for (const viewport of viewports) {
  for (const scheme of ["light", "dark"]) {
    
  }

  

  
}

async function installCountryAdmin(page) {
  await page.addInitScript(() => {
    const now = Math.floor(Date.now() / 1000);
    function sessionFor(user) {
      return {
        access_token: "access-" + user.id,
        refresh_token: "refresh-" + user.id,
        expires_at: now + 3600,
        user
      };
    }
    window.__kutadguAuthCalls = { signOut: 0 };
    window.__kutadguAllowAdmin = true;
    window.__kutadguHoldNext = false;
    window.__kutadguReleaseHeld = null;
    window.__kutadguSignOutImpl = null;
    window.__kutadguMockSession = sessionFor({ id: "admin-a", email: "a@example.com" });
    try {
      localStorage.setItem("kutadgu-admin-idle-v1", JSON.stringify({ lastActivity: Date.now(), locked: false }));
    } catch (e) {}
    window.__kutadguCountryByUser = { "admin-a": "TR", "admin-b": "FR" };
    window.__kutadguMfaApi = {
      async listFactors() {
        return { data: { all: [], totp: [], phone: [] }, error: null };
      },
      async getAuthenticatorAssuranceLevel() {
        return { data: { currentLevel: "aal2", nextLevel: "aal2" }, error: null };
      }
    };
    function chain(result) {
      const q = {};
      ["select", "eq", "in", "or", "order", "range", "is", "limit", "gte", "lte", "neq"].forEach((method) => {
        q[method] = () => q;
      });
      q.update = async () => result;
      q.insert = async () => result;
      q.delete = async () => result;
      q.maybeSingle = async () => result;
      q.single = async () => result;
      q.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      return q;
    }
    function analyticsPayload(code, visits) {
      return {
        page_views: 2,
        book_views: 1,
        cart_adds: 0,
        whatsapp_clicks: 0,
        top_books: [],
        zero_searches: [],
        verified_visit_countries: {
          status: "complete",
          countries: [{ code, visits }],
          unknown_visits: 0,
          latest: [{ country: code, counted_at: "2026-10-08T10:00:00Z" }]
        }
      };
    }
    function wrapClient() {
      return {
        auth: {
          initialize: async () => {},
          getSession: async () => ({ data: { session: window.__kutadguMockSession }, error: null }),
          getUser: async () => ({
            data: { user: window.__kutadguMockSession && window.__kutadguMockSession.user },
            error: window.__kutadguMockSession ? null : { name: "AuthSessionMissingError", message: "Auth session missing" }
          }),
          refreshSession: async () => ({
            data: { session: window.__kutadguMockSession, user: window.__kutadguMockSession && window.__kutadguMockSession.user },
            error: null
          }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          signOut: async () => {
            window.__kutadguAuthCalls.signOut += 1;
            if (window.__kutadguSignOutImpl) return window.__kutadguSignOutImpl();
            window.__kutadguMockSession = null;
            return { error: null };
          },
          signInWithPassword: async () => ({ error: null }),
          mfa: window.__kutadguMfaApi
        },
        from(table) {
          if (table === "admin_users") {
            const user = window.__kutadguMockSession && window.__kutadguMockSession.user;
            return chain(window.__kutadguAllowAdmin && user
              ? { data: { user_id: user.id }, error: null, count: 1 }
              : { data: null, error: null, count: 0 });
          }
          return chain({ data: [], error: null, count: 0 });
        },
        rpc(name, args) {
          if (name === "get_kutadgu_verified_visit_history") {
            if (typeof window.__kutadguHistoryHandler === "function") return window.__kutadguHistoryHandler(args);
            return Promise.resolve({ data: null, error: { message: "يوق", code: "PGRST202" } });
          }
          if (name !== "get_kutadgu_analytics") {
            return Promise.resolve({ data: null, error: { message: "يوق", code: "PGRST202" } });
          }
          if (window.__kutadguHoldNext) {
            window.__kutadguHoldNext = false;
            return new Promise((resolve) => {
              window.__kutadguReleaseHeld = () => resolve({
                data: analyticsPayload("JP", 9),
                error: null
              });
            });
          }
          const id = window.__kutadguMockSession && window.__kutadguMockSession.user && window.__kutadguMockSession.user.id;
          const code = window.__kutadguCountryByUser[id] || "TR";
          return Promise.resolve({ data: analyticsPayload(code, code === "FR" ? 2 : 4), error: null });
        },
        storage: { from() { return { upload: async () => ({ error: null }), getPublicUrl() { return { data: { publicUrl: "" } }; } }; } }
      };
    }
    let supabaseValue;
    Object.defineProperty(window, "supabase", {
      configurable: true,
      enumerable: true,
      get() { return supabaseValue; },
      set(value) {
        if (value && typeof value.createClient === "function") {
          value.createClient = function () { return wrapClient(); };
        }
        supabaseValue = value;
      }
    });
  });
}

async function openCountryAdmin(page) {
  await installCountryAdmin(page);
  await page.goto("/admin", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  const select = page.locator("#adminSectionSelect");
  if (await select.isVisible()) await select.selectOption("insights");
  else await page.locator('[data-admin-section="insights"]').click();
  await expect(page.locator("#analyticsVisitCountryTotals")).toContainText("تۈركىيە");
}

async function showInsights(page) {
  const select = page.locator("#adminSectionSelect");
  if (await select.isVisible()) await select.selectOption("insights");
  else if (await page.locator('[data-admin-section="insights"]').isVisible()) {
    await page.locator('[data-admin-section="insights"]').click();
  }
}

async function holdNextCountryRead(page) {
  await page.evaluate(() => {
    window.__kutadguReleaseHeld = null;
    window.__kutadguHoldNext = true;
  });
  await page.locator("#reloadAnalytics").click();
  await page.waitForFunction(() => typeof window.__kutadguReleaseHeld === "function");
}

function installHistoryAdmin(page) {
  return page.addInitScript(() => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = [];
    window.__kutadguExposeAnalyticsRender = true;
    window.__kutadguHistoryMode = "ok";
    window.__kutadguHistoryCalls = [];
    window.__kutadguAnalyticsMode = "ok";
    window.__kutadguAnalyticsCalls = [];
    function chain() {
      const q = {};
      ["select", "eq", "in", "or", "order", "range", "is", "limit", "gte", "lte", "neq"].forEach((method) => {
        q[method] = () => q;
      });
      q.maybeSingle = async () => ({ data: null, error: null });
      q.then = (resolve, reject) => Promise.resolve({ data: [], error: null, count: 0 }).then(resolve, reject);
      return q;
    }
    function analyticsPayload(days) {
      if (Number(days) === 7) {
        return {
          page_views: 1,
          book_views: 1,
          cart_adds: 0,
          whatsapp_clicks: 0,
          top_books: [],
          zero_searches: [],
          verified_visit_countries: {
            status: "complete",
            countries: [{ code: "JP", visits: 1 }],
            unknown_visits: 0,
            latest: [{ country: "JP", counted_at: "2026-10-08T08:00:00Z" }]
          }
        };
      }
      const countries = [];
      for (let i = 0; i < 21; i += 1) countries.push({ code: String.fromCharCode(65 + i) + "A", visits: 40 - i });
      countries.push({ code: "HK", visits: 3 });
      return {
        page_views: 4,
        book_views: 1,
        cart_adds: 0,
        whatsapp_clicks: 0,
        top_books: [],
        zero_searches: [],
        verified_visit_countries: {
          status: "complete",
          countries,
          unknown_visits: 1,
          latest: [{ country: "HK", counted_at: "2026-10-08T09:30:00Z" }]
        }
      };
    }
    function historyBody(args) {
      const days = Number(args && args.p_days) || 30;
      const offset = Number(args && args.p_offset) || 0;
      const limit = Number(args && args.p_limit) || 20;
      let rows;
      let asOf;
      if (days === 7) {
        rows = [{ country: "JP", counted_at: "2026-10-08T08:00:00Z" }];
        asOf = "2026-10-09T08:00:00.000Z";
      } else {
        const base = Date.parse("2026-10-08T09:30:00Z");
        rows = [{ country: null, counted_at: new Date(base).toISOString() }];
        const same = new Date(base - 60000).toISOString();
        rows.push({ country: "DE", counted_at: same });
        rows.push({ country: "FR", counted_at: same });
        for (let i = 3; i < 20; i += 1) {
          rows.push({ country: "TR", counted_at: new Date(base - (i + 1) * 60000).toISOString() });
        }
        rows.push({ country: "SA", counted_at: new Date(base - 50 * 60000).toISOString() });
        asOf = args && args.p_as_of ? String(args.p_as_of) : "2026-10-09T12:00:00.000Z";
      }
      const pageRows = rows.slice(offset, offset + limit);
      const snapshotId = args && args.p_snapshot
        ? String(args.p_snapshot)
        : (days === 7 ? "70000000-0000-4000-8000-000000000007" : "30000000-0000-4000-8000-000000000030");
      return {
        schema_version: 1,
        status: "complete",
        timezone: "Europe/Istanbul",
        window_hours: 3,
        days,
        as_of: asOf,
        snapshot_id: snapshotId,
        offset,
        limit,
        next_offset: offset + pageRows.length,
        total: rows.length,
        page_count: pageRows.length,
        has_more: offset + pageRows.length < rows.length,
        range_start: days === 7 ? "2026-10-03" : "2026-09-10",
        range_end: "2026-10-09",
        rows: pageRows
      };
    }
    window.__kutadguAnalyticsDb = {
      from() { return chain(); },
      rpc(name, args) {
        if (name === "get_kutadgu_verified_visit_history") {
          window.__kutadguHistoryCalls.push(args || {});
          if (window.__kutadguHistoryMode === "missing") {
            return Promise.resolve({ data: null, error: { message: "يوق", code: "PGRST202" } });
          }
          if (window.__kutadguHistoryMode === "fail") {
            return Promise.resolve({ data: null, error: { message: "خاتىرە ئوقۇلمىدى" } });
          }
          if (window.__kutadguHistoryHold) {
            window.__kutadguHistoryHold = false;
            return new Promise((resolve) => {
              window.__kutadguReleaseHistory = () => resolve({ data: historyBody(args), error: null });
            });
          }
          if (args && Number(args.p_offset) > 0 && (!args.p_as_of || !args.p_snapshot)) {
            return Promise.resolve({ data: null, error: { message: "snapshot missing" } });
          }
          return Promise.resolve({ data: historyBody(args), error: null });
        }
        if (name !== "get_kutadgu_analytics") {
          return Promise.resolve({ data: null, error: { message: "يوق", code: "PGRST202" } });
        }
        window.__kutadguAnalyticsCalls.push(args || {});
        if (window.__kutadguAnalyticsMode === "error") {
          return Promise.resolve({ data: null, error: { message: "ئانالىتىكا ئوقۇلمىدى" } });
        }
        if (window.__kutadguAnalyticsMode === "throw") {
          return Promise.reject(new Error("ئانالىتىكا ئۈزۈلدى"));
        }
        return Promise.resolve({ data: analyticsPayload(args && args.p_days), error: null });
      }
    };
  });
}

async function showHistory(page) {
  const select = page.locator("#adminSectionSelect");
  if (await select.isVisible()) await select.selectOption("insights");
  else await page.locator('[data-admin-section="insights"]').click();
  await page.locator("#analyticsVisitCountryToggle").click();
  await page.locator("#reloadAnalytics").click();
  await expect(page.locator("#analyticsVisitCountryLatestTitle")).toHaveText("تاللانغان ئارىلىقتىكى زىيارەت خاتىرىسى");
}

for (const viewport of viewports) {
  
}

for (const viewport of viewports) {
  
}

for (const viewport of viewports) {
  for (const failure of [
    { mode: "error", label: "returned error", text: "ئانالىتىكا ئوقۇلمىدى" },
    { mode: "throw", label: "rejected promise", text: "ئانالىتىكا ئۈزۈلدى" }
  ]) {
    
  }
}

for (const viewport of viewports) {
  
}
