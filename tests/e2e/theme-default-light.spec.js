const { test, expect } = require("./playwright-test");

/* The site always starts in light ivory. Night mode is used only when the visitor picks it (saved as before);
   the device's dark setting is ignored. */
const theme = (page) => page.evaluate(() => document.documentElement.getAttribute("data-theme"));

test.describe("default theme is light ivory", () => {
  test.use({ colorScheme: "dark" });

  test("a device in dark mode with no saved choice still opens in day mode", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.removeItem("kutadgu-theme"));
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await theme(page)).toBe("day");
  });

  test("night is only used after the visitor picks it, and the choice is kept", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.removeItem("kutadgu-theme"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("[data-theme-toggle]:visible").first().click();
    await expect.poll(() => theme(page)).toBe("night");
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await theme(page)).toBe("night");
    expect(await page.evaluate(() => localStorage.getItem("kutadgu-theme"))).toBe("night");
  });

  test("the device switching to dark while the page is open does not change the theme", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.removeItem("kutadgu-theme"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(300);
    expect(await theme(page)).toBe("day");
  });
});
