#!/usr/bin/env node
"use strict";
// Production Worker check. www.kutadgubilik.com is served by the Cloudflare Worker in
// cloudflare/worker.js (wrangler.jsonc production env), not by vercel.json. This runs the
// real dispatcher with production host settings and mocked Supabase, and checks that:
//   - /romanlar and the other extensionless category routes answer 301 to /books/<name>
//   - /adabiyat answers 301 to /books
//   - /sitemap-pages.xml and /api/sitemap-pages are built from current data (no static file)
//   - /sitemap-books.xml and /sitemap.xml still route to the sitemap builders
const assert = require("assert");
const path = require("path");
const dispatcher = require(path.join(__dirname, "..", "cloudflare", "preview-dispatch.js"));
const sitemap = require(path.join(__dirname, "..", "kutadgu-sitemap.js"));

const ENV = { KUTADGU_HOST_MODE: "production" };
const HOST = "https://www.kutadgubilik.com";
const ORIGIN = "https://www.kutadgubilik.com";

const BOOKS = [
  { id: 800, source: "romanlar.html", updated_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", is_active: true },
  { id: 802, source: "tarikhiy-romanlar.html", updated_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", is_active: true },
  { id: 803, source: "retired-category.html", updated_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", is_active: false },
];

function mockFetch() {
  return async (url) => {
    const u = String(url);
    const active = BOOKS.filter((b) => b.is_active);
    const rows = u.includes("select=source") ? active.map((b) => ({ source: b.source })) : active.map((b) => ({ id: b.id, updated_at: b.updated_at, created_at: b.created_at, is_active: true }));
    return new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json", "content-range": `0-${Math.max(rows.length - 1, 0)}/${rows.length}` } });
  };
}

const deps = () => ({
  publicBook: {}, publicVolumeGroup: {}, listing: {}, sitemap, seo: {}, aiSearch: {},
  fetchImpl: mockFetch(),
});

const locs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, "&"));

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log("PASS", name); }
  catch (err) { failed += 1; console.error("FAIL", name, err.message); }
}

async function get(p) {
  return dispatcher.dispatch(new Request(HOST + p), ENV, deps());
}

(async () => {
  await test("/romanlar is a 301 to /books/romanlar on the production Worker", async () => {
    const res = await get("/romanlar");
    assert.equal(res.status, 301);
    assert.equal(res.headers.get("location"), "/books/romanlar");
    assert.equal(res.headers.get("cache-control"), "public, max-age=86400");
  });

  await test("every extensionless category route from vercel.json maps to its category address", async () => {
    const vercel = JSON.parse(require("fs").readFileSync(path.join(__dirname, "..", "vercel.json"), "utf8"));
    const slugs = vercel.rewrites
      .filter((r) => r.destination.startsWith("/api/category-listing?slug="))
      .map((r) => r.source.slice(1));
    assert.ok(slugs.length >= 19, `expected 19 extensionless routes, found ${slugs.length}`);
    for (const slug of slugs) {
      const res = await get("/" + slug);
      assert.equal(res.status, 301, `/${slug} status ${res.status}`);
      const want = slug === "adabiyat" ? "/books" : `/books/${slug}`;
      assert.equal(res.headers.get("location"), want, `/${slug} location`);
    }
  });

  await test("/adabiyat goes to /books", async () => {
    const res = await get("/adabiyat");
    assert.equal(res.status, 301);
    assert.equal(res.headers.get("location"), "/books");
  });

  await test("/sitemap-pages.xml is built from current data and lists /books/<name> URLs", async () => {
    const res = await get("/sitemap-pages.xml");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /application\/xml/);
    const xml = await res.text();
    const l = locs(xml);
    assert.ok(l.includes(`${ORIGIN}/books/romanlar`));
    assert.ok(l.includes(`${ORIGIN}/books/tarikhiy-romanlar`));
    assert.ok(!l.some((x) => x.includes("?category=")), "the old query addresses must not be listed");
    assert.ok(!l.some((x) => x.includes("retired-category")));
    assert.ok(!l.includes(`${ORIGIN}/romanlar`), "legacy /romanlar must not be listed");
  });

  await test("/api/sitemap-pages returns the same page sitemap", async () => {
    const res = await get("/api/sitemap-pages");
    assert.equal(res.status, 200);
    assert.ok(locs(await res.text()).includes(`${ORIGIN}/books/romanlar`));
  });

  await test("/sitemap.xml and /sitemap-books.xml still route to their builders", async () => {
    assert.equal(dispatcher.classifyPath("/sitemap.xml", "").kind, "sitemap-index");
    assert.equal(dispatcher.classifyPath("/sitemap-books.xml", "").kind, "sitemap-books");
    assert.equal(dispatcher.classifyPath("/sitemap-pages.xml", "").kind, "sitemap-pages");
  });

  if (failed) {
    console.error(`${failed} worker route check(s) failed`);
    process.exit(1);
  }
  console.log("worker routes check: all passed");
})();
