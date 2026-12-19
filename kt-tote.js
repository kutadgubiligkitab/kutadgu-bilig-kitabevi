/*
  kt-tote.js — the add-to-cart animation: a tote bag rises from the bottom of the screen. The book's
  cover flies in along an arc, drops straight down into the opening, and goes behind the bag's front
  panel. The bag then dips and springs, and shrinks into the header cart.

  The bag is two WebP layers cut from one image: a back layer (handles, inside back wall, back rim)
  and a front layer (the front panel below the rim's slanted seam). The cover sits between them, so
  it passes in front of the handles and behind the front panel. The store name is real text on the
  front layer.

  Loaded on the redesigned pages after shop.js. shop.js is not changed: this module wraps
  window.kutadguShop.add once, and only plays when a click on a cart control led to a real add.
  Books added while a bag is on screen join its queue; there is only ever one bag.
  Under prefers-reduced-motion nothing moves: the cart badge bumps.
  The bag layers load on the first add, never on page load.
*/
(function () {
  "use strict";

  var BACK_SRC = "/assets/cart-tote-back.webp";
  var FRONT_SRC = "/assets/cart-tote-front.webp";
  var ASPECT = 489 / 720;            /* width / height of the bag layers */
  var OPEN_Y = 0.385;                /* the opening's centre, as a fraction of the bag height */
  var SEAM_Y = 0.4035;               /* the front rim's seam under the centre, as a fraction of the height */
  var OPENING_W = 0.9;               /* the opening's width as a fraction of the bag width (the back rim) */
  var COVER_OF_OPENING = 0.7;        /* the cover is 70% of the opening's width, never larger */
  var VISIBLE_ABOVE = 0.275;         /* the part of the cover left above the front rim when it lands: 25-30% */
  var DROP_DEPTH = 0.5 - VISIBLE_ABOVE; /* the cover's centre sits this fraction of its height below the seam */
  var NAV_GAP = 12;                  /* on a phone, the bag's bottom edge sits this far above the bottom tab bar */
  var MARGIN = 16;                   /* gap from the bottom of the viewport */
  var HEIGHT_DESKTOP = 300;
  var HEIGHT_PHONE = 210;
  var INTRO_MS = 250;
  var ARC_MS = 600;
  var DROP_MS = 200;
  var FLIGHT_MS = ARC_MS + DROP_MS;
  var DIP_MS = 350;
  var SCRIM_LIGHT = "rgba(250, 246, 238, 0.85)";
  var SCRIM_NIGHT = "rgba(27, 23, 20, 0.85)";
  var EXIT_MS = 500;
  var PENDING_MS = 4000;
  var BUMP_MS = 300;
  var EASE_IN_OUT = "cubic-bezier(0.45, 0, 0.55, 1)";

  var reduceQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var pendingClick = null;
  var installed = false;

  var tote = null;        /* { root, body, back, front, label, scrim, onScreen } while the bag is in the page */
  var scrimAnim = null;
  var queue = [];         /* covers waiting to be dropped in the bag */
  var busy = false;
  var exitAnim = null;
  var dropped = 0;        /* covers already in the bag, for a small sideways offset */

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

  /* On a phone the bag floats NAV_GAP above the bottom tab bar's real top edge (its safe-area padding
     is part of the bar's box). Elsewhere, the usual margin. */
  function bottomGap() {
    var nav = document.querySelector(".kt-bottom-nav");
    if (!nav || getComputedStyle(nav).display === "none") return MARGIN;
    var r = nav.getBoundingClientRect();
    if (r.height <= 0) return MARGIN;
    return Math.max(MARGIN, Math.round(window.innerHeight - r.top + NAV_GAP));
  }

  /* Tall enough to read on desktop, smaller on phones, and never taller than the screen allows. */
  function toteSize() {
    var h = window.innerWidth <= 600 ? HEIGHT_PHONE : HEIGHT_DESKTOP;
    h = Math.max(120, Math.min(h, window.innerHeight - MARGIN * 2));
    return { h: Math.round(h), w: Math.round(h * ASPECT) };
  }

  function setStyles(el, styles) {
    Object.keys(styles).forEach(function (k) { el.style[k] = styles[k]; });
  }

  /* The layout is set inline by this module, so a stale or missing stylesheet cannot collapse the bag. */
  function applyLayout() {
    if (!tote) return;
    var g = toteGeometry();
    setStyles(tote.root, {
      position: "fixed", left: "50%", bottom: g.bottom + "px", width: g.w + "px", height: g.h + "px",
      marginLeft: (-g.w / 2) + "px", pointerEvents: "none", zIndex: "9999"
    });
    /* Stacking inside the bag, bottom to top: back layer, the book, front layer. */
    setStyles(tote.back, { zIndex: "1" });
    setStyles(tote.front, { zIndex: "3" });
    setStyles(tote.body, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%" });
    setStyles(tote.back, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", display: "block", objectFit: "contain" });
    setStyles(tote.scrim, { background: scrimColor() });
    setStyles(tote.front, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%" });
    setStyles(tote.front.firstChild, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", display: "block", objectFit: "contain" });
    setStyles(tote.label, { position: "absolute", left: "16%", right: "16%", top: "60%", height: "26%", textAlign: "center", direction: "rtl" });
  }

  /* The bag's box and centre, in viewport pixels, bottom centre. */
  function toteGeometry() {
    var size = toteSize();
    var bottom = bottomGap();
    return {
      w: size.w,
      h: size.h,
      bottom: bottom,
      centerX: window.innerWidth / 2,
      top: window.innerHeight - bottom - size.h
    };
  }

  function isNight() {
    return document.documentElement.getAttribute("data-theme") === "night";
  }

  function scrimColor() {
    return isNight() ? SCRIM_NIGHT : SCRIM_LIGHT;
  }

  /* Created on the first add: the bag layers are requested then, not on page load. */
  function ensureTote() {
    if (tote) return tote;
    /* The ivory backdrop behind the bag: it lifts the bag off the page content. Pointer-free. */
    var scrim = document.createElement("div");
    scrim.className = "kt-tote-scrim";
    scrim.setAttribute("aria-hidden", "true");
    document.body.appendChild(scrim);
    var root = document.createElement("div");
    root.className = "kt-tote";
    root.setAttribute("aria-hidden", "true");
    var body = document.createElement("div");
    body.className = "kt-tote-body";

    /* Back layer: handles, inside back wall and back rim. The cover goes above it. */
    var back = document.createElement("img");
    back.className = "kt-tote-back";
    back.alt = "";
    back.decoding = "async";
    back.src = BACK_SRC;

    /* Front layer: the front panel below the rim, with the store name as text on it. */
    var front = document.createElement("div");
    front.className = "kt-tote-front";
    var frontImg = document.createElement("img");
    frontImg.className = "kt-tote-front-img";
    frontImg.alt = "";
    frontImg.decoding = "async";
    frontImg.src = FRONT_SRC;
    var label = document.createElement("span");
    label.className = "kt-tote-label";
    label.textContent = "قۇتادغۇبىلىك كىتابخانىسى";
    front.appendChild(frontImg);
    front.appendChild(label);

    body.appendChild(back);
    body.appendChild(front);
    root.appendChild(body);
    document.body.appendChild(root);
    tote = { root: root, body: body, back: back, front: front, label: label, scrim: scrim, onScreen: false };
    applyLayout();
    return tote;
  }

  function layout() {
    if (!tote) return;
    applyLayout();
  }

  function removeTote() {
    if (!tote) return;
    if (tote.root.parentNode) tote.root.parentNode.removeChild(tote.root);
    if (tote.scrim.parentNode) tote.scrim.parentNode.removeChild(tote.scrim);
    scrimAnim = null;
    tote = null;
    dropped = 0;
  }

  /* Both layers are decoded before the bag appears, so the flight never starts on a half-drawn bag. */
  function decoded(img) {
    if (!img || !img.decode) return Promise.resolve();
    return img.decode().catch(function () {});
  }

  function whenShown(callback) {
    var t = ensureTote();
    if (t.onScreen) return callback();
    t.onScreen = true;
    layout();
    t.root.style.opacity = "0";
    t.scrim.style.background = scrimColor();
    t.scrim.style.opacity = "0";
    Promise.all([decoded(t.back), decoded(t.front.firstChild)]).then(function () {
      if (!tote || tote !== t) return;
      t.root.style.opacity = "1";
      t.scrim.style.opacity = "1";
      scrimAnim = t.scrim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: INTRO_MS, easing: "ease-out" });
      var fade = t.root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: INTRO_MS, easing: "ease-out" });
      t.body.animate([{ transform: "translateY(40px)" }, { transform: "translateY(0)" }], { duration: INTRO_MS, easing: "ease-out" });
      fade.onfinish = callback;
      fade.oncancel = callback;
    });
  }

  /* A cover is posed by its centre, in the bag body's pixels, and scaled about that centre. */
  function pose(x, y, r, deg, sc) {
    return "translate(" + (x - r.width / 2) + "px, " + (y - r.height / 2) + "px) rotate(" + deg.toFixed(2) + "deg) scale(" + sc.toFixed(4) + ")";
  }

  /* The cover flies along an arc to the opening, then drops straight down behind the front rim.
     It is a child of the bag body, between the two layers, so the layers do the hiding. It stays
     in the bag, and leaves with the bag. */
  function flyCover(item, callback) {
    if (!item || !item.rect || !tote) return callback();
    var t = tote;
    var bodyBox = t.body.getBoundingClientRect();
    var W = bodyBox.width;
    var H = bodyBox.height;
    var r = item.rect;
    var x0 = r.left + r.width / 2 - bodyBox.left;
    var y0 = r.top + r.height / 2 - bodyBox.top;
    var offset = ((dropped % 3) - 1) * W * 0.03;   /* covers already in the bag sit a little apart */
    var xP = W / 2 + offset;
    var yP = H * OPEN_Y;
    var endScale = (W * OPENING_W * COVER_OF_OPENING) / r.width;
    var coverH = r.height * endScale;
    var yD = H * SEAM_Y + coverH * DROP_DEPTH;
    var tilt = (x0 <= W / 2 ? 1 : -1) * 6;
    var cx = (x0 + xP) / 2;
    var cy = Math.min(y0, yP) - Math.max(60, Math.abs(xP - x0) * 0.3);
    var steps = 24;
    var frames = [];
    for (var i = 0; i <= steps; i++) {
      var s = i / steps;                /* the easing is applied by the animation itself */
      var mt = 1 - s;
      var x = mt * mt * x0 + 2 * mt * s * cx + s * s * xP;
      var y = mt * mt * y0 + 2 * mt * s * cy + s * s * yP;
      var sc = 1 + (endScale - 1) * s;
      frames.push({ offset: s, transform: pose(x, y, r, tilt * s, sc) });
    }
    var cover = document.createElement("div");
    cover.className = "kt-tote-cover";
    cover.style.width = r.width + "px";
    cover.style.height = r.height + "px";
    cover.style.zIndex = "2";
    var pic = document.createElement("img");
    pic.alt = "";
    pic.src = item.src;
    cover.appendChild(pic);
    /* Between the layers: after the back layer, before the front layer. */
    t.body.insertBefore(cover, t.front);
    dropped += 1;

    var done = false;
    function finish() {
      if (done) return;
      done = true;
      callback();
    }
    var arc = cover.animate(frames, { duration: ARC_MS, easing: EASE_IN_OUT, fill: "forwards" });
    arc.onfinish = function () {
      var drop = cover.animate([
        { transform: pose(xP, yP, r, tilt, endScale) },
        { transform: pose(xP, yD, r, tilt, endScale) }
      ], { duration: DROP_MS, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" });
      drop.onfinish = finish;
      drop.oncancel = finish;
    };
    arc.oncancel = finish;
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

  /* Nothing left to drop: the bag, with the books in it, shrinks into the header cart and is removed. */
  function leave() {
    var t = tote;
    if (!t) return;
    var g = toteGeometry();
    var target = cartPoint();
    var dx = target.x - g.centerX;
    var dy = target.y - (g.top + g.h / 2);
    /* The backdrop fades out as the bag leaves. */
    if (t.scrim) {
      scrimAnim = t.scrim.animate([{ opacity: 1 }, { opacity: 0 }], { duration: EXIT_MS, easing: "ease-in", fill: "forwards" });
    }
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
      if (tote && scrimAnim) {
        scrimAnim.cancel();
        scrimAnim = tote.scrim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: INTRO_MS, easing: "ease-out" });
      }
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
