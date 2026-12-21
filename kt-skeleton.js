/*
  kt-skeleton.js: loading placeholders for the redesigned shelves.

  Placeholders use the same classes as the real shelves (cover items, meta items, grid and
  plank), so the count per row, the size, the aspect ratio and the spacing match the books that
  replace them. Nothing jumps when the real covers arrive. The bars are inline-block inside the
  real text boxes, so each line keeps the height of the text it stands in for.

  window.KutadguSkeleton
    row({ coversClass, metaClass, count })  -> { covers, plank, meta } (DOM nodes, aria-hidden)
    shelf(host, { coversClass, metaClass, count }) -> replaces host's content with one skeleton row
    busy(node, on)                           -> aria-busy on a loading area
    markLoaded(img)                          -> adds is-loaded when a cover image has loaded

  Covers in real shelves carry the kt-img-fade class: the image stays transparent until it loads,
  and the placeholder colour behind it shows meanwhile.
*/
(function () {
  "use strict";

  var DEFAULT_COUNT = 8;

  function el(tag, cls, attrs) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (attrs) Object.keys(attrs).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    return node;
  }

  function bar(modifier) {
    return el("span", "kt-skel-bar kt-skel-bar--" + modifier, { "aria-hidden": "true" });
  }

  function row(opts) {
    var o = opts || {};
    var count = o.count || DEFAULT_COUNT;
    var covers = el("ul", (o.coversClass || "kt-covers") + " is-skeleton", { "aria-hidden": "true" });
    var meta = el("ul", o.metaClass || "kt-meta", { "aria-hidden": "true" });
    for (var i = 0; i < count; i++) {
      var cover = el("li", "kt-cover-item");
      cover.appendChild(el("span", "kt-cover kt-cover--skeleton", { "aria-hidden": "true" }));
      covers.appendChild(cover);

      var item = el("li", "kt-meta-item");
      var link = el("span", "kt-meta-link");
      var title = el("span", "kt-meta-title");
      title.appendChild(bar("title"));
      var author = el("span", "kt-meta-author");
      author.appendChild(bar("author"));
      var price = el("span", "kt-meta-price");
      price.appendChild(bar("price"));
      link.appendChild(title);
      link.appendChild(author);
      link.appendChild(price);
      item.appendChild(link);
      // Reserves the touch-only cart/heart row (.kt-shelf-touch) so touch layouts do not jump.
      item.appendChild(el("span", "kt-skel-touch", { "aria-hidden": "true" }));
      meta.appendChild(item);
    }
    var plank = el("div", "kt-plank", { "aria-hidden": "true" });
    return { covers: covers, plank: plank, meta: meta };
  }

  function busy(node, on) {
    if (!node) return;
    node.setAttribute("aria-busy", on ? "true" : "false");
  }

  function shelf(host, opts) {
    if (!host) return null;
    var parts = row(opts);
    host.textContent = "";
    host.appendChild(parts.covers);
    host.appendChild(parts.plank);
    host.appendChild(parts.meta);
    busy(host, true);
    return parts;
  }

  function markLoaded(img) {
    if (img && img.classList) img.classList.add("is-loaded");
  }

  // Cover images fade in once they have loaded (load events do not bubble, so capture them).
  document.addEventListener("load", function (event) {
    var target = event.target;
    if (target && target.tagName === "IMG" && target.classList.contains("kt-img-fade")) markLoaded(target);
  }, true);

  // A cover can finish loading before this script runs (server-written pages, cached images), so
  // no load event is ever seen for it. Mark every finished cover now, on DOMContentLoaded and on
  // window load, and every cover that is added later. Nothing may stay transparent.
  var SEEN = typeof WeakSet === "function" ? new WeakSet() : null;

  function failedCover(img) {
    // Still broken three seconds after the error: show the book title where the cover should be.
    setTimeout(function () {
      if (!img.isConnected || (img.complete && img.naturalWidth > 0) || img.classList.contains("is-loaded")) return;
      var link = img.closest ? img.closest("a.kt-cover") : null;
      if (!link) { markLoaded(img); return; }
      var title = link.getAttribute("aria-label") || img.getAttribute("alt") || "";
      link.textContent = "";
      link.classList.add("kt-cover--blank");
      link.appendChild(document.createTextNode(title));
    }, 3000);
  }

  document.addEventListener("error", function (event) {
    var target = event.target;
    if (target && target.tagName === "IMG" && target.classList.contains("kt-img-fade")) failedCover(target);
  }, true);

  function watch(img) {
    if (SEEN) { if (SEEN.has(img)) return; SEEN.add(img); }
    if (img.complete && img.naturalWidth > 0) { markLoaded(img); return; }
    if (img.complete && img.getAttribute("src")) failedCover(img);
    // Safety net: never stay invisible for more than four seconds.
    setTimeout(function () { markLoaded(img); }, 4000);
  }

  function sweep(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.tagName === "IMG") { if (root.classList.contains("kt-img-fade")) watch(root); return; }
    var list = root.querySelectorAll("img.kt-img-fade");
    for (var i = 0; i < list.length; i++) watch(list[i]);
  }

  function sweepAll() {
    var list = document.querySelectorAll("img.kt-img-fade:not(.is-loaded)");
    for (var i = 0; i < list.length; i++) {
      if (list[i].complete && list[i].naturalWidth > 0) markLoaded(list[i]);
      else watch(list[i]);
    }
  }

  sweepAll();
  document.addEventListener("DOMContentLoaded", sweepAll);
  window.addEventListener("load", sweepAll);
  window.addEventListener("pageshow", sweepAll);
  if (typeof MutationObserver === "function") {
    new MutationObserver(function (records) {
      for (var r = 0; r < records.length; r++) {
        var added = records[r].addedNodes;
        for (var n = 0; n < added.length; n++) sweep(added[n]);
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
  window.__ktSkeletonReady = true;

  // Same column breakpoints as kt-catalog.js, so a placeholder row matches the real one.
  function columnsForWidth() {
    var w = window.innerWidth || 0;
    if (w >= 1560) return 6;
    if (w >= 1240) return 5;
    if (w >= 1024) return 4;
    return 3;
  }

  // Hosts marked data-kt-skeleton-rows="N" show N placeholder shelf rows as soon as the
  // HTML is parsed, before any script has fetched data.
  function mountRows() {
    var hosts = document.querySelectorAll("[data-kt-skeleton-rows]");
    for (var h = 0; h < hosts.length; h++) {
      var host = hosts[h];
      var rowCount = parseInt(host.getAttribute("data-kt-skeleton-rows"), 10) || 2;
      var cols = columnsForWidth();
      host.textContent = "";
      // The same section wrapper the real list uses, so the grid rules for .kt-cat-list apply.
      var list = document.createElement("section");
      list.className = "kt-cat-list";
      for (var i = 0; i < rowCount; i++) {
        var wrap = document.createElement("div");
        wrap.className = "kt-cat-row";
        var parts = row({ coversClass: "kt-cat-covers", metaClass: "kt-cat-meta", count: cols });
        wrap.appendChild(parts.covers);
        wrap.appendChild(parts.plank);
        wrap.appendChild(parts.meta);
        busy(wrap, true);
        list.appendChild(wrap);
      }
      host.appendChild(list);
      armTimeout(host);
    }
  }

  // Never spin forever: after 10s, placeholders that are still showing become the same load-error
  // message the catalog uses. Real data later replaces this message as usual.
  function armTimeout(host) {
    setTimeout(function () {
      if (!host.isConnected || !host.querySelector('.kt-cat-row[aria-busy="true"], .mybooks-skeleton')) return;
      host.textContent = "";
      var state = document.createElement("div");
      state.className = "kt-cat-state";
      var msg = document.createElement("strong");
      msg.textContent = "كىتابلارنى يۈكلەشتە خاتالىق كۆرۈلدى.";
      state.appendChild(msg);
      host.appendChild(state);
    }, 10000);
  }
  mountRows();

  window.KutadguSkeleton = { row: row, shelf: shelf, busy: busy, markLoaded: markLoaded };
})();
