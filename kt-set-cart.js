/*
  kt-set-cart.js — the cart button on a multi-volume set card (books and credit listings).

  A set card has one cart button, on the cover and under the price on touch. A click adds every
  volume of the set that is in stock and not yet in the cart: one shop add per volume, so each
  volume stays its own cart line with its own price. Volumes already in the cart are skipped, never
  duplicated. The card shows the total of the in-stock volumes. When every volume is sold out the
  button is disabled with the sold-out label, as on a single book.

  A set sold only as a whole («ئايرىم سېتىلمايدۇ») is added as one complete-set line instead, at
  the sum of all its volumes, and only when every volume can be bought.

  Cart, stock and price rules stay in shop.js (window.kutadguShop). The bag animation (kt-tote.js)
  plays once per click, with the set's cover. A single volume keeps its own cart button and the
  book page, unless its set is sold only as a whole.
*/
(function () {
  "use strict";

  var CART_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 4h2.2l2.2 10.2a1.6 1.6 0 0 0 1.6 1.3h8.4a1.6 1.6 0 0 0 1.6-1.2L20.6 8H6.3"/><circle cx="9.6" cy="19.6" r="1.3"/><circle cx="17" cy="19.6" r="1.3"/><path class="kt-check" d="M14.2 6.2l1.8 1.8 3.4-3.6"/></svg>';
  var HEART_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>';
  var FAV_ON = "ياقتۇرۇلدى";
  var FAV_OFF = "ياقتۇرۇش";
  var UNSAVED = "ياقتۇرغانلاردىن ئېلىندى";
  var SOLD_OUT = "تۈگەپ كەتتى";
  var SET_IN_CART = "تولۇق يۈرۈشلۈك سېۋەتتە بار";
  var ADD_LABEL = "سېۋەتكە قوشۇش";
  var IN_CART_LABEL = "سېۋەتتە بار";
  var RETRY_MS = 3000;

  var asked = {};        /* volume id -> time of the last hydrate request */
  var scheduled = false;
  var started = false;

  function shop() {
    var api = window.kutadguShop;
    return api && typeof api.add === "function" && typeof api.find === "function" ? api : null;
  }

  function membersOf(cover) {
    return (cover.getAttribute("data-set-members") || "").split(",").filter(Boolean);
  }

  function setIdOf(li) {
    var id = li.getAttribute("data-set-id") || "";
    return /^\d+$/.test(id) ? id : "";
  }

  /* A set card is two list items: the cover (in .kt-cat-covers) and the meta (in .kt-cat-meta), same index. */
  function pairOf(li) {
    var row = li.closest(".kt-cat-row");
    if (!row) return null;
    var covers = row.querySelector(".kt-cat-covers");
    var meta = row.querySelector(".kt-cat-meta");
    var list = li.classList.contains("kt-cover-item") ? covers : meta;
    var other = li.classList.contains("kt-cover-item") ? meta : covers;
    if (!list || !other) return null;
    var index = Array.prototype.indexOf.call(list.children, li);
    return index >= 0 ? other.children[index] || null : null;
  }

  function coverOf(li) {
    return li.classList.contains("kt-cover-item") ? li : pairOf(li);
  }

  function buttonsFor(setId) {
    return document.querySelectorAll("[data-set-cart=\"" + setId + "\"]");
  }

  /* The cart button adds the set's volumes; the heart saves the set through its representative book. */
  function makeButton(setId, rep) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "kt-shelf-btn kt-shelf-btn--cart";
    btn.setAttribute("data-set-cart", setId);
    btn.innerHTML = CART_SVG;
    btn.setAttribute("aria-label", ADD_LABEL);
    btn.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      addSet(btn);
    });
    return btn;
  }

  function makeHeart(rep) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "kt-shelf-btn kt-shelf-btn--fav";
    btn.setAttribute("data-set-fav", rep);
    btn.innerHTML = HEART_SVG;
    btn.setAttribute("aria-label", FAV_OFF);
    btn.setAttribute("aria-pressed", "false");
    btn.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      toggleFavourite(btn);
    });
    return btn;
  }

  function makeGroup(className, setId, rep) {
    var group = document.createElement("div");
    group.className = className;
    group.appendChild(makeButton(setId, rep));
    if (rep) group.appendChild(makeHeart(rep));
    return group;
  }

  /* Adds the set's cart controls once: beside the cover (desktop) and under the price (touch). */
  function decorate() {
    document.querySelectorAll("li.kt-cover-item[data-set-id]:not([data-set-ready])").forEach(function (cover) {
      var link = cover.querySelector("a.kt-cover[href]");
      var setId = setIdOf(cover);
      if (!link || !setId) return;
      cover.setAttribute("data-set-ready", "1");
      cover.classList.add("kt-shelf-host");
      var frame = document.createElement("div");
      frame.className = "kt-shelf-frame";
      link.parentNode.insertBefore(frame, link);
      frame.appendChild(link);
      var rep = cover.getAttribute("data-set-rep") || "";
      frame.appendChild(makeGroup("kt-shelf-actions", setId, rep));
      var meta = pairOf(cover);
      if (meta && !meta.hasAttribute("data-set-ready")) {
        meta.setAttribute("data-set-ready", "1");
        meta.classList.add("kt-shelf-host");
        meta.appendChild(makeGroup("kt-shelf-touch", setId, rep));
      }
    });
  }

  /* Volume data (price, stock) is needed to decide; request missing volumes once per few seconds. */
  function ensure(ids) {
    var api = shop();
    if (!api) return Promise.resolve(null);
    var now = Date.now();
    var missing = ids.filter(function (id) {
      if (api.find(id)) return false;
      return !asked[id] || now - asked[id] > RETRY_MS;
    });
    if (!missing.length || typeof api.hydrateBooksByIds !== "function") return Promise.resolve(api);
    missing.forEach(function (id) { asked[id] = now; });
    return Promise.resolve(api.hydrateBooksByIds(missing)).catch(function () {}).then(function () { return api; });
  }

  function volumeState(api, id) {
    var book = api.find(id);
    var canBuy = !!book && !!api.stockInfo(book).canBuy &&
      (typeof api.isStorefrontVisible !== "function" || !!api.isStorefrontVisible(book));
    return { id: id, book: book, found: !!book, canBuy: canBuy, inCart: !!api.cartHas(id) };
  }

  function soldWhole(api, setId) {
    return typeof api.isSetOnlyGroup === "function" && api.isSetOnlyGroup(setId);
  }

  function setLineInCart(api, setId) {
    if (typeof api.setCartState !== "function") return false;
    return api.setCartState().lines.some(function (line) { return String(line.group_id) === setId; });
  }

  /* Writes a lira price only when the lira amount changes. kutadgu-currency.js shows an estimate above it
     and keeps the lira text in data-kc-orig; comparing that, not the whole text, leaves the estimate in place. */
  function setPrice(el, text) {
    if (!el) return;
    var wrap = el.querySelector(".kc-wrap");
    var lira = wrap ? wrap.getAttribute("data-kc-orig") : el.textContent;
    if (String(lira).trim() !== text.trim()) el.textContent = text;
  }

  function paintSet(cover) {
    var api = shop();
    var setId = setIdOf(cover);
    if (!api || !setId) return;
    var ids = membersOf(cover);
    if (!ids.length) return;
    var states = ids.map(function (id) { return volumeState(api, id); });
    var allFound = states.every(function (s) { return s.found; });
    var inStock = states.filter(function (s) { return s.canBuy; });
    /* Sold out only when every volume is known and none can be bought; before that the button stays usable. */
    var soldOut = allFound && inStock.length === 0;
    var allIn = inStock.length > 0 && inStock.every(function (s) { return s.inCart; });
    var whole = soldWhole(api, setId);
    if (whole) {
      soldOut = allFound && inStock.length < states.length;
      allIn = setLineInCart(api, setId);
    }

    buttonsFor(setId).forEach(function (btn) {
      if (soldOut) {
        btn.disabled = true;
        btn.setAttribute("aria-disabled", "true");
        btn.classList.add("is-unavailable");
        btn.setAttribute("aria-label", SOLD_OUT);
        btn.setAttribute("title", SOLD_OUT);
        btn.classList.remove("is-on");
        return;
      }
      btn.disabled = false;
      btn.removeAttribute("aria-disabled");
      btn.classList.remove("is-unavailable");
      btn.removeAttribute("title");
      btn.classList.toggle("is-on", allIn);
      btn.setAttribute("aria-label", allIn ? IN_CART_LABEL : ADD_LABEL);
    });

    var rep = cover.getAttribute("data-set-rep") || "";
    if (rep) paintFavourite(rep, api);

    /* The card's price is the total of the in-stock volumes, in the same format as every other card. */
    var format = window.KutadguCatalogPrice;
    var pair = pairOf(cover);
    var price = pair && pair.querySelector(".kt-meta-price");
    var priced = whole ? states : inStock;
    if (!price || !format || !allFound || !priced.length) return;
    var total = 0;
    for (var i = 0; i < priced.length; i++) {
      var amount = Number(priced[i].book.price);
      if (priced[i].book.price === null || priced[i].book.price === "" || !isFinite(amount)) return;
      total += amount;
    }
    setPrice(price, format(total));
  }

  /* The heart shows filled when the set's representative book is saved. */
  function paintFavourite(rep, api) {
    var on = typeof api.favHas === "function" && !!api.favHas(rep);
    document.querySelectorAll("[data-set-fav=\"" + rep + "\"]").forEach(function (btn) {
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.setAttribute("aria-label", on ? FAV_ON : FAV_OFF);
      btn.setAttribute("title", on ? FAV_ON : FAV_OFF);
    });
  }

  function toggleFavourite(btn) {
    var rep = btn.getAttribute("data-set-fav") || "";
    if (!/^\d+$/.test(rep)) return;
    ensure([rep]).then(function (api) {
      if (!api) return;
      var wasSaved = !!api.favHas(rep);
      api.toggleFav(rep);
      if (wasSaved && !api.favHas(rep) && typeof api.toast === "function") api.toast(UNSAVED);
      document.dispatchEvent(new CustomEvent("kutadgu:favorites-changed"));
      refreshAll();
    });
  }

  function refreshAll() {
    var covers = Array.prototype.slice.call(document.querySelectorAll("li.kt-cover-item[data-set-ready][data-set-id]"));
    if (!covers.length || !shop()) return;
    var ids = [];
    covers.forEach(function (cover) {
      membersOf(cover).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });
    });
    ensure(ids).then(function (api) {
      if (api) covers.forEach(paintSet);
    });
  }

  function addSet(btn) {
    var api = shop();
    var host = btn.closest("li[data-set-id]");
    var cover = host ? coverOf(host) : null;
    if (!api || !cover) return;
    var ids = membersOf(cover);
    var image = cover.querySelector("img");
    ensure(ids).then(function (ready) {
      if (!ready) return;
      var setId = setIdOf(cover);
      if (soldWhole(api, setId)) {
        addWhole(api, setId, ids, image);
        return;
      }
      var added = [];
      var soldOut = 0;
      var alreadyIn = 0;
      ids.forEach(function (id) {
        var s = volumeState(api, id);
        if (!s.canBuy) soldOut += 1;
        else if (s.inCart) alreadyIn += 1;
        else added.push(id);
      });
      added.forEach(function (id) { api.add(id, 1); });
      if (typeof api.updateBadge === "function") api.updateBadge();

      var parts = [];
      if (added.length) parts.push(added.length + " قىسىم سېۋەتكە قوشۇلدى");
      if (soldOut) parts.push(soldOut + " قىسىم تۈگەپ كەتكەن");
      if (!added.length && alreadyIn && !soldOut) parts.push("ھەممە قىسىم سېۋەتتە بار");
      if (parts.length && typeof api.toast === "function") api.toast(parts.join(" · "));

      if (added.length && window.KutadguTote && typeof window.KutadguTote.play === "function") {
        window.KutadguTote.play(image);
      }
      refreshAll();
    });
  }

  function addWhole(api, setId, ids, image) {
    var missing = ids.filter(function (id) { return !volumeState(api, id).canBuy; }).length;
    if (missing) {
      if (typeof api.toast === "function") api.toast(missing + " قىسىم تۈگەپ كەتكەن");
      return;
    }
    Promise.resolve(api.addWholeSet(setId)).then(function (added) {
      if (added && window.KutadguTote && typeof window.KutadguTote.play === "function") {
        window.KutadguTote.play(image);
      }
      refreshAll();
    });
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(function () {
      scheduled = false;
      decorate();
      refreshAll();
    });
  }

  function start() {
    if (!shop()) return;
    schedule();
    if (started) return;
    started = true;
    if (window.MutationObserver) {
      new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener("storage", refreshAll);
    document.addEventListener("kutadgu:set-only-changed", refreshAll);
    document.addEventListener("click", function () {
      window.setTimeout(refreshAll, 0);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
  document.addEventListener("kutadgu:shop-bridge-ready", start);
})();
