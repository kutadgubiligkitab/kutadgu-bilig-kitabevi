const { test, expect } = require("./playwright-test");

// The document-scan step: four looks, before/after, «بىكار قىلىش» keeps the chosen picture, corners at the
// edges when none are found, large phone photos, failures never block the upload, and the staff page.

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
async function withGallery(page) {
  await page.evaluate(() => {
    const spec = window.KUTADGU_BOOKS_SCHEMA || { optionalColumns: {} };
    spec.optionalColumns.gallery_images = true;
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
  });
}
async function openStaffForm(page) {
  await page.addInitScript(() => {
    window.__kutadguSkipStaffRoute = true;
    window.__kutadguSkipSuggestFetch = true;
    window.__kutadguSuggestionRows = [];
  });
  await page.goto("/book-staff.html", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    document.getElementById("staffWorkspace").hidden = false;
    document.getElementById("staffBookForm").hidden = false;
  });
  await expect(page.locator("#staffBookForm")).toBeVisible();
}

// a photographed page: paper with lines of text on a dark table, half of it in shadow
async function pagePhoto(page, W = 900, H = 1200, plain = false) {
  const dataUrl = await page.evaluate(([w, h, flat]) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const x = c.getContext("2d");
    x.fillStyle = flat ? "#9a9a9a" : "#4a3524"; x.fillRect(0, 0, w, h);
    if (!flat) {
      x.fillStyle = "#e3dccb"; x.fillRect(w * 0.15, h * 0.1, w * 0.7, h * 0.8);
      x.fillStyle = "#35302c";
      for (let y = h * 0.16; y < h * 0.82; y += h * 0.04) x.fillRect(w * 0.22, y, w * 0.56, h * 0.008);
      x.fillStyle = "rgba(30,20,10,.35)"; x.fillRect(w * 0.55, 0, w * 0.45, h);
    }
    return c.toDataURL("image/jpeg", 0.92);
  }, [W, H, plain]);
  return { name: "page.jpg", mimeType: "image/jpeg", buffer: Buffer.from(dataUrl.split(",")[1], "base64") };
}
// what ended up in the file box
function chosen(page, id = "bookCover") {
  return page.evaluate(async (box) => {
    const f = document.getElementById(box).files[0];
    if (!f) return null;
    const bmp = await createImageBitmap(f);
    const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
    const x = c.getContext("2d"); x.drawImage(bmp, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let colour = 0, middle = 0, n = 0;
    for (let i = 0; i < d.length; i += 4 * 97) {
      n++;
      if (Math.abs(d[i] - d[i + 2]) > 12) colour++;
      if (d[i] > 60 && d[i] < 200) middle++;
    }
    return { name: f.name, size: f.size, w: bmp.width, h: bmp.height, colour: colour / n, middle: middle / n };
  }, id);
}
const pressed = (page) => page.locator('#knScanModes [data-mode][aria-pressed="true"]').getAttribute("data-mode");

test("a cover starts in colour, the four looks can be switched and the chosen one is saved", async ({ page }) => {
  await boot(page);
  await page.locator("#bookCover").setInputFiles(await pagePhoto(page));
  await expect(page.locator("#knCropHint")).toContainText("ئاپتوماتىك تېپىلدى");
  await expect(page.locator("#knScanModes")).toBeHidden();
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knScanModes")).toBeVisible();
  expect(await page.locator("#knScanModes [data-mode]").allTextContents()).toEqual(["رەڭلىك", "كۈلرەڭ", "قارا-ئاق", "ئەسلى رەسىم"]);
  expect(await pressed(page)).toBe("color");
  const picture = () => page.evaluate(() => document.getElementById("knCropCanvas").toDataURL());
  const seen = new Set([await picture()]);
  for (const mode of ["gray", "bw", "original"]) {
    await page.locator(`#knScanModes [data-mode="${mode}"]`).click();
    expect(await pressed(page)).toBe(mode);
    seen.add(await picture());
  }
  expect(seen.size).toBe(4);
  await page.locator('#knScanModes [data-mode="bw"]').click();
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knCrop")).toBeHidden();
  const out = await chosen(page);
  expect(out.name).toBe("page-crop.jpg");
  expect(out.colour).toBeLessThan(0.01);
  expect(out.middle).toBeLessThan(0.05);
  expect(out.h).toBeGreaterThan(out.w);
});

test("an inner page starts in gray", async ({ page }) => {
  await boot(page);
  await withGallery(page);
  await page.locator("#bookGallery").setInputFiles(await pagePhoto(page));
  await expect(page.locator("#knCropHint")).toContainText("ئاپتوماتىك");
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knScanModes")).toBeVisible();
  expect(await pressed(page)).toBe("gray");
  await page.locator("#knCropGo").click();
  await expect(page.locator("#bookGalleryList .admin-gallery-item")).toHaveCount(1);
});

for (const stage of ["corners", "result"]) {
  test(`«بىكار قىلىش» at the ${stage} step keeps the chosen picture unchanged`, async ({ page }) => {
    await boot(page);
    const photo = await pagePhoto(page);
    await page.locator("#bookCover").setInputFiles(photo);
    await expect(page.locator("#knCropHint")).toContainText("ئاپتوماتىك");
    if (stage === "result") {
      await page.locator("#knCropGo").click();
      await expect(page.locator("#knScanModes")).toBeVisible();
    }
    await page.locator("#knCropCancel").click();
    await expect(page.locator("#knCrop")).toBeHidden();
    const out = await chosen(page);
    expect([out.name, out.size]).toEqual(["page.jpg", photo.buffer.length]);
  });
}

test("on a phone the original is one tap away; on a computer it stands beside the result", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 780 });
  await boot(page);
  await page.locator("#bookCover").setInputFiles(await pagePhoto(page));
  await expect(page.locator("#knCropHint")).toContainText("ئاپتوماتىك");
  await expect(page.locator("#knScanCompare")).toBeHidden();
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knScanBefore")).toBeHidden();
  await page.locator("#knScanCompare").click();
  await expect(page.locator("#knScanCompare")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#knScanCaption")).toHaveText("ئەسلى رەسىم");
  await page.locator("#knScanCompare").click();
  await expect(page.locator("#knScanCaption")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator("#knScanBefore")).toBeVisible();
  await expect(page.locator("#knScanCompare")).toBeHidden();
  await expect(page.locator("#knScanCaption")).toHaveText("نەتىجە");
});

