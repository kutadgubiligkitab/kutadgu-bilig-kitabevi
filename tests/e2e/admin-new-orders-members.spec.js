const { test, expect } = require("./playwright-test");

// Orders and members in the new admin page: the lists, the detail screens, the status question boxes and
// the cart-link switch. Every save goes through the old admin code.

const ADMIN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function memberRows() {
  const rows = [];
  for (let i = 1; i <= 25; i += 1) {
    rows.push({
      id: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"),
      email: "member" + i + "@example.com",
      full_name: "ئەزا " + i,
      phone: "900" + i,
      country: "تۈركىيە",
      last_visit_country: "TR",
      city: "ئانكارا",
      status: "active",
      created_at: new Date(Date.UTC(2024, 0, 1, 0, 0, i)).toISOString(),
      last_login_at: null,
      last_seen_at: null,
      visit_count: i,
      last_page: "/book/" + i,
      cart: i === 2,
      order_count: i === 3 ? 2 : 0,
      order_total: i === 3 ? 250 : 0
    });
  }
  return rows;
}

function orderRows() {
  return [
    { id: "o1", order_no: "KB-1001", user_id: null, status: "confirmed", stock_committed: true, items: [{ id: "1", title: "Alpha Book", qty: 2, price: 10 }], total: 20, total_qty: 2, customer_name: "Test Buyer One", customer_phone: "5550001", customer_city: "Ankara", customer_address: "Test street 1", delivery_method: "cargo", customer_note: "", created_at: "2026-05-02T10:00:00Z", updated_at: "2026-05-02T10:00:00Z" },
    { id: "o2", order_no: "KB-1002", user_id: null, status: "prepared", stock_committed: false, items: [{ id: "2", title: "Beta Book", qty: 1, price: 12 }], total: 12, total_qty: 1, customer_name: "Test Buyer Two", customer_phone: "5550002", customer_city: "Izmir", customer_address: "Test street 2", delivery_method: "cargo", customer_note: "note", created_at: "2026-05-03T10:00:00Z", updated_at: "2026-05-03T10:00:00Z" }
  ];
}

async function install(page, opts) {
  if (opts && opts.global) await page.addInitScript(() => { window.__startGlobal = true; });
  await page.addInitScript(({ adminId, members, orders, withOrders }) => {
    window.__kutadguSkipAdminAuth = true;
    window.__calls = [];
    window.__orderWrites = [];
    window.__cartShare = { global: !!(window.__startGlobal), grants: {} };
    const token = (aal, userId) => "e30." + btoa(JSON.stringify({ aal, sub: userId })).replace(/=+$/g, "") + ".sig";
    function answer(args) {
      const pageIndex = Math.max(0, Number(args.p_page) || 0);
      const matched = members.slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      return { total: matched.length, page: pageIndex, page_size: 20, rows: matched.slice(pageIndex * 20, pageIndex * 20 + 20), stats: { members: members.length, visits: 1, orders: 0, revenue: 0 } };
    }
    function chain(table) {
      const rec = { table, filters: [] };
      const q = {};
      ["select", "range", "or", "order", "in", "limit", "is", "neq", "gte", "lte", "ilike"].forEach((m) => { q[m] = () => q; });
      q.eq = (k, v) => { rec.filters.push([k, v]); return q; };
      q.update = (payload) => { rec.op = "update"; rec.payload = payload; return q; };
      q.then = (resolve, reject) => {
        let res;
        if (table === "orders" && rec.op === "update") {
          window.__orderWrites.push({ payload: rec.payload, filters: rec.filters });
          const id = (rec.filters.find((f) => f[0] === "id") || [])[1];
          const row = orders.find((o) => o.id === id);
          if (row) row.status = rec.payload.status;
          res = { data: [{ id, status: rec.payload.status, stock_committed: true, updated_at: "2026-05-04T00:00:00Z" }], error: null };
        } else if (table === "orders") {
          res = { data: orders.map((o) => ({ ...o })), error: null, count: orders.length };
        } else {
          res = { data: [], error: null, count: 0 };
        }
        return Promise.resolve(res).then(resolve, reject);
      };
      return q;
    }
    window.__kutadguAnalyticsDb = {
      auth: {
        getSession: async () => ({ data: { session: { access_token: token("aal2", adminId), user: { id: adminId } } }, error: null }),
        mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal2", nextLevel: "aal2" }, error: null }) }
      },
      rpc(name, args) {
        window.__calls.push({ name, args });
        if (name === "admin_member_directory_page") return Promise.resolve({ data: answer(args), error: null });
        if (name === "set_member_status") return Promise.resolve({ data: null, error: null });
        if (name === "admin_cart_share_state") {
          const ids = Array.isArray(args.p_user_ids) ? args.p_user_ids : [];
          return Promise.resolve({ data: { global_enabled: window.__cartShare.global === true, self_id: adminId, self_granted: false, self_eligible: true, grants: ids.map((id) => ({ id, granted: window.__cartShare.grants[id] === true })) }, error: null });
        }
        if (name === "admin_set_cart_share_grant") {
          window.__cartShare.grants[args.p_user_id] = args.p_granted === true;
          return Promise.resolve({ data: { user_id: args.p_user_id, granted: args.p_granted === true }, error: null });
        }
        return Promise.resolve({ data: null, error: { message: "unexpected rpc" } });
      },
      from(table) { return chain(table); }
    };
    window.__kutadguMemberCartAdminClient = {
      auth: { getSession: async () => window.__kutadguAnalyticsDb.auth.getSession() },
      rpc() { return Promise.resolve({ data: [{ book_id: "10", quantity: 2, title: "Cart Book One" }], error: null }); }
    };
  }, { adminId: ADMIN, members: memberRows(), orders: orderRows(), withOrders: !!(opts && opts.orders) });
}

