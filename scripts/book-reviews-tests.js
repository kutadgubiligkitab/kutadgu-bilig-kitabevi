#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const reviews = require("../book-reviews.js");
const storefront = fs.readFileSync(path.join(root, "book-reviews.js"), "utf8");
const admin = fs.readFileSync(path.join(root, "admin-book-reviews.js"), "utf8");
const sql = fs.readFileSync(path.join(root, "STAGE107_BOOK_REVIEWS.sql"), "utf8");
const shell = fs.readFileSync(path.join(root, "book-shell.html"), "utf8");
const adminHtml = fs.readFileSync(path.join(root, "admin-new.html"), "utf8");
const adminCss = fs.readFileSync(path.join(root, "admin.css"), "utf8");

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log("PASS", name);
  } catch (error) {
    failed += 1;
    console.error("FAIL", name, error && error.message);
  }
}

test("review text rejects empty and oversized values", () => {
  assert.strictEqual(reviews.validateReviewBody("   ").ok, false);
  assert.strictEqual(reviews.validateReviewBody("").reason, "empty");
  assert.strictEqual(reviews.validateReviewBody("  ياخشى كىتاب  ").ok, true);
  assert.strictEqual(reviews.validateReviewBody("  ياخشى كىتاب  ").value, "ياخشى كىتاب");
  assert.strictEqual(reviews.validateReviewBody("ئ".repeat(1000)).ok, true);
  assert.strictEqual(reviews.validateReviewBody("ئ".repeat(1001)).reason, "long");
  assert.strictEqual(reviews.textLength("  " + "ئ".repeat(1000) + "  "), 1000);
  assert.strictEqual(reviews.remainingLabel(1000, "ئئ"), "قالغان: 998");
});

test("pending copy is the agreed Uyghur message", () => {
  assert.strictEqual(reviews.PENDING_MESSAGE, "ئىنكاسىڭىز تەستىقنى ساقلاۋاتىدۇ. تەستىقلانغاندىن كېيىن بۇ كىتاب بېتىدە كۆرۈنىدۇ.");
  assert.strictEqual(reviews.INVITE_LABEL, "كىتاب ھەققىدە ئىنكاس يېزىڭ");
  assert.strictEqual(reviews.SIGN_IN_LABEL, "ئەزا بولغاندىن كېيىن كىتاب ھەققىدە ئىنكاس يېزىڭ");
  assert.strictEqual(reviews.VISIBILITY_NOTE, "بۇ بەتكە يېزىلغان ئىنكاسلار باشقۇرغۇچى تەستىقلىغاندىن كېيىن ھەممەيلەنگە كۆرۈنىدۇ.");
});