test("with no corners found they start at the edges, small but easy to take", async ({ page }) => {
  await boot(page);
  await page.locator("#bookCover").setInputFiles(await pagePhoto(page, 900, 1200, true));
  await expect(page.locator("#knCropHint")).toContainText("ئاپتوماتىك تاپالمىدى");
  const canvas = await page.locator("#knCropCanvas").boundingBox();
  const corner = await page.locator('circle[data-corner="0"]').boundingBox();
  expect(Math.abs(corner.x + corner.width / 2 - canvas.x)).toBeLessThan(2);
  expect(Math.abs(corner.y + corner.height / 2 - canvas.y)).toBeLessThan(2);
  expect(corner.width).toBeGreaterThanOrEqual(40);
  // what is drawn is small
  expect(await page.evaluate(() => Math.max(...Array.from(document.querySelectorAll("#knCropSvg circle[pointer-events]")).map((c) => +c.getAttribute("r"))))).toBeLessThanOrEqual(8);
  // the handle on the very edge can be dragged inwards
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + corner.width / 2 + 40, corner.y + corner.height / 2 + 30, { steps: 4 });
  await page.mouse.up();
  const moved = await page.locator('circle[data-corner="0"]').boundingBox();
  expect(moved.x).toBeGreaterThan(corner.x + 25);
});

test("a 12 megapixel phone photo comes out around 2400 points long", async ({ page }) => {
  test.setTimeout(90000);
  await boot(page);
  await page.locator("#bookCover").setInputFiles(await pagePhoto(page, 3024, 4032));
  await expect(page.locator("#knCropHint")).toContainText("ئاپتوماتىك تېپىلدى", { timeout: 30000 });
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knScanModes")).toBeVisible({ timeout: 30000 });
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knCrop")).toBeHidden({ timeout: 30000 });
  const out = await chosen(page);
  expect(Math.max(out.w, out.h)).toBeGreaterThanOrEqual(2000);
  expect(Math.max(out.w, out.h)).toBeLessThanOrEqual(2500);
});

