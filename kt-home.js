/*
  kt-home.js — the ONLY script for the rebuilt homepage (index.html) and /about.html.

  Reuses the existing backend without changing it:
  - Supabase project URL and PUBLIC publishable key (same values as supabase-config.js)
  - books table columns and R2 cover URLs stored in books.image_url
  - cart localStorage key "kutadgu-cart-v1" (same array shape as shop.js)
  - search destination /books?q=...
  - book detail URLs: /book/<numeric id>
  - category pages: /<source>.html, directory from list_public_book_categories
  - About text: store_homepage_about (id = 1), same as home-about-content.js
*/
(function () {
  "use strict";

  /* ---------- Auth link canonicalisation (same rules as supabase-config.js) ---------- */
  (function authGuard() {
    try {
      var sp = new URLSearchParams(location.search);
      var hp = new URLSearchParams(String(location.hash || "").replace(/^#/, ""));
      var type = String(sp.get("type") || hp.get("type") || "").toLowerCase();
      var generic = !!hp.get("provider_token") || (!!hp.get("access_token") && type !== "recovery");
      var recovery = !generic && type === "recovery";
      var authQuery = /[?&](code|token_hash)=/.test(location.search || "");
      if (location.hostname === "kutadgubilik.com" && (recovery || generic || authQuery)) {
        location.replace("https://www.kutadgubilik.com" + location.pathname + location.search + location.hash);
        return;
      }
      var file = (location.pathname.split("/").pop() || "index.html");
      if (recovery && file !== "reset-password.html") {
        var dest = new URL("reset-password.html", location.href);
        sp.forEach(function (value, key) { dest.searchParams.set(key, value); });
        dest.hash = location.hash || "";
        location.replace(dest.pathname + dest.search + dest.hash);
      }
    } catch (e) { /* fail open */ }
  })();

  var SB = {
    url: "https://fxlojnqwyojqjskfggmh.supabase.co",
    key: "sb_publishable_lqxWeLH9m7hGbPMUfVY0pA_bdcK-PzE"
  };
  var CART_KEY = "kutadgu-cart-v1";
  var COUNTS_CACHE_KEY = "kt-home-category-counts-v1";
  var COUNTS_TTL_MS = 10 * 60 * 1000;

  /* Same 18 categories as app-config.js catalogCategories; used only if the directory RPC is unavailable. */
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

  /* Shelves on the homepage. Each query is a PostgREST filter on public.books. */
  var SHELVES = [
    { id: "shelfRecommended", query: "is_recommended=eq.true", order: "id.desc" },
    { id: "shelfNew", query: "", order: "created_at.desc" },
    { id: "shelfLiterature", query: "source=eq.uyghur-adabiyati.html", order: "id.desc" }
  ];

  /* Classical couplets for the daily box. Rotates by day of year. */
  var COUPLETS = [
    { text: "كۆڭۈل بەردى بىلىمگە، يورۇدى جاھان، بىلىمسىز كىشىگە قاراڭغۇ ھامان.", source: "«قۇتادغۇبىلىك»تىن" }
  ];

  /* ---------- helpers ---------- */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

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

  function sbHeaders(extra) {
    var h = { apikey: SB.key, Authorization: "Bearer " + SB.key, Accept: "application/json" };
    if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }

  function sbGet(path, extra) {
    return fetch(SB.url + "/rest/v1/" + path, { headers: sbHeaders(extra) });
  }

  function isSafeCover(url) {
    var u = String(url || "").trim();
    if (!u) return false;
    if (/(?:^|\/)(?:sample-book-cover(?:\(\d+\))?|carousel-sample-cover)\.png(?:$|\?)/i.test(u)) return false;
    return /^https:\/\//i.test(u) || /^\/(?!\/)/.test(u);
  }

  /* Static preview hosts (*.pages.dev, localhost) have no Worker rewrite for /book/<id>,
     so they open the shell directly with ?id=. Production keeps /book/<id>. */
  function isStaticPreviewHost() {
    var h = String(location.hostname || "").toLowerCase();
    return /\.pages\.dev$/.test(h) || h === "localhost" || h === "127.0.0.1";
  }

  function bookHref(id) {
    var s = String(id == null ? "" : id).trim();
    if (/^\d+$/.test(s)) return isStaticPreviewHost() ? "/book-shell.html?id=" + s : "/book/" + s;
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

  /* ---------- Header: cart badge ---------- */

  var OWNER_KEY = "kutadgu-shop-owner-v1";

  /* Same rule as shop.js shopOwnerAllowsLocalDisplay: a cart saved by another account is not
     shown to the signed-in visitor. A guest owner or no owner counts. */
  function cartOwnerAllows() {
    var owner = "";
    try { owner = String(localStorage.getItem(OWNER_KEY) || "").trim(); } catch (e) { owner = ""; }
    if (!owner || owner === "guest") return true;
    if (owner === "stale") return false;
    var uid = "";
    try {
      var user = window.KutadguMember && window.KutadguMember.getUser && window.KutadguMember.getUser();
      uid = user && user.id ? String(user.id) : "";
    } catch (e) { uid = ""; }
    return !!uid && uid === owner;
  }

  function cartCount() {
    if (!cartOwnerAllows()) return 0;
    try {
      var value = JSON.parse(localStorage.getItem(CART_KEY));
      if (!Array.isArray(value)) return 0;
      return value.reduce(function (sum, line) {
        var qty = Number(line && line.qty);
        return sum + (isFinite(qty) && qty > 0 ? qty : 1);
      }, 0);
    } catch (e) {
      return 0;
    }
  }

  function paintCart() {
    var n = cartCount();
    $$("[data-cart-count]").forEach(function (badge) {
      if (n > 0) {
        badge.hidden = false;
        badge.textContent = String(n);
      } else {
        badge.hidden = true;
        badge.textContent = "0";
      }
    });
  }

  /* ---------- Header: focus-search buttons ---------- */

  function wireSearchFocus() {
    var input = $("#ktSearch");
    $$("[data-focus-search]").forEach(function (btn) {
      btn.addEventListener("click", function (event) {
        if (!input) return;
        event.preventDefault();
        window.scrollTo({ top: 0, behavior: "smooth" });
        setTimeout(function () { input.focus(); }, 250);
      });
    });
  }

  /* ---------- Daily couplet ---------- */

  function renderCouplet() {
    var textEl = $("#ktCoupletText");
    var sourceEl = $("#ktCoupletSource");
    if (!textEl || !COUPLETS.length) return;
    var now = new Date();
    var start = new Date(now.getFullYear(), 0, 0);
    var dayOfYear = Math.floor((now - start) / 86400000);
    var pick = COUPLETS[dayOfYear % COUPLETS.length];
    textEl.textContent = pick.text;
    if (sourceEl) sourceEl.textContent = pick.source;
  }

  /* ---------- Sidebar: categories and live counts ---------- */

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

  function readCountsCache() {
    try {
      var raw = sessionStorage.getItem(COUNTS_CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.at !== "number" || Date.now() - parsed.at > COUNTS_TTL_MS) return null;
      return parsed.counts || null;
    } catch (e) {
      return null;
    }
  }

  function writeCountsCache(counts) {
    try {
      sessionStorage.setItem(COUNTS_CACHE_KEY, JSON.stringify({ at: Date.now(), counts: counts }));
    } catch (e) { /* storage full or disabled */ }
  }

  /* Exact count per category: PostgREST returns the total in Content-Range. */
  function loadCounts(categories) {
    var cached = readCountsCache();
    if (cached) return Promise.resolve(cached);
    return Promise.all(categories.map(function (cat) {
      var path = "books?select=id&is_active=eq.true&limit=1&source=eq." + encodeURIComponent(cat.source);
      return sbGet(path, { Prefer: "count=exact" })
        .then(function (res) {
          if (!res.ok) throw new Error("status " + res.status);
          var match = /\/(\d+)$/.exec(res.headers.get("content-range") || "");
          return match ? Number(match[1]) : null;
        })
        .catch(function () { return null; });
    })).then(function (values) {
      var counts = {};
      categories.forEach(function (cat, i) { counts[cat.source] = values[i]; });
      writeCountsCache(counts);
      return counts;
    });
  }

  function renderToc(categories, counts) {
    var list = $("#ktTocList");
    if (!list) return;
    list.textContent = "";
    var sp = new URLSearchParams(location.search);
    categories.forEach(function (cat) {
      var count = counts ? counts[cat.source] : null;
      var hasCount = typeof count === "number" && count > 0;
      /* Same target as the static links in index.html: the catalog filter, not a redirect. */
      var href = !isStaticPreviewHost() && window.KutadguRoutes
        ? window.KutadguRoutes.categoryPath(cat.source)
        : (isStaticPreviewHost() ? "books.html" : "/books") + "?category=" + encodeURIComponent(cat.source);
      var active = sp.get("category") === cat.source;
      list.appendChild(el("li", null, [
        el("a", active ? { href: href, "aria-current": "true" } : { href: href }, [
          el("span", { class: "kt-toc-name" }, [cat.label]),
          el("span", { class: "kt-toc-leader", "aria-hidden": "true" }),
          el("span", { class: "kt-toc-count", hidden: !hasCount }, [hasCount ? String(count) : ""])
        ])
      ]));
    });
  }

  function loadToc() {
    if (!$("#ktTocList")) return;
    loadCategories().then(function (categories) {
      renderToc(categories, null);
      return loadCounts(categories).then(function (counts) {
        renderToc(categories, counts);
      });
    }).catch(function () {
      renderToc(SEED_CATEGORIES, null);
    });
  }

  /* ---------- Shelves ---------- */

  /* Shelf covers use the small 480 px picture (the full-size cover stays on the book page). When a small one
     does not exist the full picture is used, so a cover is never blank. */
  function thumbFor(url) {
    try {
      var v = window.KutadguCoverVariants;
      return v && typeof v.variantUrl === "function" ? v.variantUrl(url, 480) || "" : "";
    } catch (e) { return ""; }
  }

  function coverItem(book, eager) {
    var title = String(book.title || "");
    var link;
    if (isSafeCover(book.image_url)) {
      var full = String(book.image_url);
      var thumb = book.thumb || thumbFor(full);
      var img = el("img", {
        src: thumb || full,
        alt: "",
        width: 140,
        height: 210,
        loading: eager ? "eager" : "lazy",
        decoding: "async",
        class: "kt-img-fade"
      });
      if (eager) img.setAttribute("fetchpriority", "high");
      link = el("a", { class: "kt-cover", href: bookHref(book.id), "aria-label": title }, [img]);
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
      link = el("a", { class: "kt-cover kt-cover--blank", href: bookHref(book.id), "aria-label": title }, [title]);
    }
    return el("li", { class: "kt-cover-item" }, [link]);
  }

  function metaItem(book) {
    var href = bookHref(book.id);
    var children = [el("span", { class: "kt-meta-title" }, [String(book.title || "")])];
    if (book.author) children.push(el("span", { class: "kt-meta-author" }, [String(book.author)]));
    children.push(el("span", { class: "kt-meta-price" }, [formatPrice(book.price)]));
    return el("li", { class: "kt-meta-item" }, [el("a", { class: "kt-meta-link", href: href }, children)]);
  }

  var SHELF_TIMEOUT_MS = 10000;

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error("timeout")); }, ms);
      promise.then(function (value) { clearTimeout(timer); resolve(value); },
        function (err) { clearTimeout(timer); reject(err); });
    });
  }

  /* Browser copy: the last 12 books of each shelf are kept on this phone (public data only). A repeat visit draws them at
     once; the query then corrects prices in place, and swaps the row (with a soft fade) only when the books differ. */
  var SHELF_COPY_KEY = "kutadgu-home-shelves-v1";
  var SHELF_COPY_TTL_MS = 14 * 24 * 3600 * 1000;

  function readShelfCopy(id) {
    try {
      var v = JSON.parse(localStorage.getItem(SHELF_COPY_KEY) || "null");
      if (!v || v.v !== 1 || !(Date.now() - Number(v.at) < SHELF_COPY_TTL_MS)) return null;
      var rows = v.shelves && v.shelves[id];
      return Array.isArray(rows) && rows.length ? rows : null;
    } catch (e) { return null; }
  }
  function saveShelfCopy(id, rows) {
    try {
      var v = JSON.parse(localStorage.getItem(SHELF_COPY_KEY) || "null");
      if (!v || v.v !== 1) v = { v: 1, shelves: {} };
      v.at = Date.now();
      v.shelves[id] = rows.slice(0, 12).map(function (b) {
        return { id: b.id, title: b.title, author: b.author, price: b.price, image_url: b.image_url, thumb: b.thumb || thumbFor(b.image_url) || "" };
      });
      localStorage.setItem(SHELF_COPY_KEY, JSON.stringify(v));
    } catch (e) { /* storage full or blocked */ }
  }
  function sameBooks(a, b) {
    if (!a || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i += 1) if (String(a[i].id) !== String(b[i].id)) return false;
    return true;
  }
  function buildRows(shelf, rows, fade) {
    var realCovers = document.createElement("ul");
    realCovers.className = "kt-covers" + (fade ? " kt-fade-in" : "");
    realCovers.setAttribute("data-covers", "");
    var realMeta = document.createElement("ul");
    realMeta.className = "kt-meta" + (fade ? " kt-fade-in" : "");
    realMeta.setAttribute("data-meta", "");
    rows.forEach(function (book, i) {
      realCovers.appendChild(coverItem(book, shelf.id === SHELVES[0].id && i < 4));
      realMeta.appendChild(metaItem(book));
    });
    return { covers: realCovers, meta: realMeta };
  }

  /* Books the Worker wrote into the page: id and price are read back from the markup. */
  function readServed(stage) {
    var rows = [];
    Array.prototype.forEach.call(stage.querySelectorAll(".kt-meta-item"), function (li) {
      var a = li.querySelector("a");
      var m = a && /\/book\/(\d+)/.exec(a.getAttribute("href") || "");
      var p = li.querySelector(".kt-meta-price");
      if (m) rows.push({ id: m[1], price: p ? p.getAttribute("data-price") : null });
    });
    return rows.length ? rows : null;
  }

  /* Placeholders stand in for the books at once; the real row replaces them in place. */
  function loadShelf(shelf) {
    var root = document.getElementById(shelf.id);
    if (!root || !window.KutadguSkeleton) return;
    var stage = $(".kt-stage", root);
    var served = stage.getAttribute("data-ssr") === "1" ? readServed(stage) : null;
    var copy = served || readShelfCopy(shelf.id);
    var skel = KutadguSkeleton.row({ coversClass: "kt-covers", metaClass: "kt-meta", count: 8 });
    var covers = skel.covers;
    var meta = skel.meta;
    var plank = skel.plank;
    if (served) {
      /* The Worker already wrote this shelf into the page: keep it, then check prices quietly. */
      covers = $("[data-covers]", stage);
      meta = $("[data-meta]", stage);
      Array.prototype.forEach.call(stage.querySelectorAll("img[data-full]"), function (img) {
        var full = img.getAttribute("data-full");
        var swap = function () { if (!img.dataset.coverFull) { img.dataset.coverFull = "1"; img.src = full; } };
        /* Only a picture that has really been asked for can have failed: a lazy one that has not started reports complete too. */
        if (img.getAttribute("loading") !== "lazy" && img.complete && img.naturalWidth === 0 && img.getAttribute("src")) swap();
        else img.addEventListener("error", swap, { once: true });
      });
    } else stage.textContent = "";
    if (served) {
      /* nothing to draw */
    } else if (copy) {
      var first = buildRows(shelf, copy, false);
      covers = first.covers;
      meta = first.meta;
      stage.appendChild(covers);
      stage.appendChild(plank);
      stage.appendChild(meta);
    } else {
      stage.appendChild(covers);
      stage.appendChild(plank);
      stage.appendChild(meta);
      KutadguSkeleton.busy(root, true);
    }

    var path = "books?select=id,title,author,price,image_url&is_active=eq.true" +
      (shelf.query ? "&" + shelf.query : "") + "&order=" + shelf.order + "&limit=12";
    withTimeout(sbGet(path).then(function (res) {
      if (!res.ok) throw new Error("status " + res.status);
      return res.json();
    }), SHELF_TIMEOUT_MS)
      .then(function (rows) {
        KutadguSkeleton.busy(root, false);
        if (!Array.isArray(rows) || !rows.length) {
          root.hidden = true;
          return;
        }
        saveShelfCopy(shelf.id, rows);
        if (copy && sameBooks(copy, rows)) {
          /* Same books: only a changed price is corrected, nothing moves. */
          var prices = meta.querySelectorAll(".kt-meta-price");
          rows.forEach(function (book, i) {
            if (prices[i] && String(book.price) !== String(copy[i].price)) prices[i].textContent = formatPrice(book.price);
          });
          return;
        }
        var built = buildRows(shelf, rows, true);
        stage.replaceChild(built.covers, covers);
        stage.replaceChild(built.meta, meta);
      })
      .catch(function () {
        KutadguSkeleton.busy(root, false);
        if (!copy) root.hidden = true; /* with a saved row, it stays on screen when the network fails */
      });
  }

  /* Shared with kt-recent.js (the recently viewed shelf), so it uses the same card markup. */
  window.KutadguHomeShelf = { coverItem: coverItem, metaItem: metaItem, sbGet: sbGet };

  function loadShelves() {
    SHELVES.forEach(loadShelf);
  }

  /* ---------- About page overlay (store_homepage_about, id = 1) ---------- */

  var ABOUT_FIELDS = ["title", "intro", "paragraph1", "paragraph2", "closing", "chip1", "chip2", "chip3"];
  var ABOUT_MAX = { title: 80, intro: 500, paragraph1: 800, paragraph2: 800, closing: 500, chip1: 80, chip2: 80, chip3: 80 };

  function cleanAboutText(value, max) {
    var text = String(value == null ? "" : value).replace(/\u0000/g, "").replace(/[<>]/g, "");
    text = text.replace(/\s+/g, " ").trim();
    return text.length > max ? text.slice(0, max) : text;
  }

  function loadAboutOverlay() {
    if (!$("[data-about-field]")) return;
    sbGet("store_homepage_about?select=id,content&id=eq.1", { "Cache-Control": "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("status " + res.status);
        return res.json();
      })
      .then(function (rows) {
        var row = Array.isArray(rows) ? rows[0] : rows;
        var content = row && row.content;
        if (typeof content === "string") content = JSON.parse(content);
        if (!content || typeof content !== "object") return;
        ABOUT_FIELDS.forEach(function (name) {
          var node = $('[data-about-field="' + name + '"]');
          var text = cleanAboutText(content[name], ABOUT_MAX[name]);
          if (node && text) node.textContent = text;
        });
      })
      .catch(function () { /* keep the saved-in-HTML copy */ });
  }

  /* ---------- Static preview hosts: /books has no rewrite there, so books.html is used ---------- */

  function routePreviewBooksLinks() {
    if (!isStaticPreviewHost()) return;
    $$('a[href="/books"], a[href^="/books?"]').forEach(function (a) {
      a.setAttribute("href", "books.html" + a.getAttribute("href").slice("/books".length));
    });
    $$('form[action="/books"], form[action="/search"]').forEach(function (form) {
      form.setAttribute("action", "books.html");
    });
  }

  /* ---------- Boot ---------- */

  function boot() {
    wireSearchFocus();
    routePreviewBooksLinks();
    paintCart();
    /* The signed-in account is known a moment after paint: repaint so a foreign cart never lingers. */
    window.setTimeout(paintCart, 1500);
    document.addEventListener("kutadgu-member-change", paintCart);
    document.addEventListener("kutadgu-member-state-synced", paintCart);
    window.addEventListener("storage", function (e) {
      if (!e || e.key === CART_KEY || e.key === OWNER_KEY || e.key === null) paintCart();
    });
    window.addEventListener("pageshow", paintCart);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) paintCart();
    });

    if (document.body && document.body.getAttribute("data-page") === "home") {
      renderCouplet();
      loadToc();
      loadShelves();
    }
    loadAboutOverlay();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
