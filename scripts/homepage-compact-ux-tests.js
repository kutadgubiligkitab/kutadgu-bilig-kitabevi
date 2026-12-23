#!/usr/bin/env node
"use strict";
// Replaced: the homepage moved to the redesigned layout, so the assertions that pinned the removed
// markup (the compact search hint and the old hero CSS version) now check the new homepage. Full list: scripts/homepage-redesign-check.js.
const assert = require("assert");
const { html, read } = require("./homepage-redesign-check.js");

let failed = 0;
function test(name, fn) {
  try { fn(); console.log("PASS", name); }
  catch (err) { failed += 1; console.error("FAIL", name, err.message); }
}

test("header search is the compact search form with the Uyghur placeholder", () => {
  assert.match(html, /<form class="kt-search" role="search" action="\/search" method="get">/);
  assert.match(html, /placeholder="كىتاب، ئاپتور ياكى تېما ئىزدەش\.\.\."/);
  assert.doesNotMatch(html, /id="searchResults"[^>]*>\s*<p class="search-hint"/);
});

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log("homepage-search-check passed");
