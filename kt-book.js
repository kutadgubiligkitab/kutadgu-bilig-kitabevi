/*
  kt-book.js — the only page script of the book detail page (/book/<id>).

  The server (api/book-public.js + kutadgu-public-book.js) still renders the title,
  author, cover, bibliographic rows and description into book-shell.html. This script adds:
  - price, stock status, breadcrumb and the two action buttons (Supabase row by id)
  - add-to-cart and WhatsApp ordering, delegated to window.kutadguShop from shop.js,
    so the cart key kutadgu-cart-v1 and the existing order flow stay unchanged
  - related books from the same category, on the homepage walnut shelf

  Same Supabase project and publishable key as kt-home.js; no backend changes.
*/
(function () {
  "use strict";

  var SB = {
    url: "https://fxlojnqwyojqjskfggmh.supabase.co",
    key: "sb_publishable_lqxWeLH9m7hGbPMUfVY0pA_bdcK-PzE"
  };
  var WHATSAPP_NUMBER = "905368999888";

  var CATEGORY_LABELS = {
    "romanlar.html": "رومانلار",
    "tarikhiy-romanlar.html": "تارىخىي رومانلار",
    "sheirlar.html": "شېئىرلار",
    "hekayiler.html": "ھېكايىلەر",
    "dastanlar.html": "داستانلار",
    "dunya-edebiyati.html": "دۇنيا ئەدەبىياتى",
    "adabiyat-roman.html": "ئەدەبىيات رومانلىرى",
    "uyghur-adabiyati.html": "ئۇيغۇر ئەدەبىياتى",
    "universal.html": "ئۇنىۋېرسال",
    "tibb.html": "تېبابەت ۋە ساغلاملىق",
    "derslik.html": "دەرسلىك",
    "terbiye.html": "پەرزەنت تەربىيەسى",
    "dini.html": "دىنىي كىتابلار",
    "children.html": "بالىلار كىتابلىرى",
    "dictionary.html": "لۇغەت",
    "grammar.html": "گرامماتىكا",
    "iqtisad.html": "ئىقتىساد",
    "taamlar.html": "تائاملار"
  };

  var OUT_OF_STOCK_STATUSES = ["out", "out_of_stock", "soldout", "sold-out", "تۈگەپ كەتتى"];

  function $(sel) { return document.querySelector(sel); }

  function sbHeaders() {
    return { apikey: SB.key, Authorization: "Bearer " + SB.key, Accept: "application/json" };
  }

  function sbGet(path) {
    return fetch(SB.url + "/rest/v1/" + path, { headers: sbHeaders() }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    });
  }

  function isSafeCover(url) {
    var u = String(url || "").trim();
    if (!u) return false;
    if (/(?:^|\/)(?:sample-book-cover(?:\(\d+\))?|carousel-sample-cover)\.png(?:$|\?)/i.test(u)) return false;
    return /^https:\/\//i.test(u) || /^\/(?!\/)/.test(u);
  }

  function isSafeCategoryPage(source) {
    return /^[a-z0-9-]+\.html$/i.test(String(source || ""));
  }

  /* Static preview hosts have no Worker rewrite for /book/<id>; use the shell directly. */
  function isStaticPreviewHost() {
    var h = String(location.hostname || "").toLowerCase();
    return /\.pages\.dev$/.test(h) || h === "localhost" || h === "127.0.0.1";
  }

  function bookHref(id) {
    return isStaticPreviewHost() ? "/book-shell.html?id=" + String(id) : "/book/" + String(id);
  }

  /* 280 -> "280 ₺"; 324.9 -> "324,90 ₺"; 1200 -> "1.200 ₺" */
  function formatPrice(value) {
    var n = Number(value);
    if (value === null || value === undefined || value === "" || !isFinite(n)) return "";
    var negative = n < 0;
    n = Math.abs(n);
    var hasFraction = Math.abs(n - Math.round(n)) > 0.0001;
    var fixed = hasFraction ? n.toFixed(2) : String(Math.round(n));
    var parts = fixed.split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return (negative ? "-" : "") + parts.join(",") + " ₺";
  }

  /* "in" when buyable (or stock unknown), "out" when sold out. */
  function stockState(row) {
    var status = String(row.stock_status || "").trim().toLowerCase();
    if (OUT_OF_STOCK_STATUSES.indexOf(status) >= 0) return "out";
    var text = row.stock === null || row.stock === undefined ? "" : String(row.stock).trim();
    if (/^(0|[1-9]\d*)$/.test(text) && Number(text) <= 0) return "out";
    return "in";
  }

  /* ---------- Cart badge: shop.js writes .cart-count; hide it when it reads 0 ---------- */

  function syncBadges() {
    var badges = document.querySelectorAll(".cart-count, [data-cart-count]");
    for (var i = 0; i < badges.length; i++) {
      var n = parseInt(badges[i].textContent, 10) || 0;
      badges[i].hidden = n <= 0;
    }
  }

  var pendingAuthor = "";

  function ensureAuthor() {
    var el = document.querySelector(".book-author");
    if (!el || !pendingAuthor || el.textContent.trim()) return;
    el.textContent = pendingAuthor;
    el.hidden = false;
  }

  function onPageChange() {
    syncBadges();
    ensureAuthor();
  }

  function watchBadges() {
    syncBadges();
    if (window.MutationObserver) {
      new MutationObserver(onPageChange).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true
      });
    }
    if (window.kutadguShop && typeof window.kutadguShop.updateBadge === "function") {
      try { window.kutadguShop.updateBadge(); } catch (e) { /* keep the page usable */ }
    }
  }

  /* ---------- Header search: mobile icon focuses the search box ---------- */

  function wireSearchFocus() {
    var buttons = document.querySelectorAll("[data-focus-search]");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener("click", function (event) {
        var input = $("#ktSearch");
        if (!input) return;
        event.preventDefault();
        window.scrollTo({ top: 0, behavior: "smooth" });
        setTimeout(function () { input.focus(); }, 250);
      });
    }
  }

  /* ---------- Cart and WhatsApp: existing shop.js logic ---------- */

  function shopReady() {
    return !!(window.kutadguShop && typeof window.kutadguShop.add === "function");
  }

  function inCart(id) {
    if (!shopReady() || typeof window.kutadguShop.cartHas !== "function") return false;
    try { return !!window.kutadguShop.cartHas(id); } catch (e) { return false; }
  }

  function setMessage(text) {
    var msg = $("#ktCartMsg");
    if (msg) msg.textContent = text;
  }

  function addToCart(id) {
    if (!shopReady()) {
      setMessage("سېۋەت ھازىر تەييار ئەمەس؛ بەتنى يېڭىلاپ قايتا سىناڭ.");
      return false;
    }
    var already = inCart(id);
    if (!already) {
      try { window.kutadguShop.add(id, 1); } catch (e) { /* message below reports the result */ }
    }
    var now = inCart(id);
    if (now) {
      setMessage(already ? "بۇ كىتاب سېۋەتتە بار." : "كىتاب سېۋەتكە قوشۇلدى.");
      syncBadges();
    } else {
      setMessage("كىتاب سېۋەتكە قوشۇلمىدى. بەتنى يېڭىلاپ قايتا سىناڭ.");
    }
    return now;
  }

  /* "Already in cart" state: solid lapis with a check mark. Clicking again removes the book. */
  var outOfStock = false;

  /* The shop toast is hidden on this page, so the visible message line carries the feedback. */
  function notify(text) {
    setMessage(text);
  }

  function removeFromCart(id) {
    if (!shopReady() || typeof window.kutadguShop.remove !== "function") return;
    window.kutadguShop.remove(id);
    notify("سېۋەتتىن ئېلىندى");
    setMessage("كىتاب سېۋەتتىن ئېلىندى.");
  }

  function checkIcon() {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.style.fill = "none";
    svg.style.stroke = "currentColor";
    svg.style.strokeWidth = "2";
    svg.style.strokeLinecap = "round";
    svg.style.strokeLinejoin = "round";
    svg.style.flex = "0 0 auto";
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M5 12.5l4.2 4.2L19 7");
    svg.appendChild(path);
    return svg;
  }

  /* Both cart buttons (main and phone buy bar) always show the same state. */
  /* ---------- App config gate: purchase waits for the book and app-config.js ----------
     Matches main: the add button stays disabled until config is ready. One retry on a
     failed or stalled config load, then the cart error line is shown. */
  var CONFIG_STALL_MS = 8000;
  var CONFIG_ERROR_TEXT = "كىتاب سېۋەتكە قوشۇلمىدى. بەتنى يېڭىلاپ قايتا سىناڭ.";
  var configRetried = false;
  var configTimer = null;

  function configState() {
    var api = window.kutadguShop;
    return api && typeof api.configState === "function" ? api.configState() : "pending";
  }

  /* The add button waits for app config AND the member/shop owner sync: shop.js refuses an add
     while identity is still bootstrapping, so enabling early would show "not added" to the visitor. */
  function addReady(id) {
    if (configState() !== "ready" || !setOnlySettled) return false;
    var api = window.kutadguShop;
    if (api && typeof api.identityBootstrapPending === "function") {
      try { if (api.identityBootstrapPending()) return false; } catch (e) { /* treat as settled */ }
    }
    /* shop.js add() silently ignores a book that is not in its catalog yet, so wait for it to be there. */
    if (id && !inShopCatalog(id)) {
      loadShopBook(id);
      return false;
    }
    return true;
  }

  function inShopCatalog(id) {
    var api = window.kutadguShop;
    try { return !!(api && typeof api.find === "function" && api.find(id)); } catch (e) { return false; }
  }

  /* One hydrate at a time per book. A hydrate can resolve before the remote catalog is ready and leave the
     book out, so a miss is retried on a timer with a growing delay (never a tight promise loop, which starved
     the page). Retries stop after SHOP_LOAD_CAP misses and start again when app config, member state or the
     catalog changes (resetShopLoads). The button stays disabled until the book is in the shop catalog. */
  var loadingShopBook = {};
  var shopLoadAttempts = {};
  var SHOP_LOAD_CAP = 40;
  var SHOP_RETRY_STEP_MS = 300;
  var SHOP_RETRY_MAX_MS = 4000;
  function resetShopLoads() { shopLoadAttempts = {}; }
  function loadShopBook(id) {
    var api = window.kutadguShop;
    if (!api || typeof api.hydrateBooksByIds !== "function" || loadingShopBook[id]) return;
    var attempts = shopLoadAttempts[id] || 0;
    if (attempts >= SHOP_LOAD_CAP) return;
    shopLoadAttempts[id] = attempts + 1;
    loadingShopBook[id] = true;
    Promise.resolve(api.hydrateBooksByIds([id])).then(function () {}, function () {}).then(function () {
      loadingShopBook[id] = false;
      var delay = inShopCatalog(id) ? 0 : Math.min(SHOP_RETRY_MAX_MS, SHOP_RETRY_STEP_MS * (attempts + 1));
      window.setTimeout(function () { paintCartButton(id); }, delay);
    });
  }

  function watchConfig(id) {
    document.addEventListener("kutadgu-member-state-synced", function () { resetShopLoads(); paintCartButton(id); });
    document.addEventListener("kutadgu:catalog-ready", function () { resetShopLoads(); paintCartButton(id); });
    function settle() {
      var s = configState();
      if (s === "ready") {
        resetShopLoads();
        clearTimeout(configTimer);
        configTimer = null;
      } else if (s === "failed") {
        onConfigStall(id);
        return;
      }
      paintCartButton(id);
    }
    document.addEventListener("kutadgu-app-config-state", settle);
    if (configState() === "pending") {
      configTimer = setTimeout(function () { onConfigStall(id); }, CONFIG_STALL_MS);
    }
    settle();
  }

  function onConfigStall(id) {
    clearTimeout(configTimer);
    configTimer = null;
    if (configState() === "ready") return paintCartButton(id);
    var api = window.kutadguShop;
    if (!configRetried) {
      configRetried = true;
      if (api && typeof api.retryAppConfig === "function") {
        try { api.retryAppConfig(); } catch (e) { /* the error line below still reports it */ }
      }
      configTimer = setTimeout(function () { onConfigStall(id); }, CONFIG_STALL_MS);
      return paintCartButton(id);
    }
    setMessage(CONFIG_ERROR_TEXT);
    paintCartButton(id);
  }

  function paintCartButton(id) {
    paintCartBtn($("#ktAddCart"), id);
    paintCartBtn($("#ktBuyCart"), id);
  }

  function paintCartBtn(btn, id) {
    if (!btn || btn.hidden) return;
    var on = inCart(id);
    var closed = !on && !addReady(id);
    btn.classList.toggle("is-pending", closed);
    btn.classList.toggle("is-on", on);
    btn.disabled = closed || (outOfStock && !on);
    btn.setAttribute("aria-label", on ? "سېۋەتتە بار" : "سېۋەتكە قوشۇش");
    btn.textContent = "";
    if (on) btn.appendChild(checkIcon());
    btn.appendChild(document.createTextNode(on ? "سېۋەتتە بار" : "سېۋەتكە قوشۇش"));
  }

  /* ---------- A volume of a set sold only as a whole («ئايرىم سېتىلمايدۇ») ----------
     No add button, WhatsApp order or phone buy bar for the single volume: one quiet line with a link
     to the set. The set box below keeps the whole-set button. The favorite stays. */
  var setOnlySettled = false;

  function setOnlyInfo(id) {
    var api = window.kutadguShop;
    return api && typeof api.isSetOnly === "function" ? api.isSetOnly(id) : null;
  }

  function applySetOnly(id) {
    var add = $("#ktAddCart");
    if (!add) return;
    var info = setOnlyInfo(id);
    var note = $("#ktSetOnlyNote");
    if (!info && !note) return;
    if (note) note.remove();
    var wa = $("#ktWhatsapp");
    add.hidden = !!info;
    if (wa) wa.hidden = !!info || outOfStock;
    if (buyBar) {
      buyBar.hidden = !!info;
      document.body.classList.toggle("has-buy-bar", !info);
    }
    if (info) {
      note = window.kutadguShop.setOnlyNote(info);
      note.id = "ktSetOnlyNote";
      var actions = $(".kt-book-actions");
      actions.parentNode.insertBefore(note, actions.nextSibling);
      setMessage("");
    } else {
      paintCartButton(id);
    }
  }

  function watchSetOnly(id) {
    var api = window.kutadguShop;
    var known = api && typeof api.setOnlyReady === "function" ? api.setOnlyReady() : null;
    function settle() {
      setOnlySettled = true;
      /* Only once the book row has been drawn; renderRow applies it itself otherwise. */
      if (rowRendered) {
        applySetOnly(id);
        paintCartButton(id);
      }
    }
    Promise.resolve(known).then(settle, settle);
    document.addEventListener("kutadgu:set-only-changed", function () {
      if (rowRendered) applySetOnly(id);
    });
  }

  var rowRendered = false;

  function wireWhatsapp(id, row) {
    var link = $("#ktWhatsapp");
    if (!link) return;
    var title = String(row.title || "").trim();
    var price = formatPrice(row.price);
    var lines = ["ئەسسالامۇ ئەلەيكۇم، بۇ كىتابنى زاكاز قىلماقچىمەن:", title];
    if (price) lines.push(price);
    lines.push(location.origin + bookHref(id));
    link.href = "https://wa.me/" + WHATSAPP_NUMBER + "?text=" + encodeURIComponent(lines.join("\n"));

    link.addEventListener("click", function (event) {
      if (!shopReady() || typeof window.kutadguShop.orderWithWhatsApp !== "function") return;
      event.preventDefault();
      if (!inCart(id) && !addToCart(id)) return;
      try { window.kutadguShop.orderWithWhatsApp(); } catch (e) {
        setMessage("زاكازنى ئەۋەتەلمىدى؛ قايتا سىناڭ.");
      }
    });
  }

  /* ---------- Book row: price, stock, breadcrumb, buttons ---------- */

  function renderRow(id, row) {
    var title = String(row.title || "").trim();
    if (title) {
      var crumb = $("#ktCrumbTitle");
      if (crumb) crumb.textContent = title;
    }

    var categoryLink = $("#ktCrumbCategory");
    if (categoryLink) {
      var source = String(row.source || "");
      var label = CATEGORY_LABELS[source];
      if (label && isSafeCategoryPage(source)) {
        categoryLink.textContent = label;
        categoryLink.href = categoryHref(source);
      }
    }

    /* Author line: server/shop.js credit roles win; fall back to the plain author column. */
    pendingAuthor = String(row.author || "").trim();
    ensureAuthor();

    var price = $("#ktBookPrice");
    var priceText = formatPrice(row.price);
    if (price && priceText) {
      price.textContent = priceText;
      price.hidden = false;
    }

    var state = stockState(row);
    /* Sold-out and low-stock notices use shop.js's stock engine (as on main); an in-stock badge is not displayed. */
    var stock = $("#ktBookStock");
    var lowInfo = null;
    if (state !== "out" && window.kutadguShop && typeof window.kutadguShop.stockInfo === "function") {
      lowInfo = window.kutadguShop.stockInfo({ stock: row.stock, stockStatus: row.stock_status });
    }
    if (stock && state === "out") {
      stock.textContent = "تۈگەپ كەتتى";
      stock.className = "kt-stock kt-stock--out stock-badge stock-out";
      stock.hidden = false;
    } else if (stock && lowInfo && lowInfo.key === "low" && lowInfo.label) {
      stock.textContent = lowInfo.label;
      stock.className = "kt-stock kt-stock--low stock-badge stock-low";
      stock.hidden = false;
    }

    var add = $("#ktAddCart");
    if (add) {
      add.hidden = false;
      outOfStock = state === "out";
      paintCartButton(id);
      add.addEventListener("click", function () {
        if (inCart(id)) {
          removeFromCart(id);
          paintCartButton(id);
          return;
        }
        /* shop.js add() ignores books it has not loaded yet, so fetch this book first (as the heart does). */
        var api = window.kutadguShop;
        var finish = function () { addToCart(id); paintCartButton(id); };
        if (api && typeof api.hydrateBooksByIds === "function" && typeof api.find === "function" && !api.find(id)) {
          Promise.resolve(api.hydrateBooksByIds([id])).then(finish, finish);
        } else {
          finish();
        }
      });
      /* Keep the button in step with the cart changed elsewhere (shelves, other tabs). */
      window.addEventListener("storage", function () { paintCartButton(id); });
      document.addEventListener("click", function () {
        window.setTimeout(function () { paintCartButton(id); }, 0);
      }, true);
    }

    var wa = $("#ktWhatsapp");
    if (wa) {
      wa.hidden = state === "out";
      wireWhatsapp(id, row);
    }

    if (inCart(id)) setMessage("بۇ كىتاب سېۋەتتە بار.");
  }

  /* ---------- Related books: the homepage shelf markup ---------- */

  /* Shelf covers use the small 480 px picture (the full-size cover stays on the book page). When a small one
     does not exist the full picture is used, so a cover is never blank. */
  function thumbFor(url) {
    try {
      var v = window.KutadguCoverVariants;
      return v && typeof v.variantUrl === "function" ? v.variantUrl(url, 480) || "" : "";
    } catch (e) { return ""; }
  }

  function coverItem(book) {
    var title = String(book.title || "");
    var link;
    if (isSafeCover(book.image_url)) {
      var img = document.createElement("img");
      var full = String(book.image_url);
      var thumb = thumbFor(full);
      img.src = thumb || full;
      img.alt = "";
      img.width = 140;
      img.height = 210;
      img.loading = "lazy";
      img.decoding = "async";
      img.className = "kt-img-fade";
      link = document.createElement("a");
      link.className = "kt-cover";
      link.href = bookHref(book.id);
      link.setAttribute("aria-label", title);
      link.appendChild(img);
      img.addEventListener("error", function () {
        if (thumb && !img.dataset.coverFull) {
          img.dataset.coverFull = "1";
          img.src = full;
          return;
        }
        link.textContent = "";
        link.classList.add("kt-cover--blank");
        link.appendChild(document.createTextNode(title));
      });
    } else {
      link = document.createElement("a");
      link.className = "kt-cover kt-cover--blank";
      link.href = bookHref(book.id);
      link.setAttribute("aria-label", title);
      link.textContent = title;
    }
    var li = document.createElement("li");
    li.className = "kt-cover-item";
    li.appendChild(link);
    return li;
  }

  function metaItem(book) {
    var a = document.createElement("a");
    a.className = "kt-meta-link";
    a.href = bookHref(book.id);
    var title = document.createElement("span");
    title.className = "kt-meta-title";
    title.textContent = String(book.title || "");
    a.appendChild(title);
    if (book.author) {
      var author = document.createElement("span");
      author.className = "kt-meta-author";
      author.textContent = String(book.author);
      a.appendChild(author);
    }
    var price = document.createElement("span");
    price.className = "kt-meta-price";
    price.textContent = formatPrice(book.price);
    a.appendChild(price);
    var li = document.createElement("li");
    li.className = "kt-meta-item";
    li.appendChild(a);
    return li;
  }

  /* Placeholders in the existing related rows (same classes, so the same size and spacing). */
  function skeletonInto(coversUl, metaUl, count) {
    var parts = KutadguSkeleton.row({ coversClass: "kt-covers", metaClass: "kt-meta", count: count });
    coversUl.textContent = "";
    metaUl.textContent = "";
    Array.prototype.slice.call(parts.covers.children).forEach(function (li) { coversUl.appendChild(li); });
    Array.prototype.slice.call(parts.meta.children).forEach(function (li) { metaUl.appendChild(li); });
    coversUl.classList.add("is-skeleton");
    coversUl.setAttribute("aria-hidden", "true");
    metaUl.setAttribute("aria-hidden", "true");
  }

  /* Similar books follow main's rule: same category, same subcategory first, this book excluded,
     storefront-visible only, newest first. The selection itself is shop.js detailRecommendations. */
  function loadRelated(id, row) {
    var section = $("#ktRelated");
    var covers = $("#ktRelatedCovers");
    var meta = $("#ktRelatedMeta");
    var all = $("#ktRelatedAll");
    var shop = window.kutadguShop;
    var category = String(row.category || "").trim();
    if (!section || !covers || !meta || !window.KutadguSkeleton) return;
    if (!shop || typeof shop.detailRecommendations !== "function" || !category) {
      section.hidden = true;
      return;
    }
    if (all && isSafeCategoryPage(String(row.source || ""))) all.href = categoryHref(String(row.source));

    /* Honour the storefront flag: wait for app config, then skip the query entirely when it is off. */
    var waited = 0;
    (function gate() {
      var state = typeof shop.configState === "function" ? shop.configState() : "ready";
      if (state === "pending" && waited < LOAD_TIMEOUT_MS) {
        waited += 100;
        window.setTimeout(gate, 100);
        return;
      }
      if (typeof shop.featureEnabled === "function" && !shop.featureEnabled("recommendations")) {
        section.hidden = true;
        return;
      }
      fetchRelated(id, row, shop);
    })();
  }

  /* Candidates: same category, same author, same publisher, then recent books. Each query is capped and a
     failed query only drops its tier. kt-related.js ranks them and fills the shelf at this width. */
  var RELATED_POOL = 24;
  var relatedState = null;

  function relatedSlots() {
    return window.KutadguRelated ? window.KutadguRelated.slotCount(window.innerWidth) : 4;
  }

  function fetchRelated(id, row, shop) {
    var section = $("#ktRelated");
    var covers = $("#ktRelatedCovers");
    var meta = $("#ktRelatedMeta");
    var category = String(row.category || "").trim();
    var author = String(row.author || "").trim();
    var publisher = String(row.publisher || "").trim();
    section.hidden = false;
    section.setAttribute("aria-busy", "true");
    skeletonInto(covers, meta, relatedSlots());

    /* Candidate rows are read here, not through shop.js queryCatalog: a remote query clears the shop's
       catalog cache, which would drop this book before the cart reads it. */
    var base = "books?select=*&is_active=eq.true&id=neq." + encodeURIComponent(id) +
      "&order=created_at.desc.nullslast,id.desc&limit=" + RELATED_POOL;
    var paths = [{ path: base + "&category=eq." + encodeURIComponent(category) }];
    if (author) paths.push({ path: base + "&author=eq." + encodeURIComponent(author) });
    if (publisher) paths.push({ path: base + "&publisher=eq." + encodeURIComponent(publisher) });
    paths.push({ path: base });

    var failures = 0;
    Promise.all(paths.map(function (query) {
      return withTimeout(sbGet(query.path), LOAD_TIMEOUT_MS).catch(function () { failures += 1; return []; });
    })).then(function (results) {
      if (failures === paths.length) throw new Error("related queries failed");
      var normalize = shop.normalizeCatalogBook;
      var pool = [];
      results.forEach(function (list) {
        (Array.isArray(list) ? list : []).forEach(function (raw, index) {
          pool.push(typeof normalize === "function" ? normalize(raw, index, true) : raw);
        });
      });
      var picked = window.KutadguRelated.select(row, pool, RELATED_POOL,
        function (item) { return shop.isStorefrontVisible(item); },
        function (item) { return shop.stockInfo(item).canBuy !== false; });
      relatedState = {
        rows: picked.map(function (item) {
          /* shop.js normalises covers to `image`; the shelf cards read the raw column name. */
          return { id: item.id, title: item.title, author: item.author, price: item.price, image_url: item.image || item.image_url || "" };
        })
      };
      section.setAttribute("aria-busy", "false");
      renderRelated();
    }).catch(function () {
      /* related shelf stays hidden when every query fails or times out; it never falls back to another category */
      section.setAttribute("aria-busy", "false");
      section.hidden = true;
    });
  }

  /* Draws as many books as the shelf shows at this width. Fewer books than slots are centered. */
  function renderRelated() {
    var section = $("#ktRelated");
    var covers = $("#ktRelatedCovers");
    var meta = $("#ktRelatedMeta");
    if (!section || !covers || !meta || !relatedState) return;
    var slots = relatedSlots();
    var rows = relatedState.rows.slice(0, slots);
    if (!rows.length) {
      section.hidden = true;
      return;
    }
    covers.textContent = "";
    meta.textContent = "";
    covers.classList.remove("is-skeleton");
    covers.removeAttribute("aria-hidden");
    meta.removeAttribute("aria-hidden");
    rows.forEach(function (item) {
      covers.appendChild(coverItem(item));
      meta.appendChild(metaItem(item));
    });
    section.style.setProperty("--kt-related-count", String(rows.length));
    section.classList.toggle("is-few", rows.length < slots);
    covers.classList.add("kt-fade-in");
    meta.classList.add("kt-fade-in");
  }

  var relatedResizeTimer = null;
  window.addEventListener("resize", function () {
    window.clearTimeout(relatedResizeTimer);
    relatedResizeTimer = window.setTimeout(function () {
      if (relatedState && !$("#ktRelated").hidden) renderRelated();
    }, 150);
  });

  /* ---------- Loading state: placeholders from the first paint until the book arrives ---------- */

  var LOAD_TIMEOUT_MS = 10000;

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error("timeout")); }, ms);
      promise.then(function (value) { clearTimeout(timer); resolve(value); },
        function (err) { clearTimeout(timer); reject(err); });
    });
  }

  function descriptionSkeleton(on) {
    var section = $(".dynamic-book-description");
    if (!section) return;
    var p = section.querySelector("p");
    if (!on) return;
    section.hidden = false;
    section.setAttribute("aria-busy", "true");
    if (!p) return;
    p.textContent = "";
    [0, 1, 2].forEach(function (i) {
      var line = document.createElement("span");
      line.className = "kt-skel-bar kt-skel-bar--author kt-skel-line" + (i === 2 ? " kt-skel-line--short" : "");
      line.setAttribute("aria-hidden", "true");
      p.appendChild(line);
    });
  }

  function setBookLoading(on) {
    document.body.classList.toggle("kt-book-loading", !!on);
    var section = $(".dynamic-book-description");
    if (section) section.setAttribute("aria-busy", on ? "true" : "false");
    if (!on) {
      var page = $(".kt-book-page");
      if (page) page.classList.add("kt-fade-in");
    }
  }

  function bookLoadFailed() {
    setBookLoading(false);
    var section = $(".dynamic-book-description");
    if (section) {
      var p = section.querySelector("p");
      if (p && p.querySelector(".kt-skel-line")) p.textContent = "";
      section.hidden = true;
    }
  }

  /* ---------- Full fill when the server did not pre-render the shell (static preview) ---------- */

  var PLACEHOLDER_TITLE = "كىتاب";

  function isPrefilled() {
    var h1 = $(".book-detail-info h1");
    return !!h1 && h1.textContent.trim() !== "" && h1.textContent.trim() !== PLACEHOLDER_TITLE;
  }

  function categoryHref(source) {
    if (isStaticPreviewHost() || !window.KutadguRoutes) return "/books?category=" + encodeURIComponent(source);
    return window.KutadguRoutes.categoryPath(source);
  }

  function nameHref(role, name) {
    var credits = window.KutadguCredits;
    return (credits && credits.creditNameHref(role, name)) || "/books?" + role + "=" + encodeURIComponent(name);
  }

  function metaRow(label, value, role) {
    var text = value === null || value === undefined ? "" : String(value).trim();
    if (!text) return null;
    var row = document.createElement("div");
    row.className = "book-meta-row";
    var l = document.createElement("div");
    l.className = "book-meta-label";
    l.textContent = label;
    var v = document.createElement("div");
    v.className = "book-meta-value";
    if (role) {
      /* Translator and publisher link to the catalog name filter, as the author does. */
      var link = document.createElement("a");
      link.className = "book-credit-name";
      link.href = nameHref(role, text);
      link.textContent = text;
      v.appendChild(link);
    } else {
      v.textContent = text;
    }
    row.appendChild(l);
    row.appendChild(v);
    return row;
  }

  function fillFromRow(row) {
    var title = String(row.title || "").trim();
    var h1 = $(".book-detail-info h1");
    if (h1 && title) h1.textContent = title;
    if (title) document.title = title + " - قۇتادغۇبىلىك كىتابخانىسى";

    var author = $(".book-detail-info .book-author");
    if (author && row.author) {
      /* The author name links to the catalog filter, as the legacy credit line did. */
      var authorName = String(row.author).trim();
      author.textContent = "";
      var authorLink = document.createElement("a");
      authorLink.className = "book-credit-name";
      authorLink.href = nameHref("author", authorName);
      authorLink.textContent = authorName;
      author.appendChild(authorLink);
      author.hidden = false;
    }

    var img = $(".book-cover-box img");
    if (img && isSafeCover(row.image_url)) {
      /* shop.js owns cover delivery (variant srcset, retry, fallback to the original). */
      if (window.kutadguShop && typeof window.kutadguShop.assignCoverImage === "function") {
        window.kutadguShop.assignCoverImage(img, String(row.image_url), { loading: "eager", fetchpriority: "high", bookId: row.id });
      } else {
        img.src = String(row.image_url);
      }
      img.alt = title + " كىتاب مۇقاۋىسى";
      img.hidden = false;
      /* Clicking the cover enlarges it in the lightbox (openGallery shows the cover first). */
      if (!img.getAttribute("data-zoom-wired")) {
        img.setAttribute("data-zoom-wired", "1");
        img.addEventListener("click", function () { openGallery(0, img); });
      }
    }

    var meta = $(".book-detail-info .book-meta");
    if (meta) {
      var rows = [
        metaRow("ئاپتورى", row.author, "author"),
        metaRow("تەرجىمە قىلغۇچى", row.translator, "translator"),
        metaRow("نەشرىيات", row.publisher, "publisher"),
        metaRow("نەشر يىلى", row.publish_year),
        metaRow("ISBN", row.isbn),
        metaRow("بەت سانى", row.pages)
      ].filter(Boolean);
      meta.textContent = "";
      rows.forEach(function (r) { meta.appendChild(r); });
    }

    showDescription(row.description);
  }

  /* ---------- Favorite: shop.js favorites storage ---------- */

  function favSaved(id) {
    if (!shopReady() || typeof window.kutadguShop.favHas !== "function") return false;
    try { return !!window.kutadguShop.favHas(id); } catch (e) { return false; }
  }

  /* Main heart button and the phone buy bar heart share one state. */
  function paintFavorite(id) {
    var saved = favSaved(id);
    ["#ktFavorite", "#ktBuyFav"].forEach(function (sel) {
      var btn = $(sel);
      if (!btn) return;
      btn.classList.toggle("is-favorite", saved);
      btn.setAttribute("aria-pressed", saved ? "true" : "false");
      if (sel === "#ktBuyFav") {
        btn.setAttribute("aria-label", saved ? "ياقتۇرۇلدى" : "ياقتۇرۇش");
        btn.setAttribute("title", saved ? "ياقتۇرۇلدى" : "ياقتۇرۇش");
        return;
      }
      var label = btn.querySelector(".kt-fav-label");
      if (label) label.textContent = saved ? "ياقتۇرۇلدى" : "ياقتۇرۇش";
    });
  }

  function wireFavorite(id) {
    if (!shopReady()) return;
    var targets = ["#ktFavorite", "#ktBuyFav"].map($).filter(Boolean);
    if (!targets.length) return;
    targets.forEach(function (btn) {
      btn.hidden = false;
      btn.addEventListener("click", function () {
        var api = window.kutadguShop;
        function run() {
          try { api.toggleFav(id); } catch (e) { /* shop.js shows its own message */ }
          paintFavorite(id);
        }
        if (typeof api.hydrateBooksByIds === "function" && typeof api.find === "function" && !api.find(id)) {
          Promise.resolve(api.hydrateBooksByIds([id])).then(run, run);
        } else {
          run();
        }
      });
    });
    paintFavorite(id);
    window.addEventListener("storage", function () { paintFavorite(id); });
  }

  /* ---------- Interior pages: books.gallery_images (the same column the old book page used) ---------- */

  var lightbox = null;
  var gallery = { cover: "", interior: [], title: "" };

  function svgIcon(d) {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
    return svg;
  }

  function closeLightbox() {
    if (!lightbox) return;
    var box = lightbox;
    lightbox = null;
    document.removeEventListener("keydown", box.onKey, true);
    document.documentElement.classList.remove("kt-lightbox-open");
    document.body.classList.remove("kt-lightbox-open");
    box.root.remove();
    if (box.opener && box.opener.focus) box.opener.focus();
  }

  /* urls: the full list, cover first. onShow(i) runs whenever the visible image changes. */
  function openLightbox(urls, index, title, opener, onShow) {
    closeLightbox();
    if (!urls.length) return;
    var current = index;
    var root = document.createElement("div");
    root.className = "kt-lightbox";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", title ? title + " — ئىچكى بەتلەر" : "ئىچكى بەتلەر");

    var stage = document.createElement("div");
    stage.className = "kt-lb-stage";

    var img = document.createElement("img");
    img.className = "kt-lb-img";
    img.alt = "";
    img.decoding = "async";

    var close = document.createElement("button");
    close.type = "button";
    close.className = "kt-lb-close";
    close.setAttribute("aria-label", "ياپ");
    close.appendChild(svgIcon("M6 6l12 12M18 6L6 18"));

    /* Reading order is right to left: "previous" sits on the right, "next" on the left. */
    var prev = document.createElement("button");
    prev.type = "button";
    prev.className = "kt-lb-nav kt-lb-prev";
    prev.setAttribute("aria-label", "ئالدىنقى بەت");
    prev.appendChild(svgIcon("M9 6l6 6-6 6"));

    var next = document.createElement("button");
    next.type = "button";
    next.className = "kt-lb-nav kt-lb-next";
    next.setAttribute("aria-label", "كېيىنكى بەت");
    next.appendChild(svgIcon("M15 6l-6 6 6 6"));

    var count = document.createElement("div");
    count.className = "kt-lb-count";
    count.setAttribute("aria-live", "polite");

    stage.appendChild(next);
    stage.appendChild(img);
    stage.appendChild(prev);
    root.appendChild(close);
    root.appendChild(stage);
    root.appendChild(count);

    function show(i) {
      current = (i + urls.length) % urls.length;
      img.src = urls[current];
      img.alt = title ? title + " — " + (current === 0 ? "مۇقاۋا" : "ئىچكى بەت " + current) : "";
      var single = urls.length < 2;
      prev.hidden = single;
      next.hidden = single;
      count.hidden = single;
      count.textContent = (current + 1) + " / " + urls.length;
      if (onShow) onShow(current);
    }

    function onKey(event) {
      if (event.key === "Escape") { event.preventDefault(); closeLightbox(); return; }
      if (event.key === "ArrowRight") { event.preventDefault(); show(current - 1); return; }
      if (event.key === "ArrowLeft") { event.preventDefault(); show(current + 1); return; }
      if (event.key === "Tab") {
        var focusables = [close, next, prev].filter(function (el) { return !el.hidden; });
        var first = focusables[0];
        var last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }

    close.addEventListener("click", closeLightbox);
    prev.addEventListener("click", function () { show(current - 1); });
    next.addEventListener("click", function () { show(current + 1); });
    root.addEventListener("click", function (event) {
      if (event.target === root || event.target === stage) closeLightbox();
    });

    var startX = null;
    root.addEventListener("touchstart", function (event) {
      startX = event.touches && event.touches[0] ? event.touches[0].clientX : null;
    }, { passive: true });
    root.addEventListener("touchend", function (event) {
      if (startX === null || !event.changedTouches || !event.changedTouches[0]) return;
      var dx = event.changedTouches[0].clientX - startX;
      startX = null;
      if (Math.abs(dx) < 40 || urls.length < 2) return;
      show(dx < 0 ? current + 1 : current - 1);
    }, { passive: true });

    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(root);
    document.documentElement.classList.add("kt-lightbox-open");
    document.body.classList.add("kt-lightbox-open");
    lightbox = { root: root, onKey: onKey, opener: opener };
    show(current);
    close.focus();
  }

  /* Cover first, then the interior pages. */
  function coverUrl() {
    var img = $(".book-cover-box img");
    var live = img ? img.getAttribute("src") || "" : "";
    if (isSafeCover(live)) return live;
    return isSafeCover(gallery.cover) ? gallery.cover : "";
  }

  function allUrls() {
    var cover = coverUrl();
    return (cover ? [cover] : []).concat(gallery.interior);
  }

  function setActiveThumb(index) {
    var thumbs = document.querySelectorAll(".kt-interior-thumb");
    Array.prototype.forEach.call(thumbs, function (btn) {
      var on = Number(btn.getAttribute("data-index")) === index;
      btn.classList.toggle("is-active", on);
      if (on) btn.setAttribute("aria-current", "true");
      else btn.removeAttribute("aria-current");
    });
  }

  function openGallery(index, opener) {
    var urls = allUrls();
    if (!urls.length) return;
    var start = Math.max(0, Math.min(index || 0, urls.length - 1));
    openLightbox(urls, start, gallery.title, opener || $(".book-cover-box img"), setActiveThumb);
  }

  function renderInterior(interior, title) {
    var section = $("#ktInterior");
    var list = $("#ktInteriorThumbs");
    var note = $("#ktInteriorNote");
    if (!section || !list || !interior.length) return;
    gallery.interior = interior;
    gallery.title = title;
    list.textContent = "";
    var cover = coverUrl();
    allUrls().forEach(function (url, i) {
      var li = document.createElement("li");
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = url === cover ? "kt-interior-thumb is-cover" : "kt-interior-thumb";
      btn.setAttribute("data-index", String(i));
      btn.setAttribute("aria-label", i === 0 ? "مۇقاۋا" : "ئىچكى بەت " + i);
      var img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      btn.appendChild(img);
      btn.addEventListener("click", function () { openGallery(i, btn); });
      li.appendChild(btn);
      list.appendChild(li);
    });
    if (note) note.textContent = interior.length + " بەت";
    section.hidden = false;
  }

  function loadInterior(id, cover, title) {
    gallery.cover = cover || "";
    var gal = window.KutadguGallery;
    if (!gal || typeof gal.normalizeGalleryImages !== "function") return;
    sbGet("books?select=gallery_images&id=eq." + encodeURIComponent(id) + "&limit=1")
      .then(function (rows) {
        var row = Array.isArray(rows) ? rows[0] : null;
        var urls = gal.normalizeGalleryImages(row && row.gallery_images, { coverUrl: cover, max: gal.MAX_GALLERY_IMAGES })
          .filter(isSafeCover);
        renderInterior(urls, title);
      })
      .catch(function () { /* no interior pages shown */ });
  }

  /* shop.js opens the cover through this entry point on book pages (its own overlay has no styles here). */
  window.KutadguBookGallery = {
    open: function (index, opener) { openGallery(index, opener); }
  };

  /* ---------- Description: 4 lines, then «تولۇق ئوقۇش» / «يىغىش» ---------- */

  var DESC_LINES = 4;
  var desc = { section: null, body: null, text: null, button: null, expanded: false, clampPx: 0, fullPx: 0, width: 0, timer: 0 };
  var reduceQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var descFrame = 0;

  function prefersReducedMotion() {
    return !!(reduceQuery && reduceQuery.matches);
  }

  function setDescLabel(expanded) {
    var label = desc.button.querySelector(".kt-desc-label");
    if (label) label.textContent = expanded ? "يىغىش" : "تولۇق ئوقۇش";
    desc.button.setAttribute("aria-expanded", expanded ? "true" : "false");
  }

  /* Builds the wrapper, the button and the listeners once. The text can be replaced later. */
  function setupDescription() {
    if (desc.section) return;
    var section = $(".dynamic-book-description");
    var text = section && section.querySelector("p");
    if (!section || !text) return;

    var body = document.createElement("div");
    body.className = "kt-desc-body";
    body.id = "ktDescBody";
    text.parentNode.insertBefore(body, text);
    body.appendChild(text);

    var button = document.createElement("button");
    button.type = "button";
    button.className = "kt-desc-toggle";
    button.id = "ktDescToggle";
    button.hidden = true;
    button.setAttribute("aria-controls", "ktDescBody");
    button.setAttribute("aria-expanded", "false");
    var label = document.createElement("span");
    label.className = "kt-desc-label";
    label.textContent = "تولۇق ئوقۇش";
    button.appendChild(label);
    var svg = svgIcon("M6 9l6 6 6-6");
    svg.setAttribute("class", "kt-desc-chevron");
    button.appendChild(svg);
    button.addEventListener("click", toggleDescription);
    section.appendChild(button);

    desc.section = section;
    desc.body = body;
    desc.text = text;
    desc.button = button;

    window.addEventListener("resize", scheduleDescMeasure);
    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        var width = Math.round(section.getBoundingClientRect().width);
        if (width !== desc.width) scheduleDescMeasure();
      }).observe(section);
    }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleDescMeasure);
  }

  function scheduleDescMeasure() {
    cancelAnimationFrame(descFrame);
    descFrame = requestAnimationFrame(measureDescription);
  }

  /* Measures the real rendered height with the clamp removed, so line wrapping
     at the current width decides whether the button is needed. */
  function measureDescription() {
    if (!desc.section || desc.section.hidden) return;
    var body = desc.body, text = desc.text, button = desc.button;
    var style = getComputedStyle(text);
    var lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 17) * 2;

    body.style.transition = "none";
    body.style.maxHeight = "none";
    body.classList.remove("is-clamped");
    desc.fullPx = text.getBoundingClientRect().height;
    body.style.transition = "";
    desc.clampPx = lineHeight * DESC_LINES;
    desc.width = Math.round(desc.section.getBoundingClientRect().width);

    if (desc.fullPx <= desc.clampPx + 1) {
      desc.expanded = false;
      button.hidden = true;
      setDescLabel(false);
      body.style.maxHeight = "";
      return;
    }
    button.hidden = false;
    setDescLabel(desc.expanded);
    if (desc.expanded) {
      body.style.maxHeight = "none";
    } else {
      body.style.maxHeight = desc.clampPx + "px";
      body.classList.add("is-clamped");
    }
  }

  function toggleDescription() {
    if (!desc.button || desc.button.hidden) return;
    var body = desc.body;
    var next = !desc.expanded;
    desc.expanded = next;
    clearTimeout(desc.timer);
    var duration = prefersReducedMotion() ? 0 : 250;

    if (next) {
      body.classList.remove("is-clamped");
      body.style.maxHeight = desc.clampPx + "px";
      void body.offsetHeight;
      body.style.maxHeight = desc.fullPx + "px";
      desc.timer = setTimeout(function () {
        if (desc.expanded) body.style.maxHeight = "none";
      }, duration);
    } else {
      body.style.maxHeight = desc.fullPx + "px";
      void body.offsetHeight;
      body.classList.add("is-clamped");
      body.style.maxHeight = desc.clampPx + "px";
      var heading = desc.section.querySelector("h2");
      if (heading && heading.getBoundingClientRect().top < 0) {
        heading.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
      }
    }
    setDescLabel(next);
  }

  /* Puts a description into the section (or hides the section when it is empty), then measures it. */
  function showDescription(text) {
    setupDescription();
    if (!desc.section) return;
    var value = String(text || "").trim();
    desc.text.textContent = value;
    if (!value) {
      desc.section.hidden = true;
      desc.button.hidden = true;
      return;
    }
    desc.section.hidden = false;
    measureDescription();
  }

  /* Test and debug hook: the same path the boot uses for the description text. */
  window.KutadguBookDescription = { show: showDescription };

  /* ---------- Boot ---------- */

  function bookIdFromPage() {
    var m = location.pathname.match(/^\/book\/(\d+)\/?$/);
    if (m) return m[1];
    var q = new URLSearchParams(location.search).get("id") || "";
    return /^\d+$/.test(q) ? q : "";
  }

  /* /books is a Vercel rewrite; static preview hosts have no such rewrite, so they use books.html. */
  function fixCatalogLinks() {
    if (!isStaticPreviewHost()) return;
    document.querySelectorAll('a[href="/books"]').forEach(function (a) { a.setAttribute("href", "/books.html"); });
    document.querySelectorAll('form[action="/books"], form[action="/search"]').forEach(function (f) { f.setAttribute("action", "/books.html"); });
  }

  /* ---------- Phone buy bar (below 768px) ----------
     Slides in at the bottom once the main price and buttons have scrolled off the top.
     Its cart and heart buttons use the same logic and state as the main ones. */

  var buyBar = null;

  function syncBuyBarOffset() {
    var nav = $(".kt-bottom-nav");
    var navShown = !!nav && getComputedStyle(nav).display !== "none";
    var offset = navShown ? Math.ceil(nav.getBoundingClientRect().height) + "px" : "env(safe-area-inset-bottom)";
    document.documentElement.style.setProperty("--kt-buy-offset", offset);
  }

  function showBuyBar(on) {
    if (!buyBar) return;
    buyBar.classList.toggle("is-shown", !!on);
    buyBar.setAttribute("aria-hidden", on ? "false" : "true");
  }

  function setupBuyBar(id, row) {
    var bar = $("#ktBuyBar");
    var actions = $(".kt-book-actions");
    if (!bar || !actions) return;
    buyBar = bar;
    document.body.classList.add("has-buy-bar");
    syncBuyBarOffset();
    window.addEventListener("resize", syncBuyBarOffset);
    var nav = $(".kt-bottom-nav");
    if (nav && typeof ResizeObserver !== "undefined") new ResizeObserver(syncBuyBarOffset).observe(nav);

    var src = coverUrl();
    var thumb = $("#ktBuyBarThumb");
    if (thumb && isSafeCover(src)) thumb.src = src;
    else if (thumb && thumb.parentElement) thumb.parentElement.hidden = true;

    var title = $("#ktBuyBarTitle");
    var heading = $(".book-detail-info h1");
    if (title) title.textContent = String(row.title || "").trim() || (heading ? heading.textContent : "");
    var price = $("#ktBuyBarPrice");
    var mainPrice = $("#ktBookPrice");
    if (price && mainPrice) price.textContent = mainPrice.textContent;

    var buy = $("#ktBuyCart");
    if (buy) {
      buy.hidden = outOfStock;
      buy.addEventListener("click", function () {
        if (inCart(id)) removeFromCart(id);
        else addToCart(id);
        paintCartButton(id);
      });
    }
    var sold = $("#ktBuySold");
    if (sold) sold.hidden = !outOfStock;
    paintCartButton(id);

    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          /* Show only when the action row has left the top of the screen. */
          showBuyBar(!entry.isIntersecting && entry.boundingClientRect.bottom <= 0);
        });
      });
      io.observe(actions);
    }
  }

  function boot() {
    wireSearchFocus();
    watchBadges();
    fixCatalogLinks();
    setupDescription();
    measureDescription();

    var id = bookIdFromPage();
    if (!id) return bookLoadFailed();
    watchSetOnly(id);
    watchConfig(id);
    descriptionSkeleton(true);

    var columns = "id,title,author,price,image_url,source,stock,stock_status,is_active," +
      "description,publisher,translator,publish_year,isbn,pages,category";
    withTimeout(sbGet("books?select=" + columns + "&id=eq." + encodeURIComponent(id) + "&limit=1"), LOAD_TIMEOUT_MS)
      .then(function (rows) {
        var row = Array.isArray(rows) ? rows[0] : null;
        if (!row || row.is_active === false) return bookLoadFailed();
        if (!isPrefilled()) fillFromRow(row);
        else showDescription(row.description);
        setBookLoading(false);
        /* Successful load of a published book only: kt-recent.js records it. */
        document.dispatchEvent(new CustomEvent("kutadgu:book-viewed", { detail: { id: String(row.id || id) } }));
        renderRow(id, row);
        wireFavorite(id);
        setupBuyBar(id, row);
        rowRendered = true;
        applySetOnly(id);
        loadRelated(id, row);
        loadInterior(id, row.image_url, String(row.title || "").trim());
      })
      .catch(function () {
        /* keep the server-rendered details; buttons stay hidden without data */
        bookLoadFailed();
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
