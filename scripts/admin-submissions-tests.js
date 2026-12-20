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

test("submissions exists in desktop Admin navigation and mobile selector", () => {
  assert.match(adminHtml, /data-admin-section="submissions">📥 تەستىق ساقلاۋاتقان كىتابلار/);
  assert.match(adminHtml, /<option value="submissions">📥 تەستىق ساقلاۋاتقان كىتابلار<\/option>/);
  assert.match(adminHtml, /id="submissionsCard"[^>]*data-admin-section-panel="submissions"/);
  assert.match(adminHtml, /id="pendingSubmissionList"/);
  assert.match(adminHtml, /id="pendingSubmissionCount"/);
  assert.match(adminHtml, /تەستىق ساقلاۋاتقان: 0/);
  assert.match(adminHtml, /class="admin-sidenav"/);
  assert.match(adminHtml, /id="adminSectionSelect"/);
});

test("ADMIN_SECTIONS includes submissions and existing sections", () => {
  assert.match(
    adminJs,
    /const ADMIN_SECTIONS=\["overview","books","submissions","reviews","feedback","storefront","import-covers","insights","customers","orders","system"\]/
  );
  const parseStart = adminJs.match(/const ADMIN_SECTIONS=\[[^\]]+\]/);
  const def = adminJs.match(/const DEFAULT_ADMIN_SECTION="[^"]+"/);
  const fn = adminJs.match(/function parseAdminSectionHash\(hash\)\{[\s\S]*?\n\}/);
  const parse = new Function(`${parseStart[0]};${def[0]};${fn[0]};return parseAdminSectionHash;`)();
  assert.strictEqual(parse("#submissions"), "submissions");
  assert.strictEqual(parse("#books"), "books");
  assert.strictEqual(parse("#orders"), "orders");
  assert.strictEqual(parse("#system"), "system");
  assert.strictEqual(parse("#nope"), "books");
});

