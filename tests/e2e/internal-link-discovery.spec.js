const { test, expect } = require("./playwright-test");

/*
 * The old homepage category directory (#bookCategories, server-rendered category
 * anchors, collapsed RTL navigation) was removed on purpose. The redesigned
 * homepage builds its category list (#ktTocList) in the browser, so these checks
 * keep what must work without JavaScript: the homepage links to the public
 * catalog, and the privacy page links to account deletion.
 */

test("homepage without JavaScript still links the public catalog", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const page = await context.newPage();
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator('.kt-toc-all[href="/books"]')).toHaveCount(1);
  await expect(page.locator('.kt-shelf-all[href="/books"]').first()).toBeAttached();
  await context.close();
});

test("homepage without JavaScript lists every category as a crawlable catalog link", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const page = await context.newPage();
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".kt-toc-title")).toHaveText("كىتاب تۈرلىرى");
  const links = page.locator("#ktTocList a[href^='/books?category=']");
  await expect(links).toHaveCount(18);
  await expect(links.first()).toHaveAttribute("href", "/books?category=romanlar.html");
  await expect(links.first().locator(".kt-toc-name")).toHaveText("رومانلار");
  const hrefs = await links.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href")));
  expect(new Set(hrefs).size).toBe(hrefs.length);
  await context.close();
});

test("privacy page without JavaScript links account deletion from each language", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const page = await context.newPage();
  await page.goto("/privacy", { waitUntil: "domcontentloaded" });
  await expect(page.locator('article[lang="tr"] a[href="/delete-account"]')).toBeVisible();
  const deletionLink = page.locator('article[lang="ug"] a[href="/delete-account"]');
  await expect(deletionLink).toBeVisible();
  await deletionLink.click();
  await expect(page).toHaveURL(/\/delete-account$/);
  await expect(page.locator('a[href="mailto:info@kutadgubilik.com"]').first()).toBeVisible();
  await context.close();
});
