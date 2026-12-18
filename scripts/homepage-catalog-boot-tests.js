#!/usr/bin/env node
"use strict";
// Replaced: the homepage moved to the redesigned layout, so the assertions that pinned the removed
// markup (the carousel and featured hosts) now check the new homepage. Full list: scripts/homepage-redesign-check.js.
const assert = require("assert");
const { html, read } = require("./homepage-redesign-check.js");

let failed = 0;
function test(name, fn) {
  try { fn(); console.log("PASS", name); }
  catch (err) { failed += 1; console.error("FAIL", name, err.message); }
}

test("homepage shelves are the live catalog hosts and start without demo covers", () => {
  for (const id of ["shelfRecommended", "shelfNew", "shelfLiterature"]) assert.match(html, new RegExp(`id="${id}"`));
  assert.doesNotMatch(html, /<img[^>]+src="[^"]*(sample|demo)[^"]*"/i);
});

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log("homepage-catalog-boot-check passed");
