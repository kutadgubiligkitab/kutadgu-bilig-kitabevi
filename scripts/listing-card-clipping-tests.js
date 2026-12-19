#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const root = path.join(__dirname, "..");
const safety = fs.readFileSync(path.join(root, "listing-card-safety.css"), "utf8");
const shopCss = fs.readFileSync(path.join(root, "shop.css"), "utf8");
const LISTING_PAGES = [
  "romanlar.html","universal.html","children.html","dini.html","derslik.html","terbiye.html",
  "tibb.html","dastanlar.html","sheirlar.html","hekayiler.html","uyghur-adabiyati.html",
  "dunya-edebiyati.html","adabiyat-roman.html","tarikhiy-romanlar.html","adabiyat.html",
  "dictionary.html","grammar.html","iqtisad.html","taamlar.html"
];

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

test("listing safety stylesheet is a catalog-grid scoped hotfix", () => {
  assert.match(safety, /\.books-grid\[data-catalog-source\] \.book-card/);
  assert.match(safety, /aspect-ratio:\s*2\s*\/\s*3/);
  assert.match(safety, /object-fit:\s*contain\s*!important/);
  assert.doesNotMatch(safety, /object-fit:\s*cover/);
  assert.match(safety, /-webkit-line-clamp:\s*2/);
  assert.match(safety, /line-clamp:\s*2/);
  assert.match(safety, /-webkit-line-clamp:\s*1/);
  assert.match(safety, /line-height:\s*1\.7/);
  assert.match(safety, /overflow-wrap:\s*anywhere/);
  assert.match(safety, /\.book-actions/);
  assert.match(safety, /body\.dark-mode/);
  assert.doesNotMatch(safety, /home-carousel|similar-books|premium-card/);
});

test("cover wrap is a flex contain frame, not a clipping block", () => {
  assert.match(shopCss, /\.cover-stock-wrap\{[^}]*display:flex/);
  assert.match(safety, /\.cover-stock-wrap\{[\s\S]*display:flex\s*!important/);
  assert.match(safety, /\.book-image,[\s\S]*display:flex\s*!important/);
  assert.match(safety, /max-width:100%\s*!important/);
  assert.match(safety, /max-height:100%\s*!important/);
});

test("live listing pages load the safety stylesheet after unified layout", () => {
  for (const file of LISTING_PAGES) {
    const html = fs.readFileSync(path.join(root, file), "utf8");
    // Legacy category pages are now noindex redirects to /books?category=...; the redirect contract
    // is checked by scripts/category-redirect-check.js, so they have no listing markup to test here.
    if (/http-equiv="refresh"/i.test(html) && /noindex/i.test(html)) continue;
    assert.match(html, /data-kutadgu-listing-card-safety="1"/, file);
    assert.match(html, /listing-card-safety\.css\?v=2/, file);
    const unified = html.indexOf('id="unified-book-card-layout"');
    const safetyAt = html.indexOf("listing-card-safety.css");
    assert.ok(unified >= 0 && safetyAt > unified, `${file} safety CSS must follow unified layout`);
    const unifiedBlock = html.slice(unified, html.indexOf("</style>", unified));
    assert.match(unifiedBlock, /\.book-cover[\s\S]{0,80}display:\s*flex\s*!important/, file);
    assert.doesNotMatch(unifiedBlock, /\.book-cover[\s\S]{0,40}display:\s*block\s*!important/, file);
  }
});

test("this hotfix does not change SQL Admin auth or order surfaces", () => {
  const out = execSync("git diff --name-only main HEAD; git diff --name-only; git diff --cached --name-only", {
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
    /(^|\/)supabase\//i.test(file)
  );
  assert.deepStrictEqual(forbidden, [], forbidden.join(", "));
});

if (failed) {
  console.error("\n" + failed + " listing-card-clipping test(s) failed");
  process.exit(1);
}
console.log("listing-card-clipping-tests ok");
