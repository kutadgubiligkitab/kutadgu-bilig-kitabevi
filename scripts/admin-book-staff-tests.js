#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const root = path.join(__dirname, "..");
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
function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

const adminHtml = read("admin-new.html");
const adminJs = read("admin.js");
const adminCss = read("admin.css");
const navSpec = read("tests/e2e/admin-navigation.spec.js");

function sliceFn(source, name) {
  const start = source.indexOf("async function " + name + "(");
  const alt = source.indexOf("function " + name + "(");
  const from = start >= 0 ? start : alt;
  assert.ok(from >= 0, "missing " + name);
  const next = source.slice(from + 1).search(/\n(?:async )?function /);
  return next < 0 ? source.slice(from) : source.slice(from, from + 1 + next);
}

function cssBraceBalance(css) {
  const withoutComments = String(css).replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  let min = 0;
  let quote = "";
  for (let i = 0; i < withoutComments.length; i++) {
    const ch = withoutComments[i];
    const prev = i > 0 ? withoutComments[i - 1] : "";
    if (quote) {
      if (ch === quote && prev !== "\\") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth < min) min = depth;
    }
  }
  return { depth, min, quote };
}

const systemPanel = adminHtml.slice(
  adminHtml.indexOf('data-admin-section-panel="system"'),
  adminHtml.indexOf('data-admin-section-panel="storefront"')
);

