/**
 * Homepage iOS app promotion (banner + desktop section).
 *
 * Loaded synchronously in <head> (like recovery-bounce.js) so the right <html> classes exist before first paint; the
 * banner is therefore part of the initial layout instead of being inserted afterwards.
 *
 * What it does, and what it deliberately does NOT do:
 *  - It classifies the device from the user agent only: iPhone/iPod, Android, or other. It does NOT detect whether the app is
 *    installed (a web page cannot do that reliably) and the copy never claims it.
 *  - The compact banner is shown on iPhone only, not in standalone (home-screen) mode, and not for 30 days after it was
 *    dismissed. Dismissal is remembered with a guarded localStorage value (a timestamp, never sent anywhere). If storage is
 *    blocked or throws, the page works exactly the same; the banner simply is not remembered as dismissed.
 *  - The desktop/tablet section is hidden on iPhone and on Android by CSS (app-promo.css) via the classes set here.
 *  - No analytics, no network requests, no native Smart App Banner meta tag.
 */
(function (root) {
  "use strict";

  var KEY = "kutadgu-app-promo-dismissed-v1";
  var DISMISS_MS = 30 * 24 * 60 * 60 * 1000;
  var FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;
  var APP_STORE_URL = "https://apps.apple.com/app/id6836555580";

  var CLASS_IPHONE = "kutadgu-app-promo-iphone";
  var CLASS_ANDROID = "kutadgu-app-promo-android";
  var CLASS_BANNER = "kutadgu-app-promo-banner";

  /** "iphone" | "android" | "other" from a user-agent string. iPadOS Safari reports a Mac, so iPad is "other". */
  function deviceFamily(ua) {
    var text = String(ua || "");
    if (/Android/i.test(text)) return "android";
    if (/iPhone|iPod/.test(text)) return "iphone";
    return "other";
  }

  /** True while a stored dismissal timestamp is younger than 30 days. Garbage or far-future values never hide the banner. */
  function isDismissed(stored, now) {
    if (stored === null || stored === undefined || stored === "") return false;
    var at = Number(stored);
    if (!isFinite(at) || at <= 0) return false;
    var current = Number(now);
    if (!isFinite(current)) return false;
    if (at > current + FUTURE_SLACK_MS) return false;
    return current - at < DISMISS_MS;
  }

  function shouldShowBanner(state) {
    var s = state || {};
    return deviceFamily(s.userAgent) === "iphone" && !s.standalone && !isDismissed(s.dismissedAt, s.now);
  }

  function readDismissed() {
    try {
      return root.localStorage.getItem(KEY);
    } catch (error) {
      return null;
    }
  }

  function writeDismissed(now) {
    try {
      root.localStorage.setItem(KEY, String(now));
      return true;
    } catch (error) {
      return false;
    }
  }

  function isStandalone() {
    try {
      if (root.navigator && root.navigator.standalone === true) return true;
      return !!(root.matchMedia && root.matchMedia("(display-mode: standalone)").matches);
    } catch (error) {
      return false;
    }
  }

  function apply() {
    var doc = root.document;
    if (!doc || !doc.documentElement) return;
    var ua = root.navigator ? root.navigator.userAgent : "";
    var family = deviceFamily(ua);
    var list = doc.documentElement.classList;
    if (family === "iphone") list.add(CLASS_IPHONE);
    if (family === "android") list.add(CLASS_ANDROID);
    if (shouldShowBanner({ userAgent: ua, standalone: isStandalone(), dismissedAt: readDismissed(), now: Date.now() })) {
      list.add(CLASS_BANNER);
    }
  }

  function dismiss() {
    var doc = root.document;
    if (!doc) return;
    writeDismissed(Date.now());
    doc.documentElement.classList.remove(CLASS_BANNER);
    try {
      // keep keyboard users in the page: move focus to the first hero action instead of leaving it on a removed button
      var next = doc.querySelector("[data-home-hero-primary]");
      if (next && typeof next.focus === "function") next.focus();
    } catch (error) {
      /* focus is a nicety only */
    }
  }

  function bind() {
    var doc = root.document;
    var button = doc && doc.getElementById("appPromoClose");
    if (button) button.addEventListener("click", dismiss);
  }

  var api = {
    KEY: KEY,
    DISMISS_MS: DISMISS_MS,
    APP_STORE_URL: APP_STORE_URL,
    deviceFamily: deviceFamily,
    isDismissed: isDismissed,
    shouldShowBanner: shouldShowBanner,
    apply: apply,
    dismiss: dismiss
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.KutadguAppPromo = api;

  try {
    apply();
  } catch (error) {
    /* never break the page */
  }
  if (root.document) {
    if (root.document.readyState === "loading") {
      root.document.addEventListener("DOMContentLoaded", bind);
    } else {
      bind();
    }
  }
})(typeof window !== "undefined" ? window : globalThis);