async function openMembers(page) {
  await page.goto("/admin-new.html#customers", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.locator("#knMemberRefresh").click();
  await expect(page.locator("#knMemberList [data-kn-member]")).toHaveCount(20);
}
async function openOrders(page) {
  await page.goto("/admin-new.html#orders", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await expect(page.locator("#knOrderList [data-kn-order]")).toHaveCount(2);
}
const calls = (page, name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n).map((c) => c.args), name);
async function noOverflow(page) {
  const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(o.s, JSON.stringify(o)).toBeLessThanOrEqual(o.c + 1);
}

test.describe("new admin: members", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the list shows names and contacts and never a country; a tap opens the member", async ({ page }) => {
    await install(page);
    await openMembers(page);
    const text = await page.locator("#knMain").innerText();
    expect(text).not.toContain("تۈركىيە");
    expect(text).not.toMatch(/دۆلەت/);
    await page.locator("#knMemberList [data-kn-member]").first().click();
    await expect(page.locator("#knMemberDetailView")).toBeVisible();
    await expect(page.locator("#knMemberListView")).toBeHidden();
    await expect(page.locator("#knMemberDetailHost h2")).toContainText("ئەزا 25");
    await expect(page.locator("#knMemberDetailHost")).not.toContainText("تۈركىيە");
    await noOverflow(page);
    await page.locator("#knMemberBack").click();
    await expect(page.locator("#knMemberListView")).toBeVisible();
  });

  test("the cart link switch for one member saves that member only", async ({ page }) => {
    await install(page);
    await openMembers(page);
    await page.locator("#knMemberList [data-kn-member]").nth(1).click();
    const sw = page.locator("#knShareSwitch");
    await expect(sw).toBeVisible();
    await expect(sw).not.toBeChecked();
    await sw.check();
    await expect.poll(async () => (await calls(page, "admin_set_cart_share_grant")).length).toBe(1);
    const [call] = await calls(page, "admin_set_cart_share_grant");
    expect(call.p_granted).toBe(true);
    await expect(page.locator("#knShareSwitch")).toBeChecked();
    await expect(page.locator("#knShareSwitch")).toBeEnabled();
  });

  test("when the global switch is on the detail explains it and has no switch", async ({ page }) => {
    await install(page, { global: true });
    await openMembers(page);
    await page.locator("#knMemberList [data-kn-member]").first().click();
    await expect(page.locator("#knMemberDetailHost")).toContainText("ئومۇمىي ئىجازەت ئوچۇق");
    await expect(page.locator("#knShareSwitch")).toHaveCount(0);
  });

  test("suspending asks in an in-page box first, and saying no changes nothing", async ({ page }) => {
    const natives = [];
    page.on("dialog", async (d) => { natives.push(d.type()); await d.dismiss(); });
    await install(page);
    await openMembers(page);
    await page.locator("#knMemberList [data-kn-member]").first().click();
    await page.locator("#knMemberStatusBtn").click();
    await expect(page.locator("#knDialog")).toBeVisible();
    await page.locator("#knDialogActions button", { hasText: "بىكار قىلىش" }).click();
    await page.waitForTimeout(300);
    expect((await calls(page, "set_member_status")).length).toBe(0);
    await page.locator("#knMemberStatusBtn").click();
    await expect(page.locator("#knDialog")).toBeVisible();
    await page.locator("#knDialogActions button.kn-btn-primary, #knDialogActions button.kn-btn-danger").first().click();
    await expect.poll(async () => (await calls(page, "set_member_status")).length).toBe(1);
    const [c] = await calls(page, "set_member_status");
    expect(c.new_status).toBe("suspended");
    expect(c.member_id).toBe("00000000-0000-4000-8000-000000000025");
    expect(natives).toEqual([]);
  });

  test("the saved cart of the member is shown inside the detail screen", async ({ page }) => {
    await install(page);
    await openMembers(page);
    await page.locator("#knMemberList [data-kn-member]").first().click();
    await expect(page.locator("#knMemberCartHost #memberCartPanel")).toBeVisible();
    await expect(page.locator("#knMemberCartHost")).toContainText("Cart Book One");
  });

  test("reviews and feedback tabs show their panels", async ({ page }) => {
    await install(page);
    await openMembers(page);
    await page.locator('[data-kn-tab="reviews"]').click();
    await expect(page.locator("#bookReviewsCard")).toBeVisible();
    await page.locator('[data-kn-tab="feedback"]').click();
    await expect(page.locator("#websiteFeedbackCard")).toBeVisible();
    await expect(page.locator("#bookReviewsCard")).toBeHidden();
    await noOverflow(page);
  });

  test("nothing private stays drawn when the dashboard closes", async ({ page }) => {
    await install(page);
    await openMembers(page);
    await page.locator("#knMemberList [data-kn-member]").first().click();
    await page.evaluate(() => { document.getElementById("dashboardPanel").hidden = true; });
    await expect(page.locator("#knMemberList")).toHaveText("");
    await expect(page.locator("#knMemberDetailHost")).toHaveText("");
  });
});

