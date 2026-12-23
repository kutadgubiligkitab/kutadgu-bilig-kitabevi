const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");

// Every add or upload screen has a «بىكار قىلىش», lists share one search height, and only a disabled staff
// member can be removed for good. (The mock answers both the staff and the profile read with these rows.)
const STAFF = [
  { id: "11111111-1111-4111-8111-111111111111", user_id: "11111111-1111-4111-8111-111111111111", email: "active@example.com", full_name: "A", active: true, created_at: "2026-10-01T10:00:00Z" },
  { id: "22222222-2222-4222-8222-222222222222", user_id: "22222222-2222-4222-8222-222222222222", email: "stopped@example.com", full_name: "B", active: false, created_at: "2026-10-01T10:00:00Z" },
  { id: "33333333-3333-4333-8333-333333333333", user_id: "33333333-3333-4333-8333-333333333333", email: "gone@example.com", full_name: "C", active: false, created_at: "2026-10-01T10:00:00Z", deleted_at: "2026-11-01T10:00:00Z" }
];

async function openStaff(page) {
  await installAdmin(page, { catalog: STAFF });
  await page.goto("/admin-new.html#system", { waitUntil: "domcontentloaded" });
  await page.locator("summary", { hasText: "كىتاب قوشۇش خادىملىرى" }).click();
  await expect(page.locator(".admin-staff-row")).toHaveCount(2);
}

test("only a disabled staff member can be deleted, after a confirmation", async ({ page }) => {
  await openStaff(page);
  const rows = page.locator(".admin-staff-row");
  await expect(rows.filter({ hasText: "active@example.com" })).toContainText("ئىشلەۋاتىدۇ");
  await expect(rows.filter({ hasText: "active@example.com" }).locator("[data-staff-delete]")).toHaveCount(0);
  await expect(rows.filter({ hasText: "stopped@example.com" })).toContainText("بىكار قىلىنغان");
  await expect(page.locator("body")).not.toContainText("gone@example.com");

  // the new admin page asks in its own box
  const remove = rows.filter({ hasText: "stopped@example.com" }).locator("[data-staff-delete]");
  const calls = () => page.evaluate(() => window.__calls.filter((c) => c.name === "delete_kutadgu_book_staff"));
  const dialog = page.locator("#knDialog");
  await remove.click();
  await expect(dialog).toContainText("راستتىنلا ئۆچۈرەمسىز؟");
  await dialog.getByRole("button", { name: "بىكار قىلىش" }).click();
  expect(await calls()).toHaveLength(0);

  await remove.click();
  await dialog.getByRole("button", { name: "ھەئە" }).click();
  await expect.poll(calls).toEqual([{ name: "delete_kutadgu_book_staff", args: { p_user_id: STAFF[1].user_id } }]);
});

test("the question before adding a staff member answers no with «بىكار قىلىش»", async ({ page }) => {
  await openStaff(page);
  await page.locator("#bookStaffEmail").fill("new@example.com");
  await page.locator("#bookStaffAddForm button[type=submit]").click();
  await page.locator("#knDialog").getByRole("button", { name: "بىكار قىلىش" }).click();
  await expect(page.locator("#knDialog")).toBeHidden();
  expect(await page.evaluate(() => window.__calls.filter((c) => /add_kutadgu_book_staff/.test(c.name)))).toHaveLength(0);
});

test("the staff and announcement forms can be cancelled", async ({ page }) => {
  await openStaff(page);
  const email = page.locator("#bookStaffEmail");
  await email.fill("new@example.com");
  await page.locator("#bookStaffAddForm button[type=reset]").click();
  await expect(email).toHaveValue("");
  await expect(page.locator("#announceResetBtn")).toHaveText("بىكار قىلىش");
  await expect(page.locator("#heroCancel")).toHaveText("بىكار قىلىش");
  await expect(page.locator("#coverRepairCancelBtn")).toHaveText("بىكار قىلىش");
  await expect(page.locator("#cancelBookEdit")).toHaveText("بىكار قىلىش");
});

for (const width of [375, 1280]) {
  test(`search boxes share one height and the order filters fit (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await installAdmin(page);
    await page.goto("/admin-new.html#orders", { waitUntil: "domcontentloaded" });
    const box = async (selector) => {
      await expect(page.locator(selector)).toBeVisible();
      return page.locator(selector).boundingBox();
    };
    const search = await box("#adminOrderSearch");
    const filter = await box("#adminOrderStatusFilter");
    const refresh = await box("#knOrderRefresh");
    expect(Math.round(search.height)).toBe(46);
    expect(Math.round(filter.height)).toBe(46);
    if (width > 900) {
      expect(Math.abs(search.y - filter.y)).toBeLessThan(2);
      expect(Math.abs(search.y - refresh.y)).toBeLessThan(2);
    }
    for (const [hash, selector] of [["books", "#knBookSearch"], ["customers", "#memberSearch"]]) {
      await page.goto("/admin-new.html#" + hash, { waitUntil: "domcontentloaded" });
      expect(Math.round((await box(selector)).height)).toBe(46);
    }
  });
}

test("the feedback form can be cancelled and the draft is dropped", async ({ page }) => {
  await page.addInitScript(() => {
    window.__kutadguFeedbackMember = {
      ready: Promise.resolve(),
      getUser() { return { id: "member-a" }; },
      getProfile() { return { status: "active", full_name: "ئەزا" }; },
      isBlocked() { return false; },
      getClient() { return { rpc() { throw new Error("nothing is sent on cancel"); } }; }
    };
  });
  await page.goto("/feedback", { waitUntil: "domcontentloaded" });
  const body = page.locator("#feedbackBody");
  await body.fill("سىناق پىكىر");
  await page.locator("#feedbackCancel").click();
  await expect(body).toHaveValue("");
  await expect(page.locator("#feedbackCount")).toHaveText("0 / 2,000");
});
