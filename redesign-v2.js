/* =========================================================
   قۇتادغۇبىلىك كىتابخانىسى — redesign v2 behaviour
   Runs only on pages that carry <html class="kt-v2">.
   Presentation-only: no Supabase, cart, checkout, WhatsApp or
   upload code is touched. Existing DOM ids/classes are kept.
   ========================================================= */
(function () {
  "use strict";
  var root = document.documentElement;
  if (!root.classList.contains("kt-v2")) return;

  /* ---------- 1. Thin-stroke SVG icons (replace emoji) ---------- */
  var P = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    cart: '<path d="M5 8h14l-1 12H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
    heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 5v16"/>',
    home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
    truck: '<path d="M3 7h11v9H3z"/><path d="M14 10h4l3 3v3h-7"/><circle cx="7" cy="17.5" r="1.5"/><circle cx="17" cy="17.5" r="1.5"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/>',
    box: '<path d="M3 8l9-5 9 5v8l-9 5-9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    gift: '<rect x="3" y="8" width="18" height="4"/><path d="M5 12h14v9H5zM12 8v13"/><path d="M12 8c-2-4-6-4-5 0M12 8c2-4 6-4 5 0"/>',
    ribbon: '<circle cx="12" cy="9" r="6"/><path d="M9 14l-2 7 5-3 5 3-2-7"/>',
    trend: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
    plus: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 8v8M8 12h8"/>',
    camera: '<rect x="3" y="7" width="18" height="13" rx="2"/><circle cx="12" cy="13.5" r="3.5"/><path d="M8 7l1.5-2h5L16 7"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z"/>'
  };
  // emoji (code points without FE0F) -> icon name
  var MAP = {
    "\u{1F50E}": "search", "\u{1F50D}": "search", "\u2728": "plus",
    "\u{1F6D2}": "cart", "\u2764": "heart", "\u{1F464}": "user",
    "\u{1F319}": "moon", "\u2600": "sun",
    "\u{1F4DA}": "book", "\u{1F4D6}": "book", "\u{1F3E0}": "home",
    "\u{1F5C2}": "list", "\u{1F4C4}": "book", "\u{1F5C2}\uFE0F": "list",
    "\u{1F69A}": "truck", "\u{1F4AC}": "chat", "\u{1F4E6}": "box",
    "\u{1F4CD}": "pin", "\u{1F552}": "clock", "\u{1F558}": "clock",
    "\u{1F381}": "gift", "\u2B50": "ribbon", "\u{1F525}": "trend",
    "\u{1F195}": "plus", "\u{1F4F7}": "camera", "\u2139": "info",
    "\u{1F517}": "link", "\u2699": "sliders", "\u{1F4DE}": "phone"
  };
  function svg(name) {
    return '<svg class="kt-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + P[name] + "</svg>";
  }
  var EMOJI_RE = /(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)\uFE0F?/gu;
  var SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, INPUT: 1, SVG: 1, NOSCRIPT: 1 };

  function iconFor(ch) {
    var clean = ch.replace(/\uFE0F|\uFE0E/g, "");
    var name = MAP[clean] || MAP[ch];
    if (!name) {
      var cp = clean.codePointAt(0);
      if (cp === 0x2764) name = "heart";
    }
    return name ? svg(name) : "";
  }

  function replaceEmojiInText(node) {
    var text = node.nodeValue;
    if (!text || !EMOJI_RE.test(text)) { EMOJI_RE.lastIndex = 0; return; }
    EMOJI_RE.lastIndex = 0;
    var frag = document.createDocumentFragment();
    var last = 0, m;
    while ((m = EMOJI_RE.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      var html = iconFor(m[0]);
      if (html) {
        var tpl = document.createElement("template");
        tpl.innerHTML = html;
        frag.appendChild(tpl.content.firstChild);
      }
      last = m.index + m[0].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode.replaceChild(frag, node);
  }

  function scanEmoji(scope) {
    var walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        var p = n.parentNode;
        if (!p || SKIP[p.nodeName]) return NodeFilter.FILTER_REJECT;
        if (p.closest && p.closest(".kt-ico")) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var list = [], n;
    while ((n = walker.nextNode())) list.push(n);
    list.forEach(replaceEmojiInText);
  }

  /* ---------- 2. Daily verse (بۈگۈنكى بېيىت) ----------
     TODO(editorial): replace these with verified Kutadgu Bilig couplets.
     The current entries are the bookstore's own approved wording and
     must be reviewed by a Uyghur-language editor before launch. */
  var VERSES = [
    { text: "بىلىم — ئۆزىمىزنى كۈچلەندۈرۈشنىڭ ئەڭ مۇھىم يولى.", source: "قۇتادغۇبىلىك كىتابخانىسى" },
    { text: "خەلقىمىزنىڭ بىلىمگە بولغان تەشنالىقى ۋە مەنىۋى ئېھتىياجىنى قاندۇرۇش.", source: "قۇتادغۇبىلىك كىتابخانىسى" }
  ];
  function insertVerse(main) {
    if (!main || main.querySelector(".kt-verse")) return;
    var now = new Date();
    var start = new Date(now.getFullYear(), 0, 0);
    var day = Math.floor((now - start) / 86400000);
    var v = VERSES[day % VERSES.length];
    var aside = document.createElement("aside");
    aside.className = "kt-verse";
    aside.setAttribute("aria-label", "بۈگۈنكى بېيىت");
    aside.innerHTML =
      '<span class="kt-verse-label">بۈگۈنكى بېيىت</span>' +
      '<p class="kt-verse-text">' + v.text + "</p>" +
      '<span class="kt-verse-source">— ' + v.source + "</span>";
    main.insertBefore(aside, main.firstChild);
  }

  /* ---------- 3. Desktop layout: TOC sidebar + main column ---------- */
  function buildLayout() {
    if (document.querySelector(".kt-layout")) return;
    var start = document.querySelector(".kt-page-title") || document.querySelector(".home-search-card-section");
    if (!start) return;
    var layout = document.createElement("div");
    layout.className = "kt-layout";
    var aside = document.createElement("aside");
    aside.className = "kt-toc";
    aside.setAttribute("aria-label", "مۇندەرىجە");
    aside.innerHTML = '<h2 class="kt-toc-title">' + svg("list") + "مۇندەرىجە</h2>";
    var main = document.createElement("div");
    main.className = "kt-main";
    layout.appendChild(aside);
    layout.appendChild(main);
    start.parentNode.insertBefore(layout, start);
    // move the category nav into the TOC
    var nav = document.getElementById("bookCategories");
    if (nav) aside.appendChild(nav);
    // move everything from the search section to the footer into main
    var node = start, footer = document.querySelector("footer");
    while (node && node !== footer) {
      var next = node.nextElementSibling;
      if (node.tagName !== "SCRIPT") main.appendChild(node);
      node = next;
    }
    insertVerse(main);
  }

  /* ---------- 4. Shelves: cover/spine toggle + generated spines ---------- */
  var SPINE_PALETTE = [
    { bg: "#1F3A5F", fg: "#FBF9F5", line: "rgba(176,141,60,0.85)" },
    { bg: "#5A3E2B", fg: "#FBF9F5", line: "rgba(176,141,60,0.85)" },
    { bg: "#2F5D50", fg: "#FBF9F5", line: "rgba(176,141,60,0.85)" },
    { bg: "#8A6A2E", fg: "#FBF9F5", line: "rgba(251,249,245,0.5)" },
    { bg: "#6B2E33", fg: "#FBF9F5", line: "rgba(176,141,60,0.85)" },
    { bg: "#D9CBB0", fg: "#1E1B18", line: "rgba(90,62,43,0.6)" },
    { bg: "#4A5763", fg: "#FBF9F5", line: "rgba(176,141,60,0.85)" }
  ];
  function hashStr(s) {
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  }
  function ensureSpines() {
    document.querySelectorAll(".home-feature-card, .home-carousel-card").forEach(function (card) {
      if (card.classList.contains("is-skeleton") || card.querySelector(":scope > .kt-spine, .kt-spine")) return;
      var titleEl = card.querySelector(".home-feature-title, .home-carousel-title, h3, h4");
      var title = titleEl ? titleEl.textContent.trim() : "";
      if (!title) return;
      var cover = card.querySelector(".home-feature-cover, .home-carousel-cover");
      if (!cover) return;
      var pal = SPINE_PALETTE[hashStr(title) % SPINE_PALETTE.length];
      var spine = document.createElement("div");
      spine.className = "kt-spine";
      spine.setAttribute("aria-hidden", "true");
      spine.style.setProperty("--kt-spine-bg", pal.bg);
      spine.style.setProperty("--kt-spine-fg", pal.fg);
      spine.style.setProperty("--kt-spine-line", pal.line);
      var span = document.createElement("span");
      span.textContent = title;
      spine.appendChild(span);
      cover.appendChild(spine);
    });
  }
  function ensureToggles() {
    var shelves = [
      { head: "#homeFeaturedBooks .home-featured-head", shelf: "#homeFeaturedBooks .home-featured-section" },
      { head: "#newBooksCarousel .home-carousel-head", shelf: "#newBooksCarousel" }
    ];
    shelves.forEach(function (s) {
      var head = document.querySelector(s.head);
      var shelf = document.querySelector(s.shelf);
      if (!head || !shelf || head.querySelector(".kt-view-toggle")) return;
      var wrap = document.createElement("div");
      wrap.className = "kt-view-toggle";
      wrap.setAttribute("role", "group");
      wrap.setAttribute("aria-label", "مۇقاۋا ياكى ئومۇرتقا");
      wrap.innerHTML =
        '<button type="button" data-kt-mode="cover" aria-pressed="true">مۇقاۋا</button>' +
        '<button type="button" data-kt-mode="spine" aria-pressed="false">ئومۇرتقا</button>';
      head.appendChild(wrap);
      wrap.addEventListener("click", function (e) {
        var b = e.target.closest("button[data-kt-mode]");
        if (!b) return;
        var spine = b.getAttribute("data-kt-mode") === "spine";
        shelf.classList.toggle("kt-spine-mode", spine);
        wrap.querySelectorAll("button").forEach(function (x) {
          x.setAttribute("aria-pressed", x === b ? "true" : "false");
        });
        if (spine) ensureSpines();
      });
    });
  }

  /* ---------- 5. Bottom nav (5 items) ---------- */
  function buildBottomNav() {
    var existing = document.querySelector(".mobile-bottom-nav");
    if (existing && existing.getAttribute("data-kt") === "1") return;
    if (existing) existing.remove();
    var onDetail = !!document.querySelector(".book-detail-page");
    var toc = onDetail ? "/#bookCategories" : "#bookCategories";
    var nav = document.createElement("nav");
    nav.className = "mobile-bottom-nav";
    nav.setAttribute("data-kt", "1");
    nav.setAttribute("aria-label", "ئاساسلىق يول باشلاش");
    var items = [
      { label: "باش بەت", href: "/", icon: "home", current: !onDetail && location.pathname === "/" },
      { label: "مۇندەرىجە", href: toc, icon: "list" },
      { label: "ئىزدەش", href: "#", icon: "search", action: "search" },
      { label: "سېۋەت", href: "/cart.html", icon: "cart", cart: true },
      { label: "ھېساباتىم", href: "/account.html", icon: "user" }
    ];
    var ul = document.createElement("ul");
    ul.className = "kt-bottomnav";
    items.forEach(function (it) {
      var li = document.createElement("li");
      var el = document.createElement(it.action ? "button" : "a");
      if (!it.action) el.setAttribute("href", it.href);
      else el.setAttribute("type", "button");
      if (it.current) el.setAttribute("aria-current", "page");
      el.innerHTML = svg(it.icon) + "<span>" + it.label + "</span>" +
        (it.cart ? '<span class="cart-count" data-kutadgu-count-state="pending"></span>' : "");
      if (it.action === "search") {
        el.addEventListener("click", function () {
          window.scrollTo({ top: 0, behavior: "smooth" });
          var input = document.querySelector("header input[type='search'], header input[type='text'], #searchInput");
          if (input) setTimeout(function () { input.focus(); }, 250);
        });
      }
      li.appendChild(el);
      ul.appendChild(li);
    });
    nav.appendChild(ul);
    document.body.appendChild(nav);
    document.body.classList.add("has-mobile-bottom-nav");
  }

  /* ---------- 6. Detail breadcrumb ---------- */
  function buildBreadcrumb() {
    var top = document.querySelector(".book-detail-top");
    if (!top) return;
    var h1 = top.querySelector(".book-detail-info h1");
    var title = h1 ? h1.textContent.trim() : "";
    var crumb = document.querySelector(".kt-breadcrumb");
    if (!crumb) {
      crumb = document.createElement("nav");
      crumb.className = "kt-breadcrumb";
      crumb.setAttribute("aria-label", "يول باشلاش");
      top.parentNode.insertBefore(crumb, top);
    }
    // write only when the title changes, so the observer does not loop
    if (crumb.getAttribute("data-title") === title) return;
    crumb.setAttribute("data-title", title);
    var sep = '<span class="kt-crumb-sep" aria-hidden="true">/</span>';
    crumb.innerHTML =
      '<a href="/">باش بەت</a>' + sep +
      '<a href="/books">كىتابلار</a>' + sep +
      '<span aria-current="page"></span>';
    crumb.querySelector("[aria-current]").textContent = title;
  }

  /* ---------- 7. Header tag: فاتىھ / ئىستانبۇل ---------- */
  function addHeaderTag() {
    var logo = document.querySelector("header a.logo");
    if (!logo || logo.parentNode.querySelector(".kt-header-tag")) return;
    var tag = document.createElement("span");
    tag.className = "kt-header-tag";
    tag.textContent = "فاتىھ / ئىستانبۇل";
    logo.parentNode.insertBefore(tag, logo.nextSibling);
  }

  /* ---------- 7b. About/Contact live on /about.html now ----------
     Links keep the markup public-header.js builds (it looks for #about to
     avoid duplicates), and clicks are routed to /about.html here. */
  var ABOUT_HREFS = { "#about": "/about.html", "/#about": "/about.html", "#contact": "/about.html#contact", "/#contact": "/about.html#contact" };
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    var dest = ABOUT_HREFS[a.getAttribute("href")];
    if (!dest) return;
    e.preventDefault();
    location.href = dest;
  }, true);

  /* ---------- 7c. Live book counts for the مۇندەرىجە sidebar ----------
     One lightweight request per category: PostgREST returns only the
     Content-Range header (Prefer: count=exact, Range 0-0). Results are
     cached in sessionStorage for 10 minutes to keep egress small.
     A failed or pending count shows nothing (never 0). */
  var COUNT_CACHE_KEY = "kt-cat-counts-v1";
  var COUNT_TTL = 10 * 60 * 1000;
  var ADABIYAT_SOURCES = ["romanlar.html", "tarikhiy-romanlar.html", "sheirlar.html", "hekayiler.html", "dastanlar.html", "dunya-edebiyati.html"];
  var countState = { started: false, counts: null };

  function sourcesFor(slug, sourceBySlug) {
    if (slug === "adabiyat") return ADABIYAT_SOURCES.slice();
    return [sourceBySlug[slug] || slug + ".html"];
  }
  function countOne(base, key, sources) {
    var filter = sources.length === 1
      ? "source=eq." + sources[0].replace(/[&?#]/g, "")
      : "source=in.(" + sources.map(function (s) { return '"' + s.replace(/"/g, "") + '"'; }).join(",") + ")";
    return fetch(base + "/rest/v1/books?select=id&is_active=eq.true&" + filter, {
      headers: { apikey: key, Authorization: "Bearer " + key, Prefer: "count=exact", Range: "0-0", "Range-Unit": "items" }
    }).then(function (r) {
      var m = r.ok ? /\/(\d+)\s*$/.exec(r.headers.get("Content-Range") || "") : null;
      if (!m) throw new Error("count");
      return parseInt(m[1], 10);
    });
  }
  function readCache() {
    try {
      var c = JSON.parse(sessionStorage.getItem(COUNT_CACHE_KEY) || "null");
      return c && Date.now() - c.ts < COUNT_TTL ? c.counts : null;
    } catch (e) { return null; }
  }
  function writeCache(counts) {
    try { sessionStorage.setItem(COUNT_CACHE_KEY, JSON.stringify({ ts: Date.now(), counts: counts })); } catch (e) {}
  }
  function loadCounts() {
    var cfg = window.KUTADGU_SUPABASE_CONFIG || {};
    var base = String(cfg.url || "").replace(/\/$/, "");
    var key = String(cfg.anonKey || cfg.publishableKey || "");
    var nav = window.KutadguCategoryNav;
    var dir = window.KutadguBookCategories;
    if (!base || !key || !nav || typeof nav.model !== "function" || typeof fetch !== "function") return;
    var model;
    try { model = nav.model(); } catch (e) { return; }
    var slugs = (model.all || []).map(function (l) { return l.slug; }).filter(Boolean);
    if (!slugs.length) return;
    countState.started = true;
    var cached = readCache();
    if (cached) { countState.counts = cached; schedule(); return; }
    var sourceBySlug = {};
    try {
      (dir && dir.visible ? dir.visible() : []).forEach(function (row) {
        var s = String(row.slug || String(row.source || "").replace(/\.html$/i, ""));
        if (s && row.source) sourceBySlug[s] = row.source;
      });
    } catch (e) {}
    Promise.all(slugs.map(function (slug) {
      return countOne(base, key, sourcesFor(slug, sourceBySlug)).then(
        function (n) { return [slug, n]; },
        function () { return [slug, null]; }
      );
    })).then(function (pairs) {
      var counts = {};
      pairs.forEach(function (p) { if (p[1] !== null) counts[p[0]] = p[1]; });
      countState.counts = counts;
      writeCache(counts);
      schedule();
    });
  }
  function upsertCount(el, n) {
    var c = el.querySelector(":scope > .kt-toc-count");
    if (!(n > 0)) { if (c) c.remove(); return; }
    if (!c) { c = document.createElement("span"); c.className = "kt-toc-count"; el.appendChild(c); }
    var label = String(n);
    if (c.textContent !== label) c.textContent = label;
  }
  function applyCounts() {
    var nav = document.getElementById("bookCategories");
    if (!nav || !countState.counts || !window.KutadguCategoryNav) return;
    var counts = countState.counts;
    var model;
    try { model = window.KutadguCategoryNav.model(); } catch (e) { return; }
    nav.querySelectorAll("[data-category-slug]").forEach(function (el) {
      upsertCount(el, counts[el.getAttribute("data-category-slug")]);
    });
    (model.groups || []).forEach(function (g) {
      var btn = nav.querySelector('[data-category-group="' + g.id + '"]');
      if (!btn) return;
      var total = 0, complete = true;
      g.leaves.forEach(function (l) {
        if (typeof counts[l.slug] === "number") total += counts[l.slug];
        else complete = false;
      });
      upsertCount(btn, complete ? total : 0);
    });
  }

  /* ---------- 7d. Mobile header: logo right, bag + search left, slim search below ---------- */
  function buildMobileHeaderIcons() {
    var header = document.querySelector("header.kutadgu-public-header");
    if (!header || header.querySelector(".kt-m-icons")) return;
    var cart = header.querySelector("a.mobile-header-cart");
    if (!cart) return;
    var group = document.createElement("div");
    group.className = "kt-m-icons";
    var search = document.createElement("button");
    search.type = "button";
    search.className = "kt-m-search";
    search.setAttribute("aria-label", "ئىزدەش");
    search.innerHTML = svg("search");
    search.addEventListener("click", function () {
      var input = document.getElementById("kutadguHeaderSearch");
      if (input) { window.scrollTo({ top: 0 }); input.focus(); }
    });
    header.insertBefore(group, cart);
    group.appendChild(cart);
    group.appendChild(search);
  }

  /* ---------- 8. Scheduling: run after DOM mutations, coalesced ---------- */
  var pending = false;
  function runAll() {
    pending = false;
    addHeaderTag();
    buildMobileHeaderIcons();
    if (!countState.started) loadCounts();
    applyCounts();
    buildLayout();
    var toc = document.querySelector(".kt-toc"), cats = document.getElementById("bookCategories");
    if (toc && cats && !toc.contains(cats)) toc.appendChild(cats);
    scanEmoji(document.body);
    ensureToggles();
    ensureSpines();
    buildBottomNav();
    if (document.querySelector(".book-detail-page")) buildBreadcrumb();
  }
  function schedule() {
    if (pending) return;
    pending = true;
    (window.requestAnimationFrame || setTimeout)(runAll);
  }

  function init() {
    runAll();
    var mo = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === "characterData" || r.addedNodes.length) { schedule(); return; }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
