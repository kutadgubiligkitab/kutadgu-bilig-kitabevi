const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
  Book page: the floating «كىرىش / ئەزا بولۇش» button is hidden, as on the other redesigned pages, so it covers nothing.
  The account page is reached from the bottom bar on a phone and from the header on a computer.
*/

const BOOK = {
  id: "901", title: "سىناق كىتابى", author: "A", category: "رومانلار", source: "romanlar.html", price: 100,
  image_url: "/kutadgu-logo.png", description: "تەپسىلات ".repeat(600), is_active: true, stock: 5,
  stock_status: "in_stock", created_at: "2026-01-01T00:00:00Z"
};
const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function setup(page) {
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  await page.route("**/api/currency", (route) => route.fulfill(json({ enabled: false })));
  await page.route("**/auth/v1/**", (route) => route.fulfill(json({ user: null })));
  await page.route("**/rest/v1/books**", (route) =>
    route.fulfill({ ...json([BOOK]), headers: { "content-range": "0-0/1" } }));
  await page.route("**/rest/v1/rpc/**", (route) => route.fulfill(json([])));
}

const pill = (page) => page.locator(".member-standalone-floating");

for (const [width, height] of [[390, 664], [390, 844]]) {
  test(`no floating account button on the book page at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await setup(page);
    await H.openFresh(page, "/book-shell.html?id=901");
    await expect(page.locator("#ktAddCart")).toBeVisible({ timeout: 45_000 });
    await expect(pill(page).locator(".member-account-button")).toHaveCount(1);
    await expect(pill(page)).toBeHidden();
    await expect(page.locator(".kt-bottom-nav a[href='/account']")).toBeVisible();

    // past the main buttons the buy bar slides in; still nothing floats over it
    await page.addStyleTag({ content: ".kt-book-page { padding-bottom: 1500px }" });
    await page.evaluate(() => window.scrollTo(0, document.querySelector(".kt-book-actions").getBoundingClientRect().bottom + window.scrollY + 120));
    await expect(page.locator("#ktBuyBar")).toBeVisible();
    await expect(pill(page)).toBeHidden();
  });
}

test("on a computer the book page keeps the account link in the header", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setup(page);
  await H.openFresh(page, "/book-shell.html?id=901");
  await expect(page.locator("#ktAddCart")).toBeVisible({ timeout: 45_000 });
  await expect(pill(page)).toBeHidden();
  await expect(page.locator("header.kt-header a[href='/account']")).toBeVisible();
});
