const { test, expect } = require("./playwright-test");
const H = require("./helpers");

// The eye button must never cover what is typed, on a phone or a wide screen.
test.describe("account password field", () => {
  for (const width of [360, 390, 1280]) {
    test(`the eye icon stays clear of the dots at ${width}px`, async ({ page }) => {
      await H.installReadSafeNetwork(page);
      H.allowLiveCatalogReads(page);
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/account.html", { waitUntil: "domcontentloaded" });
      await expect(page.locator("#loginForm")).toBeVisible();
      for (const [tab, ids] of [["#tabLogin", ["loginPassword"]], ["#tabSignup", ["signupPassword", "signupConfirm"]]]) {
        await page.locator(tab).click();
        for (const id of ids) {
          const gap = await page.evaluate((fieldId) => {
            const input = document.getElementById(fieldId);
            const box = input.getBoundingClientRect();
            const style = getComputedStyle(input);
            const button = input.parentElement.querySelector(".password-toggle").getBoundingClientRect();
            // where the typed text starts, and where it ends
            const start = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
            const end = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
            return Math.max(start - button.right, button.left - end);
          }, id);
          expect(gap, id).toBeGreaterThanOrEqual(0);
        }
      }
    });
  }
});
