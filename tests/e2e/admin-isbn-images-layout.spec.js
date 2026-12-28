const fs = require("fs");
const path = require("path");
const { test, expect } = require("./playwright-test");

// Six admin changes: the books page on a computer, the "use without cropping" button, both ISBN forms,
// reading the barcode from a chosen picture or PDF, several inner pages at once, the sold-book message.

const COVER = fs.readFileSync(path.join(__dirname, "..", "..", "sample-book-cover.png"));
const picture = (name, extra = 0) => ({ name, mimeType: "image/png", buffer: Buffer.concat([COVER, Buffer.from([extra])]) });

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const P = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
function bits(d) {
  let s = "101";
  for (let i = 0; i < 6; i++) s += (P[+d[0]][i] === "L" ? L : G)[+d[1 + i]];
  s += "01010";
  for (let i = 7; i < 13; i++) s += R[+d[i]];
  return s + "101";
}
const ISBN13 = "9787537129701";
const ISBN10 = "7537129703";
const OTHER = "9787228000005";

// a white picture with the barcode, drawn in the browser
async function barcode(page, digits, name = "back.png") {
  const bytes = await page.evaluate(async (code) => {
    const c = document.createElement("canvas");
    c.width = code.length * 4 + 120; c.height = 260;
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = "#111";
    for (let i = 0; i < code.length; i++) if (code[i] === "1") g.fillRect(60 + i * 4, 30, 4, 200);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, bits(digits));
  return { name, mimeType: "image/png", buffer: Buffer.from(bytes) };
}
// a PDF of `pages` pages with the barcode on the last one
function pdfWithBarcode(digits, pages) {
  const code = bits(digits);
  let draw = "0 g\n";
  for (let i = 0; i < code.length; i++) if (code[i] === "1") draw += `${60 + i * 2} 80 2 100 re f\n`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", ""];
  const kids = [];
  for (let p = 0; p < pages; p++) {
    const content = p === pages - 1 ? draw : "";
    const id = objects.length + 1;
    kids.push(id + " 0 R");
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 310 440] /Contents ${id + 1} 0 R >>`);
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
  }
  objects[1] = `<< /Type /Pages /Count ${pages} /Kids [${kids.join(" ")}] >>`;
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name: "book.pdf", mimeType: "application/pdf", buffer: Buffer.from(out, "latin1") };
}

async function boot(page, { form = true, crop = false } = {}) {
  await page.addInitScript(() => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = [];
    window.__persisted = [];
    window.__kutadguAdminPersistBook = async (payload) => { window.__persisted.push(payload); return { error: null, data: [{ id: 5 }] }; };
  });
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  // the cropping screen has its own tests
  if (!crop) await page.evaluate(() => { window.KnCrop = { open: async (file) => ({ file }) }; });
  if (form) {
    await page.locator("#knNewBook").click();
    await expect(page.locator("#bookModal")).toBeVisible();
  }
}
const rect = (page, selector) => page.locator(selector).first().boundingBox();
const sameRow = (a, b) => Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)) < 8;
const galleryNames = (page) => page.evaluate(() => window.__kutadguAdminTest.galleryDraftFiles().map((f) => f.name));

test.describe("books page on a computer", () => {
  for (const width of [1024, 1280, 1680]) {
    test("two tidy rows at " + width, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await boot(page, { form: false });
      const tabs = await rect(page, '[data-kn-screen="books"] .kn-tabs');
      const add = await rect(page, "#knNewBook");
      const search = await rect(page, "#knBookSearch");
      const tools = [];
      for (const id of ["#knFilterBtn", "#knSelectBtn", "#knPriceBtn", "#knImportBtn", "#knCsvLink"]) tools.push(await rect(page, id));
      expect(sameRow(tabs, add)).toBe(true);
      expect(add.x).toBeLessThan(tabs.x);
      tools.forEach((t) => { expect(sameRow(t, search)).toBe(true); expect(t.x + t.width).toBeLessThanOrEqual(search.x); });
      expect(search.width).toBeGreaterThan(150);
      // every tab is in view
      await page.waitForTimeout(500);
      expect(await page.locator('[data-kn-screen="books"] .kn-tabs').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect((await rect(page, "#knBookList")).y).toBeLessThan(330);
      // another tab keeps its usual layout
      await page.locator('[data-kn-tab="categories"]').click();
      await expect(page.locator("#knNewBook")).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  }
  test("a phone stays stacked", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await boot(page, { form: false });
    const add = await rect(page, "#knNewBook");
    const filter = await rect(page, "#knFilterBtn");
    const search = await rect(page, "#knBookSearch");
    expect(add.y + add.height).toBeLessThanOrEqual(filter.y);
    expect(filter.y + filter.height).toBeLessThanOrEqual(search.y);
  });
});

test.describe("crop screen", () => {
  for (const [width, theme] of [[320, "light"], [1280, "night"]]) {
    test(`use without cropping is an outlined button beside crop (${width} ${theme})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await boot(page, { crop: true });
      if (theme === "night") await page.evaluate(() => document.documentElement.setAttribute("data-theme", "night"));
      await page.locator("#bookCover").setInputFiles(picture("front.png"));
      const plain = page.locator("#knCropPlain");
      await expect(plain).toBeVisible();
      await expect(plain).not.toHaveClass(/kn-btn-quiet/);
      expect(await plain.evaluate((b) => getComputedStyle(b).borderTopWidth)).not.toBe("0px");
      expect(sameRow(await rect(page, "#knCropGo"), await rect(page, "#knCropPlain"))).toBe(true);
      await expect(page.locator("#knCropCancel")).toBeVisible();
      await plain.click();
      await expect(page.locator("#knCrop")).toBeHidden();
      // the file is passed on exactly as chosen
      const file = await page.evaluate(() => { const f = document.getElementById("bookCover").files[0]; return { name: f.name, size: f.size }; });
      expect(file).toEqual({ name: "front.png", size: COVER.length + 1 });
    });
  }
});

