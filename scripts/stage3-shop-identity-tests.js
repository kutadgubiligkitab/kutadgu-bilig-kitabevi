#!/usr/bin/env node
"use strict";
// Replaced: the homepage moved to the redesigned layout, so the assertions that pinned the removed
// markup (the CSS bookstore hero slideshow and the #about section) now check the new homepage. Full list: scripts/homepage-redesign-check.js.
const assert = require("assert");
const { html, read } = require("./homepage-redesign-check.js");

let failed = 0;
function test(name, fn) {
  try { fn(); console.log("PASS", name); }
  catch (err) { failed += 1; console.error("FAIL", name, err.message); }
}

test("homepage shows the redesigned identity: shelves, a hidden recent shelf, and the footer", () => {
  assert.match(html, /<section class="kt-shelf-group" id="shelfRecommended"/);
  assert.match(html, /<section class="kt-shelf-group kt-recent-shelf" id="shelfRecent"[^>]* hidden>/);
  assert.match(html, /<footer class="kt-footer">/);
});

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log("homepage-identity-check passed");
