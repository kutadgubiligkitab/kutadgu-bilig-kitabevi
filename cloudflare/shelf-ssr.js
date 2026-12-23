"use strict";

/*
  Server-rendered first screen for /books (24 books) and the home page (3 shelves of 12).

  The Worker asks the same public database functions the pages ask, and writes the first books
  into the HTML with the small (480 px) covers, so covers can show before any script runs.
  - The data is kept at the edge for 60 s (Cache API); the HTML itself keeps its normal headers.
  - Prices are written in lira only. No conversion happens here; only a yes/no place for the estimate depends on the visitor.
  - If anything fails, the page is returned unchanged and loads the way it always did.
  - /books uses one shared shuffled order that changes every 5 minutes (fixed seed); the page script
    adopts that seed, so page 2 and later continue the same order.
*/

const visitOrder = require("../kutadgu-visit-order.js");
const storefront = require("../kutadgu-volume-storefront.js");
const seriesRoutes = require("../kutadgu-series-routes.js");
const coverVariants = require("../kutadgu-cover-variants.js");
const currency = require("./currency.js");

const SB_URL = "https://fxlojnqwyojqjskfggmh.supabase.co";
const SB_KEY = "sb_publishable_lqxWeLH9m7hGbPMUfVY0pA_bdcK-PzE";
const PAGE_SIZE = 24;
const SEED_MS = 5 * 60 * 1000;
const EDGE_TTL_S = 60;
const FETCH_TIMEOUT_MS = 2500;
const PHONE_COLUMNS = 3;
const DESKTOP_COLUMNS = 5;

const SHELVES = [
  { id: "shelfRecommended", query: "is_recommended=eq.true", order: "id.desc", eager: 4 },
  { id: "shelfNew", query: "", order: "created_at.desc", eager: 0 },
  { id: "shelfLiterature", query: "source=eq.uyghur-adabiyati.html", order: "id.desc", eager: 0 }
];

function ensureConfig() {
  if (!globalThis.KUTADGU_SUPABASE_CONFIG) globalThis.KUTADGU_SUPABASE_CONFIG = { url: SB_URL, anonKey: SB_KEY };
}

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/* 280 -> "280 ₺"; 324.9 -> "324,90 ₺"; 1200 -> "1.200 ₺" (same as the page scripts). */
function formatPrice(value) {
  const n0 = Number(value);
  if (value === null || value === undefined || value === "" || !isFinite(n0)) return "باھا تېخى بېكىتىلمىگەن";
  const negative = n0 < 0;
  const n = Math.abs(n0);
  const hasFraction = Math.abs(n - Math.round(n)) > 0.0001;
  const fixed = hasFraction ? n.toFixed(2) : String(Math.round(n));
  const parts = fixed.split(".");
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return (negative ? "-" : "") + parts.join(",") + " ₺";
}

function isSafeCover(url) {
  const u = String(url || "").trim();
  if (!u) return false;
  if (/(?:^|\/)(?:sample-book-cover(?:\(\d+\))?|carousel-sample-cover)\.png(?:$|\?)/i.test(u)) return false;
  return /^https:\/\//i.test(u) || /^\/(?!\/)/.test(u);
}

function thumbUrl(url) {
  try { return coverVariants.variantUrl(url, 480) || ""; } catch (e) { return ""; }
}

function coverHtml(card, eager, height) {
  const title = esc(card.title || "كىتاب");
  if (!isSafeCover(card.image)) {
    return '<li class="kt-cover-item"' + setAttrs(card) + '><a class="kt-cover kt-cover--blank" href="' + esc(card.href) +
      '" aria-label="' + title + '">' + title + "</a></li>";
  }
  const src = thumbUrl(card.image) || card.image;
  return '<li class="kt-cover-item"' + setAttrs(card) + '><a class="kt-cover" href="' + esc(card.href) + '" aria-label="' + title +
    '"><img src="' + esc(src) + '" data-full="' + esc(card.image) + '" alt="" width="140" height="' + height + '" loading="' +
    (eager ? "eager" : "lazy") + '" decoding="async" class="kt-img-fade"' + (eager ? ' fetchpriority="high"' : "") + "></a></li>";
}

function setAttrs(card) {
  if (!card.set) return "";
  return ' data-set-id="' + esc(card.set.id) + '" data-set-members="' + esc(card.set.members.join(",")) +
    '" data-set-rep="' + esc(card.set.rep) + '"';
}

function metaHtml(card) {
  let inner = '<span class="kt-meta-title">' + esc(card.title) + "</span>";
  if (card.sub) inner += '<span class="kt-meta-author">' + esc(card.sub) + "</span>";
  inner += '<span class="kt-meta-price" data-price="' + esc(card.price) + '">' + esc(formatPrice(card.price)) + "</span>";
  return '<li class="kt-meta-item"' + setAttrs(card) + '><a class="kt-meta-link" href="' + esc(card.href) + '">' + inner + "</a></li>";
}

