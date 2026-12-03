"use strict";
// Homepage iOS app promotion: gate logic, constants and static guarantees (CSP-friendly, no tracking, no wrong-platform claims).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const promo = require(path.join(root, "app-promo.js"));

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const IG = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 320.0";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";
const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const NOW = Date.UTC(2026, 11, 3);
const DAY = 24 * 60 * 60 * 1000;

assert.equal(promo.APP_STORE_URL, "https://apps.apple.com/app/id6836555580");
assert.equal(promo.DISMISS_MS, 30 * DAY);

assert.equal(promo.deviceFamily(IPHONE), "iphone");
assert.equal(promo.deviceFamily(IG), "iphone");
assert.equal(promo.deviceFamily(IPAD), "other");
assert.equal(promo.deviceFamily(ANDROID), "android");
assert.equal(promo.deviceFamily(DESKTOP), "other");
assert.equal(promo.deviceFamily(""), "other");
assert.equal(promo.deviceFamily(undefined), "other");

const show = (extra) => promo.shouldShowBanner(Object.assign({ userAgent: IPHONE, standalone: false, dismissedAt: null, now: NOW }, extra));
assert.equal(show(), true);
assert.equal(show({ userAgent: IG }), true, "in-app browsers on iPhone still show it");
assert.equal(show({ userAgent: ANDROID }), false);
assert.equal(show({ userAgent: DESKTOP }), false);
assert.equal(show({ userAgent: IPAD }), false);
assert.equal(show({ standalone: true }), false);
assert.equal(show({ dismissedAt: String(NOW - 29 * DAY) }), false);
assert.equal(show({ dismissedAt: String(NOW - 31 * DAY) }), true);
assert.equal(show({ dismissedAt: "garbage" }), true);
assert.equal(show({ dismissedAt: String(NOW + 400 * DAY) }), true, "a far-future value can never hide it forever");
assert.equal(show({ dismissedAt: "0" }), true);
assert.equal(promo.shouldShowBanner(), false);

const html = read("index.html");
const js = read("app-promo.js");
const css = read("app-promo.css");

assert.ok(html.includes('href="https://apps.apple.com/app/id6836555580"'));
assert.doesNotMatch(html, /apple-itunes-app/i, "no native Smart App Banner meta");
assert.doesNotMatch(html + js + css, /play\.google\.com|market:\/\//i, "no Android store claim");
assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, "the promo must not add an h1");
assert.ok(html.includes('src="app-promo.js?v=1"') && html.includes('href="app-promo.css?v=1"'));
assert.match(html, /<\/header>\s*(?:<!--[\s\S]*?-->\s*)?<aside class="app-promo-banner"/, "banner sits right after the header");
const orderEnd = html.indexOf('id="orderProcess"');
const promoAt = html.indexOf('id="appPromo"');
const aboutAt = html.indexOf("ABOUT", promoAt);
assert.ok(orderEnd > -1 && promoAt > orderEnd && aboutAt > promoAt, "section sits between order process and about");
assert.ok(!/<img[^>]+src="https?:/i.test(html.slice(promoAt, aboutAt)), "section images are same-origin");
const promoMarkup = html.slice(html.indexOf('id="appPromoBanner"'), aboutAt);
assert.ok(!/<script/i.test(promoMarkup) && !/\son[a-z]+=/i.test(promoMarkup), "no inline script or handlers in the promo markup");
assert.ok(/<bdi dir="ltr">App Store<\/bdi>/.test(promoMarkup), "App Store is isolated inside the RTL text");
assert.ok(/width="707" height="1536"/.test(promoMarkup) && /loading="lazy"/.test(promoMarkup));

assert.doesNotMatch(js.replace(/\/\*[\s\S]*?\*\//g, ""), /fetch\(|XMLHttpRequest|sendBeacon|posthog|gtag|analytics/i, "no network or tracking");
assert.doesNotMatch(css, /@import|url\(\s*["']?https?:/i, "no external CSS");
for (const f of ["assets/app/kutadgu-app-home.webp", "assets/app/app-store-qr.svg"]) assert.ok(fs.statSync(path.join(root, f)).size > 0, f);
console.log("app promo tests passed");
