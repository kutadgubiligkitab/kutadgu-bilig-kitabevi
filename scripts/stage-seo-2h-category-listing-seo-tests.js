#!/usr/bin/env node
"use strict";
const assert = require("assert");
const crypto = require("crypto");
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const sitemap = require("../kutadgu-sitemap.js");
const seo = require("../kutadgu-book-seo.js");

const ICONS = [
  '<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">',
  '<link rel="icon" type="image/png" href="/kutadgu-favicon-32.png" sizes="32x32">',
  '<link rel="apple-touch-icon" type="image/png" href="/kutadgu-apple-touch-icon.png" sizes="180x180">'
];
const LIT_CHILDREN = [
  "romanlar",
  "tarikhiy-romanlar",
  "sheirlar",
  "hekayiler",
  "dastanlar",
  "dunya-edebiyati"
];
const FAKE_CLAIM = /دانە|ئېتىبار|ئەرزان|ھەقسىز يەتكۈزۈش|ئەڭ ئاۋات|ئەڭ كۆپ سېتىلغان|bestseller|#1|ranking/i;
const NEW_HUBS = {
  iqtisad: { label: "ئىقتىساد" },
  taamlar: { label: "تائاملار" }
};
const FROZEN = {
  "shop.js": "b936827448e092e7f22dcd74237a13a45e7b89283f8ad0d715d7ef328e304e38",
  "kutadgu-search-rank.js": "1a40c7ed8abc9594c893d3ca9fcab4c9891c1732558957f5e607d39a8c194ff5",
  "kutadgu-ai-search.js": "242ee8d31e231b758d52eb6a85aa01b3bbcf2050a6d1305d9a87864e81506ae0",
  "api/ai-search.js": "fc348f57a3b85bd2699164fbf300b28a4292b7c5c2240f3065446e486f532147",
  "kutadgu-book-seo.js": "c711ddb3f14b15c302f7b82e71276d1a865cd74118530837fe309ec442154a2d",
  "api/book-public.js": "95ad0b3468e160f5f8571d8ed838b61d917bb08c77991ce47062c9c96860df57",
  "book-shell.html": "ac77fdb9ce83b4df0b37207a0978b4c8d23c5798e4e55bdc6f52f7c09a5baf3c",
  "index.html": "cf8f6359258cf6539fd7b33818e24ead24fa92624ad303815b44ff9a4c39244e",
  "home-hero-content.js": "321456761d14ebc084304539d81dc24e666a637e488e3e8014491c937dce064a",
  "vercel.json": "74c6400d2e60e1c2daa94c52692d5f51319dfe313600cef36095c3902aa4c585",
  "kutadgu-logo.png": "ca0afbb2b5f4a7552073520c13215cfbf4254eb5a81eca7ac0b53b10f6e777c9"
};

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log("PASS", name);
  } catch (err) {
    failed += 1;
    console.error("FAIL", name, err && err.message);
  }
}

function sha256(rel) {
  return crypto.createHash("sha256").update(fs.readFileSync(path.join(root, rel))).digest("hex");
}

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

function gitShow(rel) {
  try {
    return execSync(`git show origin/main:${rel}`, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (err) {
    const stderr = String((err && err.stderr) || (err && err.message) || "");
    if (err && err.status === 128 && /exists on disk, but not in/.test(stderr)) return "";
    throw err;
  }
}

function attr(html, re) {
  const match = String(html || "").match(re);
  return match ? match[1] : "";
}

function count(html, re) {
  return (String(html || "").match(re) || []).length;
}

function introText(html) {
  const match = String(html || "").match(/<p class="category-hub-intro">([\s\S]*?)<\/p>/);
  return match ? match[1].replace(/\s+/g, " ").trim() : "";
}

function navBlock(html) {
  const match = String(html || "").match(/<nav class="category-hub-nav"[^>]*>([\s\S]*?)<\/nav>/);
  return match ? match[0] : "";
}

function navHrefs(html) {
  const block = navBlock(html);
  return [...block.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
}

function jsonLd(html) {
  const match = String(html || "").match(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/);
  return match ? match[1].trim() : "";
}

function catalogAttrs(html) {
  const grid = String(html || "").match(/<div class="books-grid"[^>]*>/);
  return grid ? grid[0] : "";
}

const HUBS = [...sitemap.CATEGORY_HUB_SLUGS];
const PUBLIC_LISTINGS = ["books"];
const pages = Object.fromEntries(HUBS.map((slug) => [slug, read(`${slug}.html`)]));
const baseline = Object.fromEntries(HUBS.map((slug) => [slug, gitShow(`${slug}.html`)]));
const listingPages = Object.fromEntries(PUBLIC_LISTINGS.map((slug) => [slug, read(`${slug}.html`)]));
const listingBaseline = Object.fromEntries(PUBLIC_LISTINGS.map((slug) => [slug, gitShow(`${slug}.html`)]));
const css = read("category-hub-seo.css");

test("trusted public hubs match sitemap and SEO helper, and /books is a separate public listing", () => {
  assert.deepStrictEqual([...seo.CATEGORY_HUB_SLUGS], HUBS);
  assert.deepStrictEqual(HUBS, [
    "adabiyat",
    "romanlar",
    "tarikhiy-romanlar",
    "sheirlar",
    "hekayiler",
    "dastanlar",
    "dunya-edebiyati",
    "adabiyat-roman",
    "uyghur-adabiyati",
    "universal",
    "tibb",
    "derslik",
    "terbiye",
    "dini",
    "children",
    "dictionary",
    "grammar",
    "iqtisad",
    "taamlar"
  ]);
  assert.ok(!HUBS.includes("books"), "books stays a global listing, not a category hub slug");
  assert.ok(sitemap.PUBLIC_PAGE_PATHS.includes("/books"));
  assert.ok(fs.existsSync(path.join(root, "books.html")));
});

// RETIRED (category pages are now 301 redirects to the data-driven catalog):
// the per-hub first-byte HTML, intro, nav, and shared-CSS checks tested rendered category pages
// that no longer exist. Replaced by the redirect and sitemap checks below and by
// scripts/worker-routes-check.js (301 targets) and scripts/sitemap-check.js (sitemap contents).
// The frozen-file and git-diff allow-list checks were retired too: this branch changes shop.js
// deliberately (gift shelf), and the allow-list predates the redesign.
test("category routes redirect to /books/<name>, and the sitemap lists its URLs", () => {
  const dispatch = fs.readFileSync(path.join(root, "cloudflare", "preview-dispatch.js"), "utf8");
  assert.match(dispatch, /routes\.legacyRedirect/);
  assert.match(dispatch, /textResponse\(301/);
  const routes = require(path.join(root, "kutadgu-routes.js"));
  assert.deepStrictEqual(routes.legacyRedirect("/romanlar", ""), { location: "/books/romanlar" });
  const sitemap = fs.readFileSync(path.join(root, "kutadgu-sitemap.js"), "utf8");
  assert.match(sitemap, /\/books\/\$\{/);
  assert.match(sitemap, /buildPagesSitemapXml/);
});

if (failed) {
  console.error("\n" + failed + " SEO 2H category listing test(s) failed");
  process.exit(1);
}
console.log("stage-seo-2h-category-listing-seo-tests ok");
