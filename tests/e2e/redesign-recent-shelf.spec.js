const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * Replacement for the old Recently Viewed card-spacing spec. The redesign keeps
 * history in localStorage "kutadgu-recent" (kt-recent.js) and renders it as the
 * #shelfRecent shelf on the homepage and book pages. These checks keep the
 * ordering, the clear control and the empty state, which are customer behavior.
 */

const STORAGE_KEY = "kutadgu-recent";

function fixtureBooks() {
  return [91001, 91002, 91003, 91005].map((id, i) => ({
    id,
    title: `ئاخىرقى كىتاب ${i + 1}`,
    author: `ئاپتور ${i + 1}`,
    price: 30 + i,
    source: "romanlar.html",
    image_url: "/kutadgu-logo.png",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z"
  }));
}

async function mockBooks(page) {
  const all = fixtureBooks();
  await page.route("**/rest/v1/books**", async (route) => {
    const req = route.request();
    if (!["GET", "HEAD"].includes(req.method())) {
      return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    }
    const url = new URL(req.url());
    const idFilter = url.searchParams.get("id") || "";
    let rows = all;
    if (idFilter.startsWith("in.(")) {
      const ids = idFilter.slice(4, -1).split(",").map((v) => Number(v));
      rows = all.filter((row) => ids.includes(row.id));
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": `0-${Math.max(rows.length - 1, 0)}/${rows.length}` },
      body: JSON.stringify(rows)
    });
  });
}

async function seedHistory(page, ids) {
  await page.addInitScript(([key, value]) => {
    if (!sessionStorage.getItem("kt-recent-seeded")) {
      sessionStorage.setItem("kt-recent-seeded", "1");
      localStorage.setItem(key, value);
    }
  }, [STORAGE_KEY, JSON.stringify(ids)]);
}

async function openHome(page) {
  await H.installCategoryDirectoryFixture(page);
  await H.openFresh(page, "/");
}

test.describe("Redesign recently viewed shelf", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await mockBooks(page);
  });

  test("history shows newest first on the homepage shelf", async ({ page }) => {
    await seedHistory(page, ["91003", "91002", "91005"]);
    await openHome(page);
    const shelf = page.locator("#shelfRecent");
    await expect(shelf).toBeVisible({ timeout: 20000 });
    const hrefs = await shelf.locator(".kt-meta-link").evaluateAll((links) =>
      links.map((a) => a.getAttribute("href") || "")
    );
    expect(hrefs.length).toBe(3);
    expect(hrefs[0]).toContain("91003");
    expect(hrefs[1]).toContain("91002");
    expect(hrefs[2]).toContain("91005");
  });

  test("the clear control empties the shelf and its storage", async ({ page }) => {
    await seedHistory(page, ["91003", "91002"]);
    await openHome(page);
    await expect(page.locator("#shelfRecent")).toBeVisible({ timeout: 20000 });
    await page.locator("#shelfRecentClear").click();
    await expect(page.locator("#shelfRecent")).toBeHidden();
    const stored = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY);
    expect(JSON.parse(stored || "[]")).toEqual([]);
  });

  test("with no history the shelf stays hidden", async ({ page }) => {
    await openHome(page);
    await expect(page.locator("#shelfRecent")).toBeHidden();
  });
});
