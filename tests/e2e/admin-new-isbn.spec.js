const { test, expect } = require("./playwright-test");
const path = require("path");

// ISBN scan from a photo of the barcode, check-digit warning, duplicate warning. Test data only.

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const P = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

function checked(d12) {
  let s = 0;
  for (let i = 0; i < 12; i++) s += +d12[i] * (i % 2 ? 3 : 1);
  return d12 + ((10 - (s % 10)) % 10);
}
// a barcode picture drawn in the browser (white page, dark bars, a little tilt-free margin)
function barcodePng(page, digits, opts = {}) {
  return page.evaluate(async ({ digits, opts, L, G, R, P }) => {
    const p = P[+digits[0]];
    let bits = "101";
    for (let i = 0; i < 6; i++) bits += (p[i] === "L" ? L : G)[+digits[1 + i]];
    bits += "01010";
    for (let i = 0; i < 6; i++) bits += R[+digits[7 + i]];
    bits += "101";
    const scale = opts.scale || 4, pad = 60, h = 220;
    const c = document.createElement("canvas");
    const vertical = !!opts.vertical;
    c.width = bits.length * scale + pad * 2; c.height = h;
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = "#111";
    for (let i = 0; i < bits.length; i++) if (bits[i] === "1") g.fillRect(pad + i * scale, 30, scale, h - 60);
    let out = c;
    if (vertical) {
      out = document.createElement("canvas"); out.width = c.height; out.height = c.width;
      const o = out.getContext("2d"); o.translate(c.height, 0); o.rotate(Math.PI / 2); o.drawImage(c, 0, 0);
    }
    const blob = await new Promise((r) => out.toBlob(r, "image/png"));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, { digits, opts, L, G, R, P });
}

async function boot(page) {
  await page.addInitScript(() => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = [];
  });
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.locator("#knNewBook").click();
  await expect(page.locator("#bookModal")).toBeVisible();
}

test("nothing of the decoder loads until the scan button is used", async ({ page }) => {
  const seen = [];
  page.on("request", (r) => { if (/zbar/.test(r.url())) seen.push(r.url()); });
  await boot(page);
  await page.waitForTimeout(400);
  expect(seen).toEqual([]);
  await expect(page.locator("#knIsbnScan")).toBeVisible();
  await expect(page.locator("#knIsbnCamera")).toHaveAttribute("capture", "environment");
});

test("a photo of a barcode fills the ISBN field", async ({ page }) => {
  await boot(page);
  const isbn = checked("978754697004");
  const buf = await barcodePng(page, isbn);
  await page.locator("#knIsbnCamera").setInputFiles({ name: "isbn.png", mimeType: "image/png", buffer: Buffer.from(buf) });
  await expect(page.locator("#bookIsbn")).toHaveValue(isbn, { timeout: 15000 });
  await expect(page.locator("#knIsbnNote")).toContainText(isbn);
});

test("a sideways barcode is read too", async ({ page }) => {
  await boot(page);
  const isbn = checked("978722800001");
  const buf = await barcodePng(page, isbn, { vertical: true });
  await page.locator("#knIsbnCamera").setInputFiles({ name: "isbn.png", mimeType: "image/png", buffer: Buffer.from(buf) });
  await expect(page.locator("#bookIsbn")).toHaveValue(isbn, { timeout: 15000 });
});

test("a picture without a barcode gives a plain message and leaves the field alone", async ({ page }) => {
  await boot(page);
  await page.locator("#bookIsbn").fill("123");
  const blank = await page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 400; c.height = 300;
    const g = c.getContext("2d"); g.fillStyle = "#ddd"; g.fillRect(0, 0, 400, 300);
    const b = await new Promise((r) => c.toBlob(r, "image/png"));
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  });
  await page.locator("#knIsbnCamera").setInputFiles({ name: "x.png", mimeType: "image/png", buffer: Buffer.from(blank) });
  await expect(page.locator("#knIsbnNote")).toContainText("بارکود تېپىلمىدى", { timeout: 15000 });
  await expect(page.locator("#bookIsbn")).toHaveValue("123");
});

