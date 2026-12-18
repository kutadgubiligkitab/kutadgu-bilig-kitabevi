"use strict";

const fs = require("fs");
const path = require("path");
const sitemap = require("./kutadgu-sitemap.js");
const seo = require("./kutadgu-book-seo.js");
const safeUrl = require("./kutadgu-safe-url.js");
const stock = require("./kutadgu-stock.js");
const seriesRoutes = require("./kutadgu-series-routes.js");
const publicBook = require("./kutadgu-public-book.js");

const ROOT = typeof __dirname === "undefined" ? "" : __dirname;
const SUPABASE_URL = "https://fxlojnqwyojqjskfggmh.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_lqxWeLH9m7hGbPMUfVY0pA_bdcK-PzE";
const PAGE_SIZE = 1000;
const MAX_PAGES = 5;
const FETCH_TIMEOUT_MS = 8000;
const SUCCESS_CACHE_CONTROL = "public, max-age=0, s-maxage=300, stale-while-revalidate=600";
const FAILURE_CACHE_CONTROL = "no-store";

/* Literature children and the two related hubs whose nav parent is /adabiyat. */
const PARENT_SLUG = Object.freeze({
  romanlar: "adabiyat",
  "tarikhiy-romanlar": "adabiyat",
  sheirlar: "adabiyat",
  hekayiler: "adabiyat",
  dastanlar: "adabiyat",
  "dunya-edebiyati": "adabiyat",
  "adabiyat-roman": "adabiyat",
  "uyghur-adabiyati": "adabiyat"
});

const ADABIYAT_SOURCES = Object.freeze([
  "romanlar.html",
  "tarikhiy-romanlar.html",
  "sheirlar.html",
  "hekayiler.html",
  "dastanlar.html",
  "dunya-edebiyati.html"
]);

const CATEGORY_SELECT = [
  "id",
  "title",
  "author",
  "image_url",
  "price",
  "stock",
  "stock_status",
  "source",
  "is_active"
].join(",");

const CATEGORY_SLUGS = sitemap.CATEGORY_HUB_SLUGS.slice();

const CATALOG_TEMPLATE = "books.html";
const SITE_ORIGIN = "https://www.kutadgubilik.com";
const ADABIYAT_HUB_SOURCE = "adabiyat.html";
const CATEGORY_LABELS = Object.freeze({
  adabiyat: "ئەدەبىيات",
  romanlar: "رومانلار",
  "tarikhiy-romanlar": "تارىخىي رومانلار",
  sheirlar: "شېئىرلار",
  hekayiler: "ھېكايىلەر",
  dastanlar: "داستانلار",
  "dunya-edebiyati": "دۇنيا ئەدەبىياتى",
  "adabiyat-roman": "ئەدەبىيات رومانلىرى",
  "uyghur-adabiyati": "ئۇيغۇر ئەدەبىياتى",
  universal: "ئۇنىۋېرسال",
  tibb: "تېبابەت ۋە ساغلاملىق",
  derslik: "دەرسلىك",
  terbiye: "پەرزەنت تەربىيەسى",
  dini: "دىنىي كىتابلار",
  children: "بالىلار كىتابلىرى",
  dictionary: "لۇغەت",
  grammar: "گرامماتىكا",
  iqtisad: "ئىقتىساد",
  taamlar: "تائاملار"
});

function isCategorySlug(value) {
  return CATEGORY_SLUGS.indexOf(String(value || "").trim()) >= 0;
}

/* Every category renders the redesigned catalog view: one shared shell, filled per slug. */
function templateFile(slug) {
  return isCategorySlug(slug) ? CATALOG_TEMPLATE : "";
}

function templatePath(slug) {
  const file = templateFile(slug);
  return file ? path.join(ROOT, file) : "";
}

function catalogSources(slug) {
  if (!isCategorySlug(slug)) return [];
  if (slug === "adabiyat") return ADABIYAT_SOURCES.slice();
  return [`${slug}.html`];
}

function quotePostgrest(value) {
  return `"${String(value || "").replace(/"/g, "")}"`;
}

