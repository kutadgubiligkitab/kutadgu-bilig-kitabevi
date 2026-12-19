const { test, expect } = require("./playwright-test");
const H = require("./helpers");

// The redesigned homepage has no discovery panel. Wait for its own shell
// (search box and the Books shelf), then assert the old panels stay absent.
function registerRemovedDiscoveryTests() {
  test("reading discovery is not constructed after startup", async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await H.openFresh(page, "/");
    await expect(page.locator("#ktSearch")).toBeVisible();
    await expect(page.locator("#shelfNew")).toBeAttached();
    await page.waitForTimeout(1000);
    await expect(page.locator("#premiumDiscovery")).toHaveCount(0);
    await expect(page.locator("#premiumWizard")).toHaveCount(0);
    await expect(page.locator("#newBooksCarousel")).toHaveCount(0);
  });
}

module.exports = { registerRemovedDiscoveryTests };
