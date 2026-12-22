const { test, expect } = require("./playwright-test");

// The books tabs of the new admin page: filters sheet, select mode with bulk actions, import and the
// category, set and waiting-approval tabs. Every action runs through the old admin code.

const FIXTURES = [
  {id:1,title:"Alpha Book",author:"Author A",price:10,source:"universal.html",category:"ئۇنىۋېرسال",image_url:"https://cdn.example/a.webp",is_active:true,is_recommended:false,is_new:false,stock:3,stock_status:"in_stock",sales_count:5,legacy_id:"leg-1",created_at:"2026-01-01",isbn:"9781111111111",description:"desc"},
  {id:2,title:"Beta Book",author:"Author B",price:12,source:"universal.html",category:"ئۇنىۋېرسال",image_url:"https://cdn.example/b.webp",is_active:true,is_recommended:false,is_new:false,stock:1,stock_status:"in_stock",sales_count:0,legacy_id:"leg-2",created_at:"2026-01-02",isbn:"9782222222222",description:"desc"},
  {id:3,title:"Gamma Book",author:"Author C",price:8,source:"romanlar.html",category:"رومانلار",image_url:"https://cdn.example/c.webp",is_active:true,is_recommended:false,is_new:false,stock:2,stock_status:"in_stock",sales_count:1,legacy_id:"leg-3",created_at:"2026-01-03",isbn:"9783333333333",description:"desc"},
  {id:4,title:"",author:"Author D",price:9,source:"universal.html",category:"ئۇنىۋېرسال",image_url:"https://cdn.example/d.webp",is_active:true,stock:1,stock_status:"in_stock",sales_count:0,isbn:"1",description:"d"},
  {id:5,title:"No Author",author:"ئاپتور ئىسمى",price:8,source:"universal.html",category:"ئۇنىۋېرسال",image_url:"https://cdn.example/e.webp",is_active:true,stock:1,stock_status:"in_stock",sales_count:0,isbn:"2",description:"d"},
  {id:6,title:"No Cat",author:"Author F",price:5,source:"",category:"",image_url:"https://cdn.example/f.webp",is_active:true,stock:1,stock_status:"in_stock",sales_count:0,isbn:"3",description:"d"},
  {id:7,title:"No Price",author:"Author G",price:null,source:"universal.html",category:"ئۇنىۋېرسال",image_url:"https://cdn.example/g.webp",is_active:true,stock:1,stock_status:"in_stock",sales_count:0,isbn:"4",description:"d"},
  {id:8,title:"Zero Price",author:"Author H",price:0,source:"universal.html",category:"ئۇنىۋېرسال",image_url:"https://cdn.example/h.webp",is_active:true,stock:1,stock_status:"in_stock",sales_count:0,isbn:"5",description:"d"},
  {id:9,title:"No Cover",author:"Author I",price:4,source:"universal.html",category:"ئۇنىۋېرسال",image_url:"sample-book-cover.png",is_active:true,stock:1,stock_status:"in_stock",sales_count:0,isbn:"6",description:"d"},
  {id:10,title:"Hidden Book",author:"Author J",price:4,source:"universal.html",category:"ئۇنىۋېرسال",image_url:"https://cdn.example/j.webp",is_active:false,stock:1,stock_status:"in_stock",sales_count:9,isbn:"7",description:"d"},
  {id:11,title:"No Stock",author:"Author K",price:4,source:"universal.html",category:"ئۇنىۋېرسال",image_url:"https://cdn.example/k.webp",is_active:true,stock:null,stock_status:"",sales_count:0,isbn:"8",description:"d"}
];

async function openNew(page) {
  await page.addInitScript((books) => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = books;
    window.__kutadguBulkCalls = [];
    window.__kutadguAdminBulkUpdateOne = async (id, patch) => {
      window.__kutadguBulkCalls.push({ id: String(id), patch });
      return { error: null };
    };
  }, FIXTURES);
  await page.goto("/admin-new.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.evaluate(() => {
    const spec = window.KUTADGU_BOOKS_SCHEMA || { optionalColumns: {} };
    spec.optionalColumns = spec.optionalColumns || {};
    spec.optionalColumns.stock = true;
    spec.optionalColumns.stock_status = false;
    window.KUTADGU_BOOKS_SCHEMA = spec;
    window.__kutadguAdminTest.applyBooksSchema();
    window.__kutadguAdminTest.refreshPreviewBooks();
  });
  await expect(page.locator("#knBookList .kn-row").first()).toBeVisible();
}

async function noOverflow(page) {
  const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(o.s, JSON.stringify(o)).toBeLessThanOrEqual(o.c + 1);
}

