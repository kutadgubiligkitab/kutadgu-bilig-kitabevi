#!/usr/bin/env node
"use strict";
// Replaced: the homepage moved to the redesigned layout, so the assertions that pinned the removed
// markup (the hero overlay and the 2013 identity text) now check the new homepage. Full list: scripts/homepage-redesign-check.js.
const assert = require("assert");
const { html, read } = require("./homepage-redesign-check.js");

let failed = 0;
function test(name, fn) {
  try { fn(); console.log("PASS", name); }
  catch (err) { failed += 1; console.error("FAIL", name, err.message); }
}

test("header brand and location badge replace the hero identity", () => {
  assert.match(html, /<a class="kt-brand-link" href="\/"/);
  assert.match(html, /ئىستانبۇل \/ تۈركىيە/);
  assert.doesNotMatch(html, /class="hero-scene-logo"/);
});

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log("homepage-hero-overlay-check passed");
