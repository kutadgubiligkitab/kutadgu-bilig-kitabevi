const { test, expect } = require("./playwright-test");

// Statistics of the new admin: searches with no result, shop or free reading, from the website and the app. Read-only.

const LIST = (days, area) => area === "reading" ? ({
  days, area, total_words: 1, total_searches: 3, ask_taps: 0,
  items: [{ query: "ئوقۇشتا يوق سۆز", searches: 3, sources: ["app"] }]
}) : ({
  days, area, total_words: 3, total_searches: days === 7 ? 11 : 24, ask_taps: 2,
  items: [
    { query: "قىرىق ھەدىس ئۇزۇن ئىسىملىك سىناق شىنجاڭ", searches: days === 7 ? 5 : 12, spellings: 2, sources: ["web", "app"] },
    { query: "Qum Basqan Sheher", searches: days === 7 ? 4 : 8, sources: ["web"] },
    { query: "洋海夏", searches: 2 + (days === 30 ? 2 : 0), sources: ["app"] }
  ]
});

async function open(page, night, width) {
  const calls = [];
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(({ dark }) => {
    if (dark) localStorage.setItem("kutadgu-theme", "night");
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguMissingRpc = async (days, area) => {
      (window.__missCalls = window.__missCalls || []).push(days);
      (window.__missAreas = window.__missAreas || []).push(area);
      return window.__missData(days, area);
    };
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

test("the shop and free-reading buttons filter one list, and each row says where it was searched", async ({ page }) => {
  await open(page, false, 390);
  const box = page.locator("#knMissing");
  const rows = box.locator(".kn-miss-row");
  await expect(rows).toHaveCount(3, { timeout: 15000 });
  await expect(box.locator('[data-kn-miss="shop"]')).toHaveText("دۇكان");
  await expect(box.locator('[data-kn-miss="reading"]')).toHaveText("ئوقۇش");
  await expect(box.locator('[data-kn-miss="shop"]')).toHaveAttribute("aria-pressed", "true");
  await expect(rows.nth(0).locator(".kn-miss-src")).toHaveText(["تور بېكەت", "دېتال"]);
  await expect(rows.nth(1).locator(".kn-miss-src")).toHaveText(["تور بېكەت"]);
  await expect(rows.nth(2).locator(".kn-miss-src")).toHaveText(["دېتال"]);
  await expect(box.locator(".admin-help")).toHaveText("ئىزدەلگەن، لېكىن كىتابخانىدا يوق كىتابلار. ئوخشاش يېزىلىشتىكىلەر بىرلا قۇر بولۇپ ساناقلىنىدۇ.");
  // a Latin word stays on the same side as the Uyghur ones
  expect(await rows.nth(1).locator(".kn-miss-word").evaluate((w) => getComputedStyle(w).textAlign)).toBe("right");

  await box.locator('[data-kn-miss="reading"]').click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("ئوقۇشتا يوق سۆز");
  await expect(rows.first().locator(".kn-miss-src")).toHaveText(["دېتال"]);
  await expect(box.locator('[data-kn-miss="reading"]')).toHaveAttribute("aria-pressed", "true");
  await expect(box.locator(".admin-help")).toHaveText("ئىزدەلگەن، لېكىن ھەقسىز ئوقۇشتا يوق كىتابلار. ئوخشاش يېزىلىشتىكىلەر بىرلا قۇر بولۇپ ساناقلىنىدۇ.");
  await expect(box).not.toContainText("سوراش كۇنۇپكىسى");
  expect(await page.evaluate(() => window.__missAreas)).toEqual(["shop", "reading"]);
  await page.screenshot({ path: "test-results/missing-reading-390.png" });
});

test("a slow answer for the other filter never replaces the list that is shown", async ({ page }) => {
  await open(page, false, 390);
  const box = page.locator("#knMissing");
  await expect(box.locator(".kn-miss-row")).toHaveCount(3, { timeout: 15000 });
  await page.evaluate(() => {
    window.__release = [];
    window.__kutadguMissingRpc = (days, area) => new Promise((done) => window.__release.push(() => done(window.__missData(days, area))));
  });
  await box.locator('[data-kn-miss="reading"]').click();
  await box.locator('[data-kn-miss="shop"]').click();
  await page.evaluate(() => { window.__release[1](); });
  await expect(box.locator(".kn-miss-row")).toHaveCount(3);
  await page.evaluate(() => { window.__release[0](); });
  await page.waitForTimeout(100);
  await expect(box.locator(".kn-miss-row")).toHaveCount(3);
  await expect(box.locator('[data-kn-miss="shop"]')).toHaveAttribute("aria-pressed", "true");
});

test("the list asks the database with the days and the area", async () => {
  const js = require("fs").readFileSync("admin-new-missing.js", "utf8");
  expect(js).toContain('rpc("get_kutadgu_missing_searches",{p_days:days,p_area:area})');
});

test("only the Worker records, the list is for admins with two-step sign-in, and no reader is stored", async () => {
  const sql = require("fs").readFileSync("STAGE206_SEARCH_MISSES.sql", "utf8");
  expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.record_kutadgu_search_miss(text, text), public.purge_kutadgu_search_misses() TO service_role;");
  expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.get_kutadgu_missing_searches(integer, text) TO authenticated;");
  expect(sql).not.toMatch(/GRANT[^;]*(record|purge)_kutadgu_search[^;]*\b(anon|authenticated)\b/);
  expect(sql).toMatch(/is_kutadgu_admin\(\)[\s\S]*aal2/);
  const table = sql.slice(sql.indexOf("CREATE TABLE IF NOT EXISTS private.kutadgu_search_misses"), sql.indexOf("CREATE INDEX"));
  expect(table).not.toMatch(/user|email|account|visitor|session|\bip\b/i);
});

test("the function is read-only, admin plus two-step only", async () => {
  const fs = require("fs");
  const sql = fs.readFileSync("STAGE153_ADMIN_MISSING_SEARCHES.sql", "utf8");
  expect(sql).toMatch(/is_kutadgu_admin\(\)/);
  expect(sql).toMatch(/aal2/);
  expect(sql).toMatch(/FROM anon/);
  expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b\s+(INTO\s+)?public\./i);
});
