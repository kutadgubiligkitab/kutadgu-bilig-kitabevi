const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
 * The redesigned book page hides the shop toast and reports add-to-cart in its
 * visible message line (#ktCartMsg). These checks keep the feedback visible and
 * clear of the mobile bottom navigation, in the same layout the toast had.
 */

async function addOnBook(page) {
  const book = await H.discoverLiveBook(page);
  await H.openFresh(page, book.detailPath);
  await H.waitForDetailTitle(page, book.title);
  await H.clearShopStorage(page);
  await page.locator("#ktAddCart").click();
  return book;
}

test.describe("add-to-cart feedback stays above the bottom nav", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
  });

  test("signed-out mobile add-to-cart message is visible above the bottom nav", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await addOnBook(page);
    await expect.poll(async () => H.badgeCount(page)).toBe(1);
    const message = page.locator("#ktCartMsg");
    await expect(message).toContainText("سېۋەتكە قوشۇلدى");
    await expect(message).toBeVisible();
    await expect(page.locator(".kt-bottom-nav")).toBeVisible();
    const overlap = await page.evaluate(() => {
      const msg = document.getElementById("ktCartMsg").getBoundingClientRect();
      const nav = document.querySelector(".kt-bottom-nav").getBoundingClientRect();
      return { msgBottom: msg.bottom, navTop: nav.top, msgHeight: msg.height };
    });
    expect(overlap.msgHeight).toBeGreaterThan(0);
    expect(overlap.msgBottom).toBeLessThanOrEqual(overlap.navTop + 1);
  });

  test("the same message is visible on a desktop viewport", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await addOnBook(page);
    await expect(page.locator("#ktCartMsg")).toBeVisible();
    await expect(page.locator("#ktCartMsg")).toContainText("سېۋەتكە قوشۇلدى");
  });
});
