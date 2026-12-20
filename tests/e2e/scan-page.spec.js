const { test, expect } = require("./playwright-test");

// /scan: live camera barcode scanning. The camera is a canvas that draws a synthetic EAN-13 barcode.

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

function withCheck(first12) {
  let s = 0;
  for (let i = 0; i < 12; i++) s += +first12[i] * (i % 2 ? 3 : 1);
  return first12 + ((10 - (s % 10)) % 10);
}
const GOOD = withCheck("978756312106");        // 9787563121069
const GOOD10 = "7563121064";
const OTHER = withCheck("400638133393");       // not an ISBN
const BAD = GOOD.slice(0, 12) + String((+GOOD[12] + 1) % 10); // wrong check digit

const ITEM = (id, title) => ({ kind: "book", id, title, author: "ئاپتور", price: 100, image_url: "" });

async function install(page, opts = {}) {
  const searches = [];
  await page.addInitScript(({ night }) => {
    if (night) localStorage.setItem("kutadgu-theme", "night");
    const bits = (d, L, G, R, PARITY) => {
      let s = "101";
      const p = PARITY[+d[0]];
      for (let i = 0; i < 6; i++) s += (p[i] === "L" ? L : G)[+d[i + 1]];
      s += "01010";
      for (let i = 7; i < 13; i++) s += R[+d[i]];
      return s + "101";
    };
    window.__tracks = [];
    window.__showCode = (code) => { window.__code = code; };
    const cv = document.createElement("canvas");
    cv.width = 1280; cv.height = 720;
    const g = cv.getContext("2d");
    const Lt = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
    const Gt = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
    const Rt = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
    const PA = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
    function draw() {
      g.fillStyle = "#e8e8e8"; g.fillRect(0, 0, 1280, 720);
      const code = window.__code;
      if (code) {
        const b = bits(code, Lt, Gt, Rt, PA);
        const unit = 5, w = b.length * unit, x0 = Math.round((1280 - w) / 2), y0 = 250;
        g.fillStyle = "#fff"; g.fillRect(x0 - 70, y0 - 20, w + 140, 240);
        g.fillStyle = "#000";
        for (let i = 0; i < b.length; i++) if (b[i] === "1") g.fillRect(x0 + i * unit, y0, unit, 200);
      }
    }
    setInterval(draw, 60); draw();
    const stream = cv.captureStream(20);
    if (!navigator.mediaDevices) Object.defineProperty(navigator, "mediaDevices", { value: {}, configurable: true });
    navigator.mediaDevices.getUserMedia = async (c) => {
      window.__constraints = c;
      if (window.__denyCamera) { const e = new Error("denied"); e.name = "NotAllowedError"; throw e; }
      const s = cv.captureStream(20);
      s.getTracks().forEach((t) => window.__tracks.push(t));
      return s;
    };
  }, { night: !!opts.night });
  await page.route("**/rest/v1/rpc/**", async (route) => {
    const url = route.request().url();
    if (!/query_public_book_catalog/.test(url)) return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    let q = "";
    try { q = (route.request().postDataJSON().p_query || {}).search || ""; } catch (e) { /* none */ }
    searches.push(q);
    const items = (opts.answer ? opts.answer(q) : []);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items, total: items.length, has_more: false }) });
  });
  return searches;
}

async function openScanner(page) {
  await page.goto("/scan", { waitUntil: "domcontentloaded" });
  await page.locator("#scanGo").click();
  await expect(page.locator(".kbs")).toBeVisible();
}

test("a valid barcode read on three frames opens the book, found by its 10-digit form too", async ({ page }) => {
  const searches = await install(page, { answer: (q) => (q === GOOD10 ? [ITEM(5, "سىناق كىتاب")] : []) });
  await openScanner(page);
  await page.evaluate((c) => window.__showCode(c), GOOD);
  await expect(page).toHaveURL(/book-shell\.html\?id=5/, { timeout: 20000 });
  expect(searches).toContain(GOOD);
  expect(searches).toContain(GOOD10);
});

test("a shared ISBN shows the list", async ({ page }) => {
  await install(page, { answer: () => [ITEM(1, "بىرىنچى توم"), ITEM(2, "ئىككىنچى توم")] });
  await openScanner(page);
  await page.evaluate((c) => window.__showCode(c), GOOD);
  await expect(page.locator(".kt-scan-list li")).toHaveCount(2, { timeout: 20000 });
  await expect(page.locator("#scanResult h2")).toContainText("2 كىتاب");
});

test("a book we do not have shows the exact message and an empty WhatsApp link", async ({ page }) => {
  await install(page, { answer: () => [] });
  await openScanner(page);
  await page.evaluate((c) => window.__showCode(c), GOOD);
  await expect(page.locator("#scanResult .kt-ask-msg")).toHaveText("بۇ كىتاب تور بېتىمىزدە يوق. كىتابخانىمىزدىن سوراڭ.", { timeout: 20000 });
  const href = await page.locator("#scanResult [data-ask-book-btn]").getAttribute("href");
  expect(href).toBe("https://wa.me/905368999888");
  expect(href).not.toContain("?");
});

