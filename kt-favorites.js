/*
  kt-favorites.js — the saved-books shelf on favorites.html, and the same shelf inside
  my-books.html.

  Rows are built by window.KutadguShelf (kt-catalog.js), so they use the books.html classes
  and CSS: the same column counts, walnut plank, covers and title / author / price spacing.
  Books come from window.kutadguShop (shop.js) favorites and catalog lookup; the favorites
  storage is not changed here.

  - favorites.html: heading count, shelf, and a warm empty state with a lapis button.
  - Unsaving with the heart fades the book out and re-flows the shelf.
  - my-books.html: shop.js calls window.KutadguShelfRender for its list tabs.
*/
(function () {
  "use strict";

  var LEAVE_MS = 240;

  function shop() {
    var api = window.kutadguShop;
    return api && typeof api.find === "function" ? api : null;
  }

  function shelf() {
    return window.KutadguShelf || null;
  }

  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function isPreviewHost() {
    return /^(localhost|127\.0\.0\.1)$|\.pages\.dev$/i.test(location.hostname);
  }

  function uniq(list) {
    return list.filter(function (v, i) { return list.indexOf(v) === i; });
  }

  function favIds() {
    var api = shop();
    return api ? api.favorites().map(String) : [];
  }

  /* A set is saved through its representative book. saved id -> catalog set unit, or null for a single book. */
  var setUnits = {};
  var setPending = {};

  function resolveSets(ids) {
    var storefront = window.KutadguVolumeStorefront;
    var missing = ids.filter(function (id) { return !(id in setUnits) && !setPending[id]; });
    if (!missing.length || !storefront || typeof storefront.mapBookIdsToUnits !== "function") return;
    missing.forEach(function (id) { setPending[id] = true; });
    var settle = function (units) {
      missing.forEach(function (id) { setUnits[id] = null; setPending[id] = false; });
      (units || []).forEach(function (u) {
        var rep = u && String(u.representative_book_id || "");
        if (u && u.kind === "group" && missing.indexOf(rep) >= 0) setUnits[rep] = u;
      });
      repaintFavorites();
    };
    Promise.resolve(storefront.mapBookIdsToUnits(missing)).then(settle, function () { settle([]); });
  }

  function favBooks() {
    var api = shop();
    if (!api) return [];
    var ids = favIds();
    resolveSets(ids);
    return ids.map(function (id) {
      if (setUnits[id]) return { id: id, setUnit: setUnits[id] };
      var b = api.find(id);
      return b && api.isStorefrontVisible(b) ? b : null;
    }).filter(Boolean);
  }

  function cardFor(book) {
    var s = shelf();
    if (book.setUnit && window.KutadguCatalogStorefrontCard) {
      /* One card for the whole set: its title, cover, total and link to the series page. */
      var set = window.KutadguCatalogStorefrontCard(book.setUnit);
      return { id: String(book.id), title: set.title, sub: set.sub, image: set.image, price: set.price, href: set.href, set: set.set };
    }
    return {
      id: String(book.id),
      title: String(book.title || ""),
      sub: String(book.author || ""),
      image: book.image || book.image_url || "",
      price: book.price,
      href: s.bookHref(book.id)
    };
  }

  /* Rows of books.html shelf markup. Each cover and meta item carries its book id. */
  /* Placeholders while the saved books load: the shared shelf skeleton, at most two rows. */
  function renderLoading(host, count) {
    var s = shelf();
    if (!s || !window.KutadguSkeleton || !host) return;
    var cols = s.columnCount();
    var total = Math.min(count, cols * 2);
    var list = document.createElement("section");
    list.className = "kt-cat-list";
    for (var i = 0; i < total; i += cols) {
      var parts = window.KutadguSkeleton.row({ coversClass: "kt-cat-covers", metaClass: "kt-cat-meta", count: Math.min(cols, total - i) });
      var row = document.createElement("div");
      row.className = "kt-cat-row";
      row.appendChild(parts.covers);
      row.appendChild(parts.plank);
      row.appendChild(parts.meta);
      list.appendChild(row);
    }
    host.textContent = "";
    host.appendChild(list);
    window.KutadguSkeleton.busy(host, true);
  }

  function renderShelf(host, books) {
    var s = shelf();
    host.textContent = "";
    if (!s || !books.length) return;
    var cols = s.columnCount();
    var list = document.createElement("section");
    list.className = "kt-cat-list";
    var cards = books.map(cardFor);
    for (var i = 0; i < cards.length; i += cols) {
      var group = cards.slice(i, i + cols);
      var row = s.shelfRow(group);
      var covers = row.querySelectorAll(".kt-cover-item");
      var metas = row.querySelectorAll(".kt-meta-item");
      group.forEach(function (card, j) {
        covers[j].setAttribute("data-book-id", card.id);
        metas[j].setAttribute("data-book-id", card.id);
      });
      list.appendChild(row);
    }
    list.classList.add("kt-fade-in");
    host.appendChild(list);
    host.setAttribute("data-cols", String(cols));
  }

  function emptyState() {
    var box = document.createElement("div");
    box.className = "kt-fav-empty";
    var text = document.createElement("p");
    text.textContent = "ھازىرچە ياقتۇرغان كىتاب يوق. كىتاب كارتىسىدىكى يۈرەك بەلگىسىنى بېسىپ بۇ يەرگە قوشالايسىز.";
    var link = document.createElement("a");
    link.className = "kt-btn kt-btn--primary";
    link.href = isPreviewHost() ? "/books.html" : "/books";
    link.textContent = "بارلىق كىتابلارنى كۆرۈش";
    box.appendChild(text);
    box.appendChild(link);
    return box;
  }

  /* Re-render the favorites shelves once a set's representative has been resolved. */
  function repaintFavorites() {
    document.querySelectorAll('[data-shelf-kind="favorites"]').forEach(function (host) {
      var books = favBooks();
      host._books = books;
      renderShelf(host, books);
      if (host.id === "favoritesList" && !books.length) host.appendChild(emptyState());
    });
    paintCount();
  }

  function paintCount() {
    var count = document.getElementById("favCount");
    if (!count) return;
    var n = favBooks().length;
    count.textContent = n ? n + " كىتاب" : "";
  }

  /* favorites.html: the page's own shelf. */
  function paintFavoritesPage() {
    var host = document.getElementById("favoritesList");
    if (!host) return;
    if (window.KutadguSkeleton) window.KutadguSkeleton.busy(host, false);
    var books = favBooks();
    host._books = books;
    paintCount();
    if (!books.length) {
      host.textContent = "";
      host.appendChild(emptyState());
      return;
    }
    renderShelf(host, books);
  }

  /* Refresh every favorites shelf after a save or removal. Removed books fade out first. */
  function reconcile() {
    var api = shop();
    if (!api) return;
    var saved = favIds();
    document.querySelectorAll('[data-shelf-kind="favorites"]').forEach(function (host) {
      var shown = uniq(Array.prototype.map.call(host.querySelectorAll("[data-book-id]"), function (n) {
        return n.getAttribute("data-book-id");
      }));
      var removed = shown.filter(function (id) { return saved.indexOf(id) === -1; });
      var added = saved.some(function (id) { return shown.indexOf(id) === -1; });
      if (!removed.length && !added) return;

      removed.forEach(function (id) {
        host.querySelectorAll('[data-book-id="' + id + '"]').forEach(function (n) {
          n.classList.add("is-leaving");
        });
      });

      var delay = removed.length && !reducedMotion() ? LEAVE_MS : 0;
      window.setTimeout(function () {
        var missing = saved.filter(function (id) { return !api.find(id); });
        var repaint = function () {
          var books = favBooks();
          host._books = books;
          renderShelf(host, books);
          if (host.id === "favoritesList" && !books.length) host.appendChild(emptyState());
          paintCount();
        };
        if (missing.length && typeof api.hydrateBooksByIds === "function") {
          Promise.resolve(api.hydrateBooksByIds(missing)).then(repaint, repaint);
        } else {
          repaint();
        }
      }, delay);
    });
  }

  /* my-books.html: shop.js passes the books of a list tab. */
  window.KutadguShelfRender = function (host, books) {
    host._books = books || [];
    renderShelf(host, host._books);
  };

  /* Keep the column count in step with the viewport (rows are chunked per count). */
  var resizeTimer = null;
  window.addEventListener("resize", function () {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(function () {
      var s = shelf();
      if (!s) return;
      var cols = String(s.columnCount());
      document.querySelectorAll("[data-shelf-kind]").forEach(function (host) {
        if (host._books && host.getAttribute("data-cols") !== cols) renderShelf(host, host._books);
      });
    }, 150);
  });

  document.addEventListener("kutadgu:favorites-changed", function () { reconcile(); paintCount(); });
  /* A signed-in member's saved books arrive with the member sync, which is not a favorites change. */
  ["kutadgu-member-state-synced", "kutadgu-member-change"].forEach(function (name) {
    document.addEventListener(name, function () { reconcile(); paintCount(); });
  });
  window.addEventListener("storage", function () { reconcile(); paintCount(); });

  /* shop.js loads its catalog after boot and announces it; paint once the saved books are known. */
  function start() {
    if (!shop() || !document.getElementById("favoritesList")) return;
    var api = shop();
    var painted = false;
    var paint = function () {
      if (painted) return;
      painted = true;
      paintFavoritesPage();
    };
    var hydrateThenPaint = function () {
      var ids = favIds();
      if (!ids.length || typeof api.hydrateBooksByIds !== "function") return paint();
      Promise.resolve(api.hydrateBooksByIds(ids)).then(paint, paint);
    };
    if (!favIds().length) return paint();
    renderLoading(document.getElementById("favoritesList"), favIds().length);
    document.addEventListener("kutadgu:catalog-ready", hydrateThenPaint, { once: true });
    /* Fallback: never leave the page blank for long. */
    window.setTimeout(hydrateThenPaint, 4000);
    /* Placeholders never spin forever: after 10 seconds the page paints what it has. */
    window.setTimeout(paint, 10000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