test("Book Staff management UI exists only inside Admin System section", () => {
  assert.match(systemPanel, /id="bookStaffCard"/);
  assert.match(systemPanel, /id="maintenanceCard"/);
  assert.match(systemPanel, /id="mfaCard"/);
  assert.match(systemPanel, /👤 كىتاب قوشۇش خادىملىرى/);
  assert.match(systemPanel, /id="bookStaffEmail"/);
  assert.match(systemPanel, /id="bookStaffAddBtn"[^>]*>قوشۇش/);
  assert.match(systemPanel, /id="bookStaffList"/);
  assert.doesNotMatch(adminHtml, /data-admin-section="book-staff"/);
  assert.doesNotMatch(adminHtml, /data-admin-section-panel="book-staff"/);
  const booksPanel = adminHtml.slice(
    adminHtml.indexOf('id="booksCard"'),
    adminHtml.indexOf('id="submissionsCard"')
  );
  assert.doesNotMatch(booksPanel, /id="bookStaffCard"/);
  assert.match(navSpec, /#bookStaffCard/);
});

test("add action calls add_kutadgu_book_staff RPC only", () => {
  const fn = sliceFn(adminJs, "addBookStaffAccount");
  assert.match(fn, /confirm\("بۇ Email نى كىتاب قوشۇش خادىمى قىلامسىز/);
  assert.match(fn, /تولۇق Admin قىلمايدۇ/);
  assert.match(fn, /db\.rpc\("add_kutadgu_book_staff",\{p_email:email\}\)/);
  assert.doesNotMatch(fn, /\.from\("book_staff_users"\)\.(insert|update|delete|upsert)/);
  assert.doesNotMatch(fn, /admin_users/);
  assert.doesNotMatch(fn, /auth\.admin|service_role/);
  assert.doesNotMatch(fn, /is_kutadgu_admin/);
});

test("activate/deactivate calls set_kutadgu_book_staff_active RPC only", () => {
  const fn = sliceFn(adminJs, "setBookStaffActive");
  const render = sliceFn(adminJs, "renderBookStaffAccounts");
  assert.match(fn, /db\.rpc\("set_kutadgu_book_staff_active",\{p_user_id:id,p_active:enable\}\)/);
  assert.match(fn, /confirm\("بۇ خادىمنى قايتا قوزغىتامسىز/);
  assert.match(fn, /confirm\("بۇ خادىمنى توختىتامسىز/);
  assert.doesNotMatch(fn, /\.from\("book_staff_users"\)\.(insert|update|delete|upsert)/);
  assert.doesNotMatch(fn, /admin_users/);
  assert.match(render, /توختىتىش/);
  assert.match(render, /قايتا قوزغىتىش/);
  // delete is offered only for a disabled member, and only through its own function
  assert.match(render, /\$\{active\?"":`<button[^`]*data-staff-delete=/);
  const del = sliceFn(adminJs, "deleteBookStaffAccount");
  assert.match(del, /confirm\("راستتىنلا ئۆچۈرەمسىز؟/);
  assert.match(del, /db\.rpc\("delete_kutadgu_book_staff",\{p_user_id:id\}\)/);
  assert.doesNotMatch(del, /\.from\(/);
});

test("successful add, deactivate, and reactivate keep action success after refresh", () => {
  const load = sliceFn(adminJs, "loadBookStaffAccounts");
  const add = sliceFn(adminJs, "addBookStaffAccount");
  const set = sliceFn(adminJs, "setBookStaffActive");
  assert.match(load, /return true/);
  assert.match(load, /return false/);
  assert.match(add, /const refreshed=await loadBookStaffAccounts\(\{quiet:true\}\)/);
  assert.match(add, /if\(refreshed\)status\(\$\("#bookStaffStatus"\),"خادىم قوشۇلدى\. تولۇق Admin قىلىنمىدى\.","ok"\)/);
  assert.ok(add.indexOf("await loadBookStaffAccounts") < add.indexOf("خادىم قوشۇلدى"));
  assert.match(set, /const refreshed=await loadBookStaffAccounts\(\{quiet:true\}\)/);
  assert.match(set, /if\(refreshed\)status\(\$\("#bookStaffStatus"\),enable\?"خادىم قايتا قوزغىتىلدى\.":"خادىم توختىتىلدى\.","ok"\)/);
  assert.ok(set.indexOf("await loadBookStaffAccounts") < set.indexOf("خادىم قايتا قوزغىتىلدى"));
  assert.doesNotMatch(add, /status\(\$\("#bookStaffStatus"\),"خادىم قوشۇلدى[\s\S]*await loadBookStaffAccounts\(\)/);
  assert.doesNotMatch(set, /خادىم توختىتىلدى[\s\S]*await loadBookStaffAccounts\(\)/);
  assert.match(load, /status\(statusEl,formatBookStaffError/);
});

test("loader reads staff rows and only id,email,full_name from profiles", () => {
  const fn = sliceFn(adminJs, "loadBookStaffAccounts");
  assert.match(fn, /\.from\("book_staff_users"\)/);
  assert.match(fn, /\.from\("book_staff_users"\)\s*\.select\("\*"\)/);
  assert.match(fn, /filter\(r=>!r\.deleted_at\)/);
  assert.match(adminJs, /const BOOK_STAFF_PROFILE_SELECT="id,email,full_name"/);
  assert.match(fn, /\.from\("profiles"\)\.select\(BOOK_STAFF_PROFILE_SELECT\)/);
  assert.doesNotMatch(fn, /phone|address|orders|customer_phone|customer_address/);
  assert.doesNotMatch(fn, /\.from\("book_staff_users"\)\.(insert|update|delete|upsert)/);
  assert.doesNotMatch(fn, /admin_users/);
  assert.match(adminJs, /if\(id==="system"\)loadBookStaffAccounts\(\)/);
});

test("staff list does not expose phone, address, or orders", () => {
  const render = sliceFn(adminJs, "renderBookStaffAccounts");
  assert.match(render, /row\.email/);
  assert.match(render, /row\.full_name/);
  assert.doesNotMatch(render, /phone|address|orders|customer_/);
  assert.doesNotMatch(adminHtml, /book_staff.*phone|staffPhone/);
});

test("existing Admin sections and pending submissions remain intact", () => {
  ["books", "overview", "submissions", "storefront", "import-covers", "insights", "customers", "orders", "system"].forEach((id) => {
    assert.match(adminHtml, new RegExp(`data-admin-section="${id}"`));
    assert.match(adminHtml, new RegExp(`<option value="${id}"`));
  });
  assert.match(
    adminJs,
    /const ADMIN_SECTIONS=\["overview","books","submissions","reviews","feedback","storefront","import-covers","insights","customers","orders","system"\]/
  );
  assert.match(adminHtml, /id="submissionsCard"[^>]*data-admin-section-panel="submissions"/);
  assert.match(adminJs, /approve_staff_book_submission/);
  assert.match(adminJs, /reject_staff_book_submission/);
  assert.match(
    adminJs,
    /await Promise\.all\(\[loadBooks\(\),loadMembers\(\),loadAnalytics\(\),loadAnalyticsActivity\(\),loadStats\(\),loadMaintenanceCard\(\),loadAnnouncementCard\(\),loadHeroAdminCard\(\),loadMfaCard\(\),loadAdminSuggestionRows\(\)\]\)/
  );
});

test("admin.css staff styles are balanced", () => {
  const { depth, min, quote } = cssBraceBalance(adminCss);
  assert.strictEqual(quote, "", "unclosed CSS string");
  assert.ok(min >= 0, "unmatched closing brace");
  assert.strictEqual(depth, 0, "brace depth ended at " + depth);
  assert.match(adminCss, /\.admin-staff-list/);
  assert.match(adminCss, /\.admin-staff-actions button\{flex:1;min-height:44px\}/);
});

test("this PR does not add SQL; storefront auth isolation may touch index.html and shop.js only", () => {
  const out = execSync("git diff --name-only origin/main HEAD; git diff --name-only; git diff --cached --name-only", {
    cwd: root,
    encoding: "utf8"
  });
  const files = [...new Set(out.split("\n").map((s) => s.trim()).filter(Boolean))];
  const sql = files.filter((file) => /\.sql$/i.test(file) && file !== "STAGE93_BOOK_STAFF_GALLERY.sql" && file !== "STAGE94_PENDING_BOOK_EDIT.sql" && file !== "SITE_SHOP_HOURS.sql" && file !== "STAGE_AI_SEARCH_1C_VECTOR_FOUNDATION.sql" && file !== "STAGE_AI_SEARCH_1G2_CATEGORY_LOOKUP.sql" && file !== "STAGE87_COVER_INTEGRITY.sql" && file !== "STAGE99_BOOK_ENGAGEMENT_VIEW_COUNTS.sql" && file !== "STAGE100_ADMIN_DAILY_VISITORS.sql" && file !== "STAGE100_ADMIN_DAILY_VISITORS_ROLLBACK.sql" && file !== "scripts/stage100-isolated-fixture.sql" && file !== "scripts/stage100-isolated-load.sql" && file !== "scripts/stage100-isolated-assertions.sql" && file !== "scripts/stage100-isolated-rollback-assertions.sql" && file !== "scripts/stage100-isolated-reapply-assertions.sql" && file !== "STAGE101_ADMIN_ZERO_SEARCHES.sql" && file !== "STAGE101_ADMIN_ZERO_SEARCHES_ROLLBACK.sql" && file !== "scripts/stage101-isolated-assertions.sql" && file !== "scripts/stage101-isolated-rollback-assertions.sql" && file !== "STAGE103_BLOCK_BOOK_COVER_STORAGE_WRITES.sql" && file !== "STAGE104_REWRITE_BOOK_IMAGE_URLS.sql" && file !== "STAGE_AI_SEARCH_RPC_SERVER_ONLY.sql" && file !== "STAGE106_CATALOG_CREDITS.sql" && file !== "STAGE106_CATALOG_CREDIT_CORRECTIONS.sql" && file !== "STAGE106_CATALOG_CREDITS_ROLLBACK.sql" && file !== "STAGE107_BOOK_REVIEWS.sql" && file !== "STAGE107_BOOK_REVIEWS_ROLLBACK.sql" && file !== "STAGE108_BOOK_REVIEW_LIMITS_DELETE.sql" && file !== "STAGE108_BOOK_REVIEW_LIMITS_DELETE_ROLLBACK.sql" && file !== "STAGE109_BOOK_REVIEW_HEARTS_REPLIES.sql" && file !== "STAGE109_BOOK_REVIEW_HEARTS_REPLIES_ROLLBACK.sql" && file !== "STAGE110_BOOK_REVIEW_NOTIFICATIONS.sql" && file !== "STAGE110_BOOK_REVIEW_NOTIFICATIONS_ROLLBACK.sql" && file !== "STAGE120_WEBSITE_FEEDBACK.sql" && file !== "STAGE120_WEBSITE_FEEDBACK_ROLLBACK.sql" && file !== "STAGE121_CART_SHARE_PERMISSIONS.sql" && file !== "STAGE121_CART_SHARE_PERMISSIONS_ROLLBACK.sql" && file !== "STAGE122_GIFT_BOOK_OFFERS.sql" && file !== "STAGE122_GIFT_BOOK_OFFERS_ROLLBACK.sql" && file !== "STAGE126_ANALYTICS_ACTIVITY.sql" && file !== "STAGE126_ANALYTICS_ACTIVITY_ROLLBACK.sql" && file !== "scripts/stage126-isolated-assertions.sql" && file !== "STAGE141_FREE_READING.sql" && file !== "STAGE141_FREE_READING_ROLLBACK.sql" && file !== "STAGE142_READING_AUDIENCE.sql" && file !== "STAGE142_READING_AUDIENCE_ROLLBACK.sql" && file !== "STAGE143_READING_CONFIRM_PUBLISH.sql" && file !== "STAGE143_READING_CONFIRM_PUBLISH_ROLLBACK.sql" && file !== "STAGE144_READING_SUBMIT_FLOW.sql" && file !== "STAGE144_READING_SUBMIT_FLOW_ROLLBACK.sql" && file !== "STAGE145_READING_BOOKS_LIST.sql" && file !== "STAGE145_READING_BOOKS_LIST_ROLLBACK.sql" && file !== "scripts/stage144-isolated-assertions.sql" && file !== "scripts/stage143-isolated-assertions.sql" && file !== "scripts/stage141-isolated-assertions.sql","STAGE111_BOOK_REVIEW_PAGES.sql","STAGE111_BOOK_REVIEW_PAGES_ROLLBACK.sql");
  assert.deepStrictEqual(sql, [], sql.join(", "));
  const storefront = files.filter((file) => /^catalog\.js$/.test(file));
  assert.deepStrictEqual(storefront, [], storefront.join(", "));
  if (files.includes("shop.css")) {
    const diff = execSync("git diff origin/main -- shop.css", { cwd: root, encoding: "utf8" });
    const lines = diff.split("\n").filter((line) => (line.startsWith("+") || line.startsWith("-")) && !line.startsWith("+++") && !line.startsWith("---"));
    const knownDarkCart = [
      "+/* Dark cart/checkout text only.",
      "+   --site-brown-dark is #171311 in dark mode (a surface color), so prices,",
      "+   totals, and section titles painted with it become black on the dark card.",
      "+   --site-brown (#8d6b52) is also too dim on those same surfaces.",
      "+   Light-mode rules above keep both tokens. */",
      "+body.dark-mode .cart-unit-price,",
      "+body.dark-mode .cart-line-price strong,",
      "+body.dark-mode .cart-total strong,",
      "+body.dark-mode .cart-summary-heading,",
      "+body.dark-mode .cart-summary-row strong,",
      "+body.dark-mode .checkout-section-title,",
      "+body.dark-mode .checkout-member-note a{",
      "+  color:var(--site-text);",
      "+}",
      "+body.dark-mode .checkout-form input::placeholder,",
      "+body.dark-mode .checkout-form textarea::placeholder{",
      "+  color:var(--site-text-soft);",
      "+  opacity:1;",
      "+}",
      "+"
    ];
    const at = lines.findIndex((_, i) => knownDarkCart.every((line, j) => lines[i + j] === line));
    const rest = at < 0 ? lines : lines.slice(0, at).concat(lines.slice(at + knownDarkCart.length));
    const repeated = rest.findIndex((_, i) => knownDarkCart.every((line, j) => rest[i + j] === line));
    const exactDarkCartOnly = at >= 0 && repeated < 0 && rest.length === 0;
    if (!exactDarkCartOnly) {
      const body = lines.join("\n");
      assert.ok(lines.length && lines.every((line) => line.startsWith("-")), body);
      assert.match(body, /\.cover-stock-overlay/);
      assert.doesNotMatch(body, /cover-stock-wrap|stock-badge|book-card|book-image/);
    }
  }
  if (files.includes("public-header.js")) {
    const header = read("public-header.js");
    assert.match(header, /"book-staff\.html": true/);
    assert.doesNotMatch(header, /is_kutadgu_admin|admin_users/);
  }
  assert.doesNotMatch(adminJs, /service_role/);
  assert.doesNotMatch(adminJs, /from\("admin_users"\)\.(insert|update|delete|upsert)/);
});

if (failed) {
  console.error("\n" + failed + " admin book staff test(s) failed");
  process.exit(1);
}
console.log("admin-book-staff-tests ok");
