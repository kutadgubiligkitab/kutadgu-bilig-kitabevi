"use strict";

const headers = require("./security-headers.js");
const cspReport = require("./csp-report.js");
const searchMiss = require("./search-miss.js");
const upload = require("./r2-cover-upload.js");
const coverRead = require("./r2-cover-read.js");
const reading = require("./reading-api.js");
const images = require("../kutadgu-image-storage.js");
const sitemap = require("../kutadgu-sitemap.js");
const categoryNav = require("../kutadgu-category-nav.js");
const sharedCartLinks = require("../kutadgu-shared-cart-links.js");
const visitCountry = require("./analytics-visit-country.js");
const verifiedVisits = require("./verified-visits.js");
const currency = require("./currency.js");
const shelfSsr = require("./shelf-ssr.js");
const memberVisit = require("./member-last-visit.js");
const routes = require("../kutadgu-routes.js");
const assetlinks = require("../.well-known/assetlinks.json");
const appleAppSiteAssociation = require("../.well-known/apple-app-site-association.json");

const APP_LINK_BODIES = Object.freeze({
  "/.well-known/assetlinks.json": JSON.stringify(assetlinks),
  "/.well-known/apple-app-site-association": JSON.stringify(appleAppSiteAssociation)
});

const PRODUCTION_HOSTS = Object.freeze([
  "kutadgubilik.com",
  "www.kutadgubilik.com"
]);

/* Old addresses are worked out in kutadgu-routes.js. This one only renames the previous admin address. */
const HTML_REDIRECTS = Object.freeze({
  // The previous admin address now leads to the admin page.
  "/admin-classic": "/admin"
});

const CLEAN_REWRITES = Object.freeze({
  "/about": "/about.html",
  "/account": "/account.html",
  "/book-staff": "/book-staff.html",
  "/books": "/books.html",
  "/cart": "/cart.html",
  "/delete-account": "/delete-account.html",
  "/favorites": "/favorites.html",
  "/feedback": "/feedback.html",
  "/my-books": "/my-books.html",
  "/order-info": "/order-info.html",
  "/privacy": "/privacy.html",
  "/returns": "/returns.html",
  "/scan": "/scan.html",
  // The admin address opens the admin page (admin-new.html).
  "/admin": "/admin-new.html",
  "/admin.html": "/admin-new.html"
});

const CATEGORY_SLUGS = new Set(sitemap.CATEGORY_HUB_SLUGS);

/* A moved address is permanent, but browsers ask again after a day, so a mistake can still be put right. */
const MOVED_CACHE_CONTROL = "public, max-age=86400";
const SITE_ORIGIN = "https://www.kutadgubilik.com";
const SITE_NAME = "قۇتادغۇبىلىك كىتابخانىسى";
const SUPABASE_URL = "https://fxlojnqwyojqjskfggmh.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_lqxWeLH9m7hGbPMUfVY0pA_bdcK-PzE";

function normalizeHost(hostname) {
  return String(hostname || "")
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "");
}

function isProductionHostname(hostname) {
  return PRODUCTION_HOSTS.indexOf(normalizeHost(hostname)) !== -1;
}

function hasDotSegment(pathname) {
  return String(pathname || "")
    .split("/")
    .some((part) => part.startsWith("."));
}

function posthogUpstream(pathname, search) {
  const path = String(pathname || "");
  const query = String(search || "");
  if (path.startsWith("/kbg/static/")) {
    return "https://eu-assets.i.posthog.com/static/" + path.slice("/kbg/static/".length) + query;
  }
  if (path.startsWith("/kbg/array/")) {
    return "https://eu-assets.i.posthog.com/array/" + path.slice("/kbg/array/".length) + query;
  }
  if (path === "/kbg" || path.startsWith("/kbg/")) {
    const rest = path === "/kbg" ? "" : path.slice("/kbg/".length);
    return "https://eu.i.posthog.com/" + rest + query;
  }
  return "";
}

