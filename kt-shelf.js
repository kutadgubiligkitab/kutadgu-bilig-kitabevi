/*
  kt-shelf.js — quick add-to-cart and favorite on shelf books.

  Used on the homepage, the catalog and credit listings, related books, favorites and
  my-books. It only adds controls next to existing covers and prices. Cart and favorites
  go through window.kutadguShop (shop.js), exactly as the book page does, so the
  kutadgu-cart-v1 key, owner stamping and stock rules stay in one place.

  - Desktop (hover + fine pointer): two round icon buttons fade in at the cover's top corner
    on hover or keyboard focus.
  - Touch: a smaller cart and heart row sits under the price, always visible.
  - Out-of-stock books get no cart control.
  - Clicks never reach the book link (the controls sit beside the link, not inside it).
*/
(function () {
  "use strict";

  var CART_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 4h2.2l2.2 10.2a1.6 1.6 0 0 0 1.6 1.3h8.4a1.6 1.6 0 0 0 1.6-1.2L20.6 8H6.3"/><circle cx="9.6" cy="19.6" r="1.3"/><circle cx="17" cy="19.6" r="1.3"/><path class="kt-check" d="M14.2 6.2l1.8 1.8 3.4-3.6"/></svg>';
  var HEART_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>';

  var COVER_SELECTOR = "a.kt-cover[href], a.favorite-cover[href]";
  var META_SELECTOR = "li.kt-meta-item";
  var CARD_INFO_SELECTOR = ".favorite-card-info";
  var pending = false;

  function shop() {
    var api = window.kutadguShop;
    return api && typeof api.add === "function" ? api : null;
  }

  function idFromHref(href) {
    var h = String(href || "");
    var m = h.match(/\/book\/(\d+)(?:[\/?#]|$)/) || h.match(/[?&]id=(\d+)/);
    return m ? m[1] : "";
  }

  function makeButton(kind, id) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "kt-shelf-btn kt-shelf-btn--" + kind;
    btn.setAttribute("data-shelf-" + kind, id);
    btn.innerHTML = kind === "cart" ? CART_SVG : HEART_SVG;
    btn.setAttribute("aria-label", kind === "cart" ? "سېۋەتكە قوشۇش" : "ياقتۇرۇش");
    btn.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (kind === "cart") toggleCart(id);
      else toggleFavorite(id);
    });
    return btn;
  }

  function makeGroup(id, className, withHeart) {
    var group = document.createElement("div");
    group.className = className;
    group.appendChild(makeButton("cart", id));
    if (withHeart) group.appendChild(makeButton("fav", id));
    return group;
  }

  /* Decorate every book cover and meta row that has a book id and no controls yet. */
  function decorate() {
    if (!shop()) return [];
    var ids = [];

    Array.prototype.forEach.call(document.querySelectorAll(COVER_SELECTOR), function (link) {
      var host = link.closest("li.kt-cover-item, .favorite-card");
      if (!host || host.getAttribute("data-shelf-ready")) return;
      var id = idFromHref(link.getAttribute("href"));
      if (!id) return;
      host.setAttribute("data-shelf-ready", "1");
      host.classList.add("kt-shelf-host");
      /* The frame is exactly the cover's size, so the controls sit inside the cover and lift with it. */
      var frame = document.createElement("div");
      frame.className = "kt-shelf-frame";
      link.parentNode.insertBefore(frame, link);
      frame.appendChild(link);
      /* Cards that already show a heart (favorites, my-books) keep that one; only add the cart. */
      var hasHeart = !!host.querySelector("[data-fav-id]");
      frame.appendChild(makeGroup(id, "kt-shelf-actions", !hasHeart));
      ids.push(id);
    });

    Array.prototype.forEach.call(document.querySelectorAll(META_SELECTOR), function (item) {
      if (item.getAttribute("data-shelf-ready")) return;
      var link = item.querySelector("a.kt-meta-link[href]");
      var id = link ? idFromHref(link.getAttribute("href")) : "";
      if (!id) return;
      item.setAttribute("data-shelf-ready", "1");
      item.appendChild(makeGroup(id, "kt-shelf-touch", true));
      ids.push(id);
    });

    Array.prototype.forEach.call(document.querySelectorAll(CARD_INFO_SELECTOR), function (info) {
      if (info.getAttribute("data-shelf-ready")) return;
      var card = info.parentElement;
      var cover = card && card.querySelector("a.favorite-cover[href]");
      var id = cover ? idFromHref(cover.getAttribute("href")) : "";
      if (!id) return;
      info.setAttribute("data-shelf-ready", "1");
      info.appendChild(makeGroup(id, "kt-shelf-touch", !card.querySelector("[data-fav-id]")));
      ids.push(id);
    });

    return ids;
  }

  function uniq(list) {
    return list.filter(function (v, i) { return list.indexOf(v) === i; });
  }

  /* Hide the cart control for books that cannot be bought; keep the favorite. */
  /* A volume of a set sold only as a whole has no cart control; the favorite stays. */
  function applySetOnly() {
    var api = shop();
    if (!api || typeof api.isSetOnly !== "function") return;
    document.querySelectorAll("[data-shelf-cart]").forEach(function (btn) {
      var hide = !!api.isSetOnly(btn.getAttribute("data-shelf-cart"));
      if (hide === btn.hasAttribute("data-set-only")) return;
      if (hide) {
        btn.hidden = true;
        btn.style.display = "none";
        btn.setAttribute("data-set-only", "");
      } else {
        btn.hidden = false;
        btn.style.removeProperty("display");
        btn.removeAttribute("data-set-only");
      }
    });
  }

  function applyStock(ids) {
    var api = shop();
    if (!api || typeof api.find !== "function" || typeof api.stockInfo !== "function") return;
    ids.forEach(function (id) {
      var book = api.find(id);
      var info = book ? api.stockInfo(book) : null;
      if (info && (info.key === "low" || info.key === "out")) markCover(api, id, book, info);
      var canBuy = !!(book && api.stockInfo(book).canBuy);
      if (canBuy || api.cartHas(id)) {
        document.querySelectorAll("[data-shelf-cart=\"" + id + "\"]").forEach(function (btn) {
          btn.disabled = false;
          btn.removeAttribute("aria-disabled");
          btn.classList.remove("is-unavailable");
          btn.setAttribute("aria-label", "سېۋەتكە قوشۇش");
          btn.removeAttribute("title");
        });
        return;
      }
      /* Out of stock: keep the control visible but disabled, labelled as sold out. */
      document.querySelectorAll("[data-shelf-cart=\"" + id + "\"]").forEach(function (btn) {
        btn.disabled = true;
        btn.setAttribute("aria-disabled", "true");
        btn.classList.add("is-unavailable");
        btn.setAttribute("aria-label", "تۈگەپ كەتتى");
        btn.setAttribute("title", "تۈگەپ كەتتى");
      });
    });
  }

  /* Low and sold-out books carry a small state label on their cover (the old homepage showed it too). */
  function markCover(api, id, book, info) {
    document.querySelectorAll(COVER_SELECTOR).forEach(function (link) {
      if (idFromHref(link.getAttribute("href")) !== String(id)) return;
      if (typeof api.applyCoverStockState === "function") api.applyCoverStockState(link, book);
      var frame = link.parentNode;
      if (!frame || !frame.classList || !frame.classList.contains("kt-shelf-frame")) return;
      if (frame.querySelector(".kt-shelf-stock")) return;
      var tag = document.createElement("span");
      tag.className = "kt-shelf-stock kt-shelf-stock--" + info.key;
      tag.textContent = info.label;
      frame.appendChild(tag);
    });
  }

  function setOn(btn, on, onLabel, offLabel) {
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-label", on ? onLabel : offLabel);
    btn.setAttribute("title", on ? onLabel : offLabel);
    if (btn.getAttribute("data-shelf-fav") !== null) btn.setAttribute("aria-pressed", on ? "true" : "false");
  }

  /* Every shelf control shows its state: cart = in the cart, heart = saved. */
  function syncStates() {
    var api = shop();
    document.querySelectorAll("[data-shelf-cart]").forEach(function (btn) {
      var on = !!(api && api.cartHas && api.cartHas(btn.getAttribute("data-shelf-cart")));
      /* Sold-out controls keep their disabled "تۈگەپ كەتتى" label; only the on state follows the cart. */
      if (btn.classList.contains("is-unavailable")) {
        btn.classList.toggle("is-on", on);
        return;
      }
      setOn(btn, on, "سېۋەتتە بار", "سېۋەتكە قوشۇش");
    });
    document.querySelectorAll("[data-shelf-fav]").forEach(function (btn) {
      var on = !!(api && api.favHas && api.favHas(btn.getAttribute("data-shelf-fav")));
      setOn(btn, on, "ياقتۇرغانلاردىن چىقىرىش", "ياقتۇرۇش");
    });
    /* A group with a marked control stays visible on desktop, without hover. */
    document.querySelectorAll(".kt-shelf-actions, .kt-shelf-touch").forEach(function (group) {
      group.classList.toggle("has-on", !!group.querySelector(".is-on"));
    });
  }

  function paintBadges() {
    var api = shop();
    if (!api || typeof api.cart !== "function") return;
    var n = 0;
    try {
      n = api.cart().reduce(function (sum, line) {
        var qty = Number(line && line.qty);
        return sum + (isFinite(qty) && qty > 0 ? qty : 1);
      }, 0);
    } catch (e) { n = 0; }
    /* Books inside complete sets count too. */
    if (typeof api.setBookCount === "function") n += api.setBookCount();
    document.querySelectorAll("[data-cart-count]").forEach(function (badge) {
      badge.hidden = n <= 0;
      badge.textContent = String(n);
    });
  }

  /* Book data is needed before add or favorite, so load it on demand (same as the book page). */
  function ready(ids) {
    var api = shop();
    var list = [].concat(ids);
    if (!api || typeof api.hydrateBooksByIds !== "function") return Promise.resolve(api);
    var missing = list.filter(function (id) { return !api.find(id); });
    if (!missing.length) return Promise.resolve(api);
    return Promise.resolve(api.hydrateBooksByIds(missing)).then(function () { return api; });
  }

  function notify(text) {
    var api = shop();
    if (api && typeof api.toast === "function") api.toast(text);
  }

  function addToCart(id) {
    ready(id).then(function (api) {
      if (!api) return;
      if (api.cartHas(id)) return;
      if (!api.find(id)) {
        notify("كىتاب سېۋەتكە قوشۇلمىدى. بەتنى يېڭىلاپ قايتا سىناڭ.");
        return;
      }
      api.add(id, 1);
      syncStates();
      paintBadges();
    });
  }

  /* Clicking an "already in cart" control removes the book; it never adds a second copy. */
  function toggleCart(id) {
    ready(id).then(function (api) {
      if (!api) return;
      if (api.cartHas(id)) {
        api.remove(id);
        notify("سېۋەتتىن ئېلىندى");
      } else {
        if (!api.find(id)) {
          notify("كىتاب سېۋەتكە قوشۇلمىدى. بەتنى يېڭىلاپ قايتا سىناڭ.");
          return;
        }
        api.add(id, 1);
      }
      syncStates();
      paintBadges();
    });
  }

  function toggleFavorite(id) {
    ready(id).then(function (api) {
      if (!api) return;
      var wasSaved = !!api.favHas(id);
      api.toggleFav(id);
      if (wasSaved && !api.favHas(id)) notify("ياقتۇرغانلاردىن ئېلىندى");
      syncStates();
      document.dispatchEvent(new CustomEvent("kutadgu:favorites-changed"));
    });
  }

  function scheduleDecorate() {
    if (pending) return;
    pending = true;
    window.requestAnimationFrame(function () {
      pending = false;
      var ids = uniq(decorate());
      if (!ids.length) return;
      applySetOnly();
      ready(ids).then(function () {
        applyStock(ids);
        applySetOnly();
        syncStates();
      });
    });
  }

  var started = false;
  function start() {
    if (!shop()) return;
    scheduleDecorate();
    paintBadges();
    if (started) return;
    started = true;

    if (window.MutationObserver) {
      var observer = new MutationObserver(function () { scheduleDecorate(); });
      observer.observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener("storage", function () { syncStates(); paintBadges(); });
    document.addEventListener("kutadgu:set-only-changed", applySetOnly);
    document.addEventListener("kutadgu:cart-count-changed", paintBadges);
    document.addEventListener("click", function () {
      window.setTimeout(function () { syncStates(); paintBadges(); }, 0);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
  document.addEventListener("kutadgu:shop-bridge-ready", start);
})();
