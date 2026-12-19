/*
  kt-recent.js — "recently viewed" books.

  Recording (every page that loads this file):
  - The book page dispatches "kutadgu:book-viewed" only after a published book loaded
    successfully. This module stores its id under localStorage "kutadgu-recent": newest
    first, no duplicates, at most 12 ids. All storage access is wrapped in try/catch, so a
    private window or a full storage never breaks a page.

  Home page (only when #shelfRecent exists):
  - Shows the shelf after the first main shelf, in the same card markup as the other home
    shelves (KutadguHomeShelf from kt-home.js). Books are fetched in one request and shown
    in stored order. Ids that no longer exist or are unpublished are dropped from the list,
    and removed from storage.
  - Hidden when nothing is stored, and on failure or timeout (10s), like the other shelves.
  - "تازىلاش" clears the list and fades the shelf out. It stays hidden after reload.
*/
(function () {
  "use strict";

  var KEY = "kutadgu-recent";
  var MAX = 12;
  var TIMEOUT_MS = 10000;
  var FADE_MS = 200;
  var ID_RE = /^[0-9A-Za-z_-]{1,40}$/;

  /* ---------- Storage (never throws) ---------- */

  function uniqueIds(list) {
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var id = String(list[i]);
      if (!ID_RE.test(id) || seen[id]) continue;
      seen[id] = true;
      out.push(id);
      if (out.length >= MAX) break;
    }
    return out;
  }

  function read() {
    try {
      var value = JSON.parse(window.localStorage.getItem(KEY) || "[]");
      return Array.isArray(value) ? uniqueIds(value) : [];
    } catch (e) {
      return [];
    }
  }

  function write(list) {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(uniqueIds(list)));
    } catch (e) { /* private mode or full storage: skip silently */ }
  }

  function clearAll() {
    try {
      window.localStorage.removeItem(KEY);
    } catch (e) { /* ignore */ }
  }

  function record(id) {
    id = String(id == null ? "" : id);
    if (!ID_RE.test(id)) return;
    var list = read().filter(function (x) { return x !== id; });
    list.unshift(id);
    write(list);
  }

  document.addEventListener("kutadgu:book-viewed", function (event) {
    record(event && event.detail ? event.detail.id : "");
  });

  window.KutadguRecent = { ids: read, record: record, clear: clearAll };

  /* ---------- Home shelf ---------- */

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error("timeout")); }, ms);
      promise.then(function (value) { clearTimeout(timer); resolve(value); },
        function (error) { clearTimeout(timer); reject(error); });
    });
  }

  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function initShelf(root) {
    var home = window.KutadguHomeShelf;
    var skel = window.KutadguSkeleton;
    var stage = document.getElementById("shelfRecentStage");
    var clearBtn = document.getElementById("shelfRecentClear");
    if (!home || !skel || !stage) return;

    var ids = read();
    if (!ids.length) { root.hidden = true; return; }

    /* Placeholders while the books load (same shared markup as the other shelves). */
    var parts = skel.row({ coversClass: "kt-covers", metaClass: "kt-meta", count: 8 });
    stage.textContent = "";
    stage.appendChild(parts.covers);
    stage.appendChild(parts.plank);
    stage.appendChild(parts.meta);
    root.hidden = false;
    skel.busy(root, true);

    var query = "books?select=id,title,author,price,image_url&is_active=eq.true&id=in.(" + ids.join(",") + ")";
    withTimeout(home.sbGet(query).then(function (res) {
      if (!res.ok) throw new Error("status " + res.status);
      return res.json();
    }), TIMEOUT_MS).then(function (rows) {
      skel.busy(root, false);
      var byId = {};
      (Array.isArray(rows) ? rows : []).forEach(function (book) { byId[String(book.id)] = book; });
      var live = ids.filter(function (id) { return !!byId[id]; });

      /* Drop dead or unpublished ids from storage (only when the lookup itself succeeded). */
      if (live.length !== ids.length) write(live);

      /* The user may have cleared the list while the request was in flight. */
      if (!live.length || !read().length) { root.hidden = true; return; }

      var covers = document.createElement("ul");
      covers.className = "kt-covers";
      covers.setAttribute("data-covers", "");
      var meta = document.createElement("ul");
      meta.className = "kt-meta";
      meta.setAttribute("data-meta", "");
      live.forEach(function (id, index) {
        var book = byId[id];
        var coverLi = home.coverItem(book);
        var metaLi = home.metaItem(book);
        if (!reducedMotion()) {
          /* Covers fade in one after another, 40ms apart. */
          coverLi.classList.add("kt-recent-cover");
          coverLi.style.animationDelay = (index * 40) + "ms";
        }
        covers.appendChild(coverLi);
        meta.appendChild(metaLi);
      });
      stage.textContent = "";
      stage.appendChild(covers);
      stage.appendChild(parts.plank.cloneNode(true));
      stage.appendChild(meta);
    }).catch(function () {
      skel.busy(root, false);
      root.hidden = true;
    });

    if (clearBtn) {
      clearBtn.addEventListener("click", function () {
        clearAll();
        if (reducedMotion()) { root.hidden = true; return; }
        root.classList.add("kt-recent-out");
        window.setTimeout(function () {
          root.hidden = true;
          root.classList.remove("kt-recent-out");
        }, FADE_MS);
      });
    }
  }

  function boot() {
    var root = document.getElementById("shelfRecent");
    if (root) initShelf(root);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