function classifyPath(pathname, search) {
  const path = String(pathname || "");
  const query = String(search || "");
  if (Object.prototype.hasOwnProperty.call(APP_LINK_BODIES, path)) return { kind: "app-link", file: path };
  if (hasDotSegment(path)) return { kind: "deny" };
  const posthog = posthogUpstream(path, query);
  if (posthog) return { kind: "posthog", upstream: posthog };
  if (path === "/api/ai-search") return { kind: "ai-search" };
  if (path === headers.REPORT_PATH) return { kind: "csp-report" };
  if (path === "/api/search-miss") return { kind: "search-miss" };
  if (path === "/api/reading" || path.startsWith("/api/reading/")) return { kind: "reading" };
  if (path === "/reading-preview-harness" || path.startsWith("/reading-preview-harness/")) return { kind: "reading-harness" };
  if (/^\/read\/[^/]+\/?$/.test(path)) return { kind: "reading-share" };
  if (/^\/post\/[^/]+\/?$/.test(path)) return { kind: "post-share" };
  if (path === "/api/r2-cover-upload") return { kind: "r2-upload" };
  if (path === "/api/r2-hero-delete") return { kind: "r2-hero-delete" };
  if (path === "/api/r2-series-cover-delete") return { kind: "r2-series-cover-delete" };
  if (path === "/__r2" || path.startsWith("/__r2/")) return { kind: "r2-read" };
  if (path === "/sitemap-pages.xml" || path === "/api/sitemap-pages") return { kind: "sitemap-pages" };
  if (path === "/sitemap.xml" || path === "/api/sitemap-index") return { kind: "sitemap-index" };
  if (path === "/sitemap-books.xml" || path === "/api/sitemap-books") {
    const page = path === "/api/sitemap-books" ? pageFromSearch(query) : "1";
    return { kind: "sitemap-books", page };
  }
  const paged = path.match(/^\/sitemap-books-(\d+)\.xml$/);
  if (paged) return { kind: "sitemap-books", page: paged[1] };
  if (Object.prototype.hasOwnProperty.call(HTML_REDIRECTS, path)) {
    const target = HTML_REDIRECTS[path];
    const extra = query && query.length > 1 ? (target.indexOf("?") === -1 ? query : "&" + query.slice(1)) : "";
    return { kind: "redirect", location: target + extra };
  }
  const moved = routes.legacyRedirect(path, query);
  if (moved && moved.location) return { kind: "moved", location: moved.location };
  if (moved) return Object.assign({ kind: "credit-moved" }, moved);
  if (isLegacyBookQuery(path, query)) return { kind: "legacy-redirect" };
  const volumeGroup = path.match(/^\/(?:series|volume-group)\/([^/]+)\/?$/i);
  if (volumeGroup) return { kind: "volume-group", slug: volumeGroup[1] };
  if (
    path === "/api/book-public"
    || path === "/book"
    || path === "/book.html"
    || /^\/book\/[^/]+$/.test(path)
  ) {
    return { kind: "book" };
  }
  const catalogCategory = routes.pathCategory(path);
  if (catalogCategory) return { kind: "catalog-category", slug: routes.categorySlug(catalogCategory) };
  const credit = routes.creditFromPath(path);
  if (credit) return { kind: "credit", role: credit.role, slug: credit.slug };
  if (path === "/search") return { kind: "search" };
  if (path === "/api/category-listing") return { kind: "category" };
  const slug = path.charAt(0) === "/" ? path.slice(1) : path;
  if (slug && CATEGORY_SLUGS.has(slug)) return { kind: "category", slug };
  if (Object.prototype.hasOwnProperty.call(CLEAN_REWRITES, path)) {
    return { kind: "rewrite", file: CLEAN_REWRITES[path] };
  }
  if (/^\/(author|translator|publisher)\/[^/]+\/?$/.test(path)) {
    return { kind: "rewrite", file: "/credit-books.html" };
  }
  const shortPage = sharedCartLinks.SHORT_PAGE_RE.exec(path);
  if (shortPage) return { kind: "shared-cart-page", code: shortPage[1] };
  if (path === "/api/shared-cart") return { kind: "shared-cart-create" };
  if (path === "/api/analytics-event") return { kind: "analytics-event" };
  if (path === "/api/currency") return { kind: "currency" };
  if (path === "/api/visit-config") return { kind: "visit-config" };
  if (path === "/api/visit-proof") return { kind: "visit-proof" };
  if (path === "/api/visit-count") return { kind: "visit-count" };
  if (path === "/api/member-visit") return { kind: "member-visit" };
  const shortRead = sharedCartLinks.READ_PATH_RE.exec(path);
  if (shortRead) return { kind: "shared-cart-read", code: shortRead[1] };
  return { kind: "asset", file: path === "/" ? "/index.html" : path };
}

function pageFromSearch(search) {
  try {
    return new URLSearchParams(String(search || "")).get("page") || "1";
  } catch (err) {
    return "1";
  }
}

function isLegacyBookQuery(pathname, search) {
  if (pathname !== "/book" && pathname !== "/book.html" && pathname !== "/api/legacy-book-redirect") {
    return false;
  }
  try {
    return /^\d+$/.test(String(new URLSearchParams(search || "").get("id") || "").trim());
  } catch (err) {
    return false;
  }
}

function hostOf(request) {
  try {
    return new URL(request.url).hostname;
  } catch (err) {
    return "";
  }
}

function applyHeaders(headerList, env, cacheControl, hostname, filePath) {
  const out = new Headers(headerList || {});
  if (cacheControl) out.set("Cache-Control", cacheControl);
  headers.applySecurity(out, env, hostname, filePath);
  return out;
}

function textResponse(status, body, env, headerList, cacheControl, hostname) {
  const out = applyHeaders(headerList, env, cacheControl, hostname);
  return new Response(body, { status, headers: out });
}

function emptyHead(response) {
  if (!response) return response;
  return new Response(null, { status: response.status, headers: response.headers });
}

async function readAsset(request, env, deps, filePath) {
  if (deps && typeof deps.readAsset === "function") return deps.readAsset(filePath);
  const url = new URL(request.url);
  const target = new URL(filePath, url.origin);
  return env.ASSETS.fetch(new Request(target.toString(), { method: "GET" }));
}

function previewPageSource(request, env) {
  const url = new URL(request.url);
  return {
    r2ReadEnabled: env && env.KUTADGU_R2_READ_ENABLED,
    hostMode: env && env.KUTADGU_HOST_MODE,
    hostname: url.hostname,
    origin: url.origin,
    pathname: url.pathname
  };
}

