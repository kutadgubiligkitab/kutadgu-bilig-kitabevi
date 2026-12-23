#!/usr/bin/env node
"use strict";
// Production route table for the Cloudflare Worker (cloudflare/worker.js -> preview-dispatch.js).
// www.kutadgubilik.com does not read vercel.json. Every route this site relies on must exist in the
// Worker with the same target as vercel.json. This runs the real dispatcher on the production host
// with mocked data and asserts each route's status and Location against vercel.json.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const dispatcher = require(path.join(root, "cloudflare", "preview-dispatch.js"));
const sitemap = require(path.join(root, "kutadgu-sitemap.js"));
const vercel = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));

const HOST = "https://www.kutadgubilik.com";
const ENV_BASE = { KUTADGU_HOST_MODE: "production", MULTI_VOLUME_BOOKS_ENABLED: "true" };

function mockFetch() {
  // One active book answers every catalog read; the routing under test does not depend on the rows.
  const row = { id: 800, source: "romanlar.html", legacy_id: null, updated_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", is_active: true };
  const unit = { unit_id: "800", kind: "book", id: 800, updated_at: row.updated_at, created_at: row.created_at, is_active: true };
  return async (url) => {
    // Production runs the grouped sitemap (MULTI_VOLUME_BOOKS_ENABLED=true): the catalog comes from an RPC page.
    if (String(url).includes("/rpc/query_public_book_catalog")) {
      return new Response(JSON.stringify({ items: [unit], total: 1 }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/rpc/list_public_book_series_routes")) {
      return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify([row]), { status: 200, headers: { "content-type": "application/json", "content-range": "0-0/1" } });
  };
}

// Static files: the Worker hands these to env.ASSETS. The mock serves the repo file itself.
function assetsFor(requested) {
  return {
    fetch: async (req) => {
      const p = new URL(req.url).pathname;
      requested.push(p);
      const file = path.join(root, p);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return new Response("not found", { status: 404 });
      return new Response(fs.readFileSync(file), { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    }
  };
}

function deps(calls) {
  return {
    publicBook: {
      parseNumericBookId: (req) => { calls.book = req.url; return 122; },
      lookupPublicNumericBook: async () => ({ status: "missing" }),
      missingBookHtml: () => "<p>missing</p>"
    },
    publicVolumeGroup: {
      validSlug: (slug) => { calls.series = slug; return slug; },
      load: async () => null,
      renderVolumeGroup: () => "<p>group</p>"
    },
    listing: {}, sitemap, seo: {}, aiSearch: {},
    fetchImpl: mockFetch()
  };
}

async function get(p, calls = {}, assetRequests = []) {
  const env = { ...ENV_BASE, ASSETS: assetsFor(assetRequests) };
  return dispatcher.dispatch(new Request(HOST + p), env, deps(calls));
}

let failed = 0;
const rows = [];
async function check(route, expected, fn) {
  try {
    const got = await fn();
    rows.push({ route, expected, got, status: "PASS" });
  } catch (err) {
    failed += 1;
    rows.push({ route, expected, got: err.message.split("\n")[0], status: "FAIL" });
  }
}

const exactRedirects = vercel.redirects.filter((r) => !/[:*]/.test(r.source));
const categoryRoutes = vercel.rewrites
  .filter((r) => r.destination.startsWith("/api/category-listing?slug="))
  .map((r) => r.source);

(async () => {
  // 1. Legacy .html redirects. The Worker answers 301 with the clean address, in one step.
  const routes = require(path.join(root, "kutadgu-routes.js"));
  for (const rule of exactRedirects) {
    /* The previous admin address keeps its 308; it is not a public page. */
    if (rule.source === "/admin-classic") continue;
    /* vercel.json goes through the hub address first; the Worker goes straight to the final one. */
    const hub = rule.destination.slice(1);
    const want = hub === "adabiyat" ? "/books" : routes.CATEGORY_NAMES.includes(hub) ? "/books/" + hub : rule.destination;
    await check(rule.source, `301 ${want}`, async () => {
      const res = await get(rule.source);
      assert.equal(res.status, 301, `status ${res.status}`);
      assert.equal(res.headers.get("location"), want, "location");
      return `${res.status} ${res.headers.get("location")}`;
    });
  }

  // 2. Extensionless category routes and the category-listing hubs: 301 to /books/<name>.
  for (const source of categoryRoutes) {
    const slug = source.slice(1);
    const want = slug === "adabiyat" ? "/books" : `/books/${slug}`;
    await check(source, `301 ${want}`, async () => {
      const res = await get(source);
      assert.equal(res.status, 301, `status ${res.status}`);
      assert.equal(res.headers.get("location"), want, "location");
      return `${res.status} ${res.headers.get("location")}`;
    });
  }

  // 3. Numbered stubs (romanlar-2.html, universal-2.html, ...) lead to their category.
  const stubs = fs.readdirSync(root).filter((f) => /^[a-z-]+-\d+\.html$/.test(f));
  for (const file of stubs) {
    const want = routes.categoryPath(file.replace(/-\d+\.html$/, ""));
    await check("/" + file, `301 ${want}`, async () => {
      const res = await get("/" + file);
      assert.equal(res.status, 301, `status ${res.status}`);
      assert.equal(res.headers.get("location"), want, "location");
      return `${res.status} ${res.headers.get("location")}`;
    });
  }

  // 3b. The admin addresses open the admin page; the previous address leads to /admin.
  for (const [route, file] of [["/admin", "/admin-new.html"], ["/admin.html", "/admin-new.html"], ["/admin-new.html", "/admin-new.html"]]) {
    await check(route, `200 ${file}`, async () => {
      const requested = [];
      const res = await get(route, {}, requested);
      assert.equal(res.status, 200, `status ${res.status}`);
      assert.deepEqual(requested, [file], "served file");
      assert.match(res.headers.get("cache-control") || "", /no-store/, "admin pages are never cached");
      return `200 ${file}`;
    });
  }

  await check("/admin-classic", "308 /admin", async () => {
    const res = await get("/admin-classic");
    assert.equal(res.status, 308, `status ${res.status}`);
    assert.equal(res.headers.get("location"), "/admin", "location");
    return "308 /admin";
  });

  // 4. Sitemaps are built by the Worker, from current data.
  for (const p of ["/sitemap-pages.xml", "/sitemap.xml", "/sitemap-books.xml", "/sitemap-books-2.xml"]) {
    await check(p, "200 application/xml", async () => {
      const res = await get(p);
      assert.equal(res.status, 200, `status ${res.status}`);
      assert.match(res.headers.get("content-type") || "", /xml/);
      return "200 xml";
    });
  }

  // 5. /series/<slug> and /book/<id> reach their handlers with the right id or slug.
  await check("/series/:slug", "volume-group handler with slug", async () => {
    const calls = {};
    try { await get("/series/sehih-hedisler-toplimi", calls); } catch (err) { /* handler detail is not under test */ }
    assert.equal(calls.series, "sehih-hedisler-toplimi");
    return "handler called";
  });
  await check("/book/:id", "book handler with id 122", async () => {
    const calls = {};
    try { await get("/book/122", calls); } catch (err) { /* handler detail is not under test */ }
    assert.match(String(calls.book || ""), /\/book\/122$/);
    return "handler called";
  });

  console.log("| route | expected | worker | result |");
  console.log("|---|---|---|---|");
  for (const r of rows) console.log(`| ${r.route} | ${r.expected} | ${r.got} | ${r.status} |`);
  if (failed) {
    console.error(`${failed} worker route check(s) failed`);
    process.exit(1);
  }
  console.log(`PASS ${rows.length} worker routes match vercel.json`);
})();
