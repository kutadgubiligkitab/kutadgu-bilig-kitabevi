"use strict";

// The new admin page (/admin) is a skin over the same engine that the previous admin page
// used: it keeps the previous controls in a hidden block and drives them. The specs that
// import this file exercise that engine's controls directly (price tools, covers, categories
// and so on), so they show the hidden block instead of the new screens.
const { test: base, expect, devices } = require("./playwright-test");

const test = base.extend({
  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      // The new page turns browser pop-ups into in-page boxes; these specs read the pop-ups themselves.
      for (const name of ["confirm", "alert", "prompt"]) {
        const native = window[name].bind(window);
        Object.defineProperty(window, name, { configurable: true, get: () => native, set: () => {} });
      }
      const show = () => {
        const style = document.createElement("style");
        style.textContent =
          "body.kn .kn-legacy{display:block!important}" +
          "body.kn .kn-screen[hidden],body.kn .kn-pane[hidden]{display:block!important}";
        document.head.appendChild(style);
        const legacy = document.getElementById("knLegacy");
        if (legacy) { legacy.hidden = false; legacy.removeAttribute("aria-hidden"); }
      };
      const openFolds = () => document.querySelectorAll("details:not([open])").forEach((d) => { d.open = true; });
      new MutationObserver(openFolds).observe(document, { childList: true, subtree: true });
      setInterval(openFolds, 300);
      // A picked cover goes through the new crop step first; use the picture as it is.
      setInterval(() => {
        const plain = document.getElementById("knCropPlain");
        if (plain && plain.offsetParent !== null) plain.click();
      }, 200);
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", show);
      else show();
    });
    await use(page);
  }
});

module.exports = { test, expect, devices };