function decoratePreviewHtml(body, request, env) {
  const source = previewPageSource(request, env);
  return images.injectPreviewBoot(images.rewritePreviewHtmlImages(body, source), source);
}

async function finishAsset(request, env, deps, filePath, statusOverride, transform) {
  const method = String(request.method || "GET").toUpperCase();
  const asset = await readAsset(request, env, deps, filePath);
  const status = statusOverride || asset.status;
  if (status === 404 && filePath !== "/404.html") {
    return finishAsset(request, env, deps, "/404.html", 404);
  }
  const outHeaders = applyHeaders(asset.headers, env, headers.cacheControlForPath(filePath), hostOf(request), filePath);
  if (!outHeaders.get("Content-Type") && /\.html$/i.test(filePath)) {
    outHeaders.set("Content-Type", "text/html; charset=utf-8");
  }
  if (!outHeaders.get("Content-Type") && /\.ico$/i.test(filePath)) {
    outHeaders.set("Content-Type", "image/x-icon");
  }
  const htmlFile = /\.html$/i.test(filePath);
  if (method !== "HEAD" && htmlFile) {
    let html = await asset.text();
    if (status === 200 && transform) {
      html = transform(html);
      /* The text no longer matches the stored file, so it must not be kept or compared as that file. */
      outHeaders.delete("etag");
      outHeaders.set("Cache-Control", "no-cache");
    }
    if (status === 200 && filePath === "/index.html") {
      try {
        const directory = await deps.listing.fetchPublicCategoryDirectory(deps.fetchImpl);
        if (directory && directory.status === 200) {
          html = categoryNav.applyDirectoryDocument(html, directory.body);
        }
      } catch (err) {} // Keep the storefront usable if the public directory is unavailable.
    }
    if (status === 200 && (filePath === "/books.html" || filePath === "/index.html")) {
      /* First books written into the page (60 s edge copy of the data, lira prices only); unchanged page on any failure. */
      const here = new URL(request.url);
      if (!here.search && (here.pathname === "/" || here.pathname === "/books" || here.pathname === "/books.html" || here.pathname === "/index.html")) {
        const before = html;
        html = await shelfSsr.render(filePath === "/books.html" ? "books" : "home", html, request, deps);
        if (html !== before) {
          /* The page text now depends on the data: browsers must ask again every visit, and it varies by phone or desktop. */
          outHeaders.delete("etag");
          outHeaders.set("Cache-Control", "no-cache");
          outHeaders.set("Vary", "Sec-CH-UA-Mobile, User-Agent");
        }
      }
    }
    const decorated = decoratePreviewHtml(html, request, env);
    if (decorated !== undefined) {
      outHeaders.delete("content-length");
      return new Response(decorated, {
        status: status === 404 ? 404 : asset.status,
        headers: outHeaders
      });
    }
  }
  return new Response(method === "HEAD" ? null : asset.body, {
    status: status === 404 ? 404 : asset.status,
    headers: outHeaders
  });
}

async function brandedNotFound(request, env, deps) {
  const missing = await finishAsset(request, env, deps, "/404.html", 404);
  const outHeaders = new Headers(missing.headers);
  outHeaders.set("Cache-Control", "no-store");
  return new Response(missing.body, { status: 404, headers: outHeaders });
}

