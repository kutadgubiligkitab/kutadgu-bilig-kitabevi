#!/usr/bin/env node
"use strict";
// Reviews must never show a count (no heart counts, no ♡ N or ♥ N) in markup or styles,
// in day or night. The member's heart toggle is an icon and a label only (no number).
// Static check over the widget source, the book page and its stylesheets.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const sources = ["book-reviews.js", "book-reviews.css", "book-shell.html"].map((f) => [f, read(f)]);
const forbidden = [
  /♡/,
  /♥/,
];

let failed = 0;
for (const [file, text] of sources) {
  for (const pattern of forbidden) {
    if (pattern.test(text)) {
      failed += 1;
      console.error(`FAIL ${file} still contains ${pattern}`);
    }
  }
}

// The heart toggle may not show a count: its label is fixed text, and no count variable is painted.
const heartBlock = read("book-reviews.js").match(/function heartControl[\s\S]*?\n  }\n/);
assert.ok(heartBlock, "heart toggle is expected to exist without a count");
assert.doesNotMatch(heartBlock[0], /\bcount\b|String\(/i, "heart toggle must not render a count");

// The widget may render only the reviewer, body, date and reply text: no numeric counter next to a review.
const js = read("book-reviews.js");
assert.doesNotMatch(js, /String\(count\)/, "no count string may be rendered next to a review");

if (failed) {
  console.error(`${failed} reviews no-count check(s) failed`);
  process.exit(1);
}
console.log("PASS reviews show no counts (markup, styles, day and night)");
