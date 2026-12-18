#!/usr/bin/env node
"use strict";
// Category redirect contract. Legacy category pages are not rendered any more: each old .html
// page and each extensionless category route sends visitors to the catalog filter /books?category=<file>.
// Replaces the old server-rendered category listing tests (first-byte HTML, template packaging).
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const vercel = JSON.parse(read("vercel.json"));
const categoryHandler = require("../api/category-listing.js");

const CATEGORY_FILES = [
  "romanlar.html", "tarikhiy-romanlar.html", "sheirlar.html", "hekayiler.html", "dastanlar.html",
  "dunya-edebiyati.html", "uyghur-adabiyati.html", "universal.html", "tibb.html", "derslik.html",
  "terbiye.html", "dini.html", "children.html", "dictionary.html", "grammar.html", "iqtisad.html",
];

let failed = 0;
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => console.log("PASS", name), (err) => {
    failed += 1;
    console.error("FAIL", name, err.message);
  });
}

function fakeRes() {
  const headers = {};
  return {
    statusCode: 0, headers, body: "",
    setHeader(k, v) { headers[k] = v; },
    end(b) { this.body = b || ""; },
  };
}

(async () => {
  for (const file of CATEGORY_FILES) {
    await test(`${file} is a noindex redirect to /books?category=${file}`, () => {
      const html = read(file);
      assert.match(html, /<meta name="robots" content="noindex/);
      assert.match(html, new RegExp(`<meta http-equiv="refresh" content="0; url=/books\\?category=${file.replace(".", "\\.")}">`));
      assert.match(html, new RegExp(`rel="canonical" href="https://www\\.kutadgubilik\\.com/books\\?category=${file.replace(".", "\\.")}"`));
      assert.doesNotMatch(html, /class="book-image"|books-grid/, "no listing markup on a redirect page");
    });
  }

  await test("vercel sends each legacy .html category route to /books?category=", () => {
    for (const file of CATEGORY_FILES) {
      const rule = (vercel.redirects || []).find((r) => r.source === `/${file}`);
      assert.ok(rule, `missing redirect for ${file}`);
      assert.strictEqual(rule.destination, `/books?category=${file}`);
      assert.strictEqual(rule.permanent, true);
    }
  });

  for (const slug of ["romanlar", "tarikhiy-romanlar", "universal", "grammar"]) {
    await test(`/${slug} answers 301 to /books?category=${slug}.html`, async () => {
      const res = fakeRes();
      await categoryHandler({ url: `/${slug}`, method: "GET", headers: { host: "www.kutadgubilik.com" } }, res);
      assert.strictEqual(res.statusCode, 301);
      assert.strictEqual(res.headers.Location, `/books?category=${slug}.html`);
      assert.ok(!res.body.includes("books-grid"), "no listing is rendered");
    });
  }

  await test("/adabiyat answers 301 to /books (hub with no catalog source)", async () => {
    const res = fakeRes();
    await categoryHandler({ url: "/adabiyat", method: "GET", headers: { host: "www.kutadgubilik.com" } }, res);
    assert.strictEqual(res.statusCode, 301);
    assert.strictEqual(res.headers.Location, "/books");
  });

  await test("book pages link to their category with a normal crawlable /books?category= link", () => {
    const kt = read("kt-book.js");
    assert.match(kt, /categoryLink\.href = "\/books\?category=" \+ encodeURIComponent\(source\)/);
  });

  if (failed) { console.error(`${failed} category redirect check(s) failed`); process.exit(1); }
  console.log("category redirect checks passed");
})();
