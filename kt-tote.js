/*
  kt-tote.js — the add-to-cart animation: a small tote bag rises from the bottom of the screen. The
  book's cover flies to a point just above the bag, centred between the front handle's attachment
  points and small enough to pass between them, then goes straight down, upright, into the bag
  until the front panel hides it. The bag then does a short soft bounce, and shrinks into the
  header cart. The cart count changes when the bag arrives.

  The bag is two WebP layers cut from one image: a back layer (back handle, back rim, inside back
  wall) and a front layer (front handle, front rim and front panel). The book sits between them, so
  the back handle passes behind it and the front handle in front of it, and the front rim hides it
  part by part as it goes down. It is only clipped at the opening's sides and above the bag's base.
  The store name is real text on the front layer.

  Loaded on the redesigned pages after shop.js. shop.js is not changed: this module wraps
  window.kutadguShop.add once, and only plays when a click on a cart control led to a real add.
  Books added while a bag is on screen join its queue; there is only ever one bag.
  Under prefers-reduced-motion nothing moves: the cart badge updates at once.
  The bag layers load on the first add, never on page load.
*/
(function () {
  "use strict";

  var BACK_SRC = "/assets/cart-tote-back.webp?v=2";
  var FRONT_SRC = "/assets/cart-tote-front.webp?v=2";
  var ASPECT = 489 / 720;            /* width / height of the bag layers */
  /* Measured on the bag images (489 x 720). The front handle is riveted to the front rim at these
     points, as fractions of the bag width; the book passes between them. */
  var HANDLE_LEFT = 161.9 / 489;
  var HANDLE_RIGHT = 347.4 / 489;
  var HANDLE_CENTER = (HANDLE_LEFT + HANDLE_RIGHT) / 2;
  var BOOK_OF_GAP = 0.9;             /* the tilted book's width is 90% of the gap between the attachment points */
  /* The front rim's top edge (x, y) on the bag image: below it the front panel hides the book. */
  var RIM = [[0, 271], [210, 272], [300, 270], [345, 264], [440, 252], [489, 250]];
  var IMG_W = 489;
  var IMG_H = 720;
  var SIDE_LEFT = 0.02;              /* the book is clipped inside the opening's width ... */
  var SIDE_RIGHT = 0.91;
  var BASE_CLIP = 0.93;              /* ... and above the bag's base, which is transparent below this fraction */
  var ABOVE_GAP = 0.03;              /* the descent starts with the book's bottom this far above the bag */
  var TILT_DEG = 3;                  /* the book stays upright: at most 4 degrees */
  var NAV_GAP = 12;                  /* on a phone, the bag's bottom edge sits this far above the bottom tab bar */
  var MARGIN = 16;                   /* gap from the bottom of the viewport */
  var HEIGHT_DESKTOP = 200;
  var HEIGHT_PHONE = 150;
  var INTRO_MS = 150;
  var ARC_MS = 300;
  var DROP_MS = 320;
  var FLIGHT_MS = ARC_MS + DROP_MS;
  var BOUNCE_MS = 180;
  var EXIT_MS = 360;
  var PENDING_MS = 4000;
  var BUMP_MS = 300;
  var EASE_IN_OUT = "cubic-bezier(0.45, 0, 0.55, 1)";

  var reduceQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var pendingClick = null;
  var installed = false;

  var tote = null;        /* { root, body, back, front, label, onScreen } while the bag is in the page */
  var queue = [];         /* covers waiting to be dropped in the bag */
  var busy = false;
  var exitAnim = null;
  var dropped = 0;        /* covers already in the bag, for a small sideways offset */
  var held = [];          /* cart badges whose new count waits until the bag arrives */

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

  /* The count text before an add. */
  function snapshotBadges() {
    return badges().map(function (el) { return { el: el, text: el.textContent }; });
  }

  /* After an add: show the old count, and keep the new one until the bag arrives. */
  function holdBadges(before) {
    before.forEach(function (b) {
      var now = b.el.textContent;
      if (now === b.text) return;
      var h = held.filter(function (x) { return x.el === b.el; })[0];
      if (h) h.text = now;
      else held.push({ el: b.el, text: now });
      b.el.textContent = b.text;
    });
  }

  /* The bag has arrived in the header cart: the new count appears, with a small bump. */
  function releaseBadges() {
    held.forEach(function (h) { h.el.textContent = h.text; });
    held = [];
    bumpBadges();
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
    setStyles(tote.body, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%" });
    setStyles(tote.back, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", display: "block", objectFit: "contain", zIndex: "1" });
    setStyles(tote.front, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", zIndex: "3" });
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

  /* Created on the first add: the bag layers are requested then, not on page load. */
  function ensureTote() {
    if (tote) return tote;
    var root = document.createElement("div");
    root.className = "kt-tote";
    root.setAttribute("aria-hidden", "true");
    var body = document.createElement("div");
    body.className = "kt-tote-body";

    /* Back layer: handles, inside back wall and back rim. */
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
    tote = { root: root, body: body, back: back, front: front, label: label, onScreen: false };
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
    tote = null;
    dropped = 0;
    held = [];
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
    Promise.all([decoded(t.back), decoded(t.front.firstChild)]).then(function () {
      if (!tote || tote !== t) return;
      t.root.style.opacity = "1";
      var fade = t.root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: INTRO_MS, easing: "ease-out" });
      t.body.animate([{ transform: "translateY(24px)" }, { transform: "translateY(0)" }], { duration: INTRO_MS, easing: "ease-out" });
      fade.onfinish = callback;
      fade.oncancel = callback;
    });
  }

  /* A cover is posed by its centre, in the bag body's pixels, and scaled about that centre. */
  function pose(x, y, r, deg, sc) {
    return "translate(" + (x - r.width / 2) + "px, " + (y - r.height / 2) + "px) rotate(" + deg.toFixed(2) + "deg) scale(" + sc.toFixed(4) + ")";
  }

  /* The front rim's top edge at a point across the bag, as a fraction of the bag height. */
  function rimAt(fx) {
    var x = Math.max(0, Math.min(IMG_W, fx * IMG_W));
    for (var i = 1; i < RIM.length; i++) {
      var a = RIM[i - 1];
      var b = RIM[i];
      if (x <= b[0]) return (a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])) / IMG_H;
    }
    return RIM[RIM.length - 1][1] / IMG_H;
  }

  /* The book flies to a point just above the bag, centred between the front handle's attachment
     points and already small enough to pass between them. Then it goes straight down, upright,
     between the layers: the back wall and back handle behind it, the front handle and front panel
     in front of it. The front rim hides it part by part until it is gone. It is only clipped at the
     opening's sides and above the bag's base. */
  function flyCover(item, callback) {
    if (!item || !item.rect || !tote) return callback();
    var t = tote;
    var bodyBox = t.body.getBoundingClientRect();
    var W = bodyBox.width;
    var H = bodyBox.height;
    var r = item.rect;
    var x0 = r.left + r.width / 2 - bodyBox.left;
    var y0 = r.top + r.height / 2 - bodyBox.top;
    var tilt = (x0 <= W * HANDLE_CENTER ? 1 : -1) * TILT_DEG;
    var tiltRad = TILT_DEG * Math.PI / 180;
    var gap = W * (HANDLE_RIGHT - HANDLE_LEFT);
    /* The tilted book's box is BOOK_OF_GAP of the gap between the attachment points. */
    var endScale = (gap * BOOK_OF_GAP) / (r.width * Math.cos(tiltRad) + r.height * Math.sin(tiltRad));
    var coverW = r.width * endScale;
    var coverH = r.height * endScale;
    var halfBoxH = (coverH / 2) * Math.cos(tiltRad) + (coverW / 2) * Math.sin(tiltRad);
    var halfBoxW = (coverW / 2) * Math.cos(tiltRad) + (coverH / 2) * Math.sin(tiltRad);
    var xP = W * HANDLE_CENTER;
    /* Start of the descent: the whole book is above the bag. */
    var yTop = -H * ABOVE_GAP - halfBoxH;
    /* End: the book's highest corner is just below the front rim across its width. */
    var rimLow = Math.max(rimAt((xP - halfBoxW) / W), rimAt((xP + halfBoxW) / W));
    var yEnd = H * rimLow + H * 0.01 + halfBoxH;
    var cx = (x0 + xP) / 2;
    var cy = Math.min(y0, yTop) - Math.max(60, Math.abs(xP - x0) * 0.3);
    var steps = 24;
    var frames = [];
    for (var i = 0; i <= steps; i++) {
      var s = i / steps;                /* the easing is applied by the animation itself */
      var mt = 1 - s;
      var x = mt * mt * x0 + 2 * mt * s * cx + s * s * xP;
      var y = mt * mt * y0 + 2 * mt * s * cy + s * s * yTop;
      var sc = 1 + (endScale - 1) * s;
      frames.push({ offset: s, transform: pose(x, y, r, tilt * s, sc) });
    }

    var slot = document.createElement("div");
    slot.className = "kt-tote-slot";
    slot.style.zIndex = "2";
    var cover = document.createElement("div");
    cover.className = "kt-tote-cover";
    cover.style.width = r.width + "px";
    cover.style.height = r.height + "px";
    var pic = document.createElement("img");
    pic.alt = "";
    pic.src = item.src;
    cover.appendChild(pic);
    slot.appendChild(cover);
    /* Between the layers for the whole flight: back layer, the book, front layer. */
    t.body.insertBefore(slot, t.front);
    dropped += 1;

    var done = false;
    function finish() {
      if (done) return;
      done = true;
      callback();
    }
    var arc = cover.animate(frames, { duration: ARC_MS, easing: EASE_IN_OUT, fill: "forwards" });
    arc.onfinish = function () {
      /* Inside the opening's width and above the base only: no top clip, the book stays visible above the bag. */
      var l = Math.round(W * SIDE_LEFT);
      var rr = Math.round(W * SIDE_RIGHT);
      var bt = Math.round(H * BASE_CLIP);
      slot.style.clipPath = "polygon(" + l + "px -3000px, " + rr + "px -3000px, " + rr + "px " + bt + "px, " + l + "px " + bt + "px)";
      var drop = cover.animate([
        { transform: pose(xP, yTop, r, tilt, endScale) },
        { transform: pose(xP, yEnd, r, tilt, endScale) }
      ], { duration: DROP_MS, easing: "cubic-bezier(0.45, 0, 0.9, 0.6)", fill: "forwards" });
      drop.onfinish = finish;
      drop.oncancel = finish;
    };
    arc.oncancel = finish;
    window.setTimeout(finish, FLIGHT_MS + 300);
  }

  /* The book has disappeared into the bag: a short, soft bounce. */
  function bounce(callback) {
    var t = tote;
    if (!t) return callback();
    var anim = t.body.animate([
      { transform: "scale(1)" },
      { transform: "scale(1.06)", offset: 0.5 },
      { transform: "scale(1)" }
    ], { duration: BOUNCE_MS, easing: "ease-in-out" });
    anim.onfinish = callback;
    anim.oncancel = callback;
  }

  /* Nothing left to drop: the bag, with the books in it, shrinks into the header cart and is removed.
     The cart count appears when it arrives. */
  function leave() {
    var t = tote;
    if (!t) return;
    var g = toteGeometry();
    var target = cartPoint();
    var dx = target.x - g.centerX;
    var dy = target.y - (g.top + g.h / 2);
    var anim = t.body.animate([
      { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
      { transform: "translate(" + dx + "px, " + dy + "px) scale(0.16)", opacity: 0 }
    ], { duration: EXIT_MS, easing: "cubic-bezier(0.5, 0, 0.75, 0)", fill: "forwards" });
    exitAnim = anim;
    anim.onfinish = function () {
      if (exitAnim !== anim) return;
      exitAnim = null;
      removeTote();
      releaseBadges();
    };
    anim.oncancel = function () {
      if (exitAnim === anim) exitAnim = null;
    };
  }

  function run() {
    busy = true;
    whenShown(function () {
      flyCover(queue.shift(), function () {
        bounce(function () {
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
      var prior = snapshotBadges();
      var result = original.apply(this, arguments);
      var p = pendingClick;
      pendingClick = null;
      var inCart = typeof a.cartHas === "function" ? !!a.cartHas(id) : true;
      if (p && !before && inCart && Date.now() - p.t < PENDING_MS && (!p.id || String(p.id) === String(id))) {
        if (reduced()) {
          bumpBadges();
        } else {
          holdBadges(prior);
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
