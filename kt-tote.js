/*
  kt-tote.js — the add-to-cart animation: a canvas tote bag rises from the bottom of the screen, the
  book's cover flies in along an arc and drops inside it (the rim masks it), the bag dips and springs,
  then it shrinks into the header cart.

  Loaded on the redesigned pages after shop.js. shop.js is not changed: this module wraps
  window.kutadguShop.add once, and only plays when a click on a cart control led to a real add.
  Books added while a bag is on screen join its queue; there is only ever one bag.
  Under prefers-reduced-motion nothing moves: the cart badge bumps.
  The bag image loads on the first add, never on page load.
*/
(function () {
  "use strict";

  var TOTE_SRC = "/assets/cart-tote.webp";
  var ASPECT = 489 / 720;            /* width / height of assets/cart-tote.webp */
  var RIM = 0.33;                    /* the bag's top edge, as a fraction of its height */
  var MARGIN = 16;                   /* gap from the bottom of the viewport */
  var INTRO_MS = 250;
  var FLIGHT_MS = 800;
  var DIP_MS = 350;
  var EXIT_MS = 500;
  var PENDING_MS = 4000;
  var BUMP_MS = 300;
  var EASE_IN_OUT = "cubic-bezier(0.45, 0, 0.55, 1)";

  var reduceQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var pendingClick = null;
  var installed = false;

  var tote = null;        /* { root, mask, body, img, label } while the bag is in the page */
  var queue = [];         /* covers waiting to be dropped in the bag */
  var busy = false;
  var exitAnim = null;

  function reduced() {
    return !!(reduceQuery && reduceQuery.matches);
  }

  function api() {
    return window.kutadguShop || null;
  }

  function badges() {
    return Array.prototype.slice.call(document.querySelectorAll("[data-cart-count]"));
  }

  function bumpBadges() {
    badges().forEach(function (b) {
      if (b.animate) b.animate([{ transform: "scale(1)" }, { transform: "scale(1.25)" }, { transform: "scale(1)" }], { duration: BUMP_MS, easing: "ease-out" });
    });
  }

  function visible(r) {
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
  }

  /* The header cart icon; on a phone the bottom-nav cart when the header one is off screen. */
  function cartPoint() {
    var candidates = document.querySelectorAll("header.kt-header a[href='/cart.html'], .kt-bottom-nav a[href='/cart.html']");
    for (var i = 0; i < candidates.length; i++) {
      var r = candidates[i].getBoundingClientRect();
      if (visible(r)) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return { x: window.innerWidth - 40, y: 28 };
  }

  function toteSize() {
    var h = window.innerWidth <= 600 ? 150 : 220;
    return { h: h, w: Math.round(h * ASPECT) };
  }

  /* The bag's centre and its rim line, in viewport pixels. */
  function toteGeometry() {
    var size = toteSize();
    var top = window.innerHeight - MARGIN - size.h;
    return {
      w: size.w,
      h: size.h,
      centerX: window.innerWidth / 2,
      centerY: top + size.h / 2,
      rimY: top + size.h * RIM
    };
  }

  /* Created on the first add: the image is requested then, not on page load. */
  function ensureTote() {
    if (tote) return tote;
    var root = document.createElement("div");
    root.className = "kt-tote";
    root.setAttribute("aria-hidden", "true");
    var mask = document.createElement("div");
    mask.className = "kt-tote-mask";
    mask.setAttribute("aria-hidden", "true");
    var body = document.createElement("div");
    body.className = "kt-tote-body";
    var img = document.createElement("img");
    img.className = "kt-tote-img";
    img.alt = "";
    img.decoding = "async";
    img.src = TOTE_SRC;
    var label = document.createElement("span");
    label.className = "kt-tote-label";
    label.textContent = "قۇتادغۇبىلىك كىتابخانىسى";
    body.appendChild(img);
    body.appendChild(label);
    root.appendChild(body);
    document.body.appendChild(root);
    document.body.appendChild(mask);
    tote = { root: root, mask: mask, body: body, img: img, label: label, onScreen: false };
    layout();
    return tote;
  }

  function layout() {
    if (!tote) return;
    var g = toteGeometry();
    tote.root.style.setProperty("--tote-w", g.w + "px");
    tote.root.style.setProperty("--tote-h", g.h + "px");
    tote.mask.style.height = Math.max(0, g.rimY) + "px";
  }

  function removeTote() {
    if (!tote) return;
    if (tote.root.parentNode) tote.root.parentNode.removeChild(tote.root);
    if (tote.mask.parentNode) tote.mask.parentNode.removeChild(tote.mask);
    tote = null;
  }

  function whenShown(callback) {
    var t = ensureTote();
    if (t.onScreen) return callback();
    t.onScreen = true;
    layout();
    t.root.style.opacity = "1";
    var fade = t.root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: INTRO_MS, easing: "ease-out" });
    t.body.animate([{ transform: "translateY(40px)" }, { transform: "translateY(0)" }], { duration: INTRO_MS, easing: "ease-out" });
    fade.onfinish = callback;
    fade.oncancel = callback;
  }

  /* The cover flies along an arc into the bag, tilts as it falls, and the mask clips it at the rim. */
  function flyCover(item, callback) {
    if (!item || !item.rect || !tote) return callback();
    var t = tote;
    var g = toteGeometry();
    var r = item.rect;
    var x0 = r.left + r.width / 2;
    var y0 = r.top + r.height / 2;
    var x1 = g.centerX;
    var y1 = g.rimY + g.h * 0.12;     /* just inside the rim: the mask has hidden it by then */
    var cx = (x0 + x1) / 2;
    var cy = Math.min(y0, y1) - Math.max(90, Math.abs(x1 - x0) * 0.3);
    var targetW = g.w * 0.5;
    var endScale = targetW / r.width;
    var tilt = (x1 >= x0 ? 1 : -1) * 6;
    var steps = 24;
    var frames = [];
    for (var i = 0; i <= steps; i++) {
      var s = i / steps;                /* the easing is applied by the animation itself */
      var mt = 1 - s;
      var x = mt * mt * x0 + 2 * mt * s * cx + s * s * x1;
      var y = mt * mt * y0 + 2 * mt * s * cy + s * s * y1;
      var sc = 1 + (endScale - 1) * s;
      frames.push({
        offset: s,
        transform: "translate(" + (x - r.width / 2) + "px, " + (y - r.height / 2) + "px) rotate(" + (tilt * s).toFixed(2) + "deg) scale(" + sc.toFixed(4) + ")"
      });
    }
    var cover = document.createElement("div");
    cover.className = "kt-tote-cover";
    cover.style.width = r.width + "px";
    cover.style.height = r.height + "px";
    var pic = document.createElement("img");
    pic.alt = "";
    pic.src = item.src;
    cover.appendChild(pic);
    t.mask.appendChild(cover);
    var done = false;
    function finish() {
      if (done) return;
      done = true;
      if (cover.parentNode) cover.parentNode.removeChild(cover);
      callback();
    }
    var anim = cover.animate(frames, { duration: FLIGHT_MS, easing: EASE_IN_OUT, fill: "forwards" });
    anim.onfinish = finish;
    anim.oncancel = finish;
    window.setTimeout(finish, FLIGHT_MS + 300);
  }

  function dip(callback) {
    var t = tote;
    if (!t) return callback();
    var anim = t.body.animate([
      { transform: "translateY(0)" },
      { transform: "translateY(6px)", offset: 0.35 },
      { transform: "translateY(-2px)", offset: 0.7 },
      { transform: "translateY(0)" }
    ], { duration: DIP_MS, easing: "ease-out" });
    anim.onfinish = callback;
    anim.oncancel = callback;
  }

  /* Nothing left to drop: the bag shrinks into the header cart and is removed. */
  function leave() {
    var t = tote;
    if (!t) return;
    var g = toteGeometry();
    var target = cartPoint();
    var dx = target.x - g.centerX;
    var dy = target.y - g.centerY;
    var anim = t.body.animate([
      { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
      { transform: "translate(" + dx + "px, " + dy + "px) scale(0.16)", opacity: 0 }
    ], { duration: EXIT_MS, easing: "cubic-bezier(0.5, 0, 0.75, 0)", fill: "forwards" });
    exitAnim = anim;
    anim.onfinish = function () {
      if (exitAnim !== anim) return;
      exitAnim = null;
      removeTote();
      bumpBadges();
    };
    anim.oncancel = function () {
      if (exitAnim === anim) exitAnim = null;
    };
  }

  function run() {
    busy = true;
    whenShown(function () {
      flyCover(queue.shift(), function () {
        dip(function () {
          busy = false;
          if (queue.length) run();
          else leave();
        });
      });
    });
  }

  function drop(item) {
    queue.push(item);
    if (exitAnim) {
      /* A book added while the bag is leaving brings it back for the next cover. */
      exitAnim.cancel();
      exitAnim = null;
      if (tote) tote.body.style.opacity = "";
    }
    if (!busy) run();
  }

  /* The card's cover, copied from the page; the phone buy bar flies its own thumbnail. */
  function sourceImage(btn) {
    if (btn.id === "ktBuyCart") {
      var thumb = document.getElementById("ktBuyBarThumb");
      if (thumb && thumb.getBoundingClientRect().width > 4) return thumb;
    }
    var img = null;
    var host = btn.closest(".kt-shelf-frame") || btn.closest("li, .favorite-card, .kt-book-cover");
    if (host) img = host.querySelector("img");
    for (var el = btn.parentElement, depth = 0; !img && el && depth < 6; el = el.parentElement, depth++) {
      img = el.querySelector("img");
    }
    if (!img) img = document.querySelector(".book-cover-box img");
    return img && img.getBoundingClientRect().width > 4 ? img : null;
  }

  function onClick(event) {
    var btn = event.target && event.target.closest ? event.target.closest("[data-shelf-cart], #ktAddCart, #ktBuyCart") : null;
    if (!btn || btn.disabled || btn.classList.contains("is-on")) {
      pendingClick = null;
      return;
    }
    pendingClick = { btn: btn, id: btn.getAttribute("data-shelf-cart") || null, t: Date.now() };
  }

  function itemFor(btn) {
    var img = sourceImage(btn);
    if (!img) return null;
    return { src: img.currentSrc || img.src, rect: img.getBoundingClientRect() };
  }

  function wrapAdd() {
    var a = api();
    if (!a || typeof a.add !== "function" || a.__toteWrapped) return false;
    var original = a.add;
    a.add = function (id) {
      var before = typeof a.cartHas === "function" ? !!a.cartHas(id) : false;
      var result = original.apply(this, arguments);
      var p = pendingClick;
      pendingClick = null;
      var inCart = typeof a.cartHas === "function" ? !!a.cartHas(id) : true;
      if (p && !before && inCart && Date.now() - p.t < PENDING_MS && (!p.id || String(p.id) === String(id))) {
        if (reduced()) {
          bumpBadges();
        } else {
          drop(itemFor(p.btn) || { src: "", rect: null });
        }
      }
      return result;
    };
    a.__toteWrapped = true;
    return true;
  }

  /* kt-set-cart.js plays the bag once per set click, with the set's cover. A missing cover drops nothing. */
  window.KutadguTote = {
    play: function (img) {
      if (reduced()) {
        bumpBadges();
        return;
      }
      var rect = img && img.getBoundingClientRect ? img.getBoundingClientRect() : null;
      var usable = !!rect && rect.width > 4;
      drop(usable ? { src: img.currentSrc || img.src, rect: rect } : { src: "", rect: null });
    }
  };

  function install() {
    if (installed) return;
    if (!wrapAdd()) return;
    installed = true;
  }

  function init() {
    document.addEventListener("click", onClick, true);
    window.addEventListener("resize", layout);
    window.addEventListener("pagehide", removeTote);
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
