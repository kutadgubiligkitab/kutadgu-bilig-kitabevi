#!/usr/bin/env node
"use strict";
// Sitemap check: every active book URL and every /books?category= URL is listed,
// generated from the current books data (mocked Supabase here), and legacy /<category>
// routes (now redirects) are never listed.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const sitemap = require("../kutadgu-sitemap.js");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const ORIGIN = "https://www.kutadgubilik.com";

// Active books in the "current data" fixture. The mock applies the same is_active filter the real query does.
const BOOKS = [
  { id: 800, source: "romanlar.html", updated_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", is_active: true },
  { id: 801, source: "romanlar.html", updated_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", is_active: true },
  { id: 802, source: "tarikhiy-romanlar.html", updated_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", is_active: true },
  { id: 803, source: "retired-category.html", updated_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", is_active: false },
];

function mockFetch(failCategories) {
  return async (url, init) => {
    const u = String(url);
    const range = String((init && init.headers && init.headers.Range) || "0-0").split("-").map(Number);
    let rows;
    if (u.includes("select=source")) {
      if (failCategories) return new Response("boom", { status: 500 });
      rows = BOOKS.filter((b) => b.is_active).map((b) => ({ source: b.source }));
    } else {
      rows = BOOKS.filter((b) => b.is_active).map((b) => ({ id: b.id, updated_at: b.updated_at, created_at: b.created_at, is_active: true }));
    }
    const slice = rows.slice(range[0], range[1] + 1);
    return new Response(JSON.stringify(slice), {
      status: 200,
      headers: { "content-type": "application/json", "content-range": `${range[0]}-${range[0] + slice.length - 1}/${rows.length}` },
    });
  };
}

const locs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, "&"));

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log("PASS", name); }
  catch (err) { failed += 1; console.error("FAIL", name, err.message); }
}

(async () => {
  await test("pages sitemap lists every /books?category= URL that has active books", async () => {
    const xml = await sitemap.buildPagesSitemapXml(mockFetch(false));
    const l = locs(xml);
    assert.ok(l.includes(`${ORIGIN}/books?category=romanlar.html`));
    assert.ok(l.includes(`${ORIGIN}/books?category=tarikhiy-romanlar.html`));
  });

  await test("pages sitemap does not list categories with no active books", async () => {
    const xml = await sitemap.buildPagesSitemapXml(mockFetch(false));
    assert.ok(!locs(xml).some((x) => x.includes("retired-category")));
  });

  await test("pages sitemap never lists legacy /<category> redirect routes", async () => {
    const xml = await sitemap.buildPagesSitemapXml(mockFetch(false));
    for (const legacy of ["/romanlar", "/adabiyat", "/tarikhiy-romanlar", "/sheirlar", "/hekayiler", "/universal", "/grammar"]) {
      assert.ok(!locs(xml).includes(ORIGIN + legacy), `legacy ${legacy} must not be listed`);
    }
  });

  await test("pages sitemap keeps the storefront pages and still lists /books", async () => {
    const l = locs(await sitemap.buildPagesSitemapXml(mockFetch(false)));
    assert.ok(l.includes(`${ORIGIN}/`));
    assert.ok(l.includes(`${ORIGIN}/books`));
  });

  await test("pages sitemap falls back to the static pages if the category query fails", async () => {
    const l = locs(await sitemap.buildPagesSitemapXml(mockFetch(true)));
    assert.ok(l.includes(`${ORIGIN}/books`));
    assert.ok(!l.some((x) => x.includes("/books?category=")));
  });

  await test("book sitemap lists every active book URL and no inactive one", async () => {
    const xml = await sitemap.buildBooksSitemapXml("1", mockFetch(false));
    const l = locs(xml).join("\n");
    for (const id of [800, 801, 802]) assert.ok(l.includes(`/book/${id}`), `book ${id} missing`);
    assert.ok(!l.includes("/book/803"), "inactive book must not be listed");
  });

  await test("book category links use the crawlable /books?category= URL", () => {
    const kt = read("kt-book.js");
    assert.match(kt, /categoryLink\.href = "\/books\?category=" \+ encodeURIComponent\(source\)/);
    assert.match(kt, /all\.href = "\/books\?category=" \+ encodeURIComponent\(source\)/);
    assert.doesNotMatch(kt, /href = "\/" \+ source/);
  });

  await test("vercel serves /sitemap-pages.xml from the generated route, and no static copy exists", () => {
    const vercel = JSON.parse(read("vercel.json"));
    assert.ok(vercel.rewrites.some((r) => r.source === "/sitemap-pages.xml" && r.destination === "/api/sitemap-pages"));
    assert.ok(!fs.existsSync(path.join(root, "sitemap-pages.xml")), "static sitemap-pages.xml must not shadow the route");
  });

  if (failed) { console.error(`${failed} sitemap check(s) failed`); process.exit(1); }
  console.log("sitemap checks passed");
})();