test("a wrong check digit and another barcode are never accepted", async ({ page }) => {
  const searches = await install(page, { answer: () => [ITEM(9, "x")] });
  await openScanner(page);
  await page.evaluate((c) => window.__showCode(c), BAD);
  await page.waitForTimeout(2500);
  await page.evaluate((c) => window.__showCode(c), OTHER);
  await expect(page.locator(".kbs-msg")).toContainText("ISBN بارکودى ئەمەس", { timeout: 10000 });
  await page.evaluate((c) => window.__showCode(c), "");
  await page.waitForTimeout(500);
  await expect(page.locator(".kbs")).toBeVisible();
  expect(searches).toEqual([]);
});

test("the camera stops on close, when the page is hidden and after the timeout", async ({ page }) => {
  await install(page);
  await openScanner(page);
  const live = () => page.evaluate(() => window.__tracks.filter((t) => t.readyState === "live").length);
  expect(await live()).toBe(1);
  await page.locator(".kbs-btn", { hasText: "تاقاش" }).click();
  await expect(page.locator(".kbs")).toHaveCount(0);
  expect(await live()).toBe(0);
  // hidden page
  await page.locator("#scanGo").click();
  await expect(page.locator(".kbs")).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator(".kbs")).toHaveCount(0);
  expect(await live()).toBe(0);
  // timeout: a short one passed in for the test
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); });
  await page.evaluate(() => window.KutadguBarcodeScan.open({ timeoutMs: 1200 }));
  await expect(page.locator(".kbs")).toBeVisible();
  await expect(page.locator(".kbs")).toHaveCount(0, { timeout: 5000 });
  expect(await live()).toBe(0);
  expect(await page.evaluate(() => window.KutadguBarcodeScan.TIMEOUT_MS)).toBe(60000);
});

test("a refused camera shows the manual field and it works", async ({ page }) => {
  const searches = await install(page, { answer: () => [] });
  await page.addInitScript(() => { window.__denyCamera = true; });
  await page.goto("/scan", { waitUntil: "domcontentloaded" });
  await page.locator("#scanGo").click();
  await expect(page.locator("#scanNote")).toContainText("ئىجازىتى يوق");
  await page.fill("#scanIsbn", "978-7-5631-2106-8");
  await page.click("#scanManual button");
  await expect(page.locator("#scanNote")).toContainText("توغرا ئەمەس");
  await page.fill("#scanIsbn", "7563121064");
  await page.click("#scanManual button");
  await expect(page.locator("#scanResult [data-ask-book]")).toBeVisible({ timeout: 15000 });
  expect(searches).toContain(GOOD);
});

test("the camera asks for the back camera at 1280x720 and the scan box is under the video", async ({ page }) => {
  await install(page);
  await openScanner(page);
  await page.waitForFunction(() => window.__constraints);
  const c = await page.evaluate(() => window.__constraints);
  expect(c.video.facingMode.ideal).toBe("environment");
  expect(c.video.width.ideal).toBe(1280);
  const inside = await page.evaluate(() => {
    const b = document.querySelector(".kbs-box").getBoundingClientRect();
    return b.left >= 0 && b.right <= innerWidth && b.height > 60;
  });
  expect(inside).toBeTruthy();
});

test("the header has a barcode link to /scan on the home page, and /scan allows the camera only itself", async ({ page, request }) => {
  await install(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const link = page.locator("form.kt-search a.kt-scan-link");
  await expect(link).toHaveAttribute("href", "/scan");
  const box = await link.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(36);
  const scan = await request.get("/scan");
  expect(scan.headers()["permissions-policy"]).toContain("camera=(self)");
  const books = await request.get("/books");
  expect(books.headers()["permissions-policy"]).toContain("camera=()");
  const classic = await request.get("/admin-classic");
  expect(classic.headers()["permissions-policy"]).toContain("camera=()");
  const admin = await request.get("/admin");
  expect(admin.headers()["permissions-policy"]).toContain("camera=(self)");
  expect(scan.headers()["x-frame-options"]).toBe("DENY");
});

for (const [width, night] of [[390, false], [390, true], [1280, false], [1280, true]]) {
  test(`scan page and scanner fit at ${width}px${night ? " night" : ""}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await install(page, { night });
    await page.goto("/scan", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#scanGo")).toBeVisible();
    await page.waitForTimeout(600);
    const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    expect(noScroll).toBeTruthy();
    await page.screenshot({ path: `test-results/scan-${width}${night ? "-night" : ""}.png` });
    await page.locator("#scanGo").click();
    await expect(page.locator(".kbs")).toBeVisible();
    const btn = await page.locator(".kbs-btn").first().boundingBox();
    expect(btn.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: `test-results/scan-live-${width}${night ? "-night" : ""}.png` });
  });
}