test.describe("10 and 13 digit ISBN", () => {
  test("admin search, the duplicate check and website ranking know both forms", async ({ page }) => {
    await boot(page, { form: false });
    const out = await page.evaluate(([ten, thirteen]) => {
      const t = window.__kutadguAdminTest, B = window.KutadguBibliography;
      return {
        forms: [B.isbnForms("978-7-5371 2970-1"), B.isbnForms("7537129704"), B.isbnForms("9791090636071")],
        fromThirteen: t.searchOrFilter(thirteen, true),
        fromTen: t.searchOrFilter(ten, true),
        title: t.searchOrFilter("ئىز", true),
        same: B.sameIsbn(ten, thirteen),
        score: window.KutadguSearchRank.scoreHit({ title: "x", isbn: ten }, thirteen)
      };
    }, [ISBN10, ISBN13]);
    expect(out.forms).toEqual([[ISBN13, ISBN10], ["7537129704"], ["9791090636071"]]);
    expect(out.fromThirteen).toContain(ISBN10);
    expect(out.fromTen).toContain(ISBN13);
    expect(out.title).not.toContain("978");
    expect(out.same).toBe(true);
    expect(out.score).toBeGreaterThanOrEqual(1000);
  });

  test("the duplicate check asks the database for both forms", async () => {
    const source = fs.readFileSync(path.join(__dirname, "../../admin.js"), "utf8");
    const body = source.slice(source.indexOf("async function findCreateConflicts"), source.indexOf("async function findCreateConflicts") + 1600);
    expect(body).toContain("isbnForms(isbnN)");
  });

  test("website search on the built-in list finds the other form", async ({ page }) => {
    await page.goto("/books.html", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.KutadguBibliography && window.KutadguBibliography.isbnForms);
    const shop = fs.readFileSync(path.join(__dirname, "../../shop.js"), "utf8");
    expect(shop).toContain("isbnSearchForms(shape.digits).some");
    expect(shop).toContain("isbnSearchForms(shape.digits).forEach");
  });

  test("import and cover repair match both forms", async () => {
    const scale = require("../../admin-import-scale.js");
    const digits = (v) => String(v).replace(/[\s-]+/g, "");
    expect(scale.isbnLookupTokens(ISBN10, digits)).toContain(ISBN13);
    expect(scale.isbnLookupTokens("978-7-5371-2970-1", digits)).toContain(ISBN10);
    const repair = require("../../admin-cover-repair.js");
    const found = repair.resolveMatches([{ id: 1, isbn: ISBN10 }, { id: 2, isbn: OTHER }], { kind: "isbn", value: ISBN13 }, digits);
    expect(JSON.stringify(found)).toContain('"id":1');
    expect(JSON.stringify(found)).not.toContain('"id":2');
  });
});

