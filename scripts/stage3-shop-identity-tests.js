#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "stage3-shop-identity.css"), "utf8");
const themeCss = fs.readFileSync(path.join(root, "theme.css"), "utf8");
const js = fs.readFileSync(path.join(root, "home-hero-slideshow.js"), "utf8");
const cfg = fs.readFileSync(path.join(root, "supabase-config.js"), "utf8");
const shop = fs.readFileSync(path.join(root, "shop.js"), "utf8");

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log("PASS", name);
  } catch (err) {
    failed++;
    console.error("FAIL", name, err.message);
  }
}

test("real shop photos exist as unmodified WebP assets", () => {
  for (const name of ["shop-interior-main.webp", "shop-interior-library.webp", "shop-exterior.webp"]) {
    const file = path.join(root, "assets/store", name);
    assert.ok(fs.existsSync(file), name);
    const buf = fs.readFileSync(file);
    assert.ok(buf.length > 100000, name);
    assert.strictEqual(buf.slice(8, 12).toString(), "WEBP");
  }
});

test("visible hero uses real photos and not the CSS bookstore scene", () => {
  assert.match(html, /data-shop-hero-slideshow="1"/);
  assert.match(html, /\/assets\/store\/shop-interior-main\.webp/);
  assert.match(html, /\/assets\/store\/shop-interior-library\.webp/);
  assert.match(html, /\/assets\/store\/shop-exterior\.webp/);
  assert.match(html, /2013-يىلدىن بۇيان/);
  assert.doesNotMatch(html, /بىلىمگە باشلايدىغان كىتابلار/);
  assert.match(html, /id="books"/);
  assert.match(html, /href="\/books"/);
  assert.match(html, /href="#about"/);
  assert.doesNotMatch(html, /class="bookstore-scene"/);
  assert.doesNotMatch(html, /خوش كەلدىڭىز!/);
  assert.doesNotMatch(html, /🔎 كىتاب ئىزدەش/);
});

