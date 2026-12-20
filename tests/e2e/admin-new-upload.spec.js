const { test, expect } = require("./playwright-test");

// Weak connection: progress bar, retries with the same key, retry-now button, nothing sent twice on success.

async function boot(page) {
  await page.addInitScript(() => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = [];
  });
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.waitForFunction(() => window.KnUpload && window.KutadguCoverImage && window.KutadguCoverImage.postR2CoverUpload.__knWrapped);
}
const KEY = "book-covers/test-1/cover-1.webp";
function upload(page) {
  return page.evaluate(async (key) => {
    window.KnUpload.waits = [60, 60, 60];
    try {
      const url = await window.KutadguCoverImage.postR2CoverUpload({ token: "t", objectKey: key, contentType: "image/webp", body: new Uint8Array([1, 2, 3, 4]).buffer, variantBudgetMs: 0 });
      return { url };
    } catch (e) { return { error: String(e && e.message || e) }; }
  }, KEY);
}
function okBody() {
  return JSON.stringify({ ok: true, key: KEY, url: "https://www.kutadgubilik.com/__r2/" + KEY });
}

test("a dropped connection is retried with the same key and then succeeds", async ({ page }) => {
  await boot(page);
  const seen = [];
  await page.route("**/api/r2-cover-upload", async (route) => {
    const req = route.request();
    seen.push({ key: req.headers()["x-kutadgu-object-key"], auth: req.headers()["authorization"], type: req.headers()["content-type"] });
    if (seen.length < 3) return route.abort("connectionreset");
    return route.fulfill({ status: 200, contentType: "application/json", body: okBody() });
  });
  const res = await upload(page);
  expect(res.url).toContain("/__r2/" + KEY);
  expect(seen.length).toBe(3);
  seen.forEach((s) => { expect(s.key).toBe(KEY); expect(s.auth).toBe("Bearer t"); expect(s.type).toBe("image/webp"); });
  await expect(page.locator("#knUpload")).toBeHidden();
});

test("a busy server answer is retried, a normal refusal is not", async ({ page }) => {
  await boot(page);
  let n = 0;
  await page.route("**/api/r2-cover-upload", (route) => {
    n += 1;
    if (n === 1) return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    return route.fulfill({ status: 200, contentType: "application/json", body: okBody() });
  });
  expect((await upload(page)).url).toBeTruthy();
  expect(n).toBe(2);
  let m = 0;
  await page.unroute("**/api/r2-cover-upload");
  await page.route("**/api/r2-cover-upload", (route) => {
    m += 1;
    return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ ok: false, error: "admin_required" }) });
  });
  const res = await upload(page);
  expect(res.error).toContain("ھوقۇقى يوق");
  expect(m).toBe(1);
});

test("after the last retry it stops with a plain message and the bar is gone", async ({ page }) => {
  await boot(page);
  let n = 0;
  await page.route("**/api/r2-cover-upload", (route) => { n += 1; return route.abort("connectionreset"); });
  const res = await upload(page);
  expect(n).toBe(4);
  expect(res.error).toContain("تور ئاجىز");
  await expect(page.locator("#knUpload")).toBeHidden();
});

test("while waiting, the bar and the retry-now button show and the button skips the wait", async ({ page }) => {
  await boot(page);
  await page.locator("#knNewBook").click();
  let n = 0;
  await page.route("**/api/r2-cover-upload", (route) => {
    n += 1;
    if (n === 1) return route.abort("connectionreset");
    return route.fulfill({ status: 200, contentType: "application/json", body: okBody() });
  });
  const p = page.evaluate(async (key) => {
    window.KnUpload.waits = [30000];
    return window.KutadguCoverImage.postR2CoverUpload({ token: "t", objectKey: key, contentType: "image/webp", body: new Uint8Array([1, 2, 3]).buffer, variantBudgetMs: 0 });
  }, KEY);
  await expect(page.locator("#knUpload")).toBeVisible();
  await expect(page.locator("#knUploadRetry")).toBeVisible();
  await expect(page.locator("#knUpload .kn-upload-text")).toContainText("قايتا سىنايمىز");
  const b = await page.locator("#knUploadRetry").boundingBox();
  expect(b.height).toBeGreaterThanOrEqual(44);
  await page.locator("#knUploadRetry").click();
  expect(await p).toContain("/__r2/" + KEY);
  expect(n).toBe(2);
});

test("the shared cover code and the previous admin are untouched", async ({ page }) => {
  const fs = require("fs"), path = require("path");
  const old = fs.readFileSync(path.join(__dirname, "../../admin.html"), "utf8");
  expect(old).not.toContain("admin-new-upload.js");
  const shared = fs.readFileSync(path.join(__dirname, "../../kutadgu-cover-image.js"), "utf8");
  expect(shared).not.toContain("XMLHttpRequest");
});

for (const theme of ["light", "night"]) {
  test("upload bar fits a phone in " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await boot(page);
    if (theme === "night") await page.evaluate(() => document.documentElement.setAttribute("data-theme", "night"));
    await page.locator("#knNewBook").click();
    await page.route("**/api/r2-cover-upload", (route) => route.abort("connectionreset"));
    await page.evaluate((key) => {
      window.KnUpload.waits = [30000];
      window.__p = window.KutadguCoverImage.postR2CoverUpload({ token: "t", objectKey: key, contentType: "image/webp", body: new Uint8Array([1]).buffer, variantBudgetMs: 0 }).catch(() => {});
    }, KEY);
    await expect(page.locator("#knUpload")).toBeVisible();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
    const box = await page.locator("#knUpload").boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(391);
    if (process.env.CROP_SHOTS) await page.screenshot({ path: require("path").join(process.env.CROP_SHOTS, "upload-" + theme + "-390.png") });
  });
}

test("a big photo used without cropping is made smaller on the phone first", async ({ page }) => {
  await boot(page);
  await page.locator("#knNewBook").click();
  const buf = await page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 3200; c.height = 2400;
    const g = c.getContext("2d");
    for (let i = 0; i < 200; i++) { g.fillStyle = "hsl(" + (i * 7) + ",70%,50%)"; g.fillRect((i * 37) % 3200, (i * 53) % 2400, 400, 300); }
    const b = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.95));
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  });
  await page.locator("#bookCover").setInputFiles({ name: "big.jpg", mimeType: "image/jpeg", buffer: Buffer.from(buf) });
  await page.locator("#knCropPlain").click();
  await expect(page.locator("#knCrop")).toBeHidden();
  await page.waitForFunction(() => { const f = document.getElementById("bookCover").files[0]; return f && /-small/.test(f.name); });
  const info = await page.evaluate(async () => {
    const f = document.getElementById("bookCover").files[0];
    const b = await createImageBitmap(f);
    return { w: b.width, h: b.height, size: f.size, name: f.name };
  });
  expect(Math.max(info.w, info.h)).toBeLessThanOrEqual(1600);
  expect(info.name).toContain("-small");
});