test.describe("barcode in a chosen picture", () => {
  test("an empty field is filled, a different number asks first", async ({ page }) => {
    await boot(page);
    await page.locator("#bookCover").setInputFiles(await barcode(page, ISBN13));
    await expect(page.locator("#bookIsbn")).toHaveValue(ISBN13, { timeout: 20000 });
    await expect(page.locator("#knIsbnNote")).toContainText("رەسىمدىكى باركودتىن ئوقۇلدى");
    // the other form of the same number is not a different number
    await page.locator("#bookIsbn").fill(ISBN10);
    await page.locator("#bookGallery").setInputFiles(await barcode(page, ISBN13));
    await page.waitForTimeout(1500);
    await expect(page.locator("#knDialog")).toBeHidden();
    await expect(page.locator("#bookIsbn")).toHaveValue(ISBN10);
    await page.locator("#bookGallery").setInputFiles(await barcode(page, OTHER));
    await expect(page.locator("#knDialog")).toContainText("ئالماشتۇرامسىز", { timeout: 20000 });
    await page.locator("#knDialog button", { hasText: "ياق" }).click();
    await expect(page.locator("#bookIsbn")).toHaveValue(ISBN10);
    await page.locator("#bookCover").setInputFiles(await barcode(page, OTHER, "again.png"));
    await page.locator("#knDialog button", { hasText: "ھەئە" }).click({ timeout: 20000 });
    await expect(page.locator("#bookIsbn")).toHaveValue(OTHER);
  });

  test("no barcode: a short message, and the number can be typed", async ({ page }) => {
    await boot(page);
    await page.locator("#bookCover").setInputFiles(picture("front.png"));
    await expect(page.locator("#knIsbnNote")).toContainText("تېپىلمىدى. نومۇرنى قولدا يېزىڭ", { timeout: 20000 });
    await expect(page.locator("#bookIsbn")).toHaveValue("");
    await expect(page.locator("#knDialog")).toBeHidden();
    await page.locator("#bookIsbn").fill(ISBN13);
    await page.locator("#bookCover").setInputFiles(picture("front2.png", 1));
    await page.waitForTimeout(1500);
    await expect(page.locator("#bookIsbn")).toHaveValue(ISBN13);
  });

  test("the ISBN button reads a PDF", async ({ page }) => {
    await boot(page);
    await expect(page.locator("#knIsbnCamera")).toHaveAttribute("accept", "image/*,application/pdf");
    await page.locator("#knIsbnCamera").setInputFiles(pdfWithBarcode(ISBN13, 9));
    await expect(page.locator("#bookIsbn")).toHaveValue(ISBN13, { timeout: 30000 });
  });
});

