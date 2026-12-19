#!/usr/bin/env node
"use strict";
// Checks for the redesigned homepage: header, search, shelves (incl. the recent shelf), the
// announcement bar and the footer. Used by the five homepage tests that previously pinned the
// removed hero, about and carousel markup.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const html = read("index.html");

module.exports = { html, read, root };

if (require.main === module) {
  let failed = 0;
  const checks = [
    ["header brand and location badge", () => {
      assert.match(html, /<header class="kt-header">/);
      assert.match(html, /<a class="kt-brand-link" href="\/"/);
      assert.match(html, /<span class="kt-tag kt-desktop-only">ئىستانبۇل \/ تۈركىيە<\/span>/);
    }],
    ["header search submits to /books", () => {
      assert.match(html, /<form class="kt-search" role="search" action="\/books" method="get">/);
      assert.match(html, /placeholder="كىتاب، ئاپتور ياكى تېما ئىزدەش\.\.\."/);
    }],
    ["header about link", () => assert.match(html, /<a class="kt-about-link kt-desktop-only" href="\/about\.html">بىز ھەققىدە<\/a>/)],
    ["shelves are present", () => {
      for (const id of ["shelfRecommended", "shelfNew", "shelfLiterature"]) assert.match(html, new RegExp(`id="${id}"`));
    }],
    ["recent shelf exists and is hidden until it has books", () => {
      assert.match(html, /<section class="kt-shelf-group kt-recent-shelf" id="shelfRecent"[^>]* hidden>/);
      assert.match(html, /id="shelfRecentStage"/);
    }],
    ["announcement bar loader is wired on the homepage", () => {
      assert.match(html, /<script[^>]+src="[^"]*supabase-config\.js/);
      assert.match(read("supabase-config.js"), /kutadgu-announcements\.js/);
    }],
    ["footer is present", () => assert.match(html, /<footer class="kt-footer">/)],
  ];
  for (const [name, fn] of checks) {
    try { fn(); console.log("PASS", name); }
    catch (err) { failed += 1; console.error("FAIL", name, err.message); }
  }
  if (failed) { console.error(`${failed} homepage redesign check(s) failed`); process.exit(1); }
  console.log("homepage redesign checks passed");
}