test.describe("new admin: orders", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("orders list, open one, change its status after an in-page question", async ({ page }) => {
    const natives = [];
    page.on("dialog", async (d) => { natives.push(d.type()); await d.dismiss(); });
    await install(page);
    await openOrders(page);
    await expect(page.locator("#knOrderList")).toContainText("Test Buyer One");
    await expect(page.locator("#knOrderList")).toContainText("KB-1001");
    await page.locator('[data-kn-order="o1"]').click();
    await expect(page.locator("#knOrderDetailView")).toBeVisible();
    await expect(page.locator("#adminOrderDetail")).toContainText("Test street 1");
    await expect(page.locator("#adminOrderDetail")).toContainText("Alpha Book");
    await noOverflow(page);
    await page.locator("#adminOrderStatusSelect").selectOption("shipped");
    await page.locator("#adminOrderStatusSave").click();
    await expect(page.locator("#knDialog")).toBeVisible();
    await page.locator("#knDialogActions button", { hasText: "بىكار قىلىش" }).click();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.__orderWrites.length)).toBe(0);
    await page.locator("#adminOrderStatusSave").click();
    await expect(page.locator("#knDialog")).toBeVisible();
    await page.locator("#knDialogActions button.kn-btn-primary").click();
    await expect.poll(() => page.evaluate(() => window.__orderWrites.length)).toBe(1);
    const w = await page.evaluate(() => window.__orderWrites[0]);
    expect(w.payload).toEqual({ status: "shipped" });
    expect(w.filters).toEqual([["id", "o1"]]);
    await expect(page.locator("#adminOrderStatusMsg")).toContainText("ھالەت يېڭىلاندى");
    expect(natives).toEqual([]);
    await page.locator("#knOrderBack").click();
    await expect(page.locator("#knOrderListView")).toBeVisible();
    await expect(page.locator('[data-kn-order="o1"]')).toContainText("كارگوغا بېرىلدى");
  });

  test("cancelling an order asks the stronger question", async ({ page }) => {
    await install(page);
    await openOrders(page);
    await page.locator('[data-kn-order="o2"]').click();
    await page.locator("#adminOrderStatusSelect").selectOption("cancelled");
    await page.locator("#adminOrderStatusSave").click();
    await expect(page.locator("#knDialog")).toBeVisible();
    await expect(page.locator("#knDialogTitle")).toContainText("بىكار قىلىش");
    // two «بىكار قىلىش» would read as «yes, cancel it»
    await expect(page.locator("#knDialogActions button", { hasText: "بىكار قىلىش" })).toHaveCount(0);
    await page.locator("#knDialogActions button", { hasText: "ياق" }).click();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.__orderWrites.length)).toBe(0);
  });

  test("the order search and status filter are inside the new screen", async ({ page }) => {
    await install(page);
    await openOrders(page);
    await expect(page.locator("#knOrderFilters #adminOrderSearch")).toBeVisible();
    await expect(page.locator("#knOrderFilters #adminOrderStatusFilter")).toBeVisible();
    const text = await page.locator("#knMain").innerText();
    expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}]/u);
  });
});
