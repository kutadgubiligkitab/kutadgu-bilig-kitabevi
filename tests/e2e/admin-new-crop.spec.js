const { test, expect } = require("./playwright-test");

// Scanner-style crop: the crop code is downloaded only when a photo is chosen, the four corners are found
// and can be dragged, the result is a flat rectangle, and the picture goes back into the same file box.

async function boot(page, night) {
  await page.addInitScript((dark) => {
    if (dark) localStorage.setItem("kutadgu-theme", "night");
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = [];
  }, !!night);
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.locator("#knNewBook").click();
  await expect(page.locator("#bookModal")).toBeVisible();
}

// A made-up photo: a wooden table, a bright object, and a tilted book cover.
async function makePhoto(page) {
  const dataUrl = await page.evaluate(() => {
    const W = 900, H = 1200;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const x = c.getContext("2d");
    x.fillStyle = "#785a3c"; x.fillRect(0, 0, W, H);
    x.fillStyle = "#d8d3c6"; x.fillRect(30, 40, 160, 110);
    x.fillStyle = "#2f5d62";
    x.beginPath(); x.moveTo(230, 200); x.lineTo(700, 150); x.lineTo(770, 1000); x.lineTo(180, 1070); x.closePath(); x.fill();
    x.strokeStyle = "#e8d9a8"; x.lineWidth = 8; x.stroke();
    x.fillStyle = "#e8d9a8"; x.beginPath(); x.arc(470, 500, 120, 0, 7); x.fill();
    return c.toDataURL("image/png");
  });
  return Buffer.from(dataUrl.split(",")[1], "base64");
}

test("the crop code is not downloaded until a photo is chosen", async ({ page }) => {
  const seen = [];
  page.on("request", (r) => { if (/admin-new-crop/.test(r.url())) seen.push(r.url()); });
  await boot(page);
  await page.waitForTimeout(500);
  expect(seen).toEqual([]);
  await page.locator("#bookCover").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: await makePhoto(page) });
  await expect(page.locator("#knCrop")).toBeVisible();
  expect(seen.length).toBeGreaterThanOrEqual(2);
});

test("corners are found, can be dragged, and the result is a flat cover in the file box", async ({ page }) => {
  await boot(page);
  await page.locator("#bookCover").setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: await makePhoto(page) });
  await expect(page.locator("#knCrop")).toBeVisible();
  await expect(page.locator("#knCropHint")).toContainText("ئاپتوماتىك تېپىلدى");
  await expect(page.locator("#knCropSvg circle[data-corner]")).toHaveCount(4);
  // the legacy code has not seen the raw photo yet
  expect(await page.evaluate(() => document.getElementById("bookCoverPreview").style.visibility)).not.toBe("visible");
  // drag the top-left corner a little to the right
  const h = page.locator('#knCropSvg circle[data-corner="0"]');
  const b = await h.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 12, b.y + b.height / 2 + 6, { steps: 4 });
  await expect(page.locator("#knCropLoupe")).toBeVisible();
  await page.mouse.up();
  await expect(page.locator("#knCropLoupe")).toBeHidden();
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knCropTitle")).toHaveText("نەتىجە");
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knCrop")).toBeHidden();
  const info = await page.evaluate(async () => {
    const f = document.getElementById("bookCover").files[0];
    const bmp = await createImageBitmap(f);
    return { name: f.name, type: f.type, w: bmp.width, h: bmp.height, preview: document.getElementById("bookCoverPreview").style.visibility };
  });
  expect(info.type).toBe("image/jpeg");
  expect(info.name).toContain("-crop");
  expect(Math.max(info.w, info.h)).toBeLessThanOrEqual(2400);
  // the book is taller than wide, as in the photo
  expect(info.h).toBeGreaterThan(info.w);
  expect(info.preview).toBe("visible");
});

test("the straightened picture shows the book, not the table", async ({ page }) => {
  await boot(page);
  await page.locator("#bookCover").setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: await makePhoto(page) });
  await expect(page.locator("#knCropHint")).toContainText("ئاپتوماتىك تېپىلدى");
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knCropTitle")).toHaveText("نەتىجە");
  await page.locator('[data-mode="original"]').click(); // the colours of the table are counted below
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knCrop")).toBeHidden();
  const tableShare = await page.evaluate(async () => {
    const f = document.getElementById("bookCover").files[0];
    const bmp = await createImageBitmap(f);
    const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
    const x = c.getContext("2d"); x.drawImage(bmp, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let table = 0, n = 0;
    for (let y = Math.floor(c.height * 0.03); y < c.height * 0.97; y += 4) for (let xx = Math.floor(c.width * 0.03); xx < c.width * 0.97; xx += 4) {
      const i = (y * c.width + xx) * 4; n++;
      if (d[i] > 100 && d[i] < 140 && d[i + 2] < 80) table++;
    }
    return table / n;
  });
  expect(tableShare).toBeLessThan(0.02);
});