function firstAmount(values) {
  for (const v of values) {
    if (v === null || v === undefined || v === "") continue;
    const n = Number(v);
    if (isFinite(n)) return n;
  }
  return null;
}

/* Same card as kt-catalog.js storefrontCard (production host: /book/<id>). */
function cardFromItem(item) {
  if (item.kind === "group") {
    let price = firstAmount([item.complete_set_price, item.effective_set_price, item.price]);
    if (price === null && item.member_prices && item.member_prices.length) price = Math.min.apply(null, item.member_prices);
    const count = Number(item.member_count) || (item.member_book_ids || []).length;
    const rep = item.representative_book_id || item.id;
    return {
      title: String(item.title || ""),
      sub: [item.author, count ? count + " توم" : ""].filter(Boolean).join(" · "),
      image: item.image_url,
      price,
      href: item.href || "/book/" + rep,
      set: item.group_id && (item.member_book_ids || []).length
        ? { id: String(item.group_id), members: item.member_book_ids.map(String), rep: String(rep) }
        : null
    };
  }
  return {
    title: String(item.title || ""),
    sub: String(item.author || ""),
    image: item.image_url,
    price: item.price,
    href: "/book/" + item.id,
    set: null
  };
}

function isPhone(request) {
  const hint = request.headers.get("sec-ch-ua-mobile");
  if (hint) return hint.trim() === "?1";
  return /Mobi|Android|iPhone|iPad/i.test(request.headers.get("user-agent") || "");
}

async function withTimeout(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), FETCH_TIMEOUT_MS); })
    ]);
  } finally { clearTimeout(timer); }
}

/* Edge copy of a result for EDGE_TTL_S seconds. Without a Cache API (tests) it just runs the loader. */
async function edgeCached(key, loader, deps) {
  const cache = deps && deps.cache !== undefined ? deps.cache : (typeof caches !== "undefined" ? caches.default : null);
  const url = "https://shelf-ssr.internal/" + key;
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) return await hit.json();
    } catch (e) { /* fall through to the loader */ }
  }
  const value = await loader();
  if (cache && value) {
    try {
      await cache.put(url, new Response(JSON.stringify(value), {
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=" + EDGE_TTL_S }
      }));
    } catch (e) { /* not cached this time */ }
  }
  return value;
}

/* ---------- /books ---------- */

async function loadBooksData(deps, now) {
  ensureConfig();
  const fetchImpl = deps.fetchImpl;
  const seed = "ssr-" + Math.floor(now / SEED_MS);
  const opts = { fetchImpl };
  let routes = [];
  try { routes = await seriesRoutes.load({ fetchImpl }); } catch (e) { routes = []; }
  const unitIds = await storefront.listUnitIds(opts);
  const ids = visitOrder.permuteIds(visitOrder.canonicalIds(unitIds.map((id) => ({ id })), { allowNonCanonical: true }), seed);
  const page = await visitOrder.collectVisiblePage(ids, 0, PAGE_SIZE, async (windowIds) => {
    const res = await storefront.queryCatalog({ ids: windowIds, sort: "new", offset: 0, pageSize: windowIds.length }, opts);
    return (res.items || []).map((item) => {
      if (item.kind === "group" && routes.length) {
        const route = seriesRoutes.enrich(item, routes);
        if (route.public_slug) item.href = "/series/" + route.public_slug;
      }
      item.unitKey = item.unit_key;
      return item;
    });
  });
  const cards = page.items.map(cardFromItem);
  if (!cards.length) return null;
  return { seed, ids, cards, nextOffset: page.nextOffset };
}

function rowsHtml(cards, cols) {
  let out = "";
  for (let i = 0; i < cards.length; i += cols) {
    const slice = cards.slice(i, i + cols);
    out += '<div class="kt-cat-row"><ul class="kt-cat-covers">' + slice.map((c) => coverHtml(c, i === 0, 203)).join("") +
      '</ul><div class="kt-plank" aria-hidden="true"></div><ul class="kt-cat-meta">' + slice.map(metaHtml).join("") + "</ul></div>";
  }
  return out;
}

function jsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function applyBooks(html, data, cols) {
  const marker = '<section class="kt-cat-list" id="catList" aria-busy="true" aria-label="كىتابلار"></section>';
  if (html.indexOf(marker) === -1) return html;
  const first = data.cards.slice(0, cols).filter((c) => isSafeCover(c.image));
  const preloads = first.map((c) => '<link rel="preload" as="image" href="' + esc(thumbUrl(c.image) || c.image) + '" fetchpriority="high">').join("");
  const payload = { v: 1, seed: data.seed, ids: data.ids, cols, cards: data.cards.map((c) => ({ title: c.title, sub: c.sub, image: c.image, thumb: thumbUrl(c.image), price: c.price, href: c.href, set: c.set })) };
  const section = '<section class="kt-cat-list" id="catList" aria-busy="false" aria-label="كىتابلار" data-ssr="1">' + rowsHtml(data.cards, cols) +
    '</section><script type="application/json" id="ktSsr">' + jsonForHtml(payload) + "</script>";
  return html.replace(marker, section).replace("</head>", preloads + "</head>");
}

