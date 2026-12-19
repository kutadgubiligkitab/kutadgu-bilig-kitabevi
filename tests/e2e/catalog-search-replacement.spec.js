// Replacement for catalog-search-failure.spec.js. The old on-page search widget
// (#searchCategory select, #searchResults, data-search-state) was removed by the redesign.
// Search now lives on the catalog (books.html?q=), so these checks keep the same intent there:
// a failed read is an error with retry, not an empty result; the query survives; retry succeeds;
// a genuine empty response shows the empty copy.
const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const FOUND_TITLE = "سېھىرلىك باغ";
const FAIL_QUERY = "يېڭىلمىسۈز";
const ZERO_QUERY = "zzzz-no-such-book";

function bookRow() {
  return {
    id: 88001,
    title: FOUND_TITLE,
    author: "سىناق ئاپتور",
    category: "رومانلار",
    price: 42,
    image_url: "/kutadgu-logo.png",
    is_active: true,
    stock: 3,
    stock_status: "in_stock",
    submission_status: "approved",
    created_at: "2026-09-01T00:00:00Z",
    source: "romanlar.html"
  };
}

function decode(url) {
  try { return decodeURIComponent(url); } catch (err) { return url; }
}

// mode: "fail" (500 for search reads), "recover" (fail once, then return the book), "empty" (genuine no-match)
async function routeBooks(page, mode) {
  let failures = 0;
  await page.route("**/rest/v1/books**", async (route) => {
    const req = route.request();
    if (req.method() === "HEAD") {
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "content-range": "0-0/1" }, body: "" });
    }
    if (req.method() !== "GET") return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    const text = decode(req.url());
    const isSearch = text.includes("ilike") || text.includes(FAIL_QUERY) || text.includes(ZERO_QUERY);
    if (!isSearch) return route.fulfill({ status: 200, contentType: "application/json", headers: { "content-range": "0-0/1" }, body: "[]" });
    if (mode === "fail" || (mode === "recover" && failures === 0)) {
      failures += 1;
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "search down" }) });
    }
    if (mode === "empty") {
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "content-range": "*/0" }, body: "[]" });
    }
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "content-range": "0-0/1" }, body: JSON.stringify([bookRow()]) });
  });
}

test.describe("catalog search failure stays distinct from an empty result", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a failed search shows an error with retry, not the empty copy, and keeps the query", async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await routeBooks(page, "fail");
    await page.goto(`/books.html?q=${encodeURIComponent(FAIL_QUERY)}`, { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    const list = page.locator("#catList");
    await expect(list.locator(".kt-cat-state[role='alert']")).toBeVisible({ timeout: 15_000 });
    await expect(list.locator(".kt-cat-retry")).toBeVisible();
    await expect(list).not.toContainText("ئىزدەشكە ماس كىتاب تاپالمىدۇق");
    await expect(page.locator("#ktSearch")).toHaveValue(FAIL_QUERY);
  });

  test("retry after a failed read shows the book and keeps the query", async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await routeBooks(page, "recover");
    await page.goto(`/books.html?q=${encodeURIComponent(FAIL_QUERY)}`, { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    const list = page.locator("#catList");
    await expect(list.locator(".kt-cat-retry")).toBeVisible({ timeout: 15_000 });
    await list.locator(".kt-cat-retry").click();
    await expect(list.locator("a.kt-cover[href*='88001']").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("#ktSearch")).toHaveValue(FAIL_QUERY);
  });

  test("a genuine empty response shows the empty copy, not the error", async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await routeBooks(page, "empty");
    await page.goto(`/books.html?q=${encodeURIComponent(ZERO_QUERY)}`, { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    const list = page.locator("#catList");
    await expect(list.locator(".kt-cat-state")).toContainText("ئىزدەشكە ماس كىتاب تاپالمىدۇق", { timeout: 15_000 });
    await expect(list.locator(".kt-cat-state[role='alert']")).toHaveCount(0);
  });
});
