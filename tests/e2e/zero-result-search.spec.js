const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * Search analytics on the redesigned catalog: a completed search is recorded
 * once with its confirmed count, a zero-result search adds zero_result_search,
 * and blank, sensitive, failed and unknown-count cases follow main's rules.
 */

function searchEvents(events) {
  return events.filter((row) => row && (row.event_name === "search" || row.event_name === "zero_result_search"));
}

async function installSearchMocks(page, events, options = {}) {
  const state = { failQuery: options.failQuery || "", omitRange: false };
  await page.addInitScript(() => {
    let core;
    Object.defineProperty(window, "KutadguAnalyticsCore", {
      configurable: true,
      enumerable: true,
      get() { return core; },
      set(value) {
        if (value && typeof value.shouldRecordRemote === "function" && !value.__localZeroSearchProbe) {
          const original = value.shouldRecordRemote.bind(value);
          value.shouldRecordRemote = function (host, path) {
            const name = String(host || "").toLowerCase().replace(/:\d+$/, "");
            if (name === "127.0.0.1" || name === "localhost" || name === "::1" || name === "[::1]") {
              const clean = String(path || "").split("?")[0].toLowerCase();
              if (/(^|\/)admin\.html$/.test(clean) || /(^|\/)book-staff\.html$/.test(clean)) return false;
              return true;
            }
            return original(host, path);
          };
          value.__localZeroSearchProbe = true;
        }
        core = value;
      }
    });
  });
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  await page.route("**/app-config.js*", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("multiVolumeBooks:true", "multiVolumeBooks:false");
    return route.fulfill({ status: 200, contentType: "application/javascript; charset=utf-8", body });
  });
  await page.route("**/rest/v1/analytics_events**", async (route) => {
    if (["POST", "PUT", "PATCH"].includes(route.request().method())) {
      try { events.push(route.request().postDataJSON()); } catch (err) { events.push({}); }
      return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await page.route("**/rest/v1/books**", async (route) => {
    const req = route.request();
    let url = req.url();
    try { url = decodeURIComponent(url); } catch (err) {}
    if (state.failQuery && req.method() !== "HEAD" && url.includes(state.failQuery)) {
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "catalog down" }) });
    }
    if (req.method() === "HEAD") {
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "content-range": "0-0/1" }, body: "" });
    }
    const hit = url.includes("ilike.*ئانا*");
    const rows = hit ? [{
      id: 1, title: "ئانا", author: "C", isbn: "333", category: "رومانلار", price: 30,
      is_active: true, stock_status: "in_stock", stock: 4, created_at: "2020-01-01T00:00:00Z"
    }] : [];
    /* PostgREST exposes content-range cross-origin; the mock does the same. */
    const headers = { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" };
    if (!state.omitRange || !hit) headers["content-range"] = hit ? "0-0/1" : "*/0";
    return route.fulfill({ status: 200, contentType: "application/json", headers, body: JSON.stringify(rows) });
  });
  return state;
}

async function submitHeaderSearch(page, query) {
  await page.locator("#ktSearch").fill(query);
  await page.locator("form.kt-search").evaluate((form) => form.requestSubmit());
}

async function waitForZeroPair(events, query) {
  await expect.poll(() => {
    const names = searchEvents(events).filter((row) => row.search_query === query).map((row) => row.event_name);
    return names.includes("search") && !names.includes("zero_result_search");
  }).toBeTruthy();
}

test.describe("zero-result search recording", () => {
  test("a confirmed empty search is recorded once from the header form, and repeats count again", async ({ page }) => {
    test.setTimeout(120000);
    const events = [];
    await installSearchMocks(page, events);
    await H.openFresh(page, "/");
    await submitHeaderSearch(page, "zzzz-no-such-book");
    await expect(page).toHaveURL(/\/books[^?]*\?.*q=/, { timeout: 45_000 });
    await expect(page.locator("#catStatus")).toContainText("ھېچ كىتاب تېپىلمىدى", { timeout: 45_000 });
    await expect(page.locator("#catList")).toContainText("بۇ ئىزدەشكە ماس كىتاب تاپالمىدۇق.");
    await waitForZeroPair(events, "zzzz-no-such-book");
    const zero = searchEvents(events).filter((row) => row.search_query === "zzzz-no-such-book");
    expect(zero.map((row) => row.event_name)).toEqual(["search"]);
    expect(zero.every((row) => row.result_count === 0)).toBeTruthy();

    await submitHeaderSearch(page, "zzzz-no-such-book");
    await expect.poll(() => searchEvents(events).filter((row) => row.search_query === "zzzz-no-such-book" && row.event_name === "search").length).toBe(2);
  });

  test("blank and sensitive queries are not recorded", async ({ page }) => {
    const events = [];
    await installSearchMocks(page, events);
    await H.openFresh(page, "/");
    await submitHeaderSearch(page, "   ");
    await page.waitForTimeout(500);
    expect(searchEvents(events).length).toBe(0);

    await submitHeaderSearch(page, "user@example.com");
    await page.waitForTimeout(500);
    expect(searchEvents(events).length).toBe(0);
  });

  test("an ISBN with no match is a zero-result search", async ({ page }) => {
    const events = [];
    await installSearchMocks(page, events);
    await H.openFresh(page, "/");
    await submitHeaderSearch(page, "9780306406157");
    await waitForZeroPair(events, "9780306406157");
    const isbnRows = searchEvents(events).filter((row) => row.search_query === "9780306406157");
    expect(isbnRows.map((row) => row.event_name)).toEqual(["search"]);
    expect(isbnRows[0].result_count).toBe(0);
  });

  test("a search whose total is unknown is recorded as a search with null results, not as zero", async ({ page }) => {
    const events = [];
    const state = await installSearchMocks(page, events);
    state.omitRange = true;
    await H.openFresh(page, "/");
    await submitHeaderSearch(page, "ئانا");
    await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 45_000 });
    await expect.poll(() => searchEvents(events).filter((row) => row.search_query === "ئانا").length).toBeGreaterThan(0);
    const known = searchEvents(events).filter((row) => row.search_query === "ئانا");
    expect(known.every((row) => row.event_name === "search")).toBeTruthy();
    expect(known.every((row) => row.result_count === null)).toBeTruthy();
  });

  test("a failed catalog read records nothing", async ({ page }) => {
    const events = [];
    await installSearchMocks(page, events, { failQuery: "failed-zero-term" });
    await H.openFresh(page, "/");
    await submitHeaderSearch(page, "failed-zero-term");
    await expect(page.locator("[role=alert]")).toBeVisible({ timeout: 45_000 });
    await page.waitForTimeout(600);
    expect(searchEvents(events).some((row) => row.search_query === "failed-zero-term")).toBeFalsy();
  });
});