test("if the scan code cannot be loaded, the chosen picture is used and it says so", async ({ page }) => {
  await page.route(/admin-new-crop\.js/, (route) => route.abort());
  await boot(page);
  const photo = await pagePhoto(page);
  await page.locator("#bookCover").setInputFiles(photo);
  await expect(page.locator(".kn-scan-note")).toHaveText("كېسىش مەغلۇپ بولدى.");
  await expect.poll(async () => (await chosen(page)) && (await chosen(page)).name).toBe("page.jpg");
});

test("while the scan code is loading there is a ring and «بىكار قىلىش»", async ({ page }) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(/admin-new-crop\.js/, async (route) => { await held; await route.continue(); });
  await boot(page);
  const photo = await pagePhoto(page);
  await page.locator("#bookCover").setInputFiles(photo);
  await page.locator("#knScanWait button", { hasText: "بىكار قىلىش" }).click();
  await expect(page.locator("#knScanWait")).toHaveCount(0);
  const out = await chosen(page);
  expect([out.name, out.size]).toEqual(["page.jpg", photo.buffer.length]);
  release();
  await expect(page.locator("#knCrop")).toBeHidden();
});

test("bringing back a saved draft does not ask to scan its pictures again", async ({ page }) => {
  await boot(page);
  await page.locator("#bookTitle").fill("دەسلەپكى نۇسخا");
  await page.locator("#bookCover").setInputFiles(await pagePhoto(page));
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knScanModes")).toBeVisible();
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knCrop")).toBeHidden();
  await page.evaluate(() => window.KnDraft.flush());
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("kutadgu-admin-draft-v1") || "{}").photos)).toBe(1);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.locator("#knNewBook").click();
  await page.locator("#knDialog button", { hasText: "داۋاملاشتۇرۇش" }).click();
  await expect.poll(async () => (await chosen(page)) && (await chosen(page)).name).toBe("page-crop.jpg");
  await expect(page.locator("#knCrop")).toHaveCount(0);
});

test("the staff page scans the cover and the inner pages", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStaffForm(page);
  await page.locator("#staffCoverFile").setInputFiles(await pagePhoto(page));
  await expect(page.locator("#knCropHint")).toContainText("ئاپتوماتىك");
  await expect(page.locator("#knCropRetake")).toBeHidden(); // the phone's own file chooser offers the camera here
  // the page's own header style and fixed theme button stay under the scan screen
  await expect(page.locator("#knCropTitle")).toBeVisible();
  expect(await page.evaluate(() => [[10, 20], [380, 20]].every(([x, y]) => !!document.elementFromPoint(x, y).closest("#knCrop")))).toBe(true);
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knScanModes")).toBeVisible();
  expect(await pressed(page)).toBe("color");
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knCrop")).toBeHidden();
  expect((await chosen(page, "staffCoverFile")).name).toBe("page-crop.jpg");
  await expect(page.locator("#staffCoverFileName")).toHaveText("page-crop.jpg");

  const one = await pagePhoto(page);
  await page.locator("#staffGalleryFiles").setInputFiles([one, { ...one, name: "second.jpg" }]);
  await expect(page.locator("#knCropTitle")).toHaveText("ئىچكى بەت 1 / 2");
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knScanModes")).toBeVisible();
  expect(await pressed(page)).toBe("gray");
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knCropTitle")).toHaveText("ئىچكى بەت 2 / 2");
  await page.locator("#knCropCancel").click();
  await expect(page.locator("#staffGalleryList .staff-gallery-item")).toHaveCount(2);
  expect(await page.evaluate(() => window.KutadguBookStaff.galleryDraft().map((g) => g.file.name))).toEqual(["page-crop.jpg", "second.jpg"]);

  // the back button adds nothing
  await page.locator("#staffGalleryFiles").setInputFiles(one);
  await page.locator("#knCropBack").click();
  await expect(page.locator("#knCrop")).toBeHidden();
  await expect(page.locator("#staffGalleryList .staff-gallery-item")).toHaveCount(2);
});