test("storefront renders review text through text nodes and does not moderate", () => {
  assert.match(storefront, /textContent/);
  assert.doesNotMatch(storefront, /innerHTML/);
  assert.doesNotMatch(storefront, /moderate_book_review|is_kutadgu_admin/);
  assert.match(storefront, /submitLock/);
  assert.match(storefront, /book_id: Number\(bookId\)/);
  assert.match(storefront, /my_book_review_status/);
  assert.doesNotMatch(storefront, /\.in\("status"/);
  assert.doesNotMatch(storefront, /user_id:/);
});

test("admin moderation is a separate AAL2 client path", () => {
  assert.match(admin, /moderate_book_review/);
  assert.match(admin, /aal !== "aal2"/);
  assert.match(admin, /decisionLock/);
  assert.match(admin, /textContent/);
  assert.doesNotMatch(admin, /innerHTML|email/);
  assert.match(adminHtml, /data-admin-section="reviews"/);
  assert.match(adminHtml, /data-admin-section-panel="reviews"/);
  assert.match(adminHtml, /admin-book-reviews\.js\?v=7/);
  assert.match(adminHtml, /admin\.css\?v=\d+/);
  assert.match(admin, /PAGE_SIZE = 10/);
  assert.match(admin, /admin_book_review_page/);
  assert.match(admin, /admin_book_review_reply_page/);
  assert.match(adminHtml, /id="bookReviewSearch"/);
  assert.match(adminHtml, /كىتاب نامى ياكى يازغۇچى ئىسمى/);
  assert.doesNotMatch(adminHtml, /admin\.css\?v=49/);
  assert.match(adminCss, /\.admin-top-actions a,\.admin-top-actions button\{[^}]*color:#fff/);
  assert.match(adminCss, /\.admin-top-actions \.admin-approval-panel\[hidden\]\{display:none\}/);
  assert.match(adminCss, /\.admin-top-actions \.admin-approval-panel button\{[^}]*color:#44352d/);
  assert.match(admin, /delete_book_review/);
  assert.match(admin, /admin_book_review_exists/);
  assert.match(admin, /data-review-status/);
  assert.match(shell, /book-reviews\.js\?v=\d+/);
  assert.match(shell, /book-reviews\.css\?v=\d+/);
  assert.match(shell, /shop\.js\?v=\d+/);
});

test("review SQL keeps anonymous reads off the admin helper", () => {
  const publicPolicy = sql.slice(sql.indexOf("public reads approved reviews of active books"), sql.indexOf("member reads own book reviews"));
  assert.match(publicPolicy, /to anon, authenticated/);
  assert.match(publicPolicy, /status = 'approved'/);
  assert.match(publicPolicy, /b\.is_active = true/);
  assert.doesNotMatch(publicPolicy, /is_kutadgu_admin/);
  assert.match(sql, /book_id bigint not null references public\.books \(id\)/);
  assert.match(sql, /new\.user_id := auth\.uid\(\)/);
  assert.match(sql, /new\.status := 'pending'/);
  assert.match(sql, /where status = 'pending'/);
  assert.match(sql, /grant insert \(book_id, body\)/);
  assert.doesNotMatch(sql, /grant update|grant delete/i);
  assert.match(sql, /revoke all on function public\.moderate_book_review\(uuid, text\) from public, anon/);
  assert.match(sql, /function public\.my_book_review_status\(p_book_id bigint\)/);
  assert.match(sql, /user_id = \(select auth\.uid\(\)\)/);
  assert.match(sql, /revoke all on function public\.my_book_review_status\(bigint\) from public, anon/);
  assert.match(sql, /grant execute on function public\.my_book_review_status\(bigint\) to authenticated/);
  assert.doesNotMatch(sql, /p\.email|profiles\.email/);
});

test("review search pages stay additive and do not return private profile fields", () => {
  const sql = fs.readFileSync(path.join(root, "STAGE119_ADMIN_REVIEW_PAGES.sql"), "utf8");
  const rollback = fs.readFileSync(path.join(root, "STAGE119_ADMIN_REVIEW_PAGES_ROLLBACK.sql"), "utf8");
  const adminJs = fs.readFileSync(path.join(root, "admin.js"), "utf8");
  assert.match(sql, /function public\.admin_book_review_page/);
  assert.match(sql, /function public\.admin_book_review_reply_page/);
  assert.match(sql, /function public\.admin_review_search_pattern/);
  assert.match(sql, /limit 10/);
  assert.match(sql, /jsonb_build_object\('total'/);
  assert.match(sql, /is_kutadgu_admin\(\)/);
  assert.match(sql, /aal2/);
  assert.match(sql, /escape E'\\\\'/);
  assert.match(sql, /revoke all on function public\.admin_review_search_pattern\(text\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.admin_book_review_page\(text, text, integer\) to authenticated/);
  assert.match(sql, /grant execute on function public\.admin_book_review_reply_page\(text, text, integer\) to authenticated/);
  assert.doesNotMatch(sql, /user_id|'email'|profiles\.email|p\.email/);
  assert.doesNotMatch(sql, /drop table|delete from public\.book_reviews|delete from public\.book_review_replies/i);
  assert.match(rollback, /drop function if exists public\.admin_book_review_page\(text, text, integer\)/);
  assert.match(rollback, /drop function if exists public\.admin_book_review_reply_page\(text, text, integer\)/);
  assert.match(rollback, /drop function if exists public\.admin_review_search_pattern\(text\)/);
  assert.doesNotMatch(rollback, /drop table|book_reviews|admin_list_book_reviews/i);
  assert.match(adminJs, /KutadguAdminReviews\.clear\(\)/);
  assert.match(admin, /قايتا سىناش/);
  assert.match(admin, /جەمئىي /);
  assert.doesNotMatch(admin, /admin_list_book_reviews|admin_list_book_review_replies/);
});

test("paged moderation and the public reply target stay narrow", () => {
  const pages = fs.readFileSync(path.join(root, "STAGE111_BOOK_REVIEW_PAGES.sql"), "utf8");
  const target = pages.slice(pages.indexOf("function public.public_book_review_reply_target"), pages.indexOf("revoke all on function public.admin_list_book_reviews(text, timestamptz, uuid)"));
  assert.match(pages, /admin_list_book_reviews\(\s*p_status text,\s*p_after timestamptz,\s*p_after_id uuid/);
  assert.match(pages, /limit 100/);
  assert.match(target, /rp\.status = 'approved'/);
  assert.match(target, /parent\.status = 'approved'/);
  assert.match(target, /b\.is_active = true/);
  assert.doesNotMatch(target, /is_kutadgu_admin|user_id/);
  assert.match(storefront, /public_book_review_reply_target/);
  assert.match(storefront, /HEART_FAILED|ياقتۇرۇش يوللانمىدى/);
  assert.doesNotMatch(storefront, /user_id:/);
});

if (failed) {
  console.error(failed + " book review test(s) failed");
  process.exit(1);
}
console.log("book-reviews-tests ok");