test("rotate, use without cropping and going back", async ({ page }) => {
  await boot(page);
  const buf = await makePhoto(page);
  await page.locator("#bookCover").setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: buf });
  await expect(page.locator("#knCrop")).toBeVisible();
  const before = await page.locator("#knCropCanvas").boundingBox();
  await page.locator("#knCropRotate").click();
  await expect.poll(async () => (await page.locator("#knCropCanvas").boundingBox()).width / (await page.locator("#knCropCanvas").boundingBox()).height).toBeGreaterThan(before.width / before.height);
  await page.locator("#knCropBack").click();
  await expect(page.locator("#knCrop")).toBeHidden();
  expect(await page.evaluate(() => document.getElementById("bookCover").files.length)).toBe(0);
  await page.locator("#bookCover").setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: buf });
  await page.locator("#knCropPlain").click();
  await expect(page.locator("#knCrop")).toBeHidden();
  expect(await page.evaluate(() => document.getElementById("bookCover").files[0].name)).toBe("photo.png");
});

test("inner pages are cropped one by one and added to the gallery list", async ({ page }) => {
  await boot(page);
  await page.evaluate(() => {
    const spec = window.KUTADGU_BOOKS_SCHEMA || { optionalColumns: {} };
    spec.optionalColumns.gallery_images = true;
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
  });
  const buf = await makePhoto(page);
  await page.locator("#bookGallery").setInputFiles([
    { name: "a.png", mimeType: "image/png", buffer: buf },
    { name: "b.png", mimeType: "image/png", buffer: buf }
  ]);
  await expect(page.locator("#knCropTitle")).toContainText("1 / 2");
  await page.locator("#knCropGo").click();
  await page.locator("#knCropGo").click();
  await expect(page.locator("#knCropTitle")).toContainText("2 / 2");
  await page.locator("#knCropPlain").click();
  await expect(page.locator("#knCrop")).toBeHidden();
  await expect(page.locator("#bookGalleryList .admin-gallery-item")).toHaveCount(2);
});

test("the camera buttons exist and open the phone camera", async ({ page }) => {
  await boot(page);
  await expect(page.locator("#knCoverCamBtn")).toBeVisible();
  await expect(page.locator("#knCoverCamera")).toHaveAttribute("capture", "environment");
  await expect(page.locator("#knCoverCamera")).toHaveAttribute("accept", "image/*");
});

for (const [name, night] of [["light", false], ["night", true]]) {
  test(`crop screen fits a phone, ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await boot(page, night);
    await page.locator("#bookCover").setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: await makePhoto(page) });
    await expect(page.locator("#knCropHint")).toContainText("ئاپتوماتىك");
    const over = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    expect(over).toBe(false);
    for (const id of ["#knCropRotate", "#knCropRetake", "#knCropAuto", "#knCropGo", "#knCropPlain"]) {
      const b = await page.locator(id).boundingBox();
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.x + b.width).toBeLessThanOrEqual(390.5);
    }
    await page.screenshot({ path: `${process.env.CROP_SHOTS || "/tmp"}/crop-${name}-390.png` });
  });
}

test("a draft keeps a picked gallery picture", async ({ page }) => {
  await boot(page);
  await page.evaluate(() => {
    const spec = window.KUTADGU_BOOKS_SCHEMA || { optionalColumns: {} };
    spec.optionalColumns.gallery_images = true;
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
  });
  await page.locator("#bookTitle").fill("گالېرىيەلىك كىتاب");
  await page.locator("#bookGallery").setInputFiles({ name: "g.png", mimeType: "image/png", buffer: await makePhoto(page) });
  await expect(page.locator("#knCrop")).toBeVisible();
  await page.locator("#knCropPlain").click();
  await expect(page.locator("#bookGalleryList .admin-gallery-item")).toHaveCount(1);
  await page.evaluate(() => window.KnDraft.flush());
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("kutadgu-admin-draft-v1") || "{}").photos)).toBe(1);
});
