#!/usr/bin/env node
"use strict";
// Replaced: the homepage moved to the redesigned layout, so the assertions that pinned the removed
// markup (the About editor block and its about-pro markup) now check the new homepage. Full list: scripts/homepage-redesign-check.js.
const assert = require("assert");
const { html, read } = require("./homepage-redesign-check.js");

let failed = 0;
function test(name, fn) {
  try { fn(); console.log("PASS", name); }
  catch (err) { failed += 1; console.error("FAIL", name, err.message); }
}

test("about is reached from the header and the footer, not a homepage block", () => {
  assert.match(html, /<a class="kt-about-link kt-desktop-only" href="\/about\.html">بىز ھەققىدە<\/a>/);
  assert.match(html, /<footer class="kt-footer">/);
  assert.match(read("about.html"), /خىزمەت ۋاقتى/);
});

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log("homepage-about-check passed");