test("slideshow CSS is a stable cover frame with reduced-motion pause", () => {
  assert.match(css, /aspect-ratio:\s*4\s*\/\s*3/);
  assert.match(css, /object-fit:\s*cover/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(js, /prefers-reduced-motion:\s*reduce/);
  assert.match(js, /INTERVAL_MS=7000/);
  assert.doesNotMatch(js, /transform:\s*scale/);
});

test("About uses the real 2013 story and three service areas", () => {
  assert.match(html, /id="about"/);
  assert.match(html, /2013-يىلى قۇرۇلغان/);
  assert.match(html, /كىتاب ۋە ئوقۇش قوراللىرى سېتىش/);
  assert.match(html, /كىتاب ئارىيەت بېرىش/);
  assert.match(html, /كۈتۈپخانا/);
  assert.doesNotMatch(html, /دۇنيا بويىچە ئەۋەتىش/);
});

test("About service chips keep dark brown text on cream (theme.css about p is white)", () => {
  assert.match(html, /stage3-shop-identity\.css\?v=6/);
  assert.match(html, /<div class="about-service-chip"/);
  assert.doesNotMatch(html, /<p class="about-service-chip">/);
  assert.match(css, /#about\.about \.about-service-chips \.about-service-chip/);
  assert.match(css, /background:#fff8ed\s*!important/);
  assert.match(css, /color:#3d2a23\s*!important/);
  assert.match(themeCss, /section\.about \.about-service-chip/);
});

test("contact presents address hours WhatsApp and Instagram", () => {
  assert.match(html, /Kemalpaşa Mah\. 1\. Turna Sk/);
  assert.match(html, /دۈشەنبە–شەنبە\n<span dir="ltr">08:30–20:00<\/span>\nيەكشەنبە\n<span dir="ltr">10:30–18:00<\/span>/);
  assert.doesNotMatch(html, /ھەپتىنىڭ 7 كۈنى تولۇق ئېچىلىدۇ/);
  assert.match(html, /@kutadgu_bilig_kitabhanisi/);
  assert.match(html, /instagram\.com\/kutadgu_bilig_kitabhanisi\/"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /wa\.me\/905368999888/);
  assert.match(cfg, /hours: "دۈشەنبە–شەنبە\\n08:30–20:00\\nيەكشەنبە\\n10:30–18:00"/);
  assert.doesNotMatch(cfg, /ھەپتىنىڭ 7 كۈنى تولۇق ئېچىلىدۇ/);
  assert.match(cfg, /KUTADGU_WHATSAPP_NUMBER = "905368999888"/);
  const contact = shop.slice(shop.indexOf("function renderContactSection(){"), shop.indexOf("async function orderWithWhatsApp(){"));
  assert.match(contact, /contact-address/);
  assert.match(contact, /contact-hours/);
  assert.match(contact, /cfg\.hours/);
  assert.match(contact, /<span dir="ltr">/);
  assert.ok(contact.indexOf("دۇكان ئادرېسى") < contact.indexOf("خىزمەت ۋاقتى"));
  assert.ok(contact.indexOf("خىزمەت ۋاقتى") < contact.indexOf("contact-whatsapp"));
});

test("this stage does not change SQL Admin auth or order surfaces", () => {
  const out = execSync("git diff --name-only origin/main HEAD; git diff --name-only; git diff --cached --name-only", {
    cwd: root,
    encoding: "utf8"
  });
  const files = [...new Set(out.split("\n").map((s) => s.trim()).filter(Boolean))];
  const forbidden = files.filter((file) =>
    (/\.sql$/i.test(file) && !/^(STAGE14[12]_(FREE_READING|READING_AUDIENCE)(_ROLLBACK)?\.sql|scripts\/stage14[12]-isolated-assertions\.sql)$/.test(file) && !["SITE_HOMEPAGE_ABOUT.sql","SITE_ANNOUNCEMENT_BAR.sql","SITE_HERO_MANAGEMENT.sql","STAGE9_ANALYTICS_INSERT_RLS.sql","STAGE4_ANALYTICS_RPC_FIX.sql","STAGE2B_BOOKS_ACTIVE_SELECT_RLS.sql","STAGE2C_AAL2_ADMIN_SELECT_RLS.sql","STAGE8_STORE_ANALYTICS.sql","STAGE46_ANALYTICS_LEGACY_ID.sql","STAGE91_ADMIN_IMPORT_SCALE.sql","STAGE92_BOOK_STAFF_SECURITY.sql","STAGE93_BOOK_STAFF_GALLERY.sql","STAGE94_PENDING_BOOK_EDIT.sql","SITE_SHOP_HOURS.sql","SUPABASE_SETUP.sql","DATABASE_UPGRADE_V10.sql","STAGE_AI_SEARCH_1C_VECTOR_FOUNDATION.sql","STAGE_AI_SEARCH_1G2_CATEGORY_LOOKUP.sql","STAGE87_COVER_INTEGRITY.sql","STAGE99_BOOK_ENGAGEMENT_VIEW_COUNTS.sql","STAGE100_ADMIN_DAILY_VISITORS.sql","STAGE100_ADMIN_DAILY_VISITORS_ROLLBACK.sql","scripts/stage100-isolated-fixture.sql","scripts/stage100-isolated-load.sql","scripts/stage100-isolated-assertions.sql","scripts/stage100-isolated-rollback-assertions.sql","scripts/stage100-isolated-reapply-assertions.sql",
    "STAGE101_ADMIN_ZERO_SEARCHES.sql",
    "STAGE101_ADMIN_ZERO_SEARCHES_ROLLBACK.sql",
    "scripts/stage101-isolated-assertions.sql",
    "scripts/stage101-isolated-rollback-assertions.sql",
    "STAGE103_BLOCK_BOOK_COVER_STORAGE_WRITES.sql",
    "STAGE104_REWRITE_BOOK_IMAGE_URLS.sql",
    "STAGE_AI_SEARCH_RPC_SERVER_ONLY.sql","STAGE106_CATALOG_CREDITS.sql","STAGE106_CATALOG_CREDIT_CORRECTIONS.sql","STAGE106_CATALOG_CREDITS_ROLLBACK.sql","STAGE107_BOOK_REVIEWS.sql","STAGE107_BOOK_REVIEWS_ROLLBACK.sql","STAGE108_BOOK_REVIEW_LIMITS_DELETE.sql","STAGE108_BOOK_REVIEW_LIMITS_DELETE_ROLLBACK.sql","STAGE109_BOOK_REVIEW_HEARTS_REPLIES.sql","STAGE109_BOOK_REVIEW_HEARTS_REPLIES_ROLLBACK.sql","STAGE110_BOOK_REVIEW_NOTIFICATIONS.sql","STAGE110_BOOK_REVIEW_NOTIFICATIONS_ROLLBACK.sql","STAGE111_BOOK_REVIEW_PAGES.sql","STAGE111_BOOK_REVIEW_PAGES_ROLLBACK.sql","STAGE120_WEBSITE_FEEDBACK.sql","STAGE120_WEBSITE_FEEDBACK_ROLLBACK.sql","STAGE121_CART_SHARE_PERMISSIONS.sql","STAGE121_CART_SHARE_PERMISSIONS_ROLLBACK.sql","STAGE122_GIFT_BOOK_OFFERS.sql","STAGE122_GIFT_BOOK_OFFERS_ROLLBACK.sql"].includes(file)) ||
    /(^|\/)supabase\//i.test(file) ||
    /listing-card-safety|detail-similar-card-safety|recently-viewed-card-safety|detail-cover-mobile-safety/.test(file)
  );
  assert.deepStrictEqual(forbidden, [], forbidden.join(", "));
});

if (failed) {
  console.error("\n" + failed + " stage3 shop identity test(s) failed");
  process.exit(1);
}
console.log("stage3-shop-identity-tests ok");
