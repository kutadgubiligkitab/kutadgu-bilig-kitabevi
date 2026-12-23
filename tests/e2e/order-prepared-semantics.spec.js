const { test, expect } = require("./playwright-test");
const H = require("./helpers");

async function startEmptyOnBook(page) {
  const book = await H.discoverLiveBook(page);
  await H.openFresh(page, book.detailPath);
  await H.waitForDetailTitle(page, book.title);
  await H.clearShopStorage(page);
  return book;
}

async function addBookOnce(page) {
  const book = await startEmptyOnBook(page);
  await page.locator("#ktAddCart").click();
  await expect.poll(async () => H.badgeCount(page)).toBeGreaterThan(0);
  return book;
}

async function fillCheckout(page) {
  await page.locator("#customerName").fill("Playwright Test", { force: true });
  await page.locator("#customerPhone").fill("5550000111", { force: true });
  await page.locator("#customerAddress").fill("Test street 1", { force: true });
}

test.describe("order prepared semantics", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
  });

  test("prepare/copy/share do not POST orders; WhatsApp still opens", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const book = await addBookOnce(page);
    const orderWrites = [];
    await page.route(/\/rest\/v1\/rpc\/create_member_(volume_)?order/, async (route) => {
      const method = route.request().method();
      if (method === "POST" || method === "PATCH" || method === "PUT") {
        orderWrites.push({ method, url: route.request().url() });
      }
      return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    });
    await page.route("**/rest/v1/orders**", async (route) => {
      const method = route.request().method();
      if (method === "POST" || method === "PATCH" || method === "PUT") {
        orderWrites.push({ method, url: route.request().url() });
      }
      return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    });

    await page.goto("/cart.html", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await H.waitForHydratedCartTitle(page, book.title);
    await expect(page.locator("#checkoutCard")).toBeVisible();
    await expect(page.locator("#checkoutForm #customerName")).toBeVisible();
    await fillCheckout(page);
    await expect(page.locator("#customerName")).toHaveValue("Playwright Test");
    await expect(page.locator("#customerPhone")).toHaveValue("5550000111");
    await expect(page.locator("#customerAddress")).toHaveValue("Test street 1");

    await page.locator("#prepareOrder").click();
    await expect(page.locator("#orderPreviewWrap")).toBeVisible();
    await expect(page.locator("#orderPreview")).toContainText(book.title);
    const previewText = await page.locator("#orderPreview").innerText();
    const orderNoMatch = previewText.replace(/[\u2066-\u2069]/g, "").match(/زاكاز نومۇرى:\s*(KB-\d{6}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8})/);
    expect(orderNoMatch).toBeTruthy();
    const preparedOrderNo = orderNoMatch[1];
    await page.locator("#prepareOrder").click();
    await expect(page.locator("#orderPreview")).toContainText(preparedOrderNo);
    await page.locator("#copyOrder").click();
    await page.locator("#copyOrder").click();
    await page.evaluate(() => { navigator.share = undefined; });
    await page.locator("#shareOrder").click();
    await page.locator("#shareOrder").click();
    expect(orderWrites).toEqual([]);

    const opened = [];
    await page.exposeFunction("__kutadguCaptureWa", (url) => opened.push(url));
    await page.evaluate(() => {
      window.open = (url) => {
        window.__kutadguCaptureWa(String(url));
        const location = {};
        Object.defineProperty(location, "href", {
          set(value) { window.__kutadguCaptureWa(String(value)); }
        });
        return { opener: null, location, close() {} };
      };
    });
    await page.locator("#whatsappOrder").click();
    await expect.poll(() => opened.length).toBeGreaterThan(1);
    expect(opened[0]).toBe("about:blank");
    expect(opened[1]).toMatch(/^https:\/\/wa\.me\/905368999888\?text=/);
    const waText = decodeURIComponent(opened[1].split("text=")[1] || "").replace(/[\u2066-\u2069]/g, "");
    expect(waText).toContain(`زاكاز نومۇرى: ${preparedOrderNo}`);
  });

  test("signed-in WhatsApp waits for accepted history and closes on a stale quote", async ({ page }) => {
    const book = await addBookOnce(page);
    await page.goto("/cart.html", { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await H.waitForHydratedCartTitle(page, book.title);
    await expect(page.locator("#checkoutCard")).toBeVisible();
    await fillCheckout(page);
    await expect(page.locator("#customerName")).toHaveValue("Playwright Test");
    await expect(page.locator("#customerPhone")).toHaveValue("5550000111");
    await expect(page.locator("#customerAddress")).toHaveValue("Test street 1");
    const probe = await page.evaluate(async () => {
      const member = window.KutadguMember;
      if (member?.ready) await member.ready;
      const uid = "11111111-1111-4111-8111-111111111111";
      window.KutadguMember = member || {};
      window.KutadguMember.ready = Promise.resolve();
      window.KutadguMember.getUser = () => ({ id: uid });
      window.KutadguMember.saveOrder = async () => { throw new Error("stale_quote"); };
      localStorage.setItem("kutadgu-shop-owner-v1", uid);
      window.__waProbe = { opened: [], navigated: [], closed: false };
      window.open = (url) => {
        window.__waProbe.opened.push(String(url));
        const location = {};
        Object.defineProperty(location, "href", {
          set(value) { window.__waProbe.navigated.push(String(value)); }
        });
        return {
          opener: null,
          location,
          close() { window.__waProbe.closed = true; }
        };
      };
      await window.kutadguShop.orderWithWhatsApp();
      window.__waProbe.notices = [...document.querySelectorAll(".shop-toast")].map((node) => node.textContent);
      return window.__waProbe;
    });
    expect(probe.notices).toEqual([
      "باھا ياكى ئامبار ئۆزگەردى. سېۋەتتىكى يېڭى باھانى كۆرۈپ قايتا بېسىڭ. زاكاز ساقلانمىدى، WhatsApp ئېچىلمىدى."
    ]);
    expect(probe.opened).toEqual(["about:blank"]);
    expect(probe.navigated).toEqual([]);
    expect(probe.closed).toBe(true);
  });

  for (const width of [390, 412, 768, 1280]) {
    test(`checkout controls remain usable at ${width}`, async ({ page }) => {
      const book = await addBookOnce(page);
      await page.goto("/cart.html", { waitUntil: "domcontentloaded" });
      await H.waitForShop(page);
      await H.waitForHydratedCartTitle(page, book.title);
      await page.setViewportSize({ width, height: width >= 768 ? 900 : 844 });
      for (const id of ["#whatsappOrder", "#prepareOrder", "#copyOrder", "#shareOrder"]) {
        const loc = page.locator(id);
        await expect(loc).toBeVisible();
        const box = await loc.boundingBox();
        expect(box).toBeTruthy();
        expect(box.width).toBeGreaterThan(24);
        expect(box.height).toBeGreaterThan(24);
      }
      await expect.poll(async () => page.evaluate(() => (
        document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
      ))).toBe(true);
    });
  }
});
