const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");

// The free-reading section of the new admin page: the upload form and the book list must be reachable and visible.
test.describe("new admin: free reading", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the reading tab shows the upload form and the book list", async ({ page }) => {
    await installAdmin(page);
    await page.goto("/admin-new.html#reading", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await expect(page.locator('[data-kn-tab="reading"]')).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-kn-tab="reading"]')).toBeInViewport({ ratio: 0.95 });
    await expect(page.locator("#readingFlow input[type=file]")).toBeAttached();
    await expect(page.locator("#readingFlow .rf-file")).toBeVisible();
    await expect(page.locator("#readingQueue .rf-item")).toHaveCount(2);
    const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
    expect(o.s).toBeLessThanOrEqual(o.c + 1);
  });
});
