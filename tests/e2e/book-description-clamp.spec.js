// Replacement for the retired detail-description-clamp spec (it tested the legacy shop.js
// painter and 7/5-line clamps). The redesigned book page (kt-book.js) shows 4 lines, then
// «تولۇق ئوقۇش» / «يىغىش», and hides the control when the text fits.
const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const PARA = "بۇ ئۇزۇن چۈشەندۈرۈش سېتىۋالغۇچىنى باھا كونترولىدىن ئايرىپ قويماسلىقى كېرەك.";
const LONG = `${PARA}\n\n${PARA}`.repeat(8);

async function openBook(page, width) {
  await H.installReadSafeNetwork(page);
  await page.setViewportSize({ width, height: 900 });
  /* A book that exists: for an unknown number the page hides the description as soon as the lookup answers. */
  await page.goto("/book-shell.html?id=415", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#ktDescToggle")).toHaveCount(1);
  // The book boot can still hide the description section after load (unknown book), so let it settle first.
  await expect(page.locator("body")).not.toHaveClass(/kt-book-loading/);
}

async function setDescription(page, text) {
  await page.evaluate((value) => {
    window.KutadguBookDescription.show(value);
    window.dispatchEvent(new Event("resize"));
  }, text);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function clampState(page) {
  return page.evaluate(() => {
    const p = document.querySelector(".dynamic-book-description p");
    const body = document.getElementById("ktDescBody");
    const toggle = document.getElementById("ktDescToggle");
    return {
      clamped: body.classList.contains("is-clamped"),
      maxHeight: parseFloat(body.style.maxHeight) || 0,
      lineHeight: parseFloat(getComputedStyle(p).lineHeight),
      toggleHidden: toggle.hidden,
      label: (toggle.querySelector(".kt-desc-label") || {}).textContent || "",
      expanded: toggle.getAttribute("aria-expanded"),
      text: p.textContent
    };
  });
}

for (const width of [1280, 390]) {
  test(`long descriptions show 4 lines at ${width}px, then the expand control`, async ({ page }) => {
    await openBook(page, width);
    await setDescription(page, LONG);
    const s = await clampState(page);
    expect(s.text).toBe(LONG);
    expect(s.clamped).toBe(true);
    expect(s.toggleHidden).toBe(false);
    expect(s.label).toBe("تولۇق ئوقۇش");
    expect(s.expanded).toBe("false");
    expect(s.maxHeight).toBeGreaterThan(s.lineHeight * 3.5);
    expect(s.maxHeight).toBeLessThan(s.lineHeight * 4.5);
  });
}

test("the expand control toggles with its label and aria state", async ({ page }) => {
  // The expand animation moves the control under the pointer; reduced motion makes it settle for the click.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openBook(page, 1280);
  await setDescription(page, LONG);
  const toggle = page.locator("#ktDescToggle");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle.locator(".kt-desc-label")).toHaveText("يىغىش");
  await expect(page.locator("#ktDescBody")).not.toHaveClass(/is-clamped/);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle.locator(".kt-desc-label")).toHaveText("تولۇق ئوقۇش");
});

test("short and empty descriptions do not show a control", async ({ page }) => {
  await openBook(page, 1280);
  await setDescription(page, "قىسقا چۈشەندۈرۈش");
  const short = await clampState(page);
  expect(short.toggleHidden).toBe(true);
  expect(short.clamped).toBe(false);
  await setDescription(page, "   ");
  await expect(page.locator(".dynamic-book-description")).toBeHidden();
});