/* ---------- home ---------- */

async function loadShelfRows(shelf, fetchImpl) {
  const path = "books?select=id,title,author,price,image_url&is_active=eq.true" + (shelf.query ? "&" + shelf.query : "") +
    "&order=" + shelf.order + "&limit=12";
  const res = await fetchImpl(SB_URL + "/rest/v1/" + path, { headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY } });
  if (!res.ok) throw new Error("status " + res.status);
  const rows = await res.json();
  return Array.isArray(rows) ? rows : [];
}

async function loadHomeData(deps) {
  const lists = await Promise.all(SHELVES.map((s) => loadShelfRows(s, deps.fetchImpl)));
  const out = {};
  SHELVES.forEach((s, i) => { out[s.id] = lists[i]; });
  return out;
}

function homeCard(b) {
  return { title: String(b.title || ""), sub: String(b.author || ""), image: b.image_url, price: b.price, href: "/book/" + b.id, set: null };
}

function shelfStage(shelf, rows) {
  const cards = rows.map(homeCard);
  return '<div class="kt-stage" data-ssr="1"><ul class="kt-covers" data-covers>' +
    cards.map((c, i) => coverHtml(c, i < shelf.eager, 210)).join("") +
    '</ul><div class="kt-plank" aria-hidden="true"></div><ul class="kt-meta" data-meta>' + cards.map(metaHtml).join("") + "</ul></div>";
}

function applyHome(html, data) {
  let out = html;
  let preloads = "";
  for (const shelf of SHELVES) {
    const rows = data[shelf.id];
    if (!rows || !rows.length) continue;
    const start = out.indexOf('id="' + shelf.id + '"');
    if (start === -1) continue;
    const stageOpen = out.indexOf('<div class="kt-stage">', start);
    if (stageOpen === -1) continue;
    /* The stage ends after its meta list. */
    const metaClose = out.indexOf('<ul class="kt-meta" data-meta></ul>', stageOpen);
    if (metaClose === -1) continue;
    const stageEnd = metaClose + '<ul class="kt-meta" data-meta></ul>'.length;
    const tail = out.slice(stageEnd, stageEnd + 60);
    if (!/^\s*<\/div>/.test(tail)) continue;
    const closeDiv = out.indexOf("</div>", stageEnd) + "</div>".length;
    out = out.slice(0, stageOpen) + shelfStage(shelf, rows) + out.slice(closeDiv);
    if (shelf.eager) {
      rows.slice(0, shelf.eager).forEach((b) => {
        if (isSafeCover(b.image_url)) preloads += '<link rel="preload" as="image" href="' + esc(thumbUrl(b.image_url) || b.image_url) + '" fetchpriority="high">';
      });
    }
  }
  return out === html ? html : out.replace("</head>", preloads + "</head>");
}

/* A plain yes/no for visitors who get a currency estimate (the page keeps a place for it). Never a currency. */
function markReserve(html, request) {
  const country = String((request && request.cf && request.cf.country) || "").toUpperCase();
  const code = currency.currencyForCountry(country);
  if (!code || code === "TRY") return html;
  return html.replace("<html ", "<html data-kc-reserve=\"1\" ");
}

/* ---------- entry ---------- */

/* html: the page text. kind: "books" | "home". Returns the page with the first books written in, or the page unchanged. */
async function render(kind, html, request, deps) {
  try {
    if (!deps || typeof deps.fetchImpl !== "function") return html;
    const now = deps.now ? deps.now() : Date.now();
    if (kind === "books") {
      const key = "books-" + Math.floor(now / SEED_MS);
      const data = await edgeCached(key, () => withTimeout(loadBooksData(deps, now)), deps);
      if (!data || !data.cards || !data.cards.length) return html;
      return markReserve(applyBooks(html, data, isPhone(request) ? PHONE_COLUMNS : DESKTOP_COLUMNS), request);
    }
    if (kind === "home") {
      const data = await edgeCached("home", () => withTimeout(loadHomeData(deps)), deps);
      return data ? markReserve(applyHome(html, data), request) : html;
    }
  } catch (e) { /* the page keeps loading the way it always did */ }
  return html;
}

module.exports = { render, thumbUrl, formatPrice, cardFromItem, rowsHtml, applyBooks, applyHome, SHELVES, PAGE_SIZE, DESKTOP_COLUMNS, PHONE_COLUMNS };
