/*
  kt-fly-to-cart.js — a copy of the book's cover flies into the header cart on add.

  Loaded after shop.js on the redesigned pages. shop.js is not changed: this module wraps
  window.kutadguShop.add once, and only plays when a click on a cart control (shelf cover
  or book page) led to a real add. Removing a book, or a book already in the cart, plays nothing.
  The cart count is held at its old value during the flight and set when the cover arrives.
  Under prefers-reduced-motion there is no flight: the count fades and the cart icon bumps.
*/
(function () {
  "use strict";

  var FLIGHT_MS = 700;
  var STEPS = 20;
  var TARGET_PX = 24;
  var PENDING_MS = 4000;
  var BUMP_MS = 300;

  var reduceQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var pendingClick = null;
  var hold = null;          /* { shown, flights } while covers are in the air */
  var live = [];            /* clones still in the page */
  var installed = false;

  function reduced() {
    return !!(reduceQuery && reduceQuery.matches);
  }

  function api() {
    return window.kutadguShop || null;
  }

  function badges() {
    return Array.prototype.slice.call(document.querySelectorAll("[data-cart-count]"));
  }

  function cartTotal() {
    var a = api();
    if (!a || typeof a.cart !== "function") return 0;
    try {
      return a.cart().reduce(function (sum, line) { return sum + (Number(line.qty) || 0); }, 0);
    } catch (e) {
      return 0;
    }
  }

  function paintCount(n) {
    badges().forEach(function (b) {
      var text = String(n);
      if (b.textContent !== text) b.textContent = text;
      if (b.hidden !== (n === 0)) b.hidden = n === 0;
    });
  }

  function visible(r) {
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight &&
      r.right > 0 && r.left < window.innerWidth;
  }

  /* The header cart icon; on a phone the bottom-nav cart when the header one is off screen;
     otherwise the top corner where the header cart sits. */
  function targetPoint() {
    var candidates = document.querySelectorAll("header.kt-header a[href='/cart.html'], .kt-bottom-nav a[href='/cart.html']");
    for (var i = 0; i < candidates.length; i++) {
      var r = candidates[i].getBoundingClientRect();
      if (visible(r)) return { el: candidates[i], x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return { el: null, x: window.innerWidth - 40, y: 28 };
  }

  function bump(el) {
    if (!el || !el.animate) return;
    el.animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.15)" }, { transform: "scale(1)" }],
      { duration: BUMP_MS, easing: "ease-out" }
    );
  }

  function fadeCount() {
    badges().forEach(function (b) {
      if (b.animate) b.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
    });
  }

  /* While covers are in the air the count shows the old value; the header's own updates are reverted. */
  function holdCount(total) {
    if (!hold) hold = { shown: Math.max(0, total - 1), flights: 0 };
    hold.flights++;
    paintCount(hold.shown);
  }

  function arrive(target) {
    bump(target && target.el);
    if (!hold) return;
    hold.flights--;
    if (hold.flights > 0) {
      hold.shown = Math.min(cartTotal(), hold.shown + 1);
      paintCount(hold.shown);
    } else {
      var total = cartTotal();
      hold = null;
      paintCount(total);
    }
  }

  /* Quadratic arc: rises slightly above the straight line, then drops onto the cart. */
  function arcFrames(r, target) {
    var x0 = r.left + r.width / 2;
    var y0 = r.top + r.height / 2;
    var x1 = target.x;
    var y1 = target.y;
    var cx = (x0 + x1) / 2;
    var cy = Math.min(y0, y1) - Math.max(60, Math.abs(x1 - x0) * 0.25);
    var end = TARGET_PX / r.width;
    var frames = [];
    for (var i = 0; i <= STEPS; i++) {
      var t = i / STEPS;
      var e = t * t * (3 - 2 * t);                 /* smoothstep: soft start and landing */
      var mt = 1 - e;
      var x = mt * mt * x0 + 2 * mt * e * cx + e * e * x1;
      var y = mt * mt * y0 + 2 * mt * e * cy + e * e * y1;
      var s = 1 + (end - 1) * e;
      frames.push({
        offset: t,
        transform: "translate(" + (x - r.width / 2) + "px, " + (y - r.height / 2) + "px) scale(" + s + ")",
        opacity: String(1 - 0.15 * e)
      });
    }
    return frames;
  }

  function sourceImage(btn) {
    /* The phone buy bar flies its own thumbnail. */
    if (btn.id === "ktBuyCart") {
      var thumb = document.getElementById("ktBuyBarThumb");
      if (thumb && thumb.getBoundingClientRect().width > 4) return thumb;
    }
    // Desktop overlay sits in the frame; the phone row sits under the price, so walk up to the card that holds the cover.
    var img = null;
    var host = btn.closest(".kt-shelf-frame") || btn.closest("li, .favorite-card, .kt-book-cover");
    if (host) img = host.querySelector("img");
    for (var el = btn.parentElement, depth = 0; !img && el && depth < 6; el = el.parentElement, depth++) {
      img = el.querySelector("img");
    }
    if (!img) img = document.querySelector(".book-cover-box img");
    return img && img.getBoundingClientRect().width > 4 ? img : null;
  }

  function removeClone(clone) {
    var idx = live.indexOf(clone);
    if (idx >= 0) live.splice(idx, 1);
    if (clone.parentNode) clone.parentNode.removeChild(clone);
  }

  function removeAll() {
    live.slice().forEach(removeClone);
    if (hold) {
      var total = cartTotal();
      hold = null;
      paintCount(total);
    }
  }

  function flyFrom(btn, total) {
    var target = targetPoint();
    if (reduced()) {
      paintCount(total);
      fadeCount();
      bump(target.el);
      return;
    }
    var img = sourceImage(btn);
    if (!img || typeof Element.prototype.animate !== "function") {
      paintCount(total);
      bump(target.el);
      return;
    }
    holdCount(total);
    var r = img.getBoundingClientRect();
    var clone = document.createElement("div");
    clone.className = "kt-fly";
    clone.setAttribute("aria-hidden", "true");
    clone.style.width = r.width + "px";
    clone.style.height = r.height + "px";
    var pic = document.createElement("img");
    pic.src = img.currentSrc || img.src;
    pic.alt = "";
    clone.appendChild(pic);
    document.body.appendChild(clone);
    live.push(clone);

    var frames = arcFrames(r, target);
    var done = false;
    function finish() {
      if (done) return;
      done = true;
      removeClone(clone);
      arrive(target);
    }
    var anim = clone.animate(frames, { duration: FLIGHT_MS, easing: "linear", fill: "forwards" });
    anim.onfinish = finish;
    anim.oncancel = finish;
    setTimeout(finish, FLIGHT_MS + 300);
  }

  /* Only the header badge is held: any other code that repaints it is reverted while flights are pending. */
  function watchBadges() {
    if (typeof MutationObserver !== "function") return;
    var observer = new MutationObserver(function () {
      if (!hold) return;
      paintCount(hold.shown);
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
  }

  function onClick(event) {
    var btn = event.target && event.target.closest ? event.target.closest("[data-shelf-cart], #ktAddCart, #ktBuyCart") : null;
    if (!btn || btn.disabled || btn.classList.contains("is-on")) {
      pendingClick = null;
      return;
    }
    pendingClick = { btn: btn, id: btn.getAttribute("data-shelf-cart") || null, t: Date.now() };
  }

  function wrapAdd() {
    var a = api();
    if (!a || typeof a.add !== "function" || a.__flyWrapped) return false;
    var original = a.add;
    a.add = function (id) {
      var before = typeof a.cartHas === "function" ? !!a.cartHas(id) : false;
      var result = original.apply(this, arguments);
      var p = pendingClick;
      pendingClick = null;
      var inCart = typeof a.cartHas === "function" ? !!a.cartHas(id) : true;
      if (p && !before && inCart && Date.now() - p.t < PENDING_MS && (!p.id || String(p.id) === String(id))) {
        flyFrom(p.btn, cartTotal());
      }
      return result;
    };
    a.__flyWrapped = true;
    return true;
  }

  function install() {
    if (installed) return;
    if (!wrapAdd()) return;
    installed = true;
    watchBadges();
  }

  function init() {
    document.addEventListener("click", onClick, true);
    window.addEventListener("pagehide", removeAll);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") removeAll();
    });
    install();
    document.addEventListener("kutadgu:shop-bridge-ready", install);
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      install();
      if (installed || tries > 100) clearInterval(timer);
    }, 100);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
