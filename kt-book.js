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
  var RELATED_LIMIT = 12;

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
        categoryLink.href = "/" + source;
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
    /* Only the sold-out notice is shown; an in-stock badge is not displayed. */
    var stock = $("#ktBookStock");
    if (stock && state === "out") {
      stock.textContent = "تۈگەپ كەتتى";
      stock.className = "kt-stock kt-stock--out";
      stock.hidden = false;
    }

    var add = $("#ktAddCart");
    if (add) {
      add.hidden = false;
      add.disabled = state === "out";
      add.addEventListener("click", function () { addToCart(id); });
    }

    var wa = $("#ktWhatsapp");
    if (wa) {
      wa.hidden = state === "out";
      wireWhatsapp(id, row);
    }

    if (inCart(id)) setMessage("بۇ كىتاب سېۋەتتە بار.");
  }

  /* ---------- Related books: the homepage shelf markup ---------- */

  function coverItem(book) {
    var title = String(book.title || "");
    var link;
    if (isSafeCover(book.image_url)) {
      var img = document.createElement("img");
      img.src = String(book.image_url);
      img.alt = "";
      img.width = 140;
      img.height = 210;
      img.loading = "lazy";
      img.decoding = "async";
      link = document.createElement("a");
      link.className = "kt-cover";
      link.href = bookHref(book.id);
      link.setAttribute("aria-label", title);
      link.appendChild(img);
      img.addEventListener("error", function () {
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

  function loadRelated(id, row) {
    var source = String(row.source || "");
    var section = $("#ktRelated");
    if (!section || !source) return;
    var all = $("#ktRelatedAll");
    if (all && isSafeCategoryPage(source)) all.href = "/" + source;

    var path = "books?select=id,title,author,price,image_url" +
      "&is_active=eq.true" +
      "&source=eq." + encodeURIComponent(source) +
      "&id=neq." + encodeURIComponent(id) +
      "&order=id.desc&limit=" + RELATED_LIMIT;

    sbGet(path).then(function (rows) {
      if (!Array.isArray(rows) || rows.length === 0) return;
      var covers = $("#ktRelatedCovers");
      var meta = $("#ktRelatedMeta");
      rows.forEach(function (book) {
        covers.appendChild(coverItem(book));
        meta.appendChild(metaItem(book));
      });
      section.hidden = false;
    }).catch(function () {
      /* related shelf stays hidden */
    });
  }

  /* ---------- Full fill when the server did not pre-render the shell (static preview) ---------- */

  var PLACEHOLDER_TITLE = "كىتاب";

  function isPrefilled() {
    var h1 = $(".book-detail-info h1");
    return !!h1 && h1.textContent.trim() !== "" && h1.textContent.trim() !== PLACEHOLDER_TITLE;
  }

  function metaRow(label, value) {
    var text = value === null || value === undefined ? "" : String(value).trim();
    if (!text) return null;
    var row = document.createElement("div");
    row.className = "book-meta-row";
    var l = document.createElement("div");
    l.className = "book-meta-label";
    l.textContent = label;
    var v = document.createElement("div");
    v.className = "book-meta-value";
    v.textContent = text;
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
      author.textContent = String(row.author);
      author.hidden = false;
    }

    var img = $(".book-cover-box img");
    if (img && isSafeCover(row.image_url)) {
      img.src = String(row.image_url);
      img.alt = title + " كىتاب مۇقاۋىسى";
      img.hidden = false;
    }

    var meta = $(".book-detail-info .book-meta");
    if (meta) {
      var rows = [
        metaRow("ئاپتورى", row.author),
        metaRow("تەرجىمە قىلغۇچى", row.translator),
        metaRow("نەشرىيات", row.publisher),
        metaRow("نەشر يىلى", row.publish_year),
        metaRow("ISBN", row.isbn),
        metaRow("بەت سانى", row.pages)
      ].filter(Boolean);
      meta.textContent = "";
      rows.forEach(function (r) { meta.appendChild(r); });
    }

    var desc = String(row.description || "").trim();
    var section = $(".dynamic-book-description");
    if (section && desc) {
      var p = section.querySelector("p");
      if (p) p.textContent = desc;
      section.hidden = false;
    }
  }

  /* ---------- Boot ---------- */

  function bookIdFromPage() {
    var m = location.pathname.match(/^\/book\/(\d+)\/?$/);
    if (m) return m[1];
    var q = new URLSearchParams(location.search).get("id") || "";
    return /^\d+$/.test(q) ? q : "";
  }

  function boot() {
    wireSearchFocus();
    watchBadges();

    var id = bookIdFromPage();
    if (!id) return;

    var columns = "id,title,author,price,image_url,source,stock,stock_status,is_active," +
      "description,publisher,translator,publish_year,isbn,pages";
    sbGet("books?select=" + columns + "&id=eq." + encodeURIComponent(id) + "&limit=1")
      .then(function (rows) {
        var row = Array.isArray(rows) ? rows[0] : null;
        if (!row || row.is_active === false) return;
        if (!isPrefilled()) fillFromRow(row);
        renderRow(id, row);
        loadRelated(id, row);
      })
      .catch(function () {
        /* keep the server-rendered details; buttons stay hidden without data */
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