function categoryBooksQueryUrl(sources, offset, limit) {
  const list = (sources || []).filter(Boolean);
  if (!list.length) return "";
  /* Single-source eq filters must stay unquoted. PostgREST treats
     source=eq."romanlar.html" as a non-match and returns []. The in.()
     form used by the literature hub keeps the same quoting as shop.js. */
  const sourceFilter = list.length === 1
    ? `source=eq.${String(list[0]).replace(/[&?#]/g, "")}`
    : `source=in.(${list.map(quotePostgrest).join(",")})`;
  const start = Math.max(0, Number(offset) || 0);
  const size = Math.max(1, Math.min(PAGE_SIZE, Number(limit) || PAGE_SIZE));
  return `${SUPABASE_URL}/rest/v1/books?select=${CATEGORY_SELECT}&is_active=eq.true&${sourceFilter}&order=id.asc&limit=${size}&offset=${start}`;
}

function isSampleCover(value) {
  return /(?:^|\/)(?:sample-book-cover(?:\(\d+\))?|carousel-sample-cover)\.png(?:$|[?#])/i.test(String(value || "").trim());
}

function displayAuthor(value) {
  const author = String(value || "").replace(/\s+/g, " ").trim();
  if (!author || author === "—" || author === "ئاپتور ئىسمى") return "";
  return author;
}

function priceText(value) {
  if (value == null || value === "") return "باھا تېخى بېكىتىلمىگەن";
  const n = Number(value);
  if (!Number.isFinite(n)) return "باھا تېخى بېكىتىلمىگەن";
  return `${n.toLocaleString("tr-TR")} ₺`;
}

function finiteAmount(value) {
  if (value == null) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const amount = Number(typeof value === "string" ? value.trim() : value);
  return Number.isFinite(amount) ? amount : null;
}

function seriesPartCount(book) {
  if (!book) return 0;
  const raw = book.memberCount != null && book.memberCount !== ""
    ? book.memberCount
    : (book.member_count != null && book.member_count !== "" ? book.member_count : null);
  const direct = raw == null ? NaN : Number(raw);
  if (Number.isInteger(direct) && direct > 0) return direct;
  const ids = Array.isArray(book.memberBookIds) ? book.memberBookIds : (Array.isArray(book.member_book_ids) ? book.member_book_ids : []);
  if (ids.length) return ids.length;
  const prices = Array.isArray(book.memberPrices) ? book.memberPrices : (Array.isArray(book.member_prices) ? book.member_prices : []);
  return prices.length || 0;
}

function seriesCardLabel(book) {
  const title = String(book && book.title || "").trim();
  const count = seriesPartCount(book);
  if (!(count > 0)) return title;
  return title ? `${title} ${count} قىسىم` : `${count} قىسىم`;
}

function seriesSetAmount(book) {
  const explicit = finiteAmount(book && (book.completeSetPrice != null ? book.completeSetPrice : book.complete_set_price));
  const effective = finiteAmount(book && (book.effectiveSetPrice != null ? book.effectiveSetPrice : book.effective_set_price));
  const raw = book && (Array.isArray(book.memberPrices) ? book.memberPrices : (Array.isArray(book.member_prices) ? book.member_prices : []));
  const parts = (raw || []).map(finiteAmount);
  if (explicit != null) return explicit;
  if (effective != null) return effective;
  const expected = seriesPartCount(book);
  if (expected > 0 && parts.length === expected && parts.every((amount) => amount != null)) {
    return parts.reduce((sum, amount) => sum + amount, 0);
  }
  return null;
}

function cardCoverSrc(book) {
  const abs = publicBook.publicCoverAbsoluteUrl(book);
  if (abs && !isSampleCover(abs)) return abs;
  const raw = String((book && (book.image || book.image_url)) || "").trim();
  if (!raw || isSampleCover(raw) || !safeUrl.isSafeCoverUrl(raw)) return "";
  if (raw.startsWith("/") && !raw.startsWith("//")) {
    const local = seo.absoluteUrl(raw);
    if (local && /^https:\/\/www\.kutadgubilik\.com\//.test(local) && !isSampleCover(local)) return local;
  }
  return "";
}

/* One crawlable link per book in the initial HTML. The client catalog replaces
   this list with shelf rows once it runs; the links stay in the markup for search engines. */
function listingCardMarkup(book) {
  const id = String(book.id);
  const isGroup = book.kind === "group" && book.group_slug;
  const href = isGroup ? seriesRoutes.groupPath({...book,slug:book.group_slug}) : `/book/${id}`;
  const title = isGroup ? (seriesCardLabel(book) || book.title || "كىتاب") : (book.title || "كىتاب");
  const authorName = displayAuthor(book.author);
  const priceLabel = isGroup ? priceText(seriesSetAmount(book)) : priceText(book.price);
  const author = authorName ? `<span class="kt-cat-ssr-author">${safeUrl.escapeHtml(authorName)}</span>` : "";
  return `<li class="kt-cat-ssr-item"><a href="${safeUrl.escapeAttr(href)}"><span class="kt-cat-ssr-title">${safeUrl.escapeHtml(title)}</span>${author}<span class="kt-cat-ssr-price">${safeUrl.escapeHtml(priceLabel)}</span></a></li>`;
}

function normalizeCategoryRow(row, allowedSources) {
  if (!row || row.is_active !== true) return null;
  const id = String(row.id == null ? "" : row.id).trim();
  if (!seo.isCanonicalBookId(id)) return null;
  const source = String(row.source || "").trim();
  if (!allowedSources || allowedSources.indexOf(source) < 0) return null;
  const priceNum = row.price == null || row.price === "" ? null : Number(row.price);
  const stockNum = row.stock == null || row.stock === "" ? null : Number(row.stock);
  const book = {
    id,
    title: String(row.title == null ? "" : row.title).trim(),
    author: String(row.author == null ? "" : row.author).trim(),
    image: String(row.image_url == null ? "" : row.image_url).trim(),
    image_url: String(row.image_url == null ? "" : row.image_url).trim(),
    price: Number.isFinite(priceNum) ? priceNum : null,
    stock: Number.isFinite(stockNum) ? stockNum : null,
    stockStatus: String(row.stock_status == null ? "" : row.stock_status).trim(),
    source
  };
  if (row.kind === "group") {
    book.kind = "group";
    book.public_slug = seriesRoutes.valid(row.public_slug);
    book.group_slug = String(row.group_slug || row.slug || "").trim();
    const rawCount = row.member_count == null || row.member_count === "" ? null : Number(row.member_count);
    if (Number.isInteger(rawCount) && rawCount > 0) book.member_count = rawCount;
    const ids = Array.isArray(row.member_book_ids) ? row.member_book_ids.map((value) => String(value)) : [];
    if (ids.length) book.member_book_ids = ids;
    if (Array.isArray(row.member_prices)) book.member_prices = row.member_prices.map(finiteAmount);
    book.complete_set_price = finiteAmount(row.complete_set_price);
    book.effective_set_price = finiteAmount(row.effective_set_price);
  }
  return book;
}

function rowsToBooks(rows, allowedSources) {
  const seen = new Set();
  const books = [];
  (rows || []).forEach((row) => {
    const book = normalizeCategoryRow(row, allowedSources);
    if (!book || seen.has(book.id)) return;
    seen.add(book.id);
    books.push(book);
  });
  books.sort((a, b) => Number(a.id) - Number(b.id));
  return books;
}

async function loadCategoryBooks(slug, options) {
  const sources = options && Array.isArray(options.sources) && options.sources.length
    ? options.sources
    : catalogSources(slug);
  if (!sources.length) throw new Error("unknown-category");
  const env = options && options.env ? options.env : (typeof process !== "undefined" ? process.env : {});
  if (String(env && env.MULTI_VOLUME_BOOKS_ENABLED || "") === "true") {
    return loadGroupedCategoryBooks(sources, options);
  }
  const fetchFn = (options && options.fetchImpl) || fetch;
  const timeoutMs = Number((options && options.timeoutMs) || FETCH_TIMEOUT_MS);
  const rows = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = categoryBooksQueryUrl(sources, page * PAGE_SIZE, PAGE_SIZE);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchFn(url, {
        method: "GET",
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          Accept: "application/json"
        },
        signal: controller.signal
      });
    } catch (err) {
      throw new Error("catalog-network");
    } finally {
      clearTimeout(timer);
    }
    if (!response || (response.status !== 200 && response.status !== 206)) {
      throw new Error("catalog-http");
    }
    let batch;
    try {
      batch = await response.json();
    } catch (err) {
      throw new Error("catalog-json");
    }
    if (!Array.isArray(batch)) throw new Error("catalog-json");
    rows.push.apply(rows, batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return rowsToBooks(rows, sources);
}

async function loadGroupedCategoryBooks(sources, options) {
  const fetchFn = (options && options.fetchImpl) || fetch;
  const timeoutMs = Number((options && options.timeoutMs) || FETCH_TIMEOUT_MS);
  const rows = [];
  const size = 100;
  let total = null;
  for (let page = 0; page < 50; page += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchFn(`${SUPABASE_URL}/rest/v1/rpc/query_public_book_catalog`, {
        method: "POST",
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({ p_query: { sources, sort: "new", offset: page * size, limit: size } }),
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
    if (!response || response.status !== 200) throw new Error("catalog-http");
    const payload = await response.json();
    const batch = Array.isArray(payload) ? payload : (Array.isArray(payload && payload.items) ? payload.items : null);
    if (!batch) throw new Error("catalog-json");
    rows.push(...batch);
    const parsedTotal = Number(payload && payload.total);
    if (Number.isFinite(parsedTotal)) total = parsedTotal;
    if (batch.length < size || (Number.isFinite(total) && rows.length >= total)) break;
  }
  const routes=await seriesRoutes.load({fetchImpl:fetchFn});
  return rowsToBooks(rows.map(row=>seriesRoutes.enrich(row,routes)), sources);
}

function escapeMeta(value) {
  return String(value ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}

function replaceMetaContent(html, key, content) {
  const safe = escapeMeta(content);
  const nameFirst = new RegExp(`(<meta\b[^>]*\b(?:name|property)=["']${key}["'][^>]*\bcontent=["'])[^"']*(["'])`, "i");
  const contentFirst = new RegExp(`(<meta\b[^>]*\bcontent=["'])[^"']*(["'][^>]*\b(?:name|property)=["']${key}["'])`, "i");
  if (nameFirst.test(html)) return html.replace(nameFirst, `$1${safe}$2`);
  if (contentFirst.test(html)) return html.replace(contentFirst, `$1${safe}$2`);
  return html;
}

function applyCategoryDocument(html, slug, books, category) {
  return applyCatalogShell(html, slug, books, category);
}

function applyDynamicCategoryDocument(html, category, books) {
  const slug = String(category && category.slug || "").trim();
  return applyCatalogShell(html, slug, books, category);
}

function categoryMeta(slug, category) {
  const label = String((category && category.label) || CATEGORY_LABELS[slug] || slug).trim();
  const source = String((category && category.source) || (slug === "adabiyat" ? ADABIYAT_HUB_SOURCE : `${slug}.html`)).trim();
  const summary = String((category && category.summary) || "").trim() || `بۇ بۆلۈمدە ${label} كىتابلىرى كۆرۈنىدۇ.`;
  return {
    label,
    source,
    summary,
    url: `${SITE_ORIGIN}/${slug}`,
    title: `${label} | قۇتادغۇبىلىك كىتابخانىسى`
  };
}

function collectionJsonLd(meta, slug, books) {
  const collection = {
    "@type": "CollectionPage",
    name: meta.label,
    description: meta.summary,
    url: meta.url,
    inLanguage: "ug",
    isPartOf: { "@type": "WebSite", name: "قۇتادغۇبىلىك كىتابخانىسى", url: `${SITE_ORIGIN}/` },
    numberOfItems: (books || []).length
  };
  const breadcrumb = {
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "باش بەت", item: `${SITE_ORIGIN}/` },
      { "@type": "ListItem", position: 2, name: meta.label, item: meta.url }
    ]
  };
  return { "@context": "https://schema.org", "@graph": [collection, breadcrumb] };
}

/* Fill the shared catalog shell for one category. The server-rendered list gives
   search engines real /book/<id> links; the client catalog takes over on load and
   reads data-initial-category to pick the same source. */
function applyCatalogShell(html, slug, books, category) {
  if (!isCategorySlug(slug)) throw new Error("unknown-category");
  const meta = categoryMeta(slug, category);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error("unknown-category");
  let out = String(html || "");
  if (!/<section class="kt-cat-list" id="catList"/.test(out)) throw new Error("missing-list");
  out = out.replace(/<title>[^<]*<\/title>/i, `<title>${escapeMeta(meta.title)}</title>`);
  out = replaceMetaContent(out, "description", meta.summary);
  out = replaceMetaContent(out, "og:title", meta.title);
  out = replaceMetaContent(out, "og:description", meta.summary);
  out = replaceMetaContent(out, "og:url", meta.url);
  out = out.replace(/(<link rel="canonical" href=")[^"]+(")/i, `$1${escapeMeta(meta.url)}$2`);
  out = out.replace(/(<h1 class="kt-cat-title" id="catTitle">)[^<]*(<\/h1>)/i, `$1${escapeMeta(meta.label)}$2`);
  out = out.replace(/<body([^>]*)>/i, (tag, attrs) => {
    const clean = attrs.replace(/\sdata-initial-category="[^"]*"/i, "");
    return `<body${clean} data-initial-category="${escapeMeta(meta.source)}">`;
  });
  const cards = (books || []).map(listingCardMarkup).join("");
  out = out.replace(/<section class="kt-cat-list" id="catList"[^>]*>[\s\S]*?<\/section>/i,
    `<section class="kt-cat-list" id="catList" aria-busy="false" aria-label="كىتابلار"><ul class="kt-cat-ssr">${cards}</ul></section>`);
  const ld = `<script type="application/ld+json">\n${JSON.stringify(collectionJsonLd(meta, slug, books)).replace(/</g, "\\u003c")}\n</script>`;
  if (/<script type="application\/ld\+json">[\s\S]*?<\/script>/i.test(out)) {
    out = out.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/i, ld);
  } else {
    out = out.replace(/<\/head>/i, `${ld}\n</head>`);
  }
  return out;
}

async function fetchPublicCategoryDirectory(fetchImpl) {
  const fetchFn = fetchImpl || fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetchFn(`${SUPABASE_URL}/rest/v1/rpc/list_public_book_categories`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: "{}"
    });
    if (!response) return { status: 0, body: null };
    let body = null;
    if (response.status === 200) {
      try { body = await response.json(); } catch (err) { body = null; }
    }
    return { status: response.status, body };
  } finally {
    clearTimeout(timeout);
  }
}

function failureDocument(html) {
  const fallback = "<!DOCTYPE html><html lang=\"ug\"><head><meta charset=\"utf-8\"><meta name=\"robots\" content=\"noindex, follow\"><title>قۇتادغۇبىلىك كىتابخانىسى</title></head><body></body></html>";
  let out = String(html || "");
  if (!out.trim()) return fallback;
  if (/<meta\s+name=["']robots["'][^>]*>/i.test(out)) {
    out = out.replace(/<meta\s+name=["']robots["'][^>]*>/gi, '<meta name="robots" content="noindex, follow">');
  } else {
    out = out.replace(/<head[^>]*>/i, (tag) => `${tag}<meta name="robots" content="noindex, follow">`);
  }
  return out;
}

function readTemplate(slug) {
  const file = templatePath(slug);
  if (!file) return "";
  return fs.readFileSync(file, "utf8");
}

function parseCategorySlug(req) {
  let href = String((req && req.url) || "/");
  if (!/^https?:\/\//i.test(href)) href = `https://example.invalid${href.startsWith("/") ? "" : "/"}${href}`;
  let url;
  try {
    url = new URL(href);
  } catch (err) {
    return "";
  }
  const fromQuery = String(url.searchParams.get("slug") || "").trim();
  if (isCategorySlug(fromQuery)) return fromQuery;
  const pathName = String(url.pathname || "").replace(/\/+$/, "");
  const fromPath = pathName.startsWith("/") ? pathName.slice(1) : pathName;
  if (fromPath && !fromPath.includes("/") && isCategorySlug(fromPath)) return fromPath;
  return "";
}

module.exports = {
  CATEGORY_SLUGS,
  CATALOG_TEMPLATE,
  CATEGORY_LABELS,
  PARENT_SLUG,
  ADABIYAT_SOURCES,
  CATEGORY_SELECT,
  SUCCESS_CACHE_CONTROL,
  FAILURE_CACHE_CONTROL,
  isCategorySlug,
  templateFile,
  templatePath,
  catalogSources,
  categoryBooksQueryUrl,
  displayAuthor,
  cardCoverSrc,
  listingCardMarkup,
  normalizeCategoryRow,
  rowsToBooks,
  loadCategoryBooks,
  loadGroupedCategoryBooks,
  applyCatalogShell,
  applyCategoryDocument,
  applyDynamicCategoryDocument,
  fetchPublicCategoryDirectory,
  failureDocument,
  readTemplate,
  parseCategorySlug
};