async function handleBook(request, env, deps) {
  const method = String(request.method || "GET").toUpperCase();
  const publicBook = deps.publicBook;
  const url = new URL(request.url);
  const req = { url: url.pathname + url.search, method };
  const id = publicBook.parseNumericBookId(req);
  if (!id) {
    return textResponse(404, method === "HEAD" ? null : publicBook.missingBookHtml(), env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  const result = await publicBook.lookupPublicNumericBook(id, { fetchImpl: deps.fetchImpl });
  if (result.outcome === "found") {
    const shell = await readAsset(request, env, deps, "/book-shell.html");
    if (!shell || shell.status !== 200) {
      return textResponse(503, method === "HEAD" ? null : publicBook.lookupFailureHtml(), env, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      }, undefined, hostOf(request));
    }
    const template = await shell.text();
    if (typeof publicBook.ensureCoverAvailability === "function") {
      await publicBook.ensureCoverAvailability({
        bucket: env && env.COVERS,
        sourceUrl: result.book && (result.book.image_url || result.book.image),
        fetchImpl: deps.fetchImpl,
        now: Date.now()
      });
    }
    const html = decoratePreviewHtml(publicBook.applyFoundPublicBookHead(template, id, result.book), request, env);
    return textResponse(200, method === "HEAD" ? null : html, env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate"
    }, undefined, hostOf(request));
  }
  if (result.outcome === "missing" || result.outcome === "invalid") {
    return textResponse(404, method === "HEAD" ? null : publicBook.missingBookHtml(), env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  return textResponse(503, method === "HEAD" ? null : publicBook.lookupFailureHtml(), env, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store"
  }, undefined, hostOf(request));
}

async function handleVolumeGroup(request, env, deps, route) {
  const method = String(request.method || "GET").toUpperCase();
  const groups = deps.publicVolumeGroup;
  const publicBook = deps.publicBook;
  if (String(env && env.MULTI_VOLUME_BOOKS_ENABLED || "") !== "true" || !groups) {
    return textResponse(404, method === "HEAD" ? null : publicBook.missingBookHtml(), env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  const slug = groups.validSlug(route && route.slug);
  if (!slug) {
    return textResponse(404, method === "HEAD" ? null : publicBook.missingBookHtml(), env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  const result = await groups.lookupPublicVolumeGroup(slug, { fetchImpl: deps.fetchImpl });
  if (result.outcome === "found") {
    const url = new URL(request.url);
    const canonicalPath = groups.groupPath(result.group);
    const apex = images.hostMode(env) === "production" && normalizeHost(url.hostname) === "kutadgubilik.com";
    if (url.pathname !== canonicalPath || apex || url.protocol !== "https:" && images.hostMode(env) === "production") {
      const published = !!result.group.public_slug;
      return textResponse(published ? 301 : 302, null, env, {
        Location: (apex || images.hostMode(env) === "production" ? "https://www.kutadgubilik.com" : "") + canonicalPath + url.search,
        "Cache-Control": published ? "public, max-age=300" : "no-store"
      }, undefined, hostOf(request));
    }
    const bookResult = await publicBook.lookupPublicNumericBook(result.group.representative_book_id, { fetchImpl: deps.fetchImpl });
    if (bookResult.outcome === "found") {
      const shell = await readAsset(request, env, deps, "/book-shell.html");
      if (shell && shell.status === 200) {
        const template = await shell.text();
        if (typeof publicBook.ensureCoverAvailability === "function") {
          await publicBook.ensureCoverAvailability({
            bucket: env && env.COVERS,
            sourceUrl: bookResult.book && (bookResult.book.image_url || bookResult.book.image),
            fetchImpl: deps.fetchImpl,
            now: Date.now()
          });
        }
        const html = decoratePreviewHtml(groups.applyGroupDocument(template, result.group, bookResult.book), request, env);
        return textResponse(200, method === "HEAD" ? null : html, env, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate"
        }, undefined, hostOf(request));
      }
    }
  }
  if (result.outcome === "error") {
    return textResponse(503, method === "HEAD" ? null : publicBook.lookupFailureHtml(), env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, follow"
    }, undefined, hostOf(request));
  }
  return textResponse(404, method === "HEAD" ? null : publicBook.missingBookHtml(), env, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, s-maxage=60"
  }, undefined, hostOf(request));
}

async function categoryRedirect(request, env, deps, slug) {
  const listing = deps.listing;
  if (!listing || typeof listing.fetchPublicCategoryDirectory !== "function") return null;
  let directory;
  try {
    directory = await listing.fetchPublicCategoryDirectory(deps.fetchImpl);
  } catch (err) {
    return null;
  }
  if (!directory || directory.status !== 200 || !directory.body) return null;
  const redirect = (directory.body.redirects || []).find((row) => row && row.slug === slug);
  if (!redirect || !redirect.target_slug) return null;
  const url = new URL(request.url);
  return textResponse(301, null, env, {
    Location: routes.categoryPath(redirect.target_slug) + url.search,
    "Cache-Control": MOVED_CACHE_CONTROL
  }, undefined, hostOf(request));
}


function directCategory(directory, slug) {
  const body = directory && directory.body;
  if (!body) return null;
  const rows = Array.isArray(body.direct) ? body.direct : (Array.isArray(body.categories) ? body.categories : []);
  return rows.find((row) => row && row.slug === slug) || null;
}

async function handleDynamicCategory(request, env, deps, slug) {
  const method = String(request.method || "GET").toUpperCase();
  const listing = deps.listing;
  let directory;
  try {
    directory = await listing.fetchPublicCategoryDirectory(deps.fetchImpl);
  } catch (err) {
    directory = null;
  }
  if (!directory || directory.status !== 200 || !directory.body) {
    return textResponse(503, method === "HEAD" ? null : listing.failureDocument(""), env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, follow"
    }, undefined, hostOf(request));
  }
  const redirect = await categoryRedirect(request, env, deps, slug);
  if (redirect) return redirect;
  const category = directCategory(directory, slug);
  if (!category) return brandedNotFound(request, env, deps);
  // A category's own address is /books/<name>, including admin-created categories.
  return textResponse(301, null, env, {
    Location: routes.categoryPath(category.source || slug),
    "Cache-Control": MOVED_CACHE_CONTROL
  }, undefined, hostOf(request));
}

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/* Gives the shared catalog page the title, address and share preview of the page being asked for. */
function applyPageHead(html, page) {
  let out = String(html || "");
  const content = (name, value) => {
    out = out.replace(new RegExp('(<meta (?:name|property)="' + name + '" content=")[^"]*(")', "i"), (all, before, after) => before + escapeHtml(value) + after);
  };
  if (page.title) {
    const full = page.title + " - " + SITE_NAME;
    out = out.replace(/<title>[^<]*<\/title>/i, () => "<title>" + escapeHtml(full) + "</title>");
    content("og:title", full);
    content("twitter:title", full);
    out = out.replace(/(<h1 class="kt-cat-title" id="catTitle">)[^<]*(<\/h1>)/i, (all, before, after) => before + escapeHtml(page.title) + after);
  }
  if (page.description) {
    content("description", page.description);
    content("og:description", page.description);
    content("twitter:description", page.description);
  }
  if (page.url) {
    content("og:url", page.url);
    out = out.replace(/(<link rel="canonical" href=")[^"]*(")/i, (all, before, after) => before + escapeHtml(page.url) + after);
  }
  /* The structured data in the file describes «all books», not this page. */
  if (page.title) out = out.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>\s*/i, "");
  const extra = (page.noindex ? '<meta name="robots" content="noindex, follow">' : "") + (page.meta || "");
  return extra ? out.replace(/<\/head>/i, () => extra + "\n</head>") : out;
}

/* /books/<name> */
async function handleCatalogCategory(request, env, deps, slug) {
  const listing = deps.listing;
  let directory = null;
  try {
    directory = await listing.fetchPublicCategoryDirectory(deps.fetchImpl);
  } catch (err) {
    directory = null;
  }
  let label = "";
  if (directory && directory.status === 200 && directory.body) {
    const redirect = await categoryRedirect(request, env, deps, slug);
    if (redirect) return redirect;
    const category = directCategory(directory, slug);
    if (!category && routes.CATEGORY_NAMES.indexOf(slug) === -1) return brandedNotFound(request, env, deps);
    label = (category && category.label) || (listing.CATEGORY_LABELS && listing.CATEGORY_LABELS[slug]) || "";
  }
  return finishAsset(request, env, deps, "/books.html", undefined, label ? (html) => applyPageHead(html, {
    title: label,
    description: "قۇتادغۇبىلىك كىتابخانىسىدىكى «" + label + "» تۈرىدىكى كىتابلار.",
    url: SITE_ORIGIN + "/books/" + slug
  }) : null);
}

/* A public read function; { ok: false } when it cannot be asked just now. */
async function publicRpc(deps, name, args) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await (deps.fetchImpl || fetch)(SUPABASE_URL + "/rest/v1/rpc/" + name, {
      method: "POST",
      signal: controller.signal,
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + SUPABASE_ANON_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(args)
    });
    if (!response || !response.ok) return { ok: false };
    return { ok: true, body: await response.json() };
  } catch (err) {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/* /author/<name>, /translator/<name>, /publisher/<name> */
async function handleCredit(request, env, deps, route) {
  const found = await publicRpc(deps, "find_public_credit", { p_slug: route.slug });
  if (found.ok && !(found.body && found.body.name)) return brandedNotFound(request, env, deps);
  return finishAsset(request, env, deps, "/books.html", undefined, (html) => {
    if (!found.ok) return applyPageHead(html, { noindex: true });
    const name = found.body.name;
    return applyPageHead(html, {
      title: name + " نىڭ كىتابلىرى",
      description: "قۇتادغۇبىلىك كىتابخانىسىدىكى " + name + " نىڭ كىتابلىرى.",
      url: SITE_ORIGIN + routes.creditPath(route.role, route.slug),
      meta: '<meta name="kutadgu-credit" data-role="' + route.role + '" data-slug="' + route.slug + '" content="' + escapeHtml(name) + '">'
    });
  });
}

/* An old author link (?author=<name> or /author/<id>): look the name up, then move. */
async function handleCreditMoved(request, env, deps, route) {
  const to = (location) => textResponse(301, null, env, {
    Location: location,
    "Cache-Control": MOVED_CACHE_CONTROL
  }, undefined, hostOf(request));
  if (route.id) {
    const found = await publicRpc(deps, "find_public_credit", { p_id: route.id });
    if (!found.ok) return finishAsset(request, env, deps, "/credit-books.html");
    const path = found.body && routes.creditPath(route.role, found.body.slug);
    return to((path || "/books") + route.rest);
  }
  const found = await publicRpc(deps, "find_public_credit_slugs", { p_names: [route.name] });
  if (!found.ok) return finishAsset(request, env, deps, "/books.html");
  const path = found.body && routes.creditPath(route.role, found.body[route.name]);
  if (path) return to(path + route.rest);
  /* No single person by that name (for example two names written together): search for it instead. */
  const params = new URLSearchParams(route.rest);
  if (!params.get("q")) params.set("q", route.name);
  return to("/search?" + params.toString());
}

async function handleCategory(request, env, deps, route) {
  const method = String(request.method || "GET").toUpperCase();
  const listing = deps.listing;
  const url = new URL(request.url);
  const req = { url: url.pathname + url.search, method };
  const slug = route.slug || listing.parseCategorySlug(req);
  const redirect = slug ? await categoryRedirect(request, env, deps, slug) : null;
  if (redirect) return redirect;
  if (!slug) {
    return textResponse(404, method === "HEAD" ? null : listing.failureDocument(""), env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": listing.FAILURE_CACHE_CONTROL,
      "X-Robots-Tag": "noindex, follow"
    }, undefined, hostOf(request));
  }
  const templateResponse = await readAsset(request, env, deps, "/" + listing.CATALOG_TEMPLATE);
  const template = templateResponse && templateResponse.status === 200 ? await templateResponse.text() : "";
  if (!template) {
    return textResponse(503, method === "HEAD" ? null : listing.failureDocument(""), env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": listing.FAILURE_CACHE_CONTROL,
      "X-Robots-Tag": "noindex, follow"
    }, undefined, hostOf(request));
  }
  let category = null;
  try {
    const directory = await listing.fetchPublicCategoryDirectory(deps.fetchImpl);
    if (directory && directory.status === 200 && directory.body) category = directCategory(directory, slug);
  } catch (err) {
    category = null;
  }
  try {
    const books = await listing.loadCategoryBooks(slug, {
      fetchImpl: deps.fetchImpl,
      env,
      sources: category && category.source ? [category.source] : undefined
    });
    const html = decoratePreviewHtml(listing.applyCategoryDocument(template, slug, books, category), request, env);
    return textResponse(200, method === "HEAD" ? null : html, env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": listing.SUCCESS_CACHE_CONTROL
    }, undefined, hostOf(request));
  } catch (err) {
    return textResponse(503, method === "HEAD" ? null : listing.failureDocument(template), env, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": listing.FAILURE_CACHE_CONTROL,
      "X-Robots-Tag": "noindex, follow"
    }, undefined, hostOf(request));
  }
}

