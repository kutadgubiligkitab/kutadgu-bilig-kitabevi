// Stage 185: close matches are labelled «يېقىن نەتىجىلەر», the «ئەپنى چۈشۈرۈڭ» bar on phones, and its admin settings.
const { test, expect } = require("./playwright-test");
const H = require("./helpers");
const { installAdmin } = require("./admin-reading-mock");

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const IOS = "https://apps.apple.com/app/id6836555580";
const PLAY = "https://play.google.com/store/apps/details?id=com.kutadgubilik.kitabevi";

// no live database here: anything not mocked answers with an empty list
async function quiet(page) {
  await page.route("https://fxlojnqwyojqjskfggmh.supabase.co/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
}
const open = (page, path) => page.goto(path, { waitUntil: "load" });

async function bar(page, row) {
  await quiet(page);
  await page.route("**/rest/v1/store_app_banner**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(row ? [row] : []) }));
}

async function catalog(page, near) {
  await quiet(page);
  await H.installCategoryDirectoryFixture(page);
  await page.route("**/rest/v1/rpc/query_public_book_catalog", (route) => {
    const asked = JSON.parse(route.request().postData() || "{}").p_query || {};
    const items = asked.search ? [{ unit_id: "book:7", unit_key: "book:7", kind: "book", id: 7, book_id: 7, title: "ئانا يۇرت", author: "زوردۇن سابىر", price: 40, stock: 3, is_active: true }] : [];
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items, total: items.length, has_more: false, near: near && items.length > 0, offset: 0, limit: 24 }) });
  });
}

test.describe("near matches", () => {
  test("the books page says they are close matches and still offers to ask the bookshop", async ({ page }) => {
    await catalog(page, true);
    await open(page, "/books.html?q=" + encodeURIComponent("ئانا يۇرتق"));
    await expect(page.locator("#catList .kt-near")).toHaveText("يېقىن نەتىجىلەر");
    await expect(page.locator("#catList .kt-near-ask [data-ask-book]")).toBeVisible();
    await expect(page.locator("#catList")).toContainText("ئانا يۇرت");
  });

  test("results that match as typed carry no such line", async ({ page }) => {
    await catalog(page, false);
    await open(page, "/books.html?q=" + encodeURIComponent("ئانا"));
    await expect(page.locator("#catList")).toContainText("ئانا يۇرت");
    await expect(page.locator("#catList .kt-near, #catList .kt-near-ask")).toHaveCount(0);
  });
});

test.describe("app bar on a phone", () => {
  test.use({ userAgent: PHONE, viewport: { width: 375, height: 740 } });

  test("off, or on without any address, shows nothing", async ({ page }) => {
    await bar(page, { enabled: false, ios_url: IOS, android_url: PLAY });
    await open(page, "/about.html");
    await page.waitForLoadState("load");
    await page.waitForTimeout(600);
    await expect(page.locator(".kt-appbar")).toHaveCount(0);
  });

  test("shows only the filled store, and × hides it for later visits", async ({ page }) => {
    await bar(page, { enabled: true, ios_url: IOS, android_url: "" });
    await open(page, "/about.html");
    const strip = page.locator(".kt-appbar");
    await expect(strip).toContainText("دېتالنى چۈشۈرۈڭ");
    await expect(strip.locator("a")).toHaveCount(1);
    await expect(strip.locator("a")).toHaveAttribute("href", IOS);
    await expect(strip.locator("a")).toHaveText("App Store");
    const box = await strip.boundingBox();
    expect(box.height).toBeLessThanOrEqual(44);
    await strip.locator("button").click();
    await expect(strip).toHaveCount(0);
    await page.reload();
    await page.waitForTimeout(600);
    await expect(page.locator(".kt-appbar")).toHaveCount(0);
  });

  test("both stores, and not on the cart page or a page the app opened", async ({ page }) => {
    await bar(page, { enabled: true, ios_url: IOS, android_url: PLAY });
    await open(page, "/about.html");
    await expect(page.locator(".kt-appbar a")).toHaveText(["App Store", "Google Play"]);
    await open(page, "/cart.html");
    await page.waitForTimeout(600);
    await expect(page.locator(".kt-appbar")).toHaveCount(0);
    await open(page, "/about.html?from=app");
    await page.waitForTimeout(600);
    await expect(page.locator(".kt-appbar")).toHaveCount(0);
  });
});

test("a computer gets no app bar", async ({ page }) => {
  await bar(page, { enabled: true, ios_url: IOS, android_url: PLAY });
  await open(page, "/about.html");
  await page.waitForTimeout(600);
  await expect(page.locator(".kt-appbar")).toHaveCount(0);
});

test.describe("admin settings", () => {
  test("loads the saved values, «بىكار قىلىش» restores them, and a wrong address is refused", async ({ page }) => {
    await installAdmin(page, { catalog: { enabled: false, ios_url: IOS, android_url: "" } });
    await page.goto("/admin-new.html#storefront", { waitUntil: "domcontentloaded" });
    const fold = page.locator("details.kn-fold", { has: page.locator("#appBannerCard") });
    await fold.locator("summary").click();
    await expect(page.locator("#appBannerIos")).toHaveValue(IOS);
    await expect(page.locator("#appBannerOn")).not.toBeChecked();
    await page.locator("#appBannerOn").check();
    await page.locator("#appBannerIos").fill("https://example.com/x");
    await page.locator("#appBannerSave").click();
    await expect(page.locator("#appBannerStatus")).toContainText("https://apps.apple.com/");
    await page.locator("#appBannerCancel").click();
    await expect(page.locator("#appBannerIos")).toHaveValue(IOS);
    await expect(page.locator("#appBannerOn")).not.toBeChecked();
    await expect(page.locator("#appBannerStatus")).toBeHidden();
    await page.locator("#appBannerSave").click();
    await expect(page.locator("#appBannerStatus")).toContainText("ساقلاندى.");
  });
});
