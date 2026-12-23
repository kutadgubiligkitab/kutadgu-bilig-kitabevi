/*
  kt-header-badges.js — the saved-books count on the header heart.

  Reads the same favorites key shop.js writes (kutadgu-favorites-v1) and paints every
  [data-fav-count] badge. Repaints on storage events and after any click, because the
  favorite toggles (shelf, book page, favorites, my-books) write to localStorage in the
  same tab. Hidden when the count is 0.
*/
(function () {
  "use strict";

  var FAV_KEY = "kutadgu-favorites-v1";
  var OWNER_KEY = "kutadgu-shop-owner-v1";

  /* Same rule as shop.js shopOwnerAllowsLocalDisplay: favorites saved by another account are not
     counted for the signed-in visitor. A guest owner or no owner counts. */
  function ownerAllows() {
    var owner = "";
    try { owner = String(localStorage.getItem(OWNER_KEY) || "").trim(); } catch (e) { owner = ""; }
    if (!owner || owner === "guest") return true;
    if (owner === "stale") return false;
    var uid = "";
    try {
      var user = window.KutadguMember && window.KutadguMember.getUser && window.KutadguMember.getUser();
      uid = user && user.id ? String(user.id) : "";
    } catch (e) { uid = ""; }
    return !!uid && uid === owner;
  }

  function savedCount() {
    if (!ownerAllows()) return 0;
    try {
      var list = JSON.parse(localStorage.getItem(FAV_KEY));
      if (!Array.isArray(list)) return 0;
      var seen = {};
      var n = 0;
      list.forEach(function (item) {
        var key = String(item == null ? "" : item).trim();
        if (key && !seen[key]) { seen[key] = true; n += 1; }
      });
      return n;
    } catch (e) {
      return 0;
    }
  }

  function paint() {
    var n = savedCount();
    document.querySelectorAll("[data-fav-count]").forEach(function (badge) {
      badge.hidden = n <= 0;
      badge.textContent = String(n);
    });
  }

  window.addEventListener("storage", paint);
  document.addEventListener("click", function () { window.setTimeout(paint, 0); }, true);
  document.addEventListener("kutadgu:favorites-changed", paint);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", paint);
  else paint();
  /* The signed-in account is known a moment after the page paints; repaint once it is. */
  window.setTimeout(paint, 1500);

  /* The notifications bell lives in the redesigned header, so every page with that header loads book-reviews.js
     (the book page already loads it itself; the script tag is only added once). */
  function ensureReviewNotices() {
    if (!document.body || !document.querySelector("header.kt-header")) return;
    if (document.querySelector("script[src*='book-reviews.js']")) return;
    var script = document.createElement("script");
    script.src = "/book-reviews.js?v=11";
    script.defer = true;
    document.body.appendChild(script);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ensureReviewNotices);
  else ensureReviewNotices();
})();
