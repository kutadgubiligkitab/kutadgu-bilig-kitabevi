#!/usr/bin/env node
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const root = path.join(__dirname, "..");
// In a browser-test run (playwright.config.js, CI) the server's own database lookups go to the fake database.
const FAKE_BACKEND = process.env.KUTADGU_FAKE_BACKEND === "1";
if (FAKE_BACKEND) require(path.join(root, "tests", "fake-backend", "guard.js"));
const port = Number(process.env.PORT || 4173);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm"
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "X-Frame-Options": "DENY"
};

// The live security policy, with every page blocking (the last rollout stage), so that a change the policy refuses
// fails the browser tests. The made-up addresses that test data uses are allowed here only.
const csp = require(path.join(root, "cloudflare", "security-headers.js"));
const TEST_ORIGINS = "https://cdn.example https://example.invalid https://abcdefghijklmnopqrstuvwxyz.supabase.co";
function policyHeaders(file) {
  const name = file ? "/" + path.basename(String(file)) : "";
  const enforced = csp.cspForStage({}, name, 3).enforced
    .replace("img-src ", "img-src " + TEST_ORIGINS + " ")
    .replace("connect-src ", "connect-src " + TEST_ORIGINS + " " + "https://www.kutadgubilik.com ");
  return { "Content-Security-Policy": enforced };
}

// Same rule as cloudflare/security-headers.js: the camera is allowed only on the scan page and the new admin page.
const CAMERA_POLICY = "camera=(self), microphone=(), geolocation=(), payment=(), usb=()";
function cameraHeaders(file) {
  return /(^|[\\/])(scan|admin-new)\.html$/.test(String(file || "")) ? { "Permissions-Policy": CAMERA_POLICY } : {};
}

function send(res, status, headers, body) {
  res.writeHead(status, Object.assign({}, SECURITY_HEADERS, policyHeaders(), headers));
  res.end(body);
}

const sitemap = require(path.join(root, "kutadgu-sitemap.js"));
const seo = require(path.join(root, "kutadgu-book-seo.js"));
const publicBook = require(path.join(root, "kutadgu-public-book.js"));
const routes = require(path.join(root, "kutadgu-routes.js"));
const PREVIEW_CLEAN_URL_BOOKS = require(path.join(__dirname, "preview-clean-url-books.js"));
const PREVIEW_BOOK_SHELL = fs.readFileSync(path.join(root, "book-shell.html"), "utf8");
const previewBooksById = new Map(PREVIEW_CLEAN_URL_BOOKS.map((book) => [String(book.id), book]));
const CLEAN_HTML_SLUGS = new Set([
  "books",
  "feedback",
  ...(sitemap.CATEGORY_HUB_SLUGS || []),
  ...(sitemap.PUBLIC_INFO_SLUGS || [])
]);

function hubSlugFromPathname(pathname) {
  const raw = String(pathname || "");
  if (!raw.startsWith("/") || raw === "/") return "";
  const rest = raw.slice(1);
  if (rest.includes("/") || rest.includes("\\")) return "";
  if (CLEAN_HTML_SLUGS.has(rest)) return rest;
  if (rest.endsWith(".html")) {
    const slug = rest.slice(0, -5);
    if (CLEAN_HTML_SLUGS.has(slug)) return slug;
  }
  return "";
}

function previewBookForPath(pathname) {
  const match = String(pathname || "").match(/^\/book\/(\d+)\/?$/);
  return match ? previewBooksById.get(match[1]) || null : null;
}

function sendPreviewBook(req, res, book) {
  const head = String((req && req.method) || "GET").toUpperCase() === "HEAD";
  const html = publicBook.applyFoundPublicBookHead(PREVIEW_BOOK_SHELL, String(book.id), book);
  send(res, 200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store, no-cache, must-revalidate"
  }, head ? "" : html);
}

function isSitemapPath(pathname) {
  return pathname === "/sitemap.xml"
    || pathname === "/sitemap-books.xml"
    || /^\/sitemap-books-\d+\.xml$/.test(pathname);
}

function sitemapPageFromPath(pathname) {
  const match = String(pathname || "").match(/^\/sitemap-books-(\d+)\.xml$/i);
  return match ? Number(match[1]) : 1;
}