async function handleSitemap(request, env, deps, route) {
  const method = String(request.method || "GET").toUpperCase();
  try {
    const xml = route.kind === "sitemap-index"
      ? await deps.sitemap.buildIndexSitemapXml(deps.fetchImpl, { env })
      : route.kind === "sitemap-pages"
        ? await deps.sitemap.buildPagesSitemapXml(deps.fetchImpl)
        : await deps.sitemap.buildBooksSitemapXml(route.page, deps.fetchImpl, { env });
    return textResponse(200, method === "HEAD" ? null : xml, env, {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400"
    }, undefined, hostOf(request));
  } catch (err) {
    const message = route.kind === "sitemap-index"
      ? "sitemap index unavailable"
      : route.kind === "sitemap-pages" ? "page sitemap unavailable" : "book sitemap unavailable";
    return textResponse(503, method === "HEAD" ? null : message, env, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
}

async function handleLegacy(request, env, deps) {
  const url = new URL(request.url);
  const location = deps.seo.legacyNumericIdRedirectPath(url.search);
  if (!location) {
    return textResponse(404, null, env, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  return textResponse(301, null, env, {
    Location: location,
    "Cache-Control": MOVED_CACHE_CONTROL
  }, undefined, hostOf(request));
}

async function handleAi(request, env, deps) {
  const aiSearch = deps.aiSearch;
  const method = String(request.method || "GET").toUpperCase();
  const body = method === "GET" || method === "HEAD" ? "" : await request.text();
  const collected = { statusCode: 200, headers: {}, body: "" };
  const res = {
    headers: collected.headers,
    setHeader(key, value) { this.headers[String(key).toLowerCase()] = value; },
    end(payload) { collected.body = payload == null ? "" : String(payload); }
  };
  Object.defineProperty(res, "statusCode", {
    get() { return collected.statusCode; },
    set(value) { collected.statusCode = value; }
  });
  await aiSearch.handleAiSearch({ method, body, url: new URL(request.url).pathname }, res, {
    env,
    fetchImpl: deps.fetchImpl
  });
  const out = new Headers();
  Object.keys(collected.headers).forEach((key) => out.set(key, collected.headers[key]));
  headers.applySecurity(out, env, hostOf(request));
  return new Response(method === "HEAD" ? null : collected.body, {
    status: collected.statusCode || 200,
    headers: out
  });
}

async function handleSharedCartApiRoute(request, env, deps) {
  const method = String(request.method || "GET").toUpperCase();
  const pathname = new URL(request.url).pathname;
  let body = "";
  if (method === "POST" && pathname === "/api/shared-cart") {
    const limited = await sharedCartLinks.readBoundedCreateBody(request);
    if (!limited.ok) {
      return textResponse(limited.status || 413, JSON.stringify({ ok: false, error: "invalid" }), env, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      }, undefined, hostOf(request));
    }
    body = limited.body;
  }
  const result = await sharedCartLinks.handleSharedCartApi({
    method,
    pathname,
    body,
    authorization: request.headers && request.headers.get ? (request.headers.get("authorization") || "") : "",
    env,
    fetchImpl: deps && deps.fetchImpl
  });
  return textResponse(result.status, method === "HEAD" ? null : JSON.stringify(result.body), env, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  }, undefined, hostOf(request));
}

async function handleSharedCartPage(request, env, deps) {
  const method = String(request.method || "GET").toUpperCase();
  const asset = await readAsset(request, env, deps, "/cart.html");
  if (!asset || asset.status !== 200 || typeof asset.text !== "function") {
    return textResponse(503, method === "HEAD" ? null : "cart unavailable", env, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  let html = await asset.text();
  if (!/<base\b/i.test(html)) {
    html = html.replace(/<head\b[^>]*>/i, (open) => open + '<base href="/">');
  }
  const decorated = decoratePreviewHtml(html, request, env);
  if (decorated !== undefined) html = decorated;
  return textResponse(200, method === "HEAD" ? null : html, env, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, follow"
  }, undefined, hostOf(request));
}

async function handlePosthog(request, env, deps, route) {
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "POST" && method !== "HEAD") {
    return textResponse(405, method === "HEAD" ? null : "method not allowed", env, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  const fetchImpl = deps.fetchImpl || fetch;
  const init = { method, headers: {} };
  const contentType = request.headers.get("content-type");
  if (contentType) init.headers["Content-Type"] = contentType;
  if (method === "POST") init.body = await request.arrayBuffer();
  let upstream;
  try {
    upstream = await fetchImpl(route.upstream, init);
  } catch (err) {
    return textResponse(502, method === "HEAD" ? null : "posthog proxy failed", env, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  const out = new Headers();
  const type = upstream.headers && upstream.headers.get && upstream.headers.get("content-type");
  if (type) out.set("Content-Type", type);
  headers.applySecurity(out, env, hostOf(request));
  return new Response(method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: out
  });
}

/* The browser reports what the security policy blocked. Only the live site counts it, in Workers Analytics Engine
 * (not in the database). scripts/csp-report-counts.sh reads the daily counts. */
async function handleCspReport(request, env) {
  const dataset = env && env.CSP_REPORTS;
  const save = !dataset || images.hostMode(env) !== "production" ? null : (found) => {
    dataset.writeDataPoint({ blobs: [found.directive, found.blocked, found.page], indexes: [found.directive] });
  };
  const result = await cspReport.receive(request, save);
  const out = applyHeaders(result.headers, env, "", hostOf(request));
  return new Response(null, { status: result.status, headers: out });
}

function appLinkResponse(request, env, route) {
  const method = String(request.method || "GET").toUpperCase();
  const body = APP_LINK_BODIES[route.file] || "";
  return textResponse(200, method === "HEAD" ? null : body, env, {
    "Content-Type": "application/json",
    "Cache-Control": "public, max-age=3600"
  }, undefined, hostOf(request));
}

function methodAllowed(kind, method) {
  if (kind === "shared-cart-create" || kind === "analytics-event" || kind === "member-visit" || kind === "visit-proof" || kind === "visit-count" || kind === "csp-report" || kind === "search-miss") {
    return method === "POST";
  }
  if (kind === "visit-config") return method === "GET" || method === "HEAD";
  if (kind === "reading-harness") return method === "GET" || method === "HEAD";
  if (kind === "reading-share") return method === "GET" || method === "HEAD";
  if (kind === "post-share") return method === "GET" || method === "HEAD";
  if (kind === "reading") return method === "GET" || method === "HEAD" || method === "POST" || method === "PUT";
  if (kind === "shared-cart-read" || kind === "shared-cart-page" || kind === "app-link") return method === "GET" || method === "HEAD";
  if (kind === "redirect" || kind === "moved" || kind === "legacy-redirect" || kind === "ai-search" || kind === "r2-upload" || kind === "r2-hero-delete" || kind === "r2-series-cover-delete") {
    return true;
  }
  if (kind === "posthog") return method === "GET" || method === "POST" || method === "HEAD";
  return method === "GET" || method === "HEAD";
}

async function dispatch(request, env, deps) {
  const source = deps || {};
  const url = new URL(request.url);
  const method = String(request.method || "GET").toUpperCase();
  if (images.requestRefused(url.hostname, env)) {
    const message = images.hostMode(env) === "production"
      ? "production worker does not serve this host"
      : "preview worker does not serve the production host";
    return textResponse(421, message, env, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  // Phones check the app link files on the bare domain as well, and they do not follow a redirect there.
  const kind = classifyPath(url.pathname, url.search).kind;
  if (images.hostMode(env) === "production" && normalizeHost(url.hostname) === "kutadgubilik.com" && kind !== "volume-group" && kind !== "app-link") {
    return textResponse(308, null, env, {
      Location: "https://www.kutadgubilik.com" + url.pathname + url.search,
      "Cache-Control": "public, max-age=0, must-revalidate"
    }, undefined, url.hostname);
  }
  const route = classifyPath(url.pathname, url.search);
  if (!methodAllowed(route.kind, method)) {
    return textResponse(405, method === "HEAD" ? null : "method not allowed", env, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  if (route.kind === "deny") {
    return textResponse(404, method === "HEAD" ? null : "not found", env, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    }, undefined, hostOf(request));
  }
  if (route.kind === "redirect") {
    return textResponse(308, null, env, {
      Location: route.location,
      "Cache-Control": "public, max-age=0, must-revalidate"
    }, undefined, hostOf(request));
  }
  if (route.kind === "moved") {
    return textResponse(301, null, env, {
      Location: route.location,
      "Cache-Control": MOVED_CACHE_CONTROL
    }, undefined, hostOf(request));
  }
  if (route.kind === "credit-moved") return handleCreditMoved(request, env, source, route);
  if (route.kind === "credit") return handleCredit(request, env, source, route);
  if (route.kind === "catalog-category") return handleCatalogCategory(request, env, source, route.slug);
  if (route.kind === "search") {
    return finishAsset(request, env, source, "/books.html", undefined, (html) => applyPageHead(html, { noindex: true }));
  }
  if (route.kind === "legacy-redirect") return handleLegacy(request, env, source);
  if (route.kind === "posthog") return handlePosthog(request, env, source, route);
  if (route.kind === "ai-search") return handleAi(request, env, source);
  if (route.kind === "csp-report") return handleCspReport(request, env);
  if (route.kind === "search-miss") {
    const result = await searchMiss.handle(request, env, source);
    return new Response(null, { status: result.status, headers: applyHeaders(result.headers, env, "", hostOf(request)) });
  }
  if (route.kind === "r2-upload" || route.kind === "r2-hero-delete" || route.kind === "r2-series-cover-delete") {
    const result = route.kind === "r2-hero-delete"
      ? await upload.handleR2HeroDelete(request, env, source)
      : route.kind === "r2-series-cover-delete"
        ? await upload.handleR2SeriesCoverDelete(request, env, source)
        : await upload.handleR2CoverUpload(request, env, source);
    const out = applyHeaders(result.headers, env, "", hostOf(request));
    return new Response(method === "HEAD" ? null : result.body, { status: result.status, headers: out });
  }
  if (route.kind === "reading-harness") {
    // A browser test harness for the real reader, served ONLY by a Worker that holds the preview key (the isolated reading preview).
    const result = await reading.handleHarness(request, env);
    return new Response(method === "HEAD" ? null : result.body, { status: result.status, headers: result.headers });
  }
  if (route.kind === "reading-share" || route.kind === "post-share") {
    // Shared pages get the same security headers as every other page; their own caching and robot rules stay.
    const result = route.kind === "reading-share"
      ? await reading.handleShare(request, env, source)
      : await reading.handlePostShare(request, env, source);
    const out = applyHeaders(result.headers, env, "", hostOf(request));
    return new Response(method === "HEAD" ? null : result.body, { status: result.status, headers: out });
  }
  if (route.kind === "reading") {
    const result = await reading.handleReading(request, env, source);
    return new Response(method === "HEAD" ? null : result.body, { status: result.status, headers: result.headers });
  }
  if (route.kind === "r2-read") {
    const result = await coverRead.handleR2CoverRead(request, env, {
      releaseCover: (key) => reading.releaseCover(env, request, key, { fetchImpl: deps.fetchImpl })
    });
    return new Response(method === "HEAD" ? null : result.body, { status: result.status, headers: result.headers });
  }
  if (route.kind === "sitemap-index" || route.kind === "sitemap-books" || route.kind === "sitemap-pages") {
    return handleSitemap(request, env, source, route);
  }
  if (route.kind === "shared-cart-create" || route.kind === "shared-cart-read") {
    return handleSharedCartApiRoute(request, env, source);
  }
  if (route.kind === "analytics-event") {
    const identity = await verifiedVisits.readIdentity(request, env, Math.floor(Date.now() / 1000));
    const visitorId = identity && identity.current ? identity.id : null;
    const result = await visitCountry.handleAnalyticsEvent(request, env, source, visitorId);
    if (result.attestationOutage) await verifiedVisits.noteActionOutage(env, source);
    const payload = method === "HEAD" || result.status === 204 ? null : result.body;
    return textResponse(result.status, payload, env, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "private, no-store"
    }, undefined, hostOf(request));
  }
  if (route.kind === "visit-config" || route.kind === "visit-proof" || route.kind === "visit-count") {
    const result = route.kind === "visit-config"
      ? await verifiedVisits.handleVisitConfig(request, env)
      : route.kind === "visit-proof"
        ? await verifiedVisits.handleVisitProof(request, env, source)
        : await verifiedVisits.handleVisitCount(request, env, source);
    const headerList = Object.assign({}, result.headers || {});
    return textResponse(result.status, method === "HEAD" ? null : result.body, env, headerList, undefined, hostOf(request));
  }
  if (route.kind === "currency") {
    const result = await currency.handleRequest(request, env, Date.now());
    return textResponse(result.status, method === "HEAD" ? null : result.body, env, Object.assign({}, result.headers), undefined, hostOf(request));
  }
  if (route.kind === "member-visit") {
    const result = await memberVisit.handleMemberVisit(request, env, source);
    const payload = result.status === 204 ? null : result.body;
    return textResponse(result.status, payload, env, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "private, no-store"
    }, undefined, hostOf(request));
  }
  if (route.kind === "shared-cart-page") return handleSharedCartPage(request, env, source);
  if (route.kind === "app-link") return appLinkResponse(request, env, route);
  if (route.kind === "volume-group") return handleVolumeGroup(request, env, source, route);
  if (route.kind === "book") return handleBook(request, env, source);
  if (route.kind === "category") return handleCategory(request, env, source, route);
  if (route.kind === "rewrite") return finishAsset(request, env, source, route.file);
  const dynamicSlug = /^\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(route.file || ""))
    ? String(route.file).slice(1)
    : "";
  if (route.kind === "asset" && dynamicSlug && !CATEGORY_SLUGS.has(dynamicSlug)) {
    const asset = await readAsset(request, env, source, route.file);
    if (!asset || asset.status !== 200) return handleDynamicCategory(request, env, source, dynamicSlug);
  }
  return finishAsset(request, env, source, route.file);
}

module.exports = {
  PRODUCTION_HOSTS,
  HTML_REDIRECTS,
  CLEAN_REWRITES,
  normalizeHost,
  isProductionHostname,
  methodAllowed,
  posthogUpstream,
  classifyPath,
  dispatch,
  emptyHead
};
