#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const root = path.join(__dirname, "..");
const css = fs.readFileSync(path.join(root, "stage4b-public-cards.css"), "utf8");
const listingSafety = fs.readFileSync(path.join(root, "listing-card-safety.css"), "utf8");
const similarSafety = fs.readFileSync(path.join(root, "detail-similar-card-safety.css"), "utf8");
const recentSafety = fs.readFileSync(path.join(root, "recently-viewed-card-safety.css"), "utf8");
const coverMobile = fs.readFileSync(path.join(root, "detail-cover-mobile-safety.css"), "utf8");
const covers = fs.readFileSync(path.join(root, "covers.css"), "utf8");
const mobile = fs.readFileSync(path.join(root, "mobile.css"), "utf8");
const theme = fs.readFileSync(path.join(root, "theme.css"), "utf8");
const shopJs = fs.readFileSync(path.join(root, "shop.js"), "utf8");

const LISTING_PAGES = [
  "romanlar.html","universal.html","children.html","dini.html","derslik.html","terbiye.html",
  "tibb.html","dastanlar.html","sheirlar.html","hekayiler.html","uyghur-adabiyati.html",
  "dunya-edebiyati.html","adabiyat-roman.html","tarikhiy-romanlar.html","adabiyat.html","books.html",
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

test("Stage 4B-1 stylesheet has no forbidden geometry overrides", () => {
  const decls = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(decls, /aspect-ratio/);
  assert.doesNotMatch(decls, /object-fit/);
  assert.doesNotMatch(decls, /object-position/);
  assert.doesNotMatch(decls, /cover-stock-wrap/);
  assert.doesNotMatch(decls, /book-cover-box/);
  assert.doesNotMatch(decls, /height\s*:\s*100%/);
  assert.doesNotMatch(decls, /height\s*:\s*auto/);
  assert.doesNotMatch(decls, /align-items/);
  assert.doesNotMatch(decls, /margin-top\s*:\s*auto/);
  assert.doesNotMatch(decls, /\.book-image|\.book-cover(?!-box)/);
  assert.doesNotMatch(decls, /home-feature|home-carousel|premium-book-card|premium-card/);
});

test("listing typography and action hierarchy use Stage 4A tokens", () => {
  assert.match(css, /\.books-grid\[data-catalog-source\] \.book-card \.book-title\s*\{[\s\S]*font-size:\s*var\(--font-size-lg\)/);
  assert.match(css, /\.books-grid\[data-catalog-source\] \.book-card \.book-author\s*\{[\s\S]*color:\s*var\(--site-text-soft\)/);
  assert.match(css, /\.books-grid\[data-catalog-source\] \.book-card \.book-author\s*\{[\s\S]*font-size:\s*var\(--font-size-sm\)/);
  assert.match(css, /\.books-grid\[data-catalog-source\] \.book-card \.book-price\s*\{[\s\S]*color:\s*var\(--site-text\)/);
  assert.match(css, /\.book-actions \.add-to-cart\s*\{[\s\S]*background-color:\s*var\(--button-primary-bg\)/);
  assert.match(css, /\.book-actions \.detail-button\s*\{[\s\S]*background-color:\s*var\(--button-secondary-bg\)/);
  assert.match(css, /\.book-actions \.favorite-button,[\s\S]*min-height:\s*44px/);
  assert.match(css, /min-height:\s*44px/);
});

test("mini-card chrome is scoped to similar, recent, and homepage selector grids", () => {
  assert.match(css, /\[data-detail-related\] \.detail-related-grid \.shop-mini-title/);
  assert.match(css, /\[data-recently-viewed\] \.shop-mini-title/);
  assert.match(css, /#homeShopSections \.shop-mini-title/);
  assert.match(css, /#homeShopSections \.shop-mini-card \.mini-actions \.add-to-cart\s*\{[\s\S]*background-color:\s*var\(--button-primary-bg\)/);
  assert.match(css, /\.advanced-search-actions \.add-to-cart\s*\{[\s\S]*background-color:\s*var\(--button-primary-bg\)/);
  assert.match(css, /\.advanced-search-actions \.detail-button\s*\{[\s\S]*background-color:\s*var\(--button-secondary-bg\)/);
});

test("safety and shared geometry files stay byte-identical to origin/main", () => {
  const names = [
    "listing-card-safety.css",
    "detail-similar-card-safety.css",
    "recently-viewed-card-safety.css",
    "detail-cover-mobile-safety.css",
    "covers.css",
    "mobile.css",
    "theme.css"
    // shop.js is not byte-pinned here; M1 search boot is covered by m1-cross-page-search-cold-load-tests.js
  ];
  for (const name of names) {
    const diff = execSync(`git diff -- origin/main -- ${name}`, { cwd: root, encoding: "utf8" });
    assert.strictEqual(diff, "", name + " changed");
  }
  assert.match(listingSafety, /\.books-grid\[data-catalog-source\] \.book-card/);
  assert.match(similarSafety, /height:auto\s*!important/);
  assert.match(recentSafety, /height:auto\s*!important/);
  assert.match(coverMobile, /\.detail-page-body \.book-cover-box:not\(\.no-cover\)/);
  assert.match(covers, /object-fit:contain/);
  assert.ok(mobile.length > 100);
  assert.match(theme, /--button-primary-bg/);
  assert.match(shopJs, /function miniCard\(b\)\{/);
  assert.match(shopJs, /function stockBadge\(book\)\{/);
});

test("Similar/Recent wrap-height:auto and reserved title boxes remain in safety CSS", () => {
  assert.match(similarSafety, /\.cover-stock-wrap\{[\s\S]*height:auto\s*!important/);
  assert.match(recentSafety, /\.cover-stock-wrap\{[\s\S]*height:auto\s*!important/);
  assert.match(similarSafety, /\.shop-mini-title\{[\s\S]*min-height:calc\(1\.7em \* 2\)/);
  assert.match(recentSafety, /\.shop-mini-title\{[\s\S]*min-height:calc\(1\.7em \* 2\)/);
  assert.match(similarSafety, /\.mini-actions\{[\s\S]*margin-top:auto/);
  assert.match(recentSafety, /\.mini-actions\{[\s\S]*margin-top:auto/);
  assert.doesNotMatch(css, /min-height:calc\(1\.7em \* 2\)/);
});

test("stock UX helpers still hide in-stock labels and exact quantities", () => {
  assert.match(shopJs, /if\(!s\.label\|\|s\.key==="in"\|\|s\.key==="unknown"\)return ""/);
  assert.match(shopJs, /if\(qty<=3\)return \{key:"low",label:"ئاز قالدى"/);
  assert.doesNotMatch(shopJs, /stockBadge[\s\S]{0,400}ئامباردا بار/);
  const badgeFn = shopJs.slice(shopJs.indexOf("function stockBadge(book){"), shopJs.indexOf("function coverStockOverlayHtml"));
  assert.doesNotMatch(badgeFn, /\.qty/);
});

test("listing, hub, detail, homepage, and my-books load Stage 4B-1 after safety CSS", () => {
  const marker = 'data-kutadgu-stage4b-public-cards="1"';
  for (const file of LISTING_PAGES) {
    const html = fs.readFileSync(path.join(root, file), "utf8");
    // Legacy category pages are now noindex redirects to /books?category=...; the redirect contract
    // is checked by scripts/category-redirect-check.js, so they have no listing markup to test here.
    if (/http-equiv="refresh"/i.test(html) && /noindex/i.test(html)) continue;
    // books.html and the homepage use the redesigned pages (kt-catalog.css / kt-home.css), which do not load the Stage 4B overlay.
    if (file === "books.html" || file === "index.html") continue;
    assert.match(html, /stage4b-public-cards\.css\?v=1/, file);
    assert.match(html, new RegExp(marker), file);
    const safetyAt = html.indexOf("listing-card-safety.css");
    const stageAt = html.indexOf("stage4b-public-cards.css");
    assert.ok(safetyAt >= 0 && stageAt > safetyAt, file + " overlay must follow listing safety");
    const mobileAt = html.search(/href=["'](?:\/)?mobile\.css/);
    if (mobileAt >= 0) {
      assert.ok(stageAt > mobileAt, file + " overlay must follow mobile.css");
    }
  }
  // The book page and my-books moved to the redesigned stylesheets (kt-book.css, kt-pages.css) and
  // no longer load the Stage 4B overlay. The homepage is checked by scripts/homepage-redesign-check.js.
  // Replacement check: each redesigned page loads its current stylesheet.
  const shell = fs.readFileSync(path.join(root, "book-shell.html"), "utf8");
  const myBooks = fs.readFileSync(path.join(root, "my-books.html"), "utf8");
  assert.match(shell, /kt-book\.css/, "book-shell loads the redesigned book stylesheet");
  assert.match(myBooks, /kt-pages\.css/, "my-books loads the redesigned pages stylesheet");
});

test("this slice does not change SQL Admin auth or order surfaces", () => {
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
    /listing-card-safety|detail-similar-card-safety|recently-viewed-card-safety|detail-cover-mobile-safety|covers\.css|theme\.css/.test(file)
  );
  assert.deepStrictEqual(forbidden, [], forbidden.join(", "));
  ["index.css", "mobile.css"].forEach((rel) => {
    if (!files.includes(rel)) return;
    const diff = execSync("git diff origin/main -- " + rel, { cwd: root, encoding: "utf8" });
    const lines = diff.split("\n").filter((line) =>
      (line.startsWith("+") || line.startsWith("-")) && !line.startsWith("+++") && !line.startsWith("---")
    );
    assert.ok(lines.length, rel);
    lines.forEach((line) => {
      assert.match(line, /^[+-]\s*\.home-(bookstore-hero h1|hero-campaign-title)\s*\{?\s*$/, rel + " " + line);
    });
  });
  assert.match(shopJs, /function homeFeatureCard\(b\)\{/);
  assert.match(shopJs, /function cartButton\(/);
});

if (failed) {
  console.error("\n" + failed + " stage4b1 public card test(s) failed");
  process.exit(1);
}
console.log("stage4b1-public-cards-tests ok");
