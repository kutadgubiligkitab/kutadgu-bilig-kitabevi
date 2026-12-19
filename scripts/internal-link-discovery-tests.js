#!/usr/bin/env node
"use strict";
// Category discovery in the redesign: the homepage has no category rail, so the preview does not
// inject hidden category links into it. Category discovery moved to /books?category= links and to
// sitemap-pages.xml. This file replaces the old homepage-injection checks.
const assert = require("assert");
const sitemap = require("../kutadgu-sitemap.js");

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log("PASS", name); }
  catch (err) { failed += 1; console.error("FAIL", name, err.message); }
}

function mockFetch(rows) {
  return async (url) => {
    const u = String(url);
    const data = u.includes("select=source") ? rows.map((source) => ({ source })) : [];
    return new Response(JSON.stringify(data), { status: 200, headers: { "content-range": `0-${data.length}/${data.length}` } });
  };
}

(async () => {
  await test("the homepage injects no hidden category links", async () => {
    const html = require("fs").readFileSync(require("path").join(__dirname, "..", "index.html"), "utf8");
    assert.ok(!html.includes("data-category-slug"));
  });

  await test("sitemap category URLs come from active books, not from a hidden list", async () => {
    const urls = await sitemap.fetchActiveCategorySources(mockFetch(["romanlar.html", "tibb.html", "romanlar.html"]));
    assert.deepStrictEqual(urls, ["romanlar.html", "tibb.html"]);
  });

  await test("hidden and retired legacy categories are never listed in the sitemap", async () => {
    const urls = await sitemap.fetchActiveCategorySources(mockFetch(["taamlar.html", "dastanlar.html", "adabiyat-roman.html", "romanlar.html"]));
    assert.deepStrictEqual(urls, ["romanlar.html"]);
  });

  if (failed) { console.error(`${failed} internal link discovery check(s) failed`); process.exit(1); }
  console.log("internal link discovery checks passed");
})();
