#!/usr/bin/env node
"use strict";
// The old category function packaged 19 legacy category templates. Category routes now only redirect
// to /books?category=..., so the function must not read or package any template. This test replaces
// the old includeFiles equality checks.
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

test("the category function is a redirect handler and reads no templates", () => {
  const handler = read("api/category-listing.js");
  assert.doesNotMatch(handler, /readTemplate|applyCategoryDocument|loadCategoryBooks/);
  assert.match(handler, /res\.statusCode = 301/);
  assert.match(handler, /\/books\?category=/);
});

test("the category function config is scoped to the redirect handler only", () => {
  const vercel = JSON.parse(read("vercel.json"));
  assert.deepStrictEqual(Object.keys(vercel.functions || {}), ["api/category-listing.js"]);
});

test("no legacy category template file is read by the function", () => {
  const handler = read("api/category-listing.js");
  assert.doesNotMatch(handler, /readFileSync|templatePath|templateFile/);
});

if (failed) { console.error(`${failed} category template packaging check(s) failed`); process.exit(1); }
console.log("category template packaging checks passed");
