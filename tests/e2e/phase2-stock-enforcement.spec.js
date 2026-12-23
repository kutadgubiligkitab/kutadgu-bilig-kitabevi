const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const ZERO_ID = "91010";
const ONE_ID = "91011";
const THREE_ID = "91012";
const FOUR_ID = "91013";
const INACTIVE_ID = "91015";

function bookRow(overrides = {}) {
  return {
    id: Number(ZERO_ID),
    title: "ئامبار سىناق كىتابى",
    author: "رەسمىي ئاپتور",
    price: 88,
    source: "romanlar.html",
    category: "رومانلار",
    image_url: "/kutadgu-logo.png",
    is_active: true,
    is_recommended: true,
    is_new: true,
    stock: 0,
    sales_count: 1,
    created_at: "2026-08-01T00:00:00Z",
    ...overrides
  };
}

async function expectCoverBadgeGone(card) {
  await expect(card.locator(".cover-stock-overlay")).toHaveCount(0);
  const layout = await card.evaluate((node) => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { y: r.y, bottom: r.bottom, height: r.height };
    };
    return {
      cover: box(node.querySelector(".book-image, .cover-stock-wrap")),
      title: box(node.querySelector(".book-title")),
      badge: box(node.querySelector(".stock-badge.stock-out")),
      price: box(node.querySelector(".book-price")),
      actions: box(node.querySelector(".book-actions"))
    };
  });
  expect(layout.cover && layout.title && layout.badge && layout.price && layout.actions).toBeTruthy();
  expect(layout.cover.bottom).toBeLessThanOrEqual(layout.title.y + 2);
  expect(layout.badge.y).toBeGreaterThanOrEqual(layout.cover.bottom - 2);
  expect(layout.badge.bottom).toBeLessThanOrEqual(layout.actions.y + 2);
  expect(layout.title.y - layout.cover.bottom).toBeLessThan(48);
  expect(Math.abs(layout.price.y - layout.badge.y)).toBeLessThan(90);
}

const BOOKS = [
  bookRow({ id: Number(ZERO_ID), title: "ئامبار نۆل كىتاب", stock: 0 }),
  bookRow({ id: Number(ONE_ID), title: "ئامبار بىر كىتاب", stock: 1 }),
  bookRow({ id: Number(THREE_ID), title: "ئامبار ئۈچ كىتاب", stock: 3 }),
  bookRow({ id: Number(FOUR_ID), title: "ئامبار تۆت كىتاب", stock: 4 }),
  bookRow({ id: Number(INACTIVE_ID), title: "يوشۇرۇلغان كىتاب", stock: 8, is_active: false })
];

async function mockBooks(page, books = BOOKS) {
  await H.mockCartQuote(page, books);
  await H.stubNumericBookDocuments(page, books.map((row) => row.id));
  await page.route("**/rest/v1/books**", async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method();
    if (url.includes("is_active=eq.false")) {
      const inactive = books.filter((row) => row.is_active === false);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "content-range": `*/${inactive.length}` },
        body: JSON.stringify(inactive.map((row) => ({ id: row.id, legacy_id: row.legacy_id || null })))
      });
    }
    const parsed = new URL(url);
    let filtered = books.filter((row) => row.is_active !== false);
    const idParam = parsed.searchParams.get("id") || "";
    const legacyParam = parsed.searchParams.get("legacy_id") || "";
    const orParam = parsed.searchParams.get("or") || "";
    const wanted = [];
    const collect = (raw) => {
      const text = decodeURIComponent(String(raw || ""));
      const inMatch = text.match(/in\.\(([^)]*)\)/i);
      if (inMatch) {
        inMatch[1].split(",").forEach((part) => {
          const id = part.replace(/^"+|"+$/g, "").trim();
          if (id) wanted.push(id);
        });
      }
      const eqMatch = text.match(/eq\.([^,&)]+)/i);
      if (eqMatch) wanted.push(eqMatch[1].replace(/^"+|"+$/g, "").trim());
    };
    collect(idParam);
    collect(legacyParam);
    collect(orParam);
    if (wanted.length) {
      const set = new Set(wanted.map(String));
      filtered = books.filter((row) => set.has(String(row.id)) || set.has(String(row.legacy_id || "")));
    }
    if (method === "HEAD") {
      return route.fulfill({
        status: 206,
        contentType: "application/json",
        headers: { "content-range": `0-0/${filtered.length}` },
        body: ""
      });
    }
    return route.fulfill({
      status: 206,
      contentType: "application/json",
      headers: { "content-range": `0-${Math.max(filtered.length - 1, 0)}/${filtered.length}` },
      body: JSON.stringify(filtered)
    });
  });
}

