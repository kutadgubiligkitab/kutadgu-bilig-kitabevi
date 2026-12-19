const { test, expect } = require("./playwright-test");

/*
  AI search is off on the site. It replaces the three homepage AI specs that were retired with it.
  The homepage must not render the AI button, its results box, its stylesheet or its script.
*/
test("homepage has no AI search block", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#aiSearchButton")).toHaveCount(0);
  await expect(page.locator("#aiSearchResults")).toHaveCount(0);
  await expect(page.locator(".kt-ai-search")).toHaveCount(0);
  await expect(page.locator("script[src*='kutadgu-ai-search-ui']")).toHaveCount(0);
  await expect(page.locator("link[href*='kt-ai-search.css']")).toHaveCount(0);
  await expect(page.getByText("AI ئىزدەش", { exact: true })).toHaveCount(0);
});