test("pending loader queries submission_status pending only", () => {
  const fn = sliceFn(adminJs, "pendingBooksPageQuery");
  assert.match(sliceFn(adminJs, "loadPendingSubmissions"), /pendingBooksPageQuery\(from,to\)/);
  assert.match(fn, /PENDING_SUBMISSION_SELECT/);
  assert.match(adminJs, /const PENDING_SUBMISSION_SELECT="id,title,author,translator,category,source,price,original_price,stock,isbn,publisher,publish_year,pages,cover_type,book_size,dimensions,is_color_print,interior_print_type,image_url,gallery_images,description,submitted_by,submitted_at,submission_status,is_active,is_available"/);
  assert.match(fn, /\.from\("books"\)/);
  assert.match(fn, /\.eq\("submission_status","pending"\)/);
  assert.doesNotMatch(fn, /\.eq\("is_active"/);
  assert.doesNotMatch(fn, /profiles|orders|admin_users|book_staff_users/);
});

test("approve and reject use staff submission RPCs and never books.update", () => {
  const fn = sliceFn(adminJs, "reviewStaffSubmission");
  const render = sliceFn(adminJs, "renderPendingSubmissions");
  assert.match(fn, /confirm\("بۇ كىتابنى تەستىقلاپ ئاممىۋى قىلامسىز/);
  assert.match(fn, /تور بەتتە كۆرۈنىدۇ/);
  assert.match(fn, /confirm\("بۇ تەكلىپنى رەت قىلامسىز/);
  assert.match(fn, /كىتاب ئاكتىپ بولمايدۇ ۋە رەت قىلىندى دەپ بەلگىلىنىدۇ/);
  assert.match(fn, /db\.rpc\(rpcName,\{p_book_id:Number\(id\)\}\)/);
  assert.match(fn, /approve_staff_book_submission/);
  assert.match(fn, /reject_staff_book_submission/);
  assert.doesNotMatch(fn, /\.from\("books"\)\.update/);
  assert.doesNotMatch(fn, /submission_status\s*=/);
  assert.doesNotMatch(render, /data-delete|data-hide|data-quick-edit/);
  assert.doesNotMatch(render, /data-edit="/);
  assert.match(render, /data-edit-submission=/);
  assert.match(render, />تەھرىرلەش</);
  assert.match(render, />تەستىقلاش</);
  assert.match(render, />رەت قىلىش</);
  assert.match(render, /تەستىق كۈتۈۋاتىدۇ/);
  assert.doesNotMatch(render, />Edit<|>Save<|>Pending<|>Approve<|>Reject</);
  assert.match(render, /admin-submission-gallery/);
  assert.match(render, /pendingGalleryUrls\(b\)/);
  assert.doesNotMatch(render, /type="file"/);
  assert.match(adminJs, /if\(id==="submissions"\)loadPendingSubmissions\(\)/);
  assert.match(navSpec, /submissions: "#submissionsCard"/);
});

test("submission errors surface missing RPC, permission, AAL2, stale, and network failures", () => {
  const fn = sliceFn(adminJs, "formatStaffSubmissionError");
  assert.match(fn, /PGRST202/);
  assert.match(fn, /42883/);
  assert.match(fn, /isAal2OrderUpdateError/);
  assert.match(fn, /42501/);
  assert.match(fn, /P0002/);
  assert.match(fn, /failed to fetch/);
});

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

test("admin.css brace structure is balanced and has no trailing unmatched }", () => {
  const { depth, min, quote } = cssBraceBalance(adminCss);
  assert.strictEqual(quote, "", "unclosed CSS string");
  assert.ok(min >= 0, "admin.css has an unmatched closing brace");
  assert.strictEqual(depth, 0, "admin.css brace depth ended at " + depth);
  assert.match(
    adminCss,
    /@media\(max-width:850px\)\{\s*\.admin-submission-row\{grid-template-columns:48px minmax\(0,1fr\)\}\s*\.admin-submission-cover,\s*\.admin-submission-cover-slot\{width:48px;height:64px\}\s*\.admin-submission-actions button\{flex:1;min-height:44px\}\s*\}/
  );
});

test("existing Admin sections remain in navigation", () => {
  ["books", "overview", "storefront", "import-covers", "insights", "customers", "orders", "system"].forEach((id) => {
    assert.match(adminHtml, new RegExp(`data-admin-section="${id}"`));
    assert.match(adminHtml, new RegExp(`<option value="${id}"`));
  });
  assert.match(adminHtml, /id="booksCard"/);
  assert.match(adminHtml, /id="orderManagement"/);
  assert.match(adminCss, /admin-submission-row/);
});

test("this PR does not add SQL; storefront auth isolation may touch index.html and shop.js only", () => {
  const out = execSync("git diff --name-only origin/main HEAD; git diff --name-only; git diff --cached --name-only", {
    cwd: root,
    encoding: "utf8"
  });
  const files = [...new Set(out.split("\n").map((s) => s.trim()).filter(Boolean))];
  const sql = files.filter((file) => /\.sql$/i.test(file) && file !== "STAGE93_BOOK_STAFF_GALLERY.sql" && file !== "STAGE94_PENDING_BOOK_EDIT.sql" && file !== "SITE_SHOP_HOURS.sql" && file !== "STAGE_AI_SEARCH_1C_VECTOR_FOUNDATION.sql" && file !== "STAGE_AI_SEARCH_1G2_CATEGORY_LOOKUP.sql" && file !== "STAGE87_COVER_INTEGRITY.sql" && file !== "STAGE99_BOOK_ENGAGEMENT_VIEW_COUNTS.sql" && file !== "STAGE100_ADMIN_DAILY_VISITORS.sql" && file !== "STAGE100_ADMIN_DAILY_VISITORS_ROLLBACK.sql" && file !== "scripts/stage100-isolated-fixture.sql" && file !== "scripts/stage100-isolated-load.sql" && file !== "scripts/stage100-isolated-assertions.sql" && file !== "scripts/stage100-isolated-rollback-assertions.sql" && file !== "scripts/stage100-isolated-reapply-assertions.sql" && file !== "STAGE101_ADMIN_ZERO_SEARCHES.sql" && file !== "STAGE101_ADMIN_ZERO_SEARCHES_ROLLBACK.sql" && file !== "scripts/stage101-isolated-assertions.sql" && file !== "scripts/stage101-isolated-rollback-assertions.sql" && file !== "STAGE103_BLOCK_BOOK_COVER_STORAGE_WRITES.sql" && file !== "STAGE104_REWRITE_BOOK_IMAGE_URLS.sql" && file !== "STAGE_AI_SEARCH_RPC_SERVER_ONLY.sql" && file !== "STAGE106_CATALOG_CREDITS.sql" && file !== "STAGE106_CATALOG_CREDIT_CORRECTIONS.sql" && file !== "STAGE106_CATALOG_CREDITS_ROLLBACK.sql" && file !== "STAGE107_BOOK_REVIEWS.sql" && file !== "STAGE107_BOOK_REVIEWS_ROLLBACK.sql" && file !== "STAGE108_BOOK_REVIEW_LIMITS_DELETE.sql" && file !== "STAGE108_BOOK_REVIEW_LIMITS_DELETE_ROLLBACK.sql" && file !== "STAGE109_BOOK_REVIEW_HEARTS_REPLIES.sql" && file !== "STAGE109_BOOK_REVIEW_HEARTS_REPLIES_ROLLBACK.sql" && file !== "STAGE110_BOOK_REVIEW_NOTIFICATIONS.sql" && file !== "STAGE110_BOOK_REVIEW_NOTIFICATIONS_ROLLBACK.sql" && file !== "STAGE119_ADMIN_REVIEW_PAGES.sql" && file !== "STAGE119_ADMIN_REVIEW_PAGES_ROLLBACK.sql" && file !== "STAGE111_BOOK_REVIEW_PAGES.sql" && file !== "STAGE111_BOOK_REVIEW_PAGES_ROLLBACK.sql" && file !== "STAGE120_WEBSITE_FEEDBACK.sql" && file !== "STAGE120_WEBSITE_FEEDBACK_ROLLBACK.sql" && file !== "STAGE121_CART_SHARE_PERMISSIONS.sql" && file !== "STAGE121_CART_SHARE_PERMISSIONS_ROLLBACK.sql" && file !== "STAGE122_GIFT_BOOK_OFFERS.sql" && file !== "STAGE122_GIFT_BOOK_OFFERS_ROLLBACK.sql" && file !== "STAGE141_FREE_READING.sql" && file !== "STAGE141_FREE_READING_ROLLBACK.sql" && file !== "STAGE142_READING_AUDIENCE.sql" && file !== "STAGE142_READING_AUDIENCE_ROLLBACK.sql" && file !== "STAGE143_READING_CONFIRM_PUBLISH.sql" && file !== "STAGE143_READING_CONFIRM_PUBLISH_ROLLBACK.sql" && file !== "STAGE144_READING_SUBMIT_FLOW.sql" && file !== "STAGE144_READING_SUBMIT_FLOW_ROLLBACK.sql" && file !== "STAGE145_READING_BOOKS_LIST.sql" && file !== "STAGE145_READING_BOOKS_LIST_ROLLBACK.sql" && file !== "scripts/stage144-isolated-assertions.sql" && file !== "scripts/stage143-isolated-assertions.sql" && file !== "scripts/stage141-isolated-assertions.sql");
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
  assert.doesNotMatch(adminJs, /submit_book_for_approval/);
  assert.doesNotMatch(adminHtml, /is_kutadgu_book_staff/);
});

test("pending submissions page 10 and keep the exact total off the page length", () => {
  assert.match(adminJs, /const PENDING_SUBMISSION_PAGE_SIZE=10/);
  assert.match(adminHtml, /id="pendingSubmissionSearch"/);
  assert.match(adminHtml, /id="pendingSubmissionPager"/);
  assert.match(adminHtml, /admin\.js\?v=110/);
  const query = sliceFn(adminJs, "pendingBooksPageQuery");
  assert.match(query, /\.range\(from,to\)/);
  assert.match(query, /count:"exact"/);
  assert.match(query, /\.eq\("submission_status","pending"\)/);
  assert.match(query, /\.order\("submitted_at",\{ascending:false,nullsFirst:false\}\)/);
  assert.match(query, /\.order\("id",\{ascending:false\}\)/);
  assert.match(query, /pendingSubmissionSearchFilter\(\)/);
  const load = sliceFn(adminJs, "loadPendingSubmissions");
  assert.match(load, /PENDING_SUBMISSION_PAGE_SIZE/);
  assert.match(load, /pendingBooksPageQuery\(from,to\)/);
  assert.match(load, /exactPendingCount\(result\.count\)/);
  assert.match(load, /pendingPageLength\(total,context\.page\)/);
  assert.match(load, /pendingSubmissionLastPage\(total\)/);
  assert.match(load, /pendingRangeUnsatisfiable\(result\)/);
  assert.match(load, /dashboardAuthorized\(\)/);
  const range = sliceFn(adminJs, "pendingRangeUnsatisfiable");
  assert.match(range, /PGRST103/);
  assert.match(range, /status!==416/);
  assert.match(range, /an offset of \\d\+ was requested, but there are only \\d\+ rows/);
  const recover = sliceFn(adminJs, "recoverPendingSubmissionRange");
  assert.match(recover, /pendingBooksPageQuery\(0,0\)/);
  assert.match(recover, /exactPendingCount\(probe\.count\)/);
  assert.doesNotMatch(recover, /loadPendingSubmissions\(/);
  assert.match(sliceFn(adminJs, "clearPendingSubmissionPrivate"), /pendingSubmissionEpoch\+=1/);
  assert.match(sliceFn(adminJs, "reviewStaffSubmission"), /pendingWriteStillCurrent\(epoch,origin\)/);
  assert.match(sliceFn(adminJs, "saveBook"), /pendingWriteStillCurrent\(epoch,origin\)/);
  assert.doesNotMatch(load, /pendingSubmissions\.length/);
  assert.doesNotMatch(load, /data\.length/);
  assert.doesNotMatch(load, /pendingSubmissionTotal=matched\.length|pendingSubmissionTotal=data\.length/);
  const render = sliceFn(adminJs, "renderPendingSubmissions");
  assert.match(render, /pendingSubmissionCountLabel\(pendingSubmissionTotal\)/);
  assert.doesNotMatch(render, /pendingSubmissionCountLabel\(pendingSubmissions\.length\)/);
  const pager = sliceFn(adminJs, "renderPendingSubmissionPager");
  assert.match(pager, /ھەر بەتتە \$\{PENDING_SUBMISSION_PAGE_SIZE\}/);
  assert.match(pager, /جەمئىي \$\{pendingSubmissionTotal\}/);
  const search = sliceFn(adminJs, "pendingSubmissionSearchFilter");
  assert.match(search, /postgrestIlike\("title",term\)/);
  assert.match(search, /postgrestIlike\("author",term\)/);
  assert.match(search, /postgrestIlike\("isbn",term\)/);
  assert.doesNotMatch(search, /translator|publisher|category|is_active|is_recommended/);
  const page = sliceFn(adminJs, "applyPendingSubmissionPage");
  assert.match(page, /PENDING_SUBMISSION_PAGE_SIZE/);
  assert.match(page, /\.slice\(from,from\+PENDING_SUBMISSION_PAGE_SIZE\)/);
  assert.doesNotMatch(page, /pendingSubmissionTotal=matched\.length/);
  const bind = sliceFn(adminJs, "bindPendingSubmissionActions");
  const invalidateAt = bind.indexOf("pendingSubmissionRequest+=1");
  const debounceAt = bind.indexOf("setTimeout(()=>loadPendingSubmissions(),250)");
  assert.ok(invalidateAt >= 0 && debounceAt > invalidateAt);
  const logout = sliceFn(adminJs, "logout");
  const clearAt = logout.indexOf("clearPendingSubmissionPrivate()");
  const signOutAt = logout.indexOf("signOut");
  assert.ok(clearAt >= 0 && signOutAt > clearAt);
  assert.match(sliceFn(adminJs, "enforceAdminIdleLock"), /clearPendingSubmissionPrivate\(\)/);
  assert.match(sliceFn(adminJs, "showPendingReadFailure"), /id="pendingSubmissionRetry"/);
  assert.match(adminJs, /تەستىق ساقلاۋاتقان: —/);
  assert.match(adminJs, /بۇ ئىزدەشكە ماس كىتاب تېپىلمىدى\./);
  assert.match(adminJs, /تەستىق كۈتۈۋاتقان كىتاب يوق\./);
});

test("pending Full Admin edit reuses the book modal and never publishes on save", () => {
  assert.match(adminHtml, /id="pendingEditHelp"/);
  assert.match(adminHtml, /تۈزىتىپ ساقلىسىڭىز، كىتاب يەنىلا تەستىق كۈتۈپ تۇرىدۇ/);
  assert.match(adminJs, /rpc\("update_pending_staff_book_submission"/);
  const save = sliceFn(adminJs, "saveBook");
  assert.match(save, /persistPendingSubmission/);
  assert.match(save, /ئۆزگەرتىشلەر ساقلىنىپ بولدى/);
  assert.doesNotMatch(save, /Save and Approve|ساقلاش ۋە تەستىقلاش/);
  const pendingPayload = sliceFn(adminJs, "pendingEditPayload");
  assert.doesNotMatch(pendingPayload, /is_active:|is_available:|submission_status:/);
  const persistPending = sliceFn(adminJs, "persistPendingSubmission");
  assert.doesNotMatch(persistPending, /\.from\("books"\)\.(update|insert|upsert)/);
  assert.match(adminCss, /#bookModal\.is-pending-edit \[data-pending-hide="1"\]/);
});

if (failed) {
  console.error("\n" + failed + " admin submissions test(s) failed");
  process.exit(1);
}
console.log("admin-submissions-tests ok");