async function openBook(page, id, title) {
  await page.goto(`/book/${id}`, { waitUntil: "domcontentloaded" });
  await H.waitForShop(page);
  await H.waitForDetailTitle(page, title);
}

test.describe("Phase 2 storefront stock enforcement", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
  });

  test("production gate is on and stock 0/1-3/4+ derive correctly", async ({ page }) => {
    await mockBooks(page);
    await page.goto("/index.html", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    const state = await page.evaluate(() => {
      const shop = window.kutadguShop;
      return {
        enforcement: shop.isStockEnforcementEnabled(),
        config: window.KUTADGU_STOCK_ENFORCEMENT,
        flag: !!(window.KUTADGU_APP_CONFIG && window.KUTADGU_APP_CONFIG.featureFlags && window.KUTADGU_APP_CONFIG.featureFlags.stockEnforcement),
        zero: shop.stockInfo({ stock: 0, isActive: true, isRemote: true }),
        one: shop.stockInfo({ stock: 1, isActive: true, isRemote: true }),
        three: shop.stockInfo({ stock: 3, isActive: true, isRemote: true }),
        four: shop.stockInfo({ stock: 4, isActive: true, isRemote: true })
      };
    });
    /* The homepage does not preload app-config.js; the gate itself is what matters here. */
    expect(state.enforcement).toBe(true);
    expect(state.zero).toMatchObject({ canBuy: false, key: "out", qty: 0, label: "تۈگەپ كەتتى" });
    expect(state.one).toMatchObject({ canBuy: true, key: "low", qty: 1, label: "ئاز قالدى" });
    expect(state.three).toMatchObject({ canBuy: true, key: "low", qty: 3 });
    expect(state.four).toMatchObject({ canBuy: true, key: "in", qty: 4, label: "ئامباردا بار" });
  });

  test("stock 0 disables Add to Cart", async ({ page }) => {
    await mockBooks(page);
    await H.clearShopStorage(page);
    await openBook(page, ZERO_ID, "ئامبار نۆل كىتاب");
    const cartBtn = page.locator("#ktAddCart");
    await expect(cartBtn).toBeVisible();
    await expect(cartBtn).toBeDisabled();
    await expect(page.locator("#ktBookStock.stock-out")).toBeVisible();
  });

  test("stock 1 caps cart quantity", async ({ page }) => {
    await mockBooks(page);
    await H.clearShopStorage(page);
    await openBook(page, ONE_ID, "ئامبار بىر كىتاب");
    await expect(page.locator("#ktBookStock.stock-low")).toBeVisible();
    await expect(page.locator("#ktBookStock")).toContainText("ئاز قالدى");
    await page.locator("#ktAddCart").click();
    await expect.poll(async () => H.badgeCount(page)).toBe(1);
    await page.goto("/cart.html", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await H.waitForHydratedCartTitle(page, "ئامبار بىر كىتاب");
    await expect(page.locator("#cartItems [data-plus]")).toBeDisabled();
    await page.locator("#cartItems [data-plus]").evaluate((button) => button.click());
    await expect.poll(async () => Number((await H.readCart(page))[0]?.qty)).toBe(1);
  });

  test("stock 3 allows buy; stock 4 shows no stock label", async ({ page }) => {
    await mockBooks(page);
    await H.clearShopStorage(page);
    await openBook(page, THREE_ID, "ئامبار ئۈچ كىتاب");
    /* The redesigned book page adds one copy per click; there is no quantity stepper to cap. */
    await page.locator("#ktAddCart").click();
    await page.goto("/cart.html", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await H.waitForHydratedCartTitle(page, "ئامبار ئۈچ كىتاب");
    await expect.poll(async () => Number((await H.readCart(page))[0]?.qty)).toBe(1);

    await H.clearShopStorage(page);
    await openBook(page, FOUR_ID, "ئامبار تۆت كىتاب");
    await expect(page.locator("#ktBookStock.stock-in")).toHaveCount(0);
    await expect(page.locator("#ktBookStock")).not.toContainText("ئامباردا بار");
    await expect(page.locator("#ktAddCart")).toBeEnabled();
    await expect(page.locator(".book-cover-box")).not.toHaveClass(/is-stock-out/);
  });

  test("stale cart qty above stock cannot build an order", async ({ page }) => {
    await mockBooks(page);
    await H.clearShopStorage(page);
    await page.goto("/index.html", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await page.evaluate(() => {
      localStorage.setItem("kutadgu-cart-v1", JSON.stringify([{ id: "91011", qty: 9 }]));
    });
    await page.goto("/cart.html", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await H.waitForHydratedCartTitle(page, "ئامبار بىر كىتاب");
    await expect.poll(async () => Number((await H.readCart(page))[0]?.qty)).toBe(1);
    await expect(page.locator("#cartItems")).toHaveAttribute("data-cart-quote", "ready");
    const order = await page.evaluate(() => window.kutadguShop.buildOrderText(false));
    expect(order).not.toBeNull();
    expect(order.items[0].qty).toBe(1);
  });

  test("inactive and static-demo protections still block", async ({ page }) => {
    await page.addInitScript(() => {
      window.KUTADGU_REQUIRE_REMOTE_PRODUCT_AUTHORITY = true;
    });
    await mockBooks(page);
    await page.goto(`/book/${INACTIVE_ID}`, { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await expect.poll(async () => page.locator("body").getAttribute("class")).not.toMatch(/kt-book-loading/);
    await expect(page.locator("#ktAddCart")).toBeHidden();

    const slug = await page.goto("/book/romanlar-2", { waitUntil: "domcontentloaded" });
    expect(slug && slug.status()).toBe(404);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(page.locator("#ktAddCart")).toBeHidden();
    await expect(page.locator("#ktBookPrice")).toBeHidden();
  });

  test("detail favorites mini-cards and stale cart share out-of-stock UX", async ({ page }) => {
    await mockBooks(page);
    await H.clearShopStorage(page);
    await openBook(page, ZERO_ID, "ئامبار نۆل كىتاب");
    await expect(page.locator("#ktBookStock.stock-out")).toHaveText(/تۈگەپ كەتتى/);
    await expect(page.locator("#ktAddCart")).toBeDisabled();
    await expect(page.locator("#ktCrumbTitle")).toContainText("ئامبار نۆل كىتاب");
    await expect(page.locator("#ktBookPrice")).toBeVisible();

    const cards = await page.evaluate(async () => {
      const shop = window.kutadguShop;
      await shop.hydrateBooksByIds(["91010", "91011", "91013"]);
      const zero = shop.find("91010");
      const one = shop.find("91011");
      const four = shop.find("91013");
      return {
        favZero: shop.favoriteCard(zero),
        miniOne: shop.miniCard(one),
        listingFour: shop.bookCardMarkup(four),
        badgeFour: shop.stockBadge(four)
      };
    });
    expect(cards.favZero).toMatch(/is-stock-out/);
    expect(cards.favZero).toMatch(/تۈگەپ كەتتى/);
    expect(cards.favZero).not.toMatch(/cover-stock-overlay/);
    expect(cards.miniOne).toMatch(/ئاز قالدى/);
    expect(cards.listingFour).not.toMatch(/ئامباردا بار/);
    expect(cards.badgeFour).toBe("");

    await page.evaluate(() => {
      localStorage.setItem("kutadgu-cart-v1", JSON.stringify([{ id: "91010", qty: 2 }]));
      localStorage.setItem("kutadgu-shop-owner-v1", "guest");
    });
    await page.goto("/cart.html", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await H.waitForHydratedCartTitle(page, "ئامبار نۆل كىتاب");
    await expect(page.locator("#cartItems .cart-item")).toHaveCount(1);
    await expect(page.locator("#cartItems .cart-item")).toHaveClass(/is-stock-out/);
    await expect(page.locator("#cartItems")).toContainText("تۈگەپ كەتتى");
    await expect(page.locator("#cartItems [data-plus]")).toBeDisabled();
    await expect(page.locator("#cartItems .cart-title")).toBeVisible();
    await expect.poll(async () => Number((await H.readCart(page))[0]?.qty)).toBe(2);
    const blocked = await page.evaluate(() => window.kutadguShop.buildOrderText(false));
    expect(blocked).toBeNull();
    await expect(page.locator("#checkoutCard")).toBeHidden();
  });

});
