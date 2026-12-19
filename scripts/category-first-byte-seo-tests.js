#!/usr/bin/env node
"use strict";
// Replaces the old server-rendered category listing checks (book anchors in the first HTML of
// /romanlar). Category pages no longer render listings; search engines reach books through:
//   1. book pages linking to /books?category=<file> with a normal anchor, and
//   2. sitemap.xml (sitemap-pages.xml) listing every /books?category= URL with active books.
// Redirect contract: scripts/category-redirect-check.js. Sitemap: scripts/sitemap-check.js.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

let failed = 0;
function test(name, fn) {
  try { fn(); console.log("PASS", name); }
  catch (err) { failed += 1; console.error("FAIL", name, err.message); }
}

test("book pages use a crawlable category link (not a script-only link)", () => {
  const shell = read("book-shell.html");
  assert.match(shell, /<a id="ktCrumbCategory" href="\/books">/);
  const kt = read("kt-book.js");
  assert.match(kt, /categoryLink\.href = "\/books\?category=" \+ encodeURIComponent\(source\)/);
});

test("related-shelf 'view all' is a normal link to the category filter", () => {
  const shell = read("book-shell.html");
  assert.match(shell, /<a class="kt-shelf-all" id="ktRelatedAll" href="\/books">/);
  assert.match(read("kt-book.js"), /all\.href = "\/books\?category=" \+ encodeURIComponent\(source\)/);
});

test("the category filter is read from the URL by the catalog", () => {
  assert.match(read("kt-catalog.js"), /sp\.get\("category"\)/);
});

if (failed) { console.error(`${failed} category first-byte SEO check(s) failed`); process.exit(1); }
console.log("category first-byte SEO checks passed");