// Exact-path permanent redirects from vercel.json, applied the same way (308, query kept).
// /books.html stays served as a file: many local checks open it directly.
const EXACT_REDIRECTS = new Map(
  (JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8")).redirects || [])
    .filter((rule) => rule && typeof rule.source === "string" && !/[:*]/.test(rule.source) && rule.source !== "/books.html")
    .map((rule) => [rule.source, rule.destination])
);

const ADMIN_PAGES = new Map([
  ["/admin", "admin-new.html"],
  ["/admin.html", "admin-new.html"],
  ["/scan", "scan.html"]
]);

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
  if (url.pathname === "/__test-backend") {
    send(res, FAKE_BACKEND ? 204 : 404, FAKE_BACKEND ? { "X-Kutadgu-Fake-Backend": "1" } : {}, "");
    return;
  }
  if (url.pathname === "/index.html") {
    send(res, 308, { Location: `/${url.search}` }, "");
    return;
  }
  if (EXACT_REDIRECTS.has(url.pathname)) {
    send(res, 308, { Location: EXACT_REDIRECTS.get(url.pathname) + url.search, "Cache-Control": "public, max-age=0, must-revalidate" }, "");
    return;
  }
  const hubSlug = hubSlugFromPathname(url.pathname);
  if (hubSlug && url.pathname.endsWith(".html")) {
    // Same target as vercel.json: the legacy hub file goes to the catalog filter.
    const location = hubSlug === "books" ? `/books${url.search}` : routes.categoryPath(hubSlug) + url.search;
    send(res, 308, { Location: location }, "");
    return;
  }
  if (/^\/api\/legacy-book-redirect\/?$/i.test(url.pathname)) {
    const location = seo.legacyNumericIdRedirectPath(url.search);
    if (!location) {
      send(res, 404, { "Content-Type": "text/plain; charset=utf-8" }, "not found");
      return;
    }
    send(res, 308, { Location: location, "Cache-Control": "public, max-age=0, must-revalidate" }, "");
    return;
  }
  if (/^\/api\/book-public\/?$/i.test(url.pathname) || /^\/book\/\d+\/?$/.test(url.pathname)) {
    const previewBook = previewBookForPath(url.pathname);
    if (previewBook) {
      sendPreviewBook(req, res, previewBook);
      return;
    }
    const handler = require(path.join(root, "api/book-public.js"));
    Promise.resolve(handler({ url: req.url, method: req.method }, res)).catch(() => {
      send(res, 503, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }, "temporary failure");
    });
    return;
  }
  if (/^\/api\/volume-group-public\/?$/i.test(url.pathname) || /^\/(?:series|volume-group)\/[^/]+\/?$/.test(url.pathname)) {
    const handler = require(path.join(root, "api/volume-group-public.js"));
    Promise.resolve(handler({ url: req.url, method: req.method }, res)).catch(() => {
      send(res, 503, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }, "temporary failure");
    });
    return;
  }
  if (/^\/api\/category-listing\/?$/i.test(url.pathname) || (hubSlug && (sitemap.CATEGORY_HUB_SLUGS || []).indexOf(hubSlug) >= 0 && !url.pathname.endsWith(".html"))) {
    const handler = require(path.join(root, "api/category-listing.js"));
    Promise.resolve(handler({ url: req.url, method: req.method }, res)).catch(() => {
      send(res, 503, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, follow" }, "temporary failure");
    });
    return;
  }
  if (seo.isLegacyBookQueryPath(url.pathname)) {
    const location = seo.legacyNumericIdRedirectPath(url.search);
    if (location) {
      send(res, 308, { Location: location, "Cache-Control": "public, max-age=0, must-revalidate" }, "");
      return;
    }
  }
  if (url.pathname === "/sitemap-pages.xml") {
    // Same handler as the Vercel rewrite /sitemap-pages.xml -> /api/sitemap-pages.
    const handler = require(path.join(root, "api/sitemap-pages.js"));
    Promise.resolve(handler({ url: req.url, method: req.method }, res)).catch(() => {
      send(res, 503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }, "page sitemap unavailable");
    });
    return;
  }
  if (isSitemapPath(url.pathname)) {
    const build = url.pathname === "/sitemap.xml"
      ? sitemap.buildIndexSitemapXml()
      : sitemap.buildBooksSitemapXml(sitemapPageFromPath(url.pathname));
    build.then((xml) => {
      send(res, 200, { "Content-Type": "application/xml; charset=utf-8" }, xml);
    }).catch(() => {
      send(res, 502, { "Content-Type": "text/plain; charset=utf-8" }, "sitemap proxy failed");
    });
    return;
  }
  if (
    /^\/book\.html$/i.test(url.pathname)
    || /^\/book\/?$/i.test(url.pathname)
    || /^\/book\/[^/]+\/?$/.test(url.pathname)
  ) {
    const previewBook = previewBookForPath(url.pathname);
    if (previewBook) {
      sendPreviewBook(req, res, previewBook);
      return;
    }
    const handler = require(path.join(root, "api/book-public.js"));
    Promise.resolve(handler({ url: req.url, method: req.method }, res)).catch(() => {
      send(res, 503, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }, "temporary failure");
    });
    return;
  }
  // A name's own address (/author/<name>) uses the catalog page; an ID keeps the credit page.
  if (!routes.creditFromPath(url.pathname) && /^\/(author|translator|publisher)\/[^/]+\/?$/i.test(url.pathname)) {
    const absCredit = path.join(root, "credit-books.html");
    fs.readFile(absCredit, (err, data) => {
      if (err) {
        send(res, 404, { "Content-Type": "text/plain; charset=utf-8" }, "not found");
        return;
      }
      send(res, 200, { "Content-Type": "text/html; charset=utf-8" }, data);
    });
    return;
  }
  let rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
  // The clean addresses the Worker serves: /cart, /books/<category>, /search.
  const clean = routes.pageFile(url.pathname);
  if (clean && clean.endsWith(".html") && !url.pathname.endsWith(".html")) rel = clean;
  // Same as vercel.json and the Worker: /admin opens the new admin page, /admin the previous one.
  if (ADMIN_PAGES.has(url.pathname)) rel = ADMIN_PAGES.get(url.pathname);
  if (hubSlug && !url.pathname.endsWith(".html")) rel = `${hubSlug}.html`;
  rel = path.normalize(rel).replace(/^(\.\.[/\\])+/, "");
  const abs = path.join(root, rel);
  if (!abs.startsWith(root + path.sep) && abs !== root) {
    send(res, 403, { "Content-Type": "text/plain" }, "forbidden");
    return;
  }
  fs.readFile(abs, (err, data) => {
    if (err) {
      send(res, 404, { "Content-Type": "text/plain; charset=utf-8" }, "not found");
      return;
    }
    send(res, 200, Object.assign({ "Content-Type": TYPES[path.extname(abs)] || "application/octet-stream" }, cameraHeaders(abs), policyHeaders(abs)), data);
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`static preview http://127.0.0.1:${port}/`);
});
