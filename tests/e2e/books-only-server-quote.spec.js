const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const strip = (value) => String(value || "").replace(/[\u2066-\u2069]/g, "");

function row(price, stock = 8) {
  return {
    id: 92001,
    title: "سىناق كىتاب",
    author: "سىناق ئاپتور",
    price,
    source: "romanlar.html",
    category: "رومانلار",
    image_url: "/kutadgu-logo.png",
    is_active: true,
    stock,
    stock_status: "in_stock",
    sales_count: 0,
    created_at: "2026-08-01T00:00:00Z"
  };
}

/* The catalog the page lists and the rows the quote prices are separate, so a test can change the price only on the server. */
async function openWithCart(page, path, { listed = 100, server = 100 } = {}) {
  const shelf = [row(server)];
  await H.installReadSafeNetwork(page);
  await page.addInitScript(() => {
    localStorage.setItem("kutadgu-cart-v1", JSON.stringify([{ id: "92001", qty: 2 }]));
    localStorage.setItem("kutadgu-shop-owner-v1", "guest");
    localStorage.removeItem("kutadgu-member-auth-v1");
    localStorage.removeItem("kutadgu-cart-display-v1");
  });
  await page.route("**/rest/v1/books**", (route) => route.fulfill({
    status: 206,
    contentType: "application/json",
    headers: { "content-range": "0-0/1" },
    body: route.request().method() === "HEAD" ? "" : JSON.stringify([row(listed)])
  }));
  const quote = await H.mockCartQuote(page, shelf);
  const writes = [];
  await page.route(/\/rest\/v1\/(orders|rpc\/create_member_(volume_)?order)/, (route) => {
    if (!["GET", "HEAD"].includes(route.request().method())) writes.push(route.request().url());
    return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
  });
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await H.waitForShop(page);
  return { shelf, quote, writes };
}

/* Stands in for the WhatsApp tab: records where it was sent and whether it was closed again. */
async function watchPopup(page) {
  await page.evaluate(() => {
    window.__wa = { opened: 0, sent: [], closed: 0 };
    window.open = () => {
      window.__wa.opened += 1;
      const location = {};
      Object.defineProperty(location, "href", { set(value) { window.__wa.sent.push(String(value)); } });
      return { opener: null, location, close() { window.__wa.closed += 1; } };
    };
  });
}
const popup = (page) => page.evaluate(() => window.__wa);
const sentText = async (page) => strip(decodeURIComponent((await popup(page)).sent.at(-1).split("text=")[1]));

async function signIn(page) {
  await page.evaluate(async () => {
    const member = window.KutadguMember;
    if (member?.ready) await member.ready;
    const uid = "11111111-1111-4111-8111-111111111111";
    window.KutadguMember = member || {};
    window.KutadguMember.ready = Promise.resolve();
    window.KutadguMember.getUser = () => ({ id: uid });
    window.__saved = [];
    window.KutadguMember.saveOrder = async (order) => {
      window.__saved.push({ text: order.text, total: order.total, quote: order.quote });
      return { saved: true };
    };
    localStorage.setItem("kutadgu-shop-owner-v1", uid);
  });
}

async function fillCheckout(page) {
  await page.locator("#customerName").fill("Playwright Test", { force: true });
  await page.locator("#customerPhone").fill("5550000111", { force: true });
  await page.locator("#customerAddress").fill("Test street 1", { force: true });
}

test.describe("books-only orders use the server quote", () => {
  test("the cart and the message show the server price, not the listed one", async ({ page }) => {
    const { writes } = await openWithCart(page, "/cart.html", { listed: 100, server: 120 });
    await expect(page.locator(".cart-total strong")).toContainText("240");
    await expect(page.locator(".cart-line-price strong")).toContainText("240");
    await fillCheckout(page);
    await watchPopup(page);
    await page.locator("#whatsappOrder").click();
    await expect.poll(async () => (await popup(page)).sent.length).toBe(1);
    expect(await sentText(page)).toContain("جەمئىي: 240,00 ₺");
    expect(writes).toEqual([]);
  });

  test("a price that changed after the cart was shown stops the order, then the new price goes through", async ({ page }) => {
    const { shelf, writes } = await openWithCart(page, "/cart.html");
    await expect(page.locator(".cart-total strong")).toContainText("200");
    await fillCheckout(page);
    await signIn(page);
    await watchPopup(page);

    shelf[0].price = 130;
    await page.locator("#whatsappOrder").click();
    await expect(page.locator(".shop-toast").last()).toContainText("كىتاب باھاسى ياكى سانى ئۆزگەردى. يېڭى جەمئىي باھا:");
    await expect(page.locator(".shop-toast").last()).toContainText("داۋاملاشتۇرۇش ئۈچۈن قايتا بېسىڭ.");
    await expect(page.locator(".cart-total strong")).toContainText("260");
    expect(await popup(page)).toMatchObject({ sent: [], closed: 1 });
    expect(await page.evaluate(() => window.__saved)).toEqual([]);

    await page.locator("#whatsappOrder").click();
    await expect.poll(async () => (await popup(page)).sent.length).toBe(1);
    const saved = await page.evaluate(() => window.__saved);
    expect(saved).toHaveLength(1);
    expect(saved[0].quote.total).toBe(260);
    expect(saved[0].total).toBe(260);
    expect(strip(saved[0].text)).toBe(await sentText(page));
    expect(await sentText(page)).toContain("جەمئىي: 260,00 ₺");
    expect(writes).toEqual([]);
  });

  test("when the server cannot confirm the price, nothing is saved and WhatsApp does not open", async ({ page }) => {
    const { quote } = await openWithCart(page, "/cart.html");
    await expect(page.locator(".cart-total strong")).toContainText("200");
    await fillCheckout(page);
    await signIn(page);
    await watchPopup(page);

    quote.fail = "insufficient_stock";
    await page.locator("#whatsappOrder").click();
    await expect(page.locator(".shop-toast").last()).toContainText("ئامبار يېتىشمىدى");
    expect(await popup(page)).toMatchObject({ sent: [], closed: 1 });
    expect(await page.evaluate(() => window.__saved)).toEqual([]);

    await expect(page.locator("[data-cart-quote-error]")).toBeVisible();
    quote.fail = null;
    await page.locator("[data-set-quote-retry]").click();
    await expect(page.locator(".cart-total strong")).toContainText("200");
  });

  test("outside the cart page the quote is checked against the listed price before sending", async ({ page }) => {
    const { writes } = await openWithCart(page, "/favorites.html", { listed: 100, server: 120 });
    await page.waitForFunction(() => window.kutadguShop.find("92001")?.price === 100);
    await watchPopup(page);
    await page.evaluate(() => window.kutadguShop.orderWithWhatsApp());
    expect(await popup(page)).toMatchObject({ sent: [], closed: 1 });
    await page.evaluate(() => window.kutadguShop.orderWithWhatsApp());
    expect((await popup(page)).sent).toHaveLength(1);
    expect(await sentText(page)).toContain("جەمئىي: 240,00 ₺");
    expect(writes).toEqual([]);
  });
});
