/*
  kt-cover-transition.js — the clicked shelf cover flies into the large cover on the book page.

  Uses cross-document View Transitions (@view-transition { navigation: auto } in kt-home.css).
  - Clicking a shelf cover names only that cover "kt-cover" right before the navigation starts.
    Nothing is named on click for buttons (cart, heart) or modified clicks (new tab, etc.).
  - The book page names its large cover frame "kt-cover" in CSS (kt-home.css), so the flight
    lands on the frame, which keeps the 1 / 1.45 ratio.
  - Going back: the book page remembers its id when it is left, and the shelf page names the
    matching cover (by book id in its link) when it is revealed.
  - Browsers without cross-document view transitions and reduced-motion visitors get normal
    navigation. Nothing here delays or cancels a navigation.
*/
(function () {
  "use strict";

  var NAME = "kt-cover";
  var BACK_KEY = "kt-cover-back";
  var COVER_SELECTOR = "a.kt-cover[href], a.favorite-cover[href]";
  var reduced = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  function enabled() {
    return !!(reduced && !reduced.matches) && typeof document.startViewTransition === "function";
  }

  function idFromHref(href) {
    var m = /(?:\/book\/|[?&]id=)(\d+)(?=[^0-9]|$)/.exec(String(href || ""));
    return m ? m[1] : "";
  }

  function bookFrame() {
    return document.querySelector(".book-cover-box");
  }

  /* Only one element may carry the name, so the book page's frame yields while a shelf cover is named. */
  function nameOnly(el) {
    document.querySelectorAll("[data-kt-vt]").forEach(function (n) {
      n.style.viewTransitionName = "";
      n.removeAttribute("data-kt-vt");
    });
    var frame = bookFrame();
    if (frame) frame.style.viewTransitionName = el ? "none" : "";
    if (el) {
      el.style.viewTransitionName = NAME;
      el.setAttribute("data-kt-vt", "1");
    }
  }

  function isPlainLeftClick(e) {
    return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
  }

  document.addEventListener("click", function (e) {
    if (!enabled() || e.defaultPrevented || !isPlainLeftClick(e)) return;
    var target = e.target;
    if (!target || !target.closest) return;
    /* Cart and heart controls sit beside the cover link; they never start a transition. */
    if (target.closest("button, .kt-shelf-actions, .kt-shelf-touch, .kt-cover-peek")) return;
    var link = target.closest(COVER_SELECTOR);
    if (!link || !idFromHref(link.getAttribute("href"))) return;
    nameOnly(link);
  }, false);

  /* Leaving the book page: remember which book it was, for the back navigation. */
  window.addEventListener("pagehide", function () {
    if (!bookFrame()) return;
    var id = idFromHref(window.location.href);
    try {
      if (id) sessionStorage.setItem(BACK_KEY, id);
    } catch (err) { /* storage blocked: skip */ }
  });

  /* Arriving on a shelf page after leaving a book page: name the cover of that book.
     Shelf covers are often filled in after the page is revealed, so the cover is watched for
     until it appears (or 5 seconds pass). pageshow covers bfcache restores, which may not
     fire pagereveal. */
  function nameCoverFor(id) {
    var links = document.querySelectorAll(COVER_SELECTOR);
    for (var i = 0; i < links.length; i++) {
      if (idFromHref(links[i].getAttribute("href")) === id) {
        nameOnly(links[i]);
        return true;
      }
    }
    return false;
  }

  function armBackCover() {
    var id = "";
    try { id = sessionStorage.getItem(BACK_KEY) || ""; } catch (err) { id = ""; }
    if (!id || !enabled()) return;
    try { sessionStorage.removeItem(BACK_KEY); } catch (err) { /* ignore */ }
    /* Only shelf pages name a cover; a book page keeps its large frame. */
    if (bookFrame()) return;
    if (nameCoverFor(id) || !window.MutationObserver) return;
    var observer = new MutationObserver(function () {
      if (nameCoverFor(id)) observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(function () { observer.disconnect(); }, 5000);
  }

  window.addEventListener("pagereveal", armBackCover);

  /* Names from an earlier click must not survive a page restored from the back/forward cache. */
  window.addEventListener("pageshow", function (e) {
    if (!e.persisted) return;
    nameOnly(null);
    armBackCover();
  });
})();
