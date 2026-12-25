/*
  kt-catalog.js — the ONLY script for books.html (all books, categories, search)
  and credit-books.html (author / translator / publisher listings).

  Reuses the existing backend without changing it:
  - query_public_book_catalog RPC through KutadguVolumeStorefront.queryCatalog
    (the same call the storefront makes when featureFlags.multiVolumeBooks is on);
    a direct public books query is used only when that flag is off
  - book credit filter through KutadguCredits.applyCreditFilter, identity name
    from catalog_identities, summary text from KutadguCredits.summaryText
  - category directory from list_public_book_categories (same as the homepage)
  - cart badge and header search focus come from kt-home.js
  - Addresses: /books, /books/<category>, /search?q=, /author/<name> (and translator,
    publisher), with q, category, sort and page as parameters. Static preview hosts keep
    books.html?q=&category=&author= (the older credit routes by ID are served as credit-books.html).
  - Book links: /book/<id> in production, /book-shell.html?id=<id> on static
    preview hosts (*.pages.dev, localhost, 127.0.0.1).
*/
(function () {
  "use strict";

  var SB = {
    url: "https://fxlojnqwyojqjskfggmh.supabase.co",
    key: "sb_publishable_lqxWeLH9m7hGbPMUfVY0pA_bdcK-PzE"
  };
  /* The volume storefront reads its public config from this global at call time. */
  if (!window.KUTADGU_SUPABASE_CONFIG) {
    window.KUTADGU_SUPABASE_CONFIG = { url: SB.url, anonKey: SB.key };
  }

  var PAGE_SIZE = 24;
  var DEBOUNCE_MS = 350;
  var SITE_NAME = "قۇتادغۇبىلىك كىتابخانىسى";
  var ALL_LABEL = "بارلىق كىتابلار";
  var RELEVANCE = { value: "relevance", label: "مۇناسىۋەتلىك" };
  var SORTS = [
    { value: "new", label: "يېڭى قوشۇلغان" },
    { value: "priceLow", label: "ئەرزاندىن قىممەتكە" },
    { value: "priceHigh", label: "قىممەتتىن ئەرزانغا" },
    { value: "title", label: "كىتاب نامى" }
  ];
  var SORT_VALUES = ["new", "relevance", "title", "priceLow", "priceHigh"];
  var CREDIT_ROLES = ["author", "translator", "publisher"];
  var CREDIT_NAMES = { author: "ئاپتور", translator: "تەرجىمان", publisher: "نەشرىيات" };
  /* ?author=, ?publisher=, ?translator= with a plain name: an exact match on the stored field. */
  var NAME_ROLES = ["author", "publisher", "translator"];
  /* Columns per shelf row at each viewport width; mirrors kt-catalog.css. */
  var COLUMN_BREAKS = [[1560, 6], [1240, 5], [1024, 4], [769, 3]];
  var PHONE_COLUMNS = 3;
  var DIRECT_ORDER = {
    "new": "created_at.desc.nullslast,id.desc",
    relevance: "created_at.desc.nullslast,id.desc",
    priceLow: "price.asc.nullslast,id.asc",
    priceHigh: "price.desc.nullslast,id.asc",
    title: "title.asc,id.asc"
  };

  /* The literature hub (/adabiyat) is one view over its six sources. */
  var HUB_SOURCE = "adabiyat.html";
  var HUB_LABEL = "ئەدەبىيات";
  var HUB_SOURCES = [
    "romanlar.html", "tarikhiy-romanlar.html", "sheirlar.html",
    "hekayiler.html", "dastanlar.html", "dunya-edebiyati.html"
  ];

  /* Same 18 categories as kt-home.js; used only if the directory RPC is unavailable. */
  var SEED_CATEGORIES = [
    { source: "romanlar.html", label: "رومانلار" },
    { source: "tarikhiy-romanlar.html", label: "تارىخىي رومانلار" },
    { source: "sheirlar.html", label: "شېئىرلار" },
    { source: "hekayiler.html", label: "ھېكايىلەر" },
    { source: "dastanlar.html", label: "داستانلار" },
    { source: "dunya-edebiyati.html", label: "دۇنيا ئەدەبىياتى" },
    { source: "adabiyat-roman.html", label: "ئەدەبىيات رومانلىرى" },
    { source: "uyghur-adabiyati.html", label: "ئۇيغۇر ئەدەبىياتى" },
    { source: "universal.html", label: "ئۇنىۋېرسال" },
    { source: "tibb.html", label: "تېبابەت ۋە ساغلاملىق" },
    { source: "derslik.html", label: "دەرسلىك" },
    { source: "terbiye.html", label: "پەرزەنت تەربىيەسى" },
    { source: "dini.html", label: "دىنىي كىتابلار" },
    { source: "children.html", label: "بالىلار كىتابلىرى" },
    { source: "dictionary.html", label: "لۇغەت" },
    { source: "grammar.html", label: "گرامماتىكا" },
    { source: "iqtisad.html", label: "ئىقتىساد" },
    { source: "taamlar.html", label: "تائاملار" }
  ];

  /* ---------- helpers ---------- */

  function $(sel, root) { return (root || document).querySelector(sel); }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] === null || attrs[k] === undefined || attrs[k] === false) return;
        node.setAttribute(k, attrs[k] === true ? "" : String(attrs[k]));
      });
    }
    (children || []).forEach(function (child) {
      if (child == null) return;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    });
    return node;
  }

  function assign(base, patch) {
    var out = {};
    Object.keys(base).forEach(function (k) { out[k] = base[k]; });
    Object.keys(patch || {}).forEach(function (k) { out[k] = patch[k]; });
    return out;
  }

  function sbHeaders(extra) {
    var h = { apikey: SB.key, Authorization: "Bearer " + SB.key, Accept: "application/json" };
    if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }

  function cleanText(value, max) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
  }

  /* Characters that would break a PostgREST filter are dropped from the term. */
  function searchTerm(value) {
    return cleanText(value, 120).replace(/[,()"\\*%]/g, " ").replace(/\s+/g, " ").trim();
  }

  function isSafeCover(url) {
    var u = String(url || "").trim();
    if (!u) return false;
    if (/(?:^|\/)(?:sample-book-cover(?:\(\d+\))?|carousel-sample-cover)\.png(?:$|\?)/i.test(u)) return false;
    return /^https:\/\//i.test(u) || /^\/(?!\/)/.test(u);
  }

  /* Static preview hosts have no Worker rewrite for /book/<id>, so they open the shell with ?id=. */
  function isStaticPreviewHost() {
    var h = String(location.hostname || "").toLowerCase();
    return /\.pages\.dev$/.test(h) || h === "localhost" || h === "127.0.0.1";
  }

  var isPreview = isStaticPreviewHost();

  function bookHref(id) {
    var s = String(id == null ? "" : id).trim();
    if (/^\d+$/.test(s)) return isPreview ? "/book-shell.html?id=" + s : "/book/" + s;
    return "book.html?id=" + encodeURIComponent(s);
  }

  /* 280 -> "280 ₺"; 324.9 -> "324,90 ₺"; 1200 -> "1.200 ₺" */
  function formatPrice(value) {
    var n = Number(value);
    if (value === null || value === undefined || value === "" || !isFinite(n)) {
      return "باھا تېخى بېكىتىلمىگەن";
    }
    var negative = n < 0;
    n = Math.abs(n);
    var hasFraction = Math.abs(n - Math.round(n)) > 0.0001;
    var fixed = hasFraction ? n.toFixed(2) : String(Math.round(n));
    var parts = fixed.split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return (negative ? "-" : "") + parts.join(",") + " ₺";
  }

  /* Shared with kt-set-cart.js: a set card's total uses the same currency format as every other card. */
  window.KutadguCatalogPrice = formatPrice;
  /* The favorites page builds set cards with the same card shape as the catalog. */
  window.KutadguCatalogStorefrontCard = storefrontCard;

  function firstAmount(values) {
    for (var i = 0; i < values.length; i++) {
      var v = values[i];
      if (v === null || v === undefined || v === "") continue;
      var n = Number(v);
      if (isFinite(n)) return n;
    }
    return null;
  }

  function totalFromRange(value) {
    var match = String(value || "").match(/\/(\d+|\*)$/);
    return match && match[1] !== "*" ? Number(match[1]) : null;
  }

  function isModifiedClick(ev) {
    return ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey;
  }

  function columnCount() {
    var w = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0;
    for (var i = 0; i < COLUMN_BREAKS.length; i++) {
      if (w >= COLUMN_BREAKS[i][0]) return COLUMN_BREAKS[i][1];
    }
    return PHONE_COLUMNS;
  }

  /* Shared shelf markup for other pages (favorites, my-books): the same functions that build
     books.html rows, so those pages use the same classes and CSS. */
  window.KutadguShelf = {
    columnCount: columnCount,
    bookHref: bookHref,
    formatPrice: formatPrice,
    coverItem: coverItem,
    metaItem: metaItem,
    shelfRow: shelfRow
  };

  /* ---------- DOM handles ---------- */

  var els = {
    clear: null,
    list: $("#catList"),
    pills: $("#catPills"),
    pager: $("#catPager"),
    title: $("#catTitle"),
    sub: $("#catSub"),
    sort: $("#catSort"),
    status: $("#catStatus"),
    input: $("#ktSearch"),
    form: $("form.kt-search")
  };

  var MODE = document.body && document.body.getAttribute("data-catalog-mode") === "credit" ? "credit" : "books";

  var categories = null;      /* [{ source, label }] once the directory has loaded */
  var state = null;           /* current view: q, source, sort, sortSet, page, credit */
  var loadSeq = 0;
  var controller = null;
  var routesReady = null;
  var lastCards = [];
  var lastCols = 0;
  var lastPaint = null;       /* last successful result, for repainting the heading */
  var inputTimer = null;
  var resizeTimer = null;

  /* ---------- URL state ---------- */

  function defaultSort(q) { return q ? "relevance" : "new"; }

  function normalizeSource(raw) {
    var s = String(raw == null ? "" : raw).trim().toLowerCase();
    if (/^[a-z0-9-]+\.html$/.test(s)) return s;
    if (/^[a-z0-9-]+$/.test(s)) return s + ".html";
    return "";
  }

  function readCredit(sp) {
    var C = window.KutadguCredits;
    if (!C) return null;
    var path = C.parseCreditPath ? C.parseCreditPath(location.pathname) : null;
    if (path && path.valid) return { role: path.role, id: path.id, fromPath: true };
    for (var i = 0; i < CREDIT_ROLES.length; i++) {
      var id = C.normalizeCreditId(sp.get(CREDIT_ROLES[i]));
      if (id) return { role: CREDIT_ROLES[i], id: id, fromPath: false };
    }
    return null;
  }

  function readNameFilter(sp) {
    for (var i = 0; i < NAME_ROLES.length; i++) {
      var name = cleanText(sp.get(NAME_ROLES[i]), 200);
      if (name) return { role: NAME_ROLES[i], name: name };
    }
    return null;
  }

  /* /author/<name> and the like: the page carries the person's name; otherwise it is looked up once. */
  var namesBySlug = {};

  function readNameFromPath() {
    var R = window.KutadguRoutes;
    var found = R && R.creditFromPath(location.pathname);
    if (!found) return null;
    var key = found.role + "/" + found.slug;
    var meta = document.querySelector('meta[name="kutadgu-credit"]');
    if (meta && meta.getAttribute("data-role") === found.role && meta.getAttribute("data-slug") === found.slug) {
      namesBySlug[key] = meta.getAttribute("content") || "";
    }
    return { role: found.role, slug: found.slug, name: namesBySlug[key] || "" };
  }

  /* Runs next() once state.name has a name to filter by. */
  function withName(next) {
    var wanted = state.name;
    if (!wanted || wanted.name) { next(); return; }
    var settle = function (name) {
      /* An address nobody owns matches no book. */
      namesBySlug[wanted.role + "/" + wanted.slug] = name || wanted.slug;
      if (state.name === wanted) {
        state.name = { role: wanted.role, slug: wanted.slug, name: name || wanted.slug };
        next();
      }
    };
    fetch(SB.url + "/rest/v1/rpc/find_public_credit", {
      method: "POST",
      headers: sbHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ p_slug: wanted.slug })
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (body) { settle(body && cleanText(body.name, 200)); }, function () { settle(""); });
  }

  function readState() {
    var sp = new URLSearchParams(location.search);
    var R = window.KutadguRoutes;
    var pathCategory = (R && R.pathCategory(location.pathname)) || "";
    var shellCategory = document.body ? document.body.getAttribute("data-initial-category") || "" : "";
    var q = cleanText(sp.get("q"), 120);
    var sortRaw = sp.get("sort") || "";
    var sortSet = SORT_VALUES.indexOf(sortRaw) >= 0 && (sortRaw !== "relevance" || !!q);
    var page = parseInt(sp.get("page"), 10);
    if (!(page >= 1)) page = 1;
    return {
      q: q,
      source: normalizeSource(sp.get("category") || pathCategory || shellCategory),
      sort: sortSet ? sortRaw : defaultSort(q),
      sortSet: sortSet,
      page: Math.min(page, 10000),
      credit: readCredit(sp),
      name: readNameFilter(sp) || readNameFromPath()
    };
  }

  /* The short address for a view on the live site; "" on preview hosts and older credit links. */
  function cleanBase(s) {
    var R = window.KutadguRoutes;
    if (isPreview || !R || s.credit) return "";
    if (s.name) return (s.name.slug && R.creditPath(s.name.role, s.name.slug)) || "/books";
    if (s.source) return R.categoryPath(s.source);
    return s.q ? "/search" : "/books";
  }

  function baseHref(s) {
    var clean = cleanBase(s);
    if (clean) return clean;
    if (s.name) return isPreview ? "/books.html" : "/books";
    if (s.credit && s.credit.fromPath && !isPreview) return "/" + s.credit.role + "/" + s.credit.id;
    if (isPreview) return MODE === "credit" ? "credit-books.html" : "books.html";
    return "/books";
  }

  function hrefFor(s) {
    var params = new URLSearchParams();
    var base = baseHref(s);
    var R = window.KutadguRoutes;
    /* A credit given by path already lives in the base URL on production. */
    if (s.credit && !(s.credit.fromPath && !isPreview)) params.set(s.credit.role, s.credit.id);
    /* So does a name with its own address. */
    if (s.name && base !== "/" + s.name.role + "/" + s.name.slug) params.set(s.name.role, s.name.name);
    if (s.q) params.set("q", s.q);
    if (s.source && !(R && base !== "/books" && base === R.categoryPath(s.source))) {
      params.set("category", !isPreview && R ? R.categorySlug(s.source) || s.source : s.source);
    }
    if (s.sortSet) params.set("sort", s.sort);
    if (s.page > 1) params.set("page", String(s.page));
    var qs = params.toString();
    return base + (qs ? "?" + qs : "");
  }

  function withState(patch) {
    var next = assign(state, patch);
    if (!next.sortSet) next.sort = defaultSort(next.q);
    if (next.sort === "relevance" && !next.q) {
      next.sort = "new";
      next.sortSet = false;
    }
    return next;
  }

  /* mode: "push" | "replace" | "none". scroll: bring the shelf list into view after loading. */
  function navigate(patch, mode, scroll) {
    state = withState(patch);
    if (mode !== "none") {
      var href = hrefFor(state);
      try {
        if (mode === "replace") history.replaceState(null, "", href);
        else history.pushState(null, "", href);
      } catch (e) { /* history unavailable */ }
    }
    syncControls();
    load(state, !!scroll);
  }

  /* ---------- Categories ---------- */

  function loadCategories() {
    return fetch(SB.url + "/rest/v1/rpc/list_public_book_categories", {
      method: "POST",
      headers: sbHeaders({ "Content-Type": "application/json" }),
      body: "{}"
    })
      .then(function (res) {
        if (!res.ok) throw new Error("status " + res.status);
        return res.json();
      })
      .then(function (body) {
        var rows = Array.isArray(body) ? body : (body && body.categories) || [];
        rows = rows.filter(function (row) { return row && row.source && !row.is_hidden && !row.retired; });
        if (!rows.length) return SEED_CATEGORIES;
        return rows.map(function (row) {
          return { source: String(row.source), label: String(row.label || row.source) };
        });
      })
      .catch(function () { return SEED_CATEGORIES; });
  }

  function labelFor(source) {
    if (source === HUB_SOURCE) return HUB_LABEL;
    var list = categories || SEED_CATEGORIES;
    for (var i = 0; i < list.length; i++) {
      if (list[i].source === source) return list[i].label;
    }
    return "";
  }

  /* ---------- Controls: pills, sort, search box, form action ---------- */

  function renderPills() {
    if (!els.pills) return;
    els.pills.textContent = "";
    var items = [{ source: "", label: ALL_LABEL }].concat(categories || []);
    items.forEach(function (c) {
      var active = c.source === state.source;
      var a = el("a", {
        class: "kt-cat-pill",
        href: hrefFor(assign(state, { source: c.source, page: 1 })),
        "aria-current": active ? "true" : null
      }, [c.label]);
      a.addEventListener("click", function (ev) {
        if (isModifiedClick(ev)) return;
        ev.preventDefault();
        navigate({ source: c.source, page: 1 }, "push", false);
      });
      els.pills.appendChild(a);
    });
  }

  function renderSort() {
    if (!els.sort) return;
    els.sort.textContent = "";
    var options = (state.q ? [RELEVANCE] : []).concat(SORTS);
    options.forEach(function (o) {
      els.sort.appendChild(el("option", { value: o.value, selected: !!state.sortSet && o.value === state.sort }, [o.label]));
    });
    /* No sort chosen: the visit order is shown, so no menu item is marked. */
    if (!state.sortSet) els.sort.selectedIndex = -1;
  }

  function syncControls() {
    if (els.input && document.activeElement !== els.input) els.input.value = state.q;
    if (els.form) els.form.setAttribute("action", baseHref(state));
    renderSort();
    renderPills();
  }

  /* ---------- Data ---------- */

  function bookRowCard(row) {
    return {
      title: String(row.title || ""),
      sub: String(row.author || ""),
      image: row.image_url,
      price: row.price,
      href: bookHref(row.id)
    };
  }

  /* Card for a normalized RPC item: a single book, or a multi-volume set. */
  function storefrontCard(item) {
    if (item.kind === "group") {
      var price = firstAmount([item.complete_set_price, item.effective_set_price, item.price]);
      if (price === null && item.member_prices && item.member_prices.length) {
        price = Math.min.apply(null, item.member_prices);
      }
      var count = Number(item.member_count) || (item.member_book_ids || []).length;
      var rep = item.representative_book_id || item.id;
      return {
        title: String(item.title || ""),
        sub: [item.author, count ? count + " توم" : ""].filter(Boolean).join(" · "),
        image: item.image_url,
        price: price,
        /* A set links to its series page on every host, as main does; the single-book fallback is only for unknown rows. */
        href: item.href || bookHref(rep),
        /* The volumes of the set: kt-set-cart.js adds them all from the card's cart button. */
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
      href: bookHref(item.id)
    };
  }

  function routesOnce(storefront) {
    if (!routesReady) {
      routesReady = Promise.resolve()
        .then(function () { return storefront.loadRoutes(); })
        .catch(function () { return null; });
    }
    return routesReady;
  }

  /* The direct REST path ranks one read window (eight pages) with the same relevance rules as the
     server RPC (kutadgu-search-rank.js), so a search still puts the best matches first if the RPC is down. */
  var RANK_WINDOW = PAGE_SIZE * 8;

  function fetchDirect(s, signal) {
    var offset = (s.page - 1) * PAGE_SIZE;
    var term = searchTerm(s.q);
    var rank = window.KutadguSearchRank && typeof window.KutadguSearchRank.rankHits === "function";
    var ranked = !!(term && rank && s.sort === "relevance");
    var params = new URLSearchParams({
      select: "id,title,author,price,image_url,source,category,created_at,isbn",
      is_active: "eq.true",
      order: DIRECT_ORDER[s.sort] || DIRECT_ORDER.new,
      limit: String(ranked ? RANK_WINDOW : PAGE_SIZE),
      offset: String(ranked ? 0 : offset)
    });
    if (s.source === HUB_SOURCE) {
      params.set("source", "in.(" + HUB_SOURCES.map(function (v) { return '"' + v + '"'; }).join(",") + ")");
    } else if (s.source) {
      params.set("source", "eq." + s.source);
    }
    if (term) {
      /* ISBN: digits (hyphens and spaces dropped) match the isbn column, as the RPC does. */
      var digits = term.replace(/[\s-]/g, "");
      var cols = ["title", "author", "category"];
      if (/^[0-9Xx]{5,}$/.test(digits)) cols.push("isbn");
      var parts = cols.map(function (c) {
        return c + ".ilike.*" + (c === "isbn" ? digits : term) + "*";
      });
      var bib = window.KutadguBibliography;
      if (cols.indexOf("isbn") >= 0 && bib && bib.isbnForms) {
        bib.isbnForms(digits).slice(1).forEach(function (form) { parts.push("isbn.ilike.*" + form + "*"); });
      }
      params.set("or", "(" + parts.join(",") + ")");
    }
    if (s.name) {
      params.set(s.name.role, "in.(" + nameVariants(s.name.name).map(quotedFilterValue).join(",") + ")");
    }
    if (s.credit && window.KutadguCredits && window.KutadguCredits.applyCreditFilter) {
      window.KutadguCredits.applyCreditFilter(params, { creditId: s.credit.id, creditRole: s.credit.role });
    }
    return fetch(SB.url + "/rest/v1/books?" + params.toString(), {
      signal: signal,
      headers: sbHeaders({ Prefer: "count=exact" })
    }).then(function (res) {
      if (!res.ok) throw new Error("status " + res.status);
      var total = totalFromRange(res.headers.get("content-range"));
      return res.json().then(function (rows) {
        var list = Array.isArray(rows) ? rows : [];
        if (!ranked) {
          return {
            items: list.map(bookRowCard),
            total: total,
            hasMore: total !== null ? offset + list.length < total : list.length === PAGE_SIZE
          };
        }
        var ordered = window.KutadguSearchRank.rankHits(list, s.q);
        var reachable = Math.min(total !== null ? total : ordered.length, RANK_WINDOW);
        return {
          items: ordered.slice(offset, offset + PAGE_SIZE).map(bookRowCard),
          total: total,
          hasMore: offset + PAGE_SIZE < reachable
        };
      });
    });
  }

  /* ---------- Browser copy of the last list ----------
     The last 24 books of the default /books listing are kept on this phone (public data only: title, author, price,
     cover address, link) together with the visit order they came from. A repeat visit draws them at once, then the
     normal query runs quietly: prices are corrected in place and nothing moves. If the session already has another
     order, or the copy is older than 14 days, nothing is drawn from it and the page loads as before. */
  var LAST_KEY = "kutadgu-books-last-v1";
  var LAST_TTL_MS = 14 * 24 * 3600 * 1000;
  var cachedPaint = null;

  function readLast() {
    try {
      var v = JSON.parse(localStorage.getItem(LAST_KEY) || "null");
      if (!v || v.v !== 1 || !v.seed || !Array.isArray(v.ids) || !Array.isArray(v.cards) || !v.cards.length) return null;
      if (!(Date.now() - Number(v.at) < LAST_TTL_MS)) return null;
      return v;
    } catch (e) { return null; }
  }
  function saveLast(cards) {
    try {
      var api = window.KutadguVisitOrder;
      var storage = visitStorage();
      if (!api || !storage) return;
      var visit = api.visitStore(storage).load();
      if (!visit || !visit.seed || !Array.isArray(visit.ids)) return;
      var keep = cards.slice(0, 24).map(function (c) {
        return { title: c.title, sub: c.sub, image: c.image, thumb: c.thumb || thumbFor(c.image) || "", price: c.price, href: c.href, set: c.set || null };
      });
      localStorage.setItem(LAST_KEY, JSON.stringify({ v: 1, at: Date.now(), seed: visit.seed, ids: visit.ids, cards: keep }));
    } catch (e) { /* storage full or blocked: the page just loads normally */ }
  }
  /* A book is the same book whether its link is /book/5 or the preview form ?id=5. */
  function hrefKey(h) {
    var m = /(?:\/book\/|[?&]id=)(\d+)/.exec(String(h || ""));
    return m ? "b" + m[1] : String(h || "");
  }
  function sameList(a, b) {
    if (!a || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i += 1) if (hrefKey(a[i].href) !== hrefKey(b[i].href)) return false;
    return true;
  }
  /* Draw the saved list before any request. Returns true when something was drawn. */
  function drawLast(s) {
    if (!isDiscovery(s) || s.page !== 1) return false;
    var last = readLast();
    if (!last) return false;
    var api = window.KutadguVisitOrder;
    var storage = visitStorage();
    if (!storage) return false;
    var store = api.visitStore(storage);
    var visit = store.load();
    if (visit && visit.seed !== last.seed) return false;
    if (!visit) store.save({ seed: last.seed, ids: last.ids, cursor: 0 });
    cachedPaint = last.cards;
    lastCards = last.cards;
    lastCols = columnCount();
    els.list.textContent = "";
    for (var i = 0; i < last.cards.length; i += lastCols) els.list.appendChild(shelfRow(last.cards.slice(i, i + lastCols), i === 0));
    els.list.setAttribute("aria-busy", "false");
    return true;
  }
  /* A cover that fails on its small picture shows the full one (server-written images carry data-full). */
  function armCoverFallback(root) {
    var imgs = root.querySelectorAll("img[data-full]");
    Array.prototype.forEach.call(imgs, function (img) {
      var full = img.getAttribute("data-full");
      var swap = function () {
        if (img.dataset.coverFull) return;
        img.dataset.coverFull = "1";
        img.src = full;
      };
      /* Only a picture that has really been asked for can have failed: a lazy one that has not started reports complete too. */
      if (img.getAttribute("loading") !== "lazy" && img.complete && img.naturalWidth === 0 && img.getAttribute("src")) swap();
      else img.addEventListener("error", swap, { once: true });
    });
  }

  /* The Worker wrote the first 24 books into the page (shared order, changed every 5 minutes). Keep that markup, adopt its
     order as this visit's order, and let load() quietly check price, stock and new books. Returns true when adopted. */
  function adoptSsr(s) {
    if (!els.list || els.list.getAttribute("data-ssr") !== "1") return false;
    var node = document.getElementById("ktSsr");
    var data = null;
    try { data = node ? JSON.parse(node.textContent) : null; } catch (e) { data = null; }
    if (!data || data.v !== 1 || !Array.isArray(data.cards) || !data.cards.length || !Array.isArray(data.ids)) return false;
    if (!isDiscovery(s) || s.page !== 1) return false;
    var storage = visitStorage();
    if (!storage) return false;
    var store = window.KutadguVisitOrder.visitStore(storage);
    var visit = store.load();
    if (!visit || visit.seed !== data.seed) store.save({ seed: data.seed, ids: data.ids, cursor: 0 });
    cachedPaint = data.cards;
    lastCards = data.cards;
    lastCols = data.cols;
    if (columnCount() !== data.cols) {
      lastCols = columnCount();
      els.list.textContent = "";
      for (var i = 0; i < data.cards.length; i += lastCols) els.list.appendChild(shelfRow(data.cards.slice(i, i + lastCols), i === 0));
    }
    armCoverFallback(els.list);
    els.list.setAttribute("aria-busy", "false");
    return true;
  }
  /* The fresh answer has the same books: correct the prices where they changed and leave everything else alone. */
  function patchPrices(cards) {
    var metas = els.list.querySelectorAll(".kt-meta-price");
    cards.forEach(function (c, i) {
      var node = metas[i];
      if (!node) return;
      var want = formatPrice(c.price);
      var had = node.getAttribute("data-price");
      if (had === null) had = String(cachedPaint[i] && cachedPaint[i].price);
      if (String(c.price) !== had) {
        node.textContent = want;
      }
      node.setAttribute("data-price", String(c.price));
    });
    lastCards = cards;
  }

  /* ---------- Visit discovery order: the default /books listing when no sort is chosen ----------
     Same rules as the old catalog (kutadgu-visit-order.js): one shuffled snapshot of the active ids per tab
     session, kept in sessionStorage, so paging and returning keep one order, and a new tab gets a new order.
     With multi-volume books on, the snapshot holds unit keys from the volume storefront. */
  var VISIT_PROBE = "kutadgu-books-visit-probe";
  var RECORD_SELECT = "id,title,author,price,image_url,source,category,created_at";

  function isDiscovery(s) {
    return !!window.KutadguVisitOrder && !s.sortSet && !s.q && !s.source && !s.credit && !s.name;
  }

  function visitStorage() {
    try {
      sessionStorage.setItem(VISIT_PROBE, "1");
      sessionStorage.removeItem(VISIT_PROBE);
      return sessionStorage;
    } catch (err) {
      return null;
    }
  }

  function groupedCatalog() {
    var storefront = window.KutadguVolumeStorefront;
    return storefront && storefront.enabled && storefront.enabled() && storefront.queryCatalog && storefront.listUnitIds ? storefront : null;
  }

  function indexRows(signal) {
    var grouped = groupedCatalog();
    if (grouped) {
      return routesOnce(grouped)
        .then(function () { return grouped.listUnitIds({ signal: signal }); })
        .then(function (ids) { return { grouped: true, rows: (ids || []).map(function (id) { return { id: id }; }) }; });
    }
    return window.KutadguVisitOrder.collectIdIndex(function (from, requested) {
      var params = new URLSearchParams({ select: "id,is_active", is_active: "eq.true", order: "id.asc" });
      return fetch(SB.url + "/rest/v1/books?" + params.toString(), {
        signal: signal,
        headers: sbHeaders({ Prefer: "count=exact", Range: from + "-" + (from + requested - 1), "Range-Unit": "items" })
      }).then(function (res) {
        if (!res.ok && res.status !== 416) throw new Error("status " + res.status);
        var body = res.status === 416 ? Promise.resolve([]) : res.json();
        return body.then(function (rows) {
          return { rows: Array.isArray(rows) ? rows : [], status: res.status, contentRange: res.headers.get("content-range") || "" };
        });
      });
    }).then(function (out) { return { grouped: false, rows: out.rows }; });
  }

  function ensureVisit(signal) {
    var api = window.KutadguVisitOrder;
    var store = api.visitStore(visitStorage());
    var visit = store.load();
    if (visit && Array.isArray(visit.ids)) return Promise.resolve(visit);
    return indexRows(signal).then(function (index) {
      var again = store.load();
      if (again && Array.isArray(again.ids)) return again;
      var ids = api.canonicalIds(index.rows, { allowNonCanonical: index.grouped });
      var seed = api.newSeed();
      var fresh = { seed: seed, ids: api.permuteIds(ids, seed), cursor: 0 };
      store.save(fresh);
      return store.load() || fresh;
    });
  }

  function recordRange(ids, from, ask, signal) {
    var params = new URLSearchParams({ select: RECORD_SELECT, is_active: "eq.true", id: "in.(" + ids.join(",") + ")" });
    return fetch(SB.url + "/rest/v1/books?" + params.toString(), {
      signal: signal,
      headers: sbHeaders({ Prefer: "count=exact", Range: from + "-" + (from + ask - 1), "Range-Unit": "items" })
    }).then(function (res) {
      if (!res.ok && res.status !== 416) throw new Error("status " + res.status);
      var body = res.status === 416 ? Promise.resolve([]) : res.json();
      return body.then(function (rows) {
        return { rows: Array.isArray(rows) ? rows : [], status: res.status, contentRange: res.headers.get("content-range") || "" };
      });
    });
  }

  function discoveryWindow(windowIds, signal) {
    var api = window.KutadguVisitOrder;
    var grouped = groupedCatalog();
    if (grouped) {
      return grouped.queryCatalog({ ids: windowIds, sort: "new", offset: 0, pageSize: windowIds.length }, { signal: signal })
        .then(function (res) {
          return (res.items || []).map(function (item) { item.unitKey = item.unit_key; return item; });
        });
    }
    return api.resolveIdWindow(windowIds, function (from, ask) { return recordRange(windowIds, from, ask, signal); });
  }

  /* Page N starts where page N-1 stopped in the snapshot. A hidden id still uses up its place, so the start is
     the stored cursor of the previous page, walked from page 1 when it is not known yet (a deep link). */
  var discoveryCursors = {};

  function pageStart(visit, page, signal) {
    var api = window.KutadguVisitOrder;
    var known = discoveryCursors[visit.seed] || (discoveryCursors[visit.seed] = {});
    if (page <= 1) return Promise.resolve(0);
    if (typeof known[page - 1] === "number") return Promise.resolve(known[page - 1]);
    var last = 0;
    var p;
    for (p = page - 1; p >= 1; p -= 1) {
      if (typeof known[p] === "number") { last = known[p]; break; }
    }
    var from = p >= 1 ? p + 1 : 1;
    var step = function (current, n) {
      if (n >= page) return Promise.resolve(current);
      return api.collectVisiblePage(visit.ids, current, PAGE_SIZE, function (windowIds) {
        return discoveryWindow(windowIds, signal);
      }).then(function (out) {
        known[n] = out.nextOffset;
        return step(out.nextOffset, n + 1);
      });
    };
    return step(last, from).then(function () { return known[page - 1]; });
  }

  function fetchDiscovery(s, signal) {
    var api = window.KutadguVisitOrder;
    return ensureVisit(signal).then(function (visit) {
      return pageStart(visit, s.page, signal).then(function (start) {
        return api.collectVisiblePage(visit.ids, start, PAGE_SIZE, function (windowIds) {
          return discoveryWindow(windowIds, signal);
        }).then(function (page) {
          var known = discoveryCursors[visit.seed] || (discoveryCursors[visit.seed] = {});
          known[s.page] = page.nextOffset;
          return {
            items: page.items.map(function (item) { return item.kind ? storefrontCard(item) : bookRowCard(item); }),
            total: visit.ids.length,
            hasMore: page.hasMore
          };
        });
      });
    });
  }

  /* Exact match on the stored value, also when it has a stray space at either end. */
  function nameVariants(name) {
    return [name, " " + name, name + " ", " " + name + " "];
  }
  function quotedFilterValue(value) {
    return '"' + String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  }

  function fetchPage(s, signal) {
    if (isDiscovery(s)) return fetchDiscovery(s, signal);
    var storefront = window.KutadguVolumeStorefront;
    if (s.name) return fetchDirect(s, signal);
    if (!storefront || !storefront.enabled || !storefront.enabled() || !storefront.queryCatalog) {
      return fetchDirect(s, signal);
    }
    return routesOnce(storefront).then(function () {
      var hub = s.source === HUB_SOURCE;
      return storefront.queryCatalog({
        search: s.q,
        source: hub ? "" : s.source,
        sources: hub ? HUB_SOURCES.slice() : null,
        sort: s.sort,
        creditId: s.credit ? s.credit.id : "",
        creditRole: s.credit ? s.credit.role : "",
        offset: (s.page - 1) * PAGE_SIZE,
        pageSize: PAGE_SIZE
      }, { signal: signal }).then(function (res) {
        return {
          items: (res.items || []).map(storefrontCard),
          total: res.total,
          near: !!res.near,
          hasMore: !!res.hasMore
        };
      });
    });
  }

  function identityFor(credit, signal) {
    if (!credit) return Promise.resolve(null);
    return fetch(SB.url + "/rest/v1/catalog_identities?select=id,display_name&id=eq." + encodeURIComponent(credit.id), {
      signal: signal,
      headers: sbHeaders()
    })
      .then(function (res) {
        if (!res.ok) throw new Error("status " + res.status);
        return res.json();
      })
      .then(function (rows) {
        var row = Array.isArray(rows) ? rows[0] : null;
        return row && row.display_name ? String(row.display_name) : null;
      })
      .catch(function (err) {
        if (err && err.name === "AbortError") throw err;
        return null;
      });
  }

  /* ---------- Rendering ---------- */

  /* Shelf covers use the small 480 px picture (the full-size cover stays on the book page). When a small one
     does not exist the full picture is used, so a cover is never blank. */
  function thumbFor(url) {
    try {
      var v = window.KutadguCoverVariants;
      return v && typeof v.variantUrl === "function" ? v.variantUrl(url, 480) || "" : "";
    } catch (e) { return ""; }
  }

  function coverItem(card, eager) {
    var title = card.title || "كىتاب";
    var link;
    if (isSafeCover(card.image)) {
      var full = String(card.image);
      /* card.thumb: kept with a saved or server-written card, because the cover-variants script may not have loaded yet. */
      var thumb = card.thumb || thumbFor(full);
      var img = el("img", {
        src: thumb || full,
        alt: "",
        width: 140,
        height: 203,
        loading: eager ? "eager" : "lazy",
        decoding: "async",
        class: "kt-img-fade"
      });
      if (eager) img.setAttribute("fetchpriority", "high");
      link = el("a", { class: "kt-cover", href: card.href, "aria-label": title }, [img]);
      /* One bounded retry for a transient cover failure, then the title placeholder. */
      img.addEventListener("error", function () {
        if (thumb && !img.dataset.coverFull) {
          img.dataset.coverFull = "1";
          img.src = full;
          return;
        }
        if (!img.dataset.coverRetried) {
          img.dataset.coverRetried = "1";
          setTimeout(function () {
            if (!img.isConnected) return;
            img.src = img.getAttribute("src") || img.src;
          }, 300);
          return;
        }
        link.textContent = "";
        link.classList.add("kt-cover--blank");
        link.appendChild(document.createTextNode(title));
      });
    } else {
      link = el("a", { class: "kt-cover kt-cover--blank", href: card.href, "aria-label": title }, [title]);
    }
    var li = el("li", { class: "kt-cover-item" }, [link]);
    markSet(li, card);
    return li;
  }

  /* A set card carries its group and volume ids, so kt-set-cart.js can add every volume at once. */
  function markSet(li, card) {
    if (!card.set) return;
    li.setAttribute("data-set-id", card.set.id);
    li.setAttribute("data-set-members", card.set.members.join(","));
    li.setAttribute("data-set-rep", card.set.rep);
  }

  function metaItem(card) {
    var children = [el("span", { class: "kt-meta-title" }, [card.title])];
    if (card.sub) children.push(el("span", { class: "kt-meta-author" }, [card.sub]));
    children.push(el("span", { class: "kt-meta-price", "data-price": String(card.price) }, [formatPrice(card.price)]));
    var li = el("li", { class: "kt-meta-item" }, [el("a", { class: "kt-meta-link", href: card.href }, children)]);
    markSet(li, card);
    return li;
  }

  function shelfRow(cards, first) {
    return el("div", { class: "kt-cat-row" }, [
      el("ul", { class: "kt-cat-covers" }, cards.map(function (c) { return coverItem(c, !!first); })),
      el("div", { class: "kt-plank", "aria-hidden": "true" }),
      el("ul", { class: "kt-cat-meta" }, cards.map(metaItem))
    ]);
  }

  /* Same count per row, size and spacing as the real row (kt-skeleton.js). */
  function skeletonRow(cols) {
    var parts = window.KutadguSkeleton.row({ coversClass: "kt-cat-covers", metaClass: "kt-cat-meta", count: cols });
    return el("div", { class: "kt-cat-row" }, [parts.covers, parts.plank, parts.meta]);
  }

  function showSkeleton() {
    lastCards = [];
    els.list.textContent = "";
    els.list.setAttribute("aria-busy", "true");
    var cols = columnCount();
    lastCols = cols;
    els.list.appendChild(skeletonRow(cols));
    els.list.appendChild(skeletonRow(cols));
    if (els.pager) els.pager.hidden = true;
  }

  function renderCards(cards) {
    lastCards = cards;
    var cols = columnCount();
    lastCols = cols;
    els.list.textContent = "";
    for (var i = 0; i < cards.length; i += cols) {
      var row = shelfRow(cards.slice(i, i + cols), i === 0);
      row.classList.add("kt-fade-in");
      els.list.appendChild(row);
    }
  }

  /* Nothing matched as typed: say that these are close matches, and still offer to ask the bookshop. */
  function paintNear(s, res) {
    [].forEach.call(els.list.querySelectorAll(".kt-near, .kt-near-ask"), function (node) { node.remove(); });
    if (!s.q || !res.near || !res.items.length) return;
    els.list.insertBefore(el("p", { class: "kt-near" }, ["يېقىن نەتىجىلەر"]), els.list.firstChild);
    var rank = window.KutadguSearchRank;
    if (!rank || typeof rank.askBookHtml !== "function") return;
    var ask = el("div", { class: "kt-near-ask" }, []);
    ask.innerHTML = rank.askBookHtml(s.q);
    els.list.appendChild(ask);
  }

  /* Every filter off: the bare catalog address. */
  function clearedState() {
    return assign(state, { q: "", source: "", credit: null, name: null, page: 1, sortSet: false, sort: "new" });
  }

  function renderEmpty(s) {
    var message = s.name ? "بۇ نامغا تەۋە كىتاب تېپىلمىدى." : s.credit
      ? "بۇ نامغا تەۋە ئاممىۋى كىتاب يوق."
      : s.q ? "بۇ ئىزدەشكە ماس كىتاب تاپالمىدۇق." : "بۇ تۈردە ھازىرچە كىتاب يوق.";
    var hint = s.q
      ? "باشقا سۆز بىلەن سىناپ بېقىڭ ياكى تۈرلەرنى كۆرۈڭ."
      : "باشقا تۈرلەردىن كىتاب كۆرەلەيسىز.";
    var clearHref = hrefFor(assign(s, { q: "", source: "", name: null, page: 1, sortSet: false }));
    els.list.textContent = "";
    var rank = window.KutadguSearchRank;
    var ask = s.q && rank && typeof rank.askBookHtml === "function";
    var box = el("div", { class: "kt-cat-state" }, ask ? [] : [
      el("strong", null, [message]),
      el("p", null, [hint])
    ]);
    if (ask) box.innerHTML = rank.askBookHtml(s.q);
    box.appendChild(el("a", { href: clearHref }, ["سۈزگۈچنى تازىلاش"]));
    els.list.appendChild(box);
  }

  function renderError() {
    lastCards = [];
    els.list.setAttribute("aria-busy", "false");
    els.list.textContent = "";
    var retry = el("button", { type: "button", class: "kt-cat-retry" }, ["قايتا سىناش"]);
    retry.addEventListener("click", function () { load(state, false); });
    els.list.appendChild(el("div", { class: "kt-cat-state", role: "alert" }, [
      el("strong", null, ["كىتابلارنى يۈكلەشتە خاتالىق كۆرۈلدى."]),
      retry
    ]));
    if (els.pager) els.pager.hidden = true;
  }

  function pagerLink(label, page, disabled, current, s) {
    var a = el("a", {
      class: "kt-cat-page",
      href: disabled ? null : hrefFor(assign(s, { page: page })),
      "aria-current": current ? "page" : null,
      "aria-disabled": disabled ? "true" : null
    }, [label]);
    if (!disabled) {
      a.addEventListener("click", function (ev) {
        if (isModifiedClick(ev)) return;
        ev.preventDefault();
        navigate({ page: page }, "push", true);
      });
    }
    return a;
  }

  /* Page numbers with gaps: 1 … current±2 … last. null marks a gap. */
  function pageWindow(page, last) {
    var out = [1];
    var from = Math.max(2, page - 2);
    var to = Math.min(last - 1, page + 2);
    if (from > 2) out.push(null);
    for (var i = from; i <= to; i++) out.push(i);
    if (to < last - 1) out.push(null);
    if (last > 1) out.push(last);
    return out;
  }

  function renderPager(s, res) {
    if (!els.pager) return;
    els.pager.textContent = "";
    var page = s.page;
    var total = res.total;
    var last = total !== null && total !== undefined
      ? Math.max(1, Math.ceil(total / PAGE_SIZE))
      : (res.hasMore ? page + 1 : page);
    if (last <= 1 && page <= 1) {
      els.pager.hidden = true;
      return;
    }
    els.pager.hidden = false;
    els.pager.setAttribute("aria-label", "بەتلەش");
    els.pager.appendChild(pagerLink("ئالدىنقى", page - 1, page <= 1, false, s));
    if (total !== null && total !== undefined) {
      pageWindow(page, last).forEach(function (n) {
        if (n === null) {
          els.pager.appendChild(el("span", { class: "kt-cat-gap", "aria-hidden": "true" }, ["…"]));
        } else {
          els.pager.appendChild(pagerLink(String(n), n, false, n === page, s));
        }
      });
    } else {
      els.pager.appendChild(el("span", { class: "kt-cat-page", "aria-current": "page" }, [String(page)]));
    }
    els.pager.appendChild(pagerLink("كېيىنكى", page + 1, page >= last, false, s));
  }

  function paintHeading(s, res, identityName) {
    var total = res.total;
    var count = total !== null && total !== undefined ? "جەمئىي " + total + " كىتاب" : "";
    var title;
    var sub = count;
    if (s.name) {
      title = s.name.name + " نىڭ كىتابلىرى";
      sub = count;
    } else if (s.credit) {
      title = identityName || CREDIT_NAMES[s.credit.role] || ALL_LABEL;
      var C = window.KutadguCredits;
      sub = C && C.summaryText ? C.summaryText(s.credit.role, total) : count;
    } else if (s.q) {
      title = "«" + s.q + "»";
      sub = ["ئىزدەش نەتىجىسى", count].filter(Boolean).join(" · ");
    } else if (s.source) {
      title = labelFor(s.source) || ALL_LABEL;
    } else {
      title = ALL_LABEL;
    }
    if (els.clear) {
      els.clear.hidden = !s.name;
      els.clear.setAttribute("href", hrefFor(clearedState()));
    }
    if (els.title) els.title.textContent = title;
    if (els.sub) els.sub.textContent = sub;
    document.title = title + " | " + SITE_NAME;
  }

  /* ---------- Loading ---------- */

  /* Placeholders never spin forever: after 10 seconds the request is cut and the error message shows. */
  var LOAD_TIMEOUT_MS = 10000;

  /* Search analytics: one event per search, sent after a pause of about 1.5 seconds (or at once on submit). */
  var searchLogger = null;
  var submitMark = false;
  function sendSearch(query, total) {
    try {
      var analytics = window.KutadguAnalytics;
      if (!analytics || typeof analytics.track !== "function") return;
      var core = window.KutadguAnalyticsCore;
      var events = core && typeof core.searchEvents === "function"
        ? core.searchEvents(query, total)
        : [{ name: "search", data: { query: String(query).trim().slice(0, 80), results: total == null || !isFinite(Number(total)) ? null : Math.max(0, Number(total)) } }];
      events.forEach(function (ev) { analytics.track(ev.name, ev.data); });
    } catch (e) { /* analytics never blocks the catalog */ }
  }
  function recordSearch(query, total, submitted) {
    try {
      var core = window.KutadguAnalyticsCore;
      if (core && typeof core.createSearchLogger === "function") {
        if (!searchLogger) {
          searchLogger = core.createSearchLogger(sendSearch);
          window.addEventListener("pagehide", function () { searchLogger.flush(); });
          document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") searchLogger.flush(); });
        }
        searchLogger.record(query, total, !!submitted);
        return;
      }
    } catch (e) { /* fall through to the plain call */ }
    sendSearch(query, total);
  }

  function load(s, scroll) {
    var seq = ++loadSeq;
    if (controller) controller.abort();
    controller = typeof AbortController === "function" ? new AbortController() : null;
    var signal = controller ? controller.signal : undefined;
    var timedOut = false;
    var timer = setTimeout(function () {
      if (seq !== loadSeq) return;
      timedOut = true;
      if (controller) controller.abort();
    }, LOAD_TIMEOUT_MS);
    if (cachedPaint && !(isDiscovery(s) && s.page === 1)) cachedPaint = null;
    if (!cachedPaint) showSkeleton();

    Promise.all([fetchPage(s, signal), identityFor(s.credit, signal)])
      .then(function (out) {
        clearTimeout(timer);
        if (seq !== loadSeq) return;
        var res = out[0];
        els.list.setAttribute("aria-busy", "false");
        lastPaint = { s: s, res: res, identity: out[1] };
        paintHeading(s, res, out[1]);
        if (cachedPaint && sameList(cachedPaint, res.items)) patchPrices(res.items);
        else if (res.items.length) renderCards(res.items);
        else renderEmpty(s);
        paintNear(s, res);
        cachedPaint = null;
        if (isDiscovery(s) && s.page === 1 && res.items.length) saveLast(res.items);
        renderPager(s, res);
        if (s.q) { recordSearch(s.q, res.total, submitMark); submitMark = false; }
        if (els.status) {
          els.status.textContent = res.total !== null && res.total !== undefined
            ? (res.total ? "جەمئىي " + res.total + " كىتاب تېپىلدى" : "ھېچ كىتاب تېپىلمىدى")
            : "";
        }
        if (scroll && els.list.scrollIntoView) {
          els.list.scrollIntoView({ block: "start", behavior: "smooth" });
        }
      })
      .catch(function (err) {
        clearTimeout(timer);
        if (seq !== loadSeq) return;
        if (err && err.name === "AbortError" && !timedOut) return;
        if (cachedPaint) { cachedPaint = null; return; } /* the saved list stays on screen when the network fails */
        renderError();
      });
  }

  /* ---------- Boot ---------- */

  function bindEvents() {
    if (els.clear) {
      els.clear.addEventListener("click", function (ev) {
        if (isModifiedClick(ev)) return;
        ev.preventDefault();
        clearTimeout(inputTimer);
        if (els.input) els.input.value = "";
        navigate({ q: "", source: "", credit: null, name: null, page: 1, sortSet: false, sort: "new" }, "push", false);
      });
    }

    if (els.sort) {
      els.sort.addEventListener("change", function () {
        navigate({ sort: els.sort.value, sortSet: true, page: 1 }, "push", false);
      });
    }

    if (els.input) {
      els.input.addEventListener("input", function () {
        clearTimeout(inputTimer);
        inputTimer = setTimeout(function () {
          navigate({ q: cleanText(els.input.value, 120), page: 1 }, "replace", false);
        }, DEBOUNCE_MS);
      });
    }

    if (els.form) {
      els.form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        clearTimeout(inputTimer);
        submitMark = true;
        navigate({ q: cleanText(els.input ? els.input.value : "", 120), page: 1 }, "push", false);
      });
    }

    window.addEventListener("popstate", function () {
      clearTimeout(inputTimer);
      state = readState();
      syncControls();
      withName(function () { load(state, false); });
    });

    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (lastCards.length && columnCount() !== lastCols) { renderCards(lastCards); if (lastPaint) paintNear(lastPaint.s, lastPaint.res); }
      }, 150);
    });
  }

  function boot() {
    if (!els.list || !els.pills) return;
    if (els.sub) {
      els.clear = el("a", { class: "kt-cat-clear", href: isPreview ? "/books.html" : "/books", hidden: "" }, ["بارلىق كىتابلار"]);
      els.sub.parentNode.insertBefore(els.clear, els.sub.nextSibling);
    }
    state = readState();
    if (els.input) els.input.value = state.q;
    syncControls();
    bindEvents();
    loadCategories().then(function (cats) {
      categories = cats;
      renderPills();
      /* A category heading needs the directory label, so repaint with the last result if it matches. */
      if (lastPaint && lastPaint.s.source === state.source && lastPaint.s.credit === state.credit) {
        paintHeading(lastPaint.s, lastPaint.res, lastPaint.identity);
      }
    });
    withName(function () {
      syncControls();
      if (!adoptSsr(state)) drawLast(state);
      load(state, false);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