test.describe("new admin: books tools", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the filter sheet narrows the list, shows how many filters are on and clears them", async ({ page }) => {
    await openNew(page);
    const all = await page.locator("#knBookList .kn-row").count();
    await page.locator("#knFilterBtn").click();
    await expect(page.locator("#knFilterSheet")).toBeVisible();
    await page.locator("#adminFilterActive").selectOption("no");
    await page.locator("#knFilterDone").click();
    await expect(page.locator("#knFilterSheet")).toBeHidden();
    await expect(page.locator("#knBookList .kn-row")).toHaveCount(1);
    await expect(page.locator("#knBookList")).toContainText("Hidden Book");
    await expect(page.locator("#knFilterCount")).toHaveText("1");
    await page.locator("#knFilterBtn").click();
    await page.locator("#knFilterClear").click();
    await page.locator("#knFilterDone").click();
    await expect(page.locator("#knBookList .kn-row")).toHaveCount(all);
    await expect(page.locator("#knFilterCount")).toBeHidden();
    await noOverflow(page);
  });

  test("the problem chips in the sheet work", async ({ page }) => {
    await openNew(page);
    await page.locator("#knFilterBtn").click();
    await page.locator('[data-problem-filter="missing_cover"]').click();
    await page.locator("#knFilterDone").click();
    await expect(page.locator("#knBookList .kn-row")).toHaveCount(1);
    await expect(page.locator("#knBookList")).toContainText("No Cover");
    await expect(page.locator("#knFilterCount")).toHaveText("1");
  });

  test("select mode: pick books, hide them together after an in-page question", async ({ page }) => {
    const natives = [];
    page.on("dialog", async (d) => { natives.push(d.type()); await d.dismiss(); });
    await openNew(page);
    await expect(page.locator("#knSelBar")).toBeHidden();
    await page.locator("#knSelectBtn").click();
    await expect(page.locator("#knSelBar")).toBeVisible();
    await expect(page.locator("#knSelDo")).toBeDisabled();
    await page.locator('[data-kn-edit="1"]').click();
    await page.locator('[data-kn-edit="2"]').click();
    await expect(page.locator("#knSelCount")).toHaveText("2");
    await expect(page.locator("#adminSelectedCount")).toContainText("2");
    await page.locator("#knSelDo").click();
    await page.locator("#knDialogActions button", { hasText: "تور بەتتىن يوشۇرۇش" }).click();
    await expect(page.locator("#bulkConfirmModal")).toBeVisible();
    await page.locator("#bulkConfirmOk").click();
    await expect.poll(() => page.evaluate(() => window.__kutadguBulkCalls.length)).toBe(2);
    const calls = await page.evaluate(() => window.__kutadguBulkCalls);
    expect(calls.map((c) => c.id).sort()).toEqual(["1", "2"]);
    for (const c of calls) expect(c.patch).toEqual({ is_active: false });
    expect(natives).toEqual([]);
  });

  test("select mode: nothing is changed when the owner says no", async ({ page }) => {
    await openNew(page);
    await page.locator("#knSelectBtn").click();
    await page.locator('[data-kn-edit="3"]').click();
    await page.locator("#knSelDo").click();
    await page.locator("#knDialogActions button", { hasText: "تەۋسىيە قىلىش" }).click();
    await expect(page.locator("#bulkConfirmModal")).toBeVisible();
    await page.locator("#bulkConfirmCancel").click();
    await expect(page.locator("#bulkConfirmModal")).toBeHidden();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.__kutadguBulkCalls.length)).toBe(0);
  });

  test("select mode: page select, clear and leaving the mode", async ({ page }) => {
    await openNew(page);
    await page.locator("#knSelectBtn").click();
    await page.locator("#knSelPage").click();
    const n = await page.locator("#knBookList .kn-row").count();
    await expect(page.locator("#knSelCount")).toHaveText(String(n));
    await page.locator("#knSelClear").click();
    await expect(page.locator("#knSelCount")).toHaveText("0");
    await page.locator('[data-kn-edit="1"]').click();
    await page.locator("#knSelDone").click();
    await expect(page.locator("#knSelBar")).toBeHidden();
    await expect(page.locator("#adminSelectedCount")).toContainText("0");
    await expect(page.locator(".kn-pick")).toHaveCount(0);
  });

  test("bulk price from select mode opens the new price screen", async ({ page }) => {
    await openNew(page);
    await page.locator("#knSelectBtn").click();
    await page.locator('[data-kn-edit="1"]').click();
    await page.locator("#knSelDo").click();
    await page.locator("#knDialogActions button", { hasText: "باھانى ئۆزگەرتىش" }).click();
    await expect(page.locator("#knPrice")).toBeVisible();
    await expect(page.locator("#bulkPriceModal")).toBeHidden();
  });

  test("the import button opens the spreadsheet import and the sample file link works", async ({ page }) => {
    await openNew(page);
    await page.locator("#knImportBtn").click();
    await expect(page.locator("#importModal")).toBeVisible();
    await expect(page.locator("#knCsvLink")).toHaveAttribute("href", "admin-import-template.csv");
    const res = await page.request.get("/admin-import-template.csv");
    expect(res.status()).toBe(200);
  });

  test("categories and waiting-approval tabs show their old panels, sets show the set list", async ({ page }) => {
    await openNew(page);
    await page.locator('[data-kn-tab="categories"]').click();
    await expect(page.locator("#bookCategoryManager")).toBeVisible();
    await expect(page.locator("#bookCategoryAdd")).toBeVisible();
    await page.locator('[data-kn-tab="volume-groups"]').click();
    await expect(page.locator("#knSetList")).toBeVisible();
    await expect(page.locator("#knSetNew")).toBeVisible();
    await expect(page.locator("#bookCategoryManager")).toBeHidden();
    await page.locator('[data-kn-tab="submissions"]').click();
    await expect(page.locator("#submissionsCard")).toBeVisible();
    await expect(page.locator("#pendingSubmissionSearch")).toBeVisible();
    await noOverflow(page);
    await page.locator('[data-kn-tab="books"]').click();
    await expect(page.locator("#knBookList")).toBeVisible();
    const text = await page.locator("#knMain").innerText();
    expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}]/u);
  });
});