test("a wrong check digit and an unusual prefix only warn", async ({ page }) => {
  await boot(page);
  await page.locator("#bookIsbn").fill("9787546970043");
  await page.locator("#bookIsbn").dispatchEvent("change");
  await expect(page.locator("#knIsbnNote")).toContainText("خاتا بولۇشى مۇمكىن");
  await page.locator("#bookIsbn").fill(checked("123456789012"));
  await page.locator("#bookIsbn").dispatchEvent("change");
  await expect(page.locator("#knIsbnNote")).toContainText("978 ياكى 979");
  await expect(page.locator("#bookSaveBtn")).toBeEnabled();
});

test("an ISBN already in the catalog warns, names the books and never blocks", async ({ page }) => {
  await boot(page);
  await page.evaluate(() => {
    window.__kutadguAdminTest.findCreateConflicts = async ({ isbn, excludeId }) => {
      window.__dupArgs = { isbn, excludeId };
      return [{ id: 77, title: "سىناق كىتاب", author: "ئاپتور", reasons: ["isbn"] }];
    };
  });
  const isbn = checked("978754697004");
  await page.locator("#bookIsbn").fill(isbn);
  await page.locator("#bookIsbn").dispatchEvent("change");
  await expect(page.locator("#knIsbnNote")).toContainText("«سىناق كىتاب»");
  await expect(page.locator("#knIsbnNote")).toContainText("ئاللىقاچان قوشۇلغان");
  expect(await page.evaluate(() => window.__dupArgs)).toEqual({ isbn, excludeId: "" });
  await expect(page.locator("#bookSaveBtn")).toBeEnabled();
  // scanning the same book opens the in-page box
  const buf = await barcodePng(page, isbn);
  await page.locator("#knIsbnCamera").setInputFiles({ name: "isbn.png", mimeType: "image/png", buffer: Buffer.from(buf) });
  await expect(page.locator("#knDialog")).toBeVisible({ timeout: 15000 });
  await expect(page.locator("#knDialog")).toContainText("سىناق كىتاب");
  await page.locator("#knDialog button", { hasText: "چۈشەندىم" }).click();
  await expect(page.locator("#knDialog")).toBeHidden();
});

