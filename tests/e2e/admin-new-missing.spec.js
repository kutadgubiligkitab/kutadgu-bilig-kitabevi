const { test, expect } = require("./playwright-test");

// Statistics of the new admin: the list of searched books the bookshop does not have. Read-only.

const LIST = (days) => ({
  days, total_words: 3, total_searches: days === 7 ? 11 : 24, ask_taps: 2,
  items: [
    { query: "قىرىق ھەدىس ئۇزۇن ئىسىملىك سىناق شىنجاڭ", searches: days === 7 ? 5 : 12, spellings: 2 },
    { query: "Qum Basqan Sheher", searches: days === 7 ? 4 : 8 },
    { query: "洋海夏", searches: 2 + (days === 30 ? 2 : 0) }
  ]
});

async function open(page, night, width) {
  const calls = [];
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(({ dark }) => {
    if (dark) localStorage.setItem("kutadgu-theme", "night");
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguMissingRpc = async (days) => { (window.__missCalls = window.__missCalls || []).push(days); return window.__missData(days); };
  }, { dark: !!night });
  await page.addInitScript(`window.__missData=${LIST.toString()};`);
  await page.goto("/admin-new.html#insights", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.locator("#knMissing").scrollIntoViewIfNeeded();
  return calls;
}

for (const [width, night] of [[390, false], [390, true], [1280, false], [1280, true]]) {
  test(`weekly list of missing books at ${width}px${night ? " night" : ""}`, async ({ page }) => {
    await open(page, night, width);
    const box = page.locator("#knMissing");
    await expect(box.locator("h2")).toHaveText("تېپىلمىغانلار");
    await expect(box.locator(".kn-miss-row")).toHaveCount(3, { timeout: 15000 });
    await expect(box.locator(".kn-miss-row").first()).toContainText("5");
    await expect(box).toContainText("2 قېتىم");
    // 7 days is the default; 30 days loads the other numbers
    await box.locator('[data-kn-miss="30"]').click();
    await expect(box.locator(".kn-miss-row").first()).toContainText("12");
    expect(await page.evaluate(() => window.__missCalls)).toEqual([7, 30]);
    // nothing is clipped and no sideways scroll
    const fit = await page.evaluate(() => {
      const el = document.querySelector("#knMissing");
      const r = el.getBoundingClientRect();
      const words = [...el.querySelectorAll(".kn-miss-word")].every((w) => w.scrollWidth <= w.clientWidth + 1);
      return { inside: r.left >= -1 && r.right <= window.innerWidth + 1, words, noScroll: document.documentElement.scrollWidth <= window.innerWidth + 1 };
    });
    expect(fit.inside && fit.words && fit.noScroll).toBeTruthy();
    await page.screenshot({ path: `test-results/missing-${width}${night ? "-night" : ""}.png` });
  });
}

test("the copy button copies the list and an error shows a retry", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  await open(page, false, 390);
  const box = page.locator("#knMissing");
  await expect(box.locator(".kn-miss-row")).toHaveCount(3, { timeout: 15000 });
  await box.locator('[data-kn-miss="copy"]').click();
  await expect(box.locator("[data-kn-miss-note]")).toHaveText(/كۆچۈرۈلدى|كۆچۈرگىلى/);
  await page.evaluate(() => { window.__kutadguMissingRpc = async () => { throw new Error("boom"); }; });
  await box.locator('[data-kn-miss="7"]').click();
  await expect(box.locator("[role=alert]")).toBeVisible();
  await expect(box.locator('[data-kn-miss="reload"]')).toBeVisible();
});

test("the function is read-only, admin plus two-step only", async () => {
  const fs = require("fs");
  const sql = fs.readFileSync("STAGE153_ADMIN_MISSING_SEARCHES.sql", "utf8");
  expect(sql).toMatch(/is_kutadgu_admin\(\)/);
  expect(sql).toMatch(/aal2/);
  expect(sql).toMatch(/FROM anon/);
  expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b\s+(INTO\s+)?public\./i);
});
