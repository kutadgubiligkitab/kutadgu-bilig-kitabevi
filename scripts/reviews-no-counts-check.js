#!/usr/bin/env node
"use strict";
// Reviews must never show a count (no heart counts, no ♡ N or ♥ N) in markup or styles,
// in day or night. Static check over the widget source, the book page and its stylesheets.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const sources = ["book-reviews.js", "book-reviews.css", "book-shell.html"].map((f) => [f, read(f)]);
const forbidden = [
  /♡/,
  /♥/,
  /book-reviews-heart/,
  /heartControl/,
  /\.book-reviews-heart/,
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

// Night-mode overrides must not reintroduce a heart style either.
const css = read("book-reviews.css");
assert.doesNotMatch(css, /heart/i, "reviews CSS must not style hearts in day or night");

// The reviews widget itself must not use aria-pressed (that was the heart toggle state).
assert.doesNotMatch(read("book-reviews.js"), /aria-pressed/, "reviews widget must not render heart toggle state");

// The widget may render only the reviewer, body, date and reply text: no numeric counter next to a review.
const js = read("book-reviews.js");
assert.doesNotMatch(js, /String\(count\)/, "no count string may be rendered next to a review");

if (failed) {
  console.error(`${failed} reviews no-count check(s) failed`);
  process.exit(1);
}
console.log("PASS reviews show no counts (markup, styles, day and night)");