test("the scan button never touches the saved data", async () => {
  const src = require("fs").readFileSync(path.join(__dirname, "../../admin-new-isbn.js"), "utf8");
  expect(src).not.toMatch(/\.insert\(|\.update\(|\.upsert\(|\.delete\(/);
  const old = require("fs").readFileSync(path.join(__dirname, "../../admin.html"), "utf8");
  expect(old).not.toContain("admin-new-isbn.js");
});

for (const theme of ["light", "night"]) {
  test("scan button and note fit a phone in " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await boot(page);
    if (theme === "night") await page.evaluate(() => document.documentElement.setAttribute("data-theme", "night"));
    await page.evaluate(() => {
      window.__kutadguAdminTest.findCreateConflicts = async () => [{ id: 1, title: "سىناق كىتاب بىرىنچى توم", reasons: ["isbn"] }, { id: 2, title: "سىناق كىتاب ئىككىنچى توم", reasons: ["isbn"] }];
    });
    await page.locator("#bookIsbn").fill(checked("978754697004"));
    await page.locator("#bookIsbn").dispatchEvent("change");
    await expect(page.locator("#knIsbnNote")).toBeVisible();
    await page.locator("#knIsbnNote").scrollIntoViewIfNeeded();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
    const b = await page.locator("#knIsbnScan").boundingBox();
    expect(b.height).toBeGreaterThanOrEqual(44);
    expect(b.x + b.width).toBeLessThanOrEqual(391);
    if (process.env.CROP_SHOTS) await page.screenshot({ path: path.join(process.env.CROP_SHOTS, "isbn-" + theme + "-390.png") });
  });
}

// ---- live scanner from the camera icon inside the ISBN field ----
async function fakeCamera(page, { deny } = {}) {
  await page.addInitScript(({ L, G, R, P, deny }) => {
    const cv = document.createElement("canvas");
    cv.width = 1280; cv.height = 720;
    const g = cv.getContext("2d");
    function bits(d) {
      let s = "101"; const p = P[+d[0]];
      for (let i = 0; i < 6; i++) s += (p[i] === "L" ? L : G)[+d[i + 1]];
      s += "01010";
      for (let i = 7; i < 13; i++) s += R[+d[i]];
      return s + "101";
    }
    function draw() {
      g.fillStyle = "#e8e8e8"; g.fillRect(0, 0, 1280, 720);
      if (window.__code) {
        const b = bits(window.__code), unit = 5, w = b.length * unit, x0 = Math.round((1280 - w) / 2), y0 = 250;
        g.fillStyle = "#fff"; g.fillRect(x0 - 70, y0 - 20, w + 140, 240);
        g.fillStyle = "#000";
        for (let i = 0; i < b.length; i++) if (b[i] === "1") g.fillRect(x0 + i * unit, y0, unit, 200);
      }
    }
    setInterval(draw, 60); draw();
    window.__tracks = [];
    if (!navigator.mediaDevices) Object.defineProperty(navigator, "mediaDevices", { value: {}, configurable: true });
    navigator.mediaDevices.getUserMedia = async () => {
      if (deny) { const e = new Error("denied"); e.name = "NotAllowedError"; throw e; }
      const s = cv.captureStream(20);
      s.getTracks().forEach((t) => window.__tracks.push(t));
      return s;
    };
  }, { L, G, R, P, deny: !!deny });
}

test("one camera icon sits inside the ISBN field, at least 44px, and no other scan button exists", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  const input = await page.locator("#bookIsbn").boundingBox();
  const btn = await page.locator("#knIsbnScan").boundingBox();
  expect(btn.width).toBeGreaterThanOrEqual(44);
  expect(btn.height).toBeGreaterThanOrEqual(44);
  expect(btn.x).toBeGreaterThanOrEqual(input.x);
  expect(btn.x + btn.width).toBeLessThanOrEqual(input.x + input.width + 1);
  expect(btn.y).toBeGreaterThanOrEqual(input.y - 1);
  expect(btn.y + btn.height).toBeLessThanOrEqual(input.y + input.height + 1);
  expect(await page.locator("#bookModal button", { hasText: "ISBN بارکودىنى سايىلەش" }).count()).toBe(0);
  expect(await page.locator("#knIsbnScan").count()).toBe(1);
  // typed text never runs under the icon
  const pr = await page.locator("#bookIsbn").evaluate((e) => parseFloat(getComputedStyle(e).paddingRight));
  expect(pr).toBeGreaterThanOrEqual(48);
});

test("the camera icon opens the live scanner and the read number fills the ISBN field", async ({ page }) => {
  await fakeCamera(page);
  await boot(page);
  await page.locator("#knIsbnScan").click();
  await expect(page.locator(".kbs")).toBeVisible();
  const isbn = checked("978756312106");
  await page.evaluate((c) => { window.__code = c; }, isbn);
  await expect(page.locator("#bookIsbn")).toHaveValue(isbn, { timeout: 20000 });
  await expect(page.locator(".kbs")).toHaveCount(0);
  expect(await page.evaluate(() => window.__tracks.every((t) => t.readyState === "ended"))).toBe(true);
});

test("the photo button inside the scanner opens the photo fallback", async ({ page }) => {
  await fakeCamera(page);
  await boot(page);
  await page.locator("#knIsbnScan").click();
  await expect(page.locator(".kbs")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await page.locator(".kbs-photo").click();
  await chooser;
  await expect(page.locator(".kbs")).toHaveCount(0);
});

test("a refused camera explains it and the next tap opens the photo fallback", async ({ page }) => {
  await fakeCamera(page, { deny: true });
  await boot(page);
  await page.locator("#knIsbnScan").click();
  await expect(page.locator("#knIsbnNote")).toContainText("كامېرا", { timeout: 15000 });
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#knIsbnScan").click();
  await chooser;
});

for (const theme of ["light", "night"]) {
  test("camera icon and scanner screen at 390px in " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await fakeCamera(page);
    await boot(page);
    if (theme === "night") await page.evaluate(() => document.documentElement.setAttribute("data-theme", "night"));
    await page.locator("#bookIsbn").fill("9787563121069");
    await page.locator("#bookIsbn").scrollIntoViewIfNeeded();
    if (process.env.CROP_SHOTS) await page.screenshot({ path: path.join(process.env.CROP_SHOTS, "isbn-icon-" + theme + "-390.png") });
    await page.locator("#knIsbnScan").click();
    await expect(page.locator(".kbs-photo")).toBeVisible();
    if (process.env.CROP_SHOTS) await page.screenshot({ path: path.join(process.env.CROP_SHOTS, "isbn-live-" + theme + "-390.png") });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
  });
}
