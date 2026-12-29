const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
  Book page on a phone: the floating «كىرىش / ئەزا بولۇش» button stays above the bottom bar and above the
  sticky buy bar, so it never covers a tab (also in the shorter window of an in-app browser).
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

const boxes = (page) => page.evaluate(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
  const bar = document.querySelector(".kt-buy-bar");
  return {
    pill: box(document.querySelector(".member-standalone-floating .member-account-button")),
    nav: box(document.querySelector(".kt-bottom-nav")),
    tabs: [...document.querySelectorAll(".kt-bottom-nav a")].map(box),
    buy: bar.classList.contains("is-shown") ? box(bar) : null,
    height: window.innerHeight
  };
});
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

for (const [width, height] of [[390, 664], [390, 844], [320, 568]]) {
  test(`the account button covers no tab or buy button at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await setup(page);
    await H.openFresh(page, "/book-shell.html?id=901");
    await expect(page.locator(".member-standalone-floating .member-account-button")).toBeVisible({ timeout: 45_000 });
    await expect(page.locator("#ktAddCart")).toBeVisible();

    await expect.poll(async () => { const b = await boxes(page); return b.pill.bottom <= b.nav.top; }).toBe(true);
    let now = await boxes(page);
    expect(now.tabs).toHaveLength(6);
    for (const tab of now.tabs) expect(overlaps(now.pill, tab)).toBe(false);
    expect(now.pill.top).toBeGreaterThan(0);

    // past the main buttons the buy bar slides in above the bottom bar
    await page.addStyleTag({ content: ".kt-book-page { padding-bottom: 1500px }" });
    await page.evaluate(() => window.scrollTo(0, document.querySelector(".kt-book-actions").getBoundingClientRect().bottom + window.scrollY + 120));
    await expect(page.locator("#ktBuyBar")).toBeVisible();
    await expect.poll(async () => { const b = await boxes(page); return Boolean(b.buy) && b.pill.bottom <= b.buy.top; }).toBe(true);
    now = await boxes(page);
    for (const tab of now.tabs) expect(overlaps(now.pill, tab)).toBe(false);

    // back at the top it sits just above the bottom bar again
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(async () => { const b = await boxes(page); return Math.round(b.nav.top - b.pill.bottom); }).toBe(8);
  });
}
