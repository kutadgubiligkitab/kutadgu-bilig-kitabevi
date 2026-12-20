const { test, expect } = require("./legacy-engine-test");

const SECTIONS = {
  books: "#booksCard",
  submissions: "#submissionsCard",
  overview: "#overviewSection",
  storefront: "#announcementCard",
  "import-covers": "#coverRepairCard",
  insights: "#analyticsManagement",
  customers: "#memberManagement",
  orders: "#orderManagement",
  system: "#maintenanceCard"
};

async function openAuthorizedAdmin(page, hash = "") {
  await page.addInitScript(() => {
    window.__kutadguSkipAdminAuth = true;
  });
  await page.goto("/admin" + hash, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
}

async function expectOnlySection(page, id) {
  for (const [key, selector] of Object.entries(SECTIONS)) {
    const loc = page.locator(selector);
    if (key === id) await expect(loc).toBeVisible();
    else await expect(loc).toBeHidden();
  }
  await expect(page.locator(`[data-admin-section="${id}"]`)).toHaveClass(/is-active/);
  await expect(page.locator(`[data-admin-section="${id}"]`)).toHaveAttribute("aria-current", "page");
  await expect(page.locator("#adminSectionSelect")).toHaveValue(id);
  await expect.poll(() => page.evaluate(() => location.hash)).toBe("#" + id);
}

test.describe("admin navigation", () => {
  test("login gate unchanged and dashboard stays hidden before auth", async ({ page }) => {
    await page.goto("/admin#system", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#loginPanel")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#dashboardPanel")).toBeHidden();
    await expect(page.locator("#loginForm")).toBeVisible();
    await expect(page.locator("#maintenanceCard")).toBeHidden();
    await expect(page.locator("#mfaCard")).toBeHidden();
    await expect(page.locator("#bookStaffCard")).toBeHidden();
    await expect(page.locator("#mfaGatePanel")).toBeHidden();
    await expect(page.locator("#booksCard")).toBeHidden();
  });

  

  

  

  

  

  

  test("book and import modals open from Books independently of sections", async ({ page }) => {
    await openAuthorizedAdmin(page);
    await page.locator("#newBookBtn").click();
    await expect(page.locator("#bookModal")).toBeVisible();
    await page.locator("#closeBookModal").click();
    await expect(page.locator("#bookModal")).toBeHidden();

    await page.locator("#importCsvBtn").click();
    await expect(page.locator("#importModal")).toBeVisible();
    await page.locator("#closeImportModal").click();
    await expect(page.locator("#importModal")).toBeHidden();
  });

  
});