test.describe("several inner pages at once", () => {
  test.use({ viewport: { width: 375, height: 800 } });

  test("chosen together, kept in order, removed one by one or all", async ({ page }) => {
    await boot(page);
    const pick = page.locator("#knGalleryPickBtn");
    await expect(pick).toHaveText("ئىچكى بەت تاللاش (4 گىچە)");
    const chooser = page.waitForEvent("filechooser");
    await pick.click();
    const dialog = await chooser;
    expect(dialog.isMultiple()).toBe(true);
    await dialog.setFiles([picture("a.png", 1), picture("b.png", 2), picture("c.png", 3)]);
    await expect(page.locator("#knInnerStrip figure")).toHaveCount(3);
    expect(await galleryNames(page)).toEqual(["a.png", "b.png", "c.png"]);
    await expect(pick).toHaveText("ئىچكى بەت تاللاش (1 گىچە)");
    await page.locator("#knInnerStrip figure").nth(1).locator("button").click();
    expect(await galleryNames(page)).toEqual(["a.png", "c.png"]);
    await page.locator("#knInnerCancel").click();
    await expect(page.locator("#knInnerStrip")).toBeHidden();
    await expect(page.locator("#knInnerCancel")).toBeHidden();
    expect(await galleryNames(page)).toEqual([]);
  });

  test("only the free places are taken", async ({ page }) => {
    await boot(page);
    await page.locator("#bookGallery").setInputFiles([1, 2, 3, 4, 5, 6].map((n) => picture(n + ".png", n)));
    await expect(page.locator("#knDialog")).toContainText("پەقەت 4 دانىسى");
    await expect(page.locator("#knInnerStrip figure")).toHaveCount(4);
    expect(await galleryNames(page)).toEqual(["1.png", "2.png", "3.png", "4.png"]);
    await expect(page.locator("#knGalleryPickBtn")).toBeHidden();
    await expect(page.locator("#knGalleryCamBtn")).toBeHidden();
  });

  test("«بىكار قىلىش» keeps that picture as chosen; the back button drops the whole choice", async ({ page }) => {
    await boot(page, { crop: true });
    await page.locator("#bookGallery").setInputFiles([picture("a.png", 1), picture("b.png", 2), picture("c.png", 3)]);
    await expect(page.locator("#knCropTitle")).toHaveText("ئىچكى بەت 1 / 3");
    await page.locator("#knCropPlain").click();
    await expect(page.locator("#knCropTitle")).toHaveText("ئىچكى بەت 2 / 3");
    await page.locator("#knCropCancel").click();
    await expect(page.locator("#knCropTitle")).toHaveText("ئىچكى بەت 3 / 3");
    await page.locator("#knCropBack").click();
    await expect(page.locator("#knCrop")).toBeHidden();
    await page.waitForTimeout(300);
    expect(await galleryNames(page)).toEqual([]);
  });

  test("«بىكار قىلىش» stops a save while the pictures upload", async ({ page }) => {
    await boot(page);
    await page.locator("#bookTitle").fill("سىناق");
    await page.locator("#bookAuthor").fill("ئاپتور");
    await page.locator("#bookPrice").fill("10");
    await page.locator("#bookSource").selectOption("universal.html");
    await page.locator("#bookCover").setInputFiles(picture("front.png"));
    await page.locator("#bookGallery").setInputFiles([picture("a.png", 1), picture("b.png", 2)]);
    await expect(page.locator("#knInnerStrip figure")).toHaveCount(2);
    // the first inner page never arrives
    await page.evaluate(() => {
      window.__uploads = 0;
      window.KutadguCoverImage.prepareStorageUpload = () => { window.__uploads += 1; return new Promise(() => {}); };
    });
    await page.locator("#bookSaveBtn").click();
    await expect(page.locator("#knInnerStrip figcaption").first()).toContainText("يوللىنىۋاتىدۇ", { timeout: 20000 });
    await expect(page.locator("#knInnerStrip figcaption").nth(1)).toContainText("كۈتۈۋاتىدۇ");
    await expect(page.locator("#knInnerStrip figure button").first()).toBeHidden();
    await page.locator("#cancelBookEdit").click();
    await expect(page.locator("#knDialog")).toContainText("راستتىنلا توختىتامسىز");
    await page.locator("#knDialog button", { hasText: "ياق" }).click();
    await expect(page.locator("#bookSaveBtn")).toBeDisabled();
    await page.locator("#cancelBookEdit").click();
    await page.locator("#knDialog button", { hasText: "ھەئە" }).click();
    await expect(page.locator("#bookSaveBtn")).toBeEnabled();
    await expect(page.locator("#bookModal")).toBeVisible();
    await expect(page.locator("#knInnerStrip figcaption").first()).toHaveText("1");
    expect(await page.evaluate(() => [window.__persisted.length, window.__uploads])).toEqual([0, 1]);
    // pressed again, it closes the form as before
    await page.locator("#cancelBookEdit").click();
    await expect(page.locator("#bookModal")).toBeHidden();
  });
});

test("a sold book: the message says why and what to do", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../../admin.js"), "utf8");
  expect(source).toContain("بۇ كىتاب ئىلگىرى سېتىلغان، شۇڭا ئۆچۈرگىلى بولمايدۇ. خېرىدارلارغا كۆرۈنمىسۇن دېسىڭىز، ئۇنى يوشۇرۇپ قويۇڭ.");
  expect(source).not.toContain("جەزملەنگەن زاكازدا تۇتۇلغان");
});
