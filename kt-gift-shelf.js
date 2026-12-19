/* Members-only gift books, shown as a homepage shelf (after the new-books shelf).
   The gift reads, member gates, owner epochs and the WhatsApp request live in shop.js
   (window.kutadguGifts). This file only renders the shelf and follows sign-in changes.
   Guests see the sign-up invitation in the same place; an empty gift list hides the shelf. */
(function () {
  "use strict";

  var shelf = document.getElementById("shelfGifts");
  if (!shelf) return;
  var stage = document.getElementById("shelfGiftsStage");
  if (!stage) return;

  var HEART_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>';
  var GIFT_LABEL = "ھەقسىز قەغەز سوۋغا";
  var REQUEST_LABEL = "WhatsApp ئارقىلىق سوراش";
  var paintToken = 0;
  var lastKey = null;
  var booted = false;

  function gifts() {
    return window.kutadguGifts || null;
  }

  function shop() {
    var api = window.kutadguShop;
    return api && typeof api.toggleFav === "function" ? api : null;
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function safeImage(url) {
    var value = String(url || "");
    return /^https:\/\//.test(value) || /^\/[^\/]/.test(value) ? value : "";
  }

  function show(on) {
    shelf.hidden = !on;
  }

  function setBusy(on) {
    if (on) stage.setAttribute("aria-busy", "true");
    else stage.removeAttribute("aria-busy");
  }

  var currentPaint = "";

  function paintState(kind) {
    currentPaint = kind;
    show(true);
    setBusy(false);
    var g = gifts();
    stage.innerHTML = g ? g.stateMarkup(kind) : "";
  }

  function paintSkeleton() {
    currentPaint = "loading";
    show(true);
    setBusy(true);
    var sk = window.KutadguSkeleton;
    if (!sk || typeof sk.row !== "function") {
      stage.innerHTML = "";
      return;
    }
    var row = sk.row({ coversClass: "kt-covers", metaClass: "kt-meta", count: 6 });
    stage.textContent = "";
    stage.appendChild(row.covers);
    stage.appendChild(row.plank);
    stage.appendChild(row.meta);
  }

  function coverHtml(book) {
    var href = esc(book.href);
    var title = esc(book.title || "كىتاب");
    var image = safeImage(book.image);
    var inner = image
      ? '<img src="' + esc(image) + '" alt="" width="140" height="210" loading="lazy" decoding="async" class="kt-img-fade">'
      : title;
    var blank = image ? "" : " kt-cover--blank";
    return '<li class="kt-cover-item kt-gift-item"><div class="kt-shelf-frame">' +
      '<a class="kt-cover kt-gift-cover' + blank + '" href="' + href + '" aria-label="' + title + '">' + inner + "</a>" +
      '<button type="button" class="kt-shelf-btn kt-shelf-btn--fav favorite-button" data-fav-id="' + esc(book.id) +
      '" aria-label="ياقتۇرۇش">' + HEART_SVG + "</button>" +
      "</div></li>";
  }

  function metaHtml(book) {
    var href = esc(book.href);
    var title = esc(book.title || "كىتاب");
    var author = book.author ? '<span class="kt-meta-author">' + esc(book.author) + "</span>" : "";
    return '<li class="kt-meta-item kt-gift-meta">' +
      '<a class="kt-meta-link" href="' + href + '"><span class="kt-meta-title">' + title + "</span>" + author + "</a>" +
      '<span class="kt-gift-label">' + GIFT_LABEL + "</span>" +
      '<button type="button" class="kt-gift-request" data-gift-request="' + esc(book.id) + '">' + REQUEST_LABEL + "</button>" +
      "</li>";
  }

  function paintBooks(items) {
    currentPaint = "books";
    show(true);
    setBusy(false);
    stage.innerHTML =
      '<ul class="kt-covers" data-covers>' + items.map(coverHtml).join("") + "</ul>" +
      '<div class="kt-plank" aria-hidden="true"></div>' +
      '<ul class="kt-meta" data-meta>' + items.map(metaHtml).join("") + "</ul>";
    paintFavoriteStates();
  }

  function paintFavoriteStates() {
    var api = shop();
    if (!api) return;
    stage.querySelectorAll("[data-fav-id]").forEach(function (btn) {
      var on = api.favHas(btn.getAttribute("data-fav-id"));
      btn.classList.toggle("is-favorite", !!on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  /* Owner changes (sign in, sign out, another account) drop every pending gift read. */
  function syncOwner() {
    var g = gifts();
    if (!g) return false;
    var key = g.ownerKey();
    if (key === lastKey) return false;
    var hadOwner = lastKey !== null;
    lastKey = key;
    g.setOwner(g.ownerId(), key);
    if (hadOwner) g.invalidate();
    return true;
  }

  async function refresh() {
    var g = gifts();
    if (!g) return;
    var token = ++paintToken;
    var epoch = g.epoch();
    var owner = g.ownerId();
    var decision = g.viewerDecision();
    if (decision !== "member") {
      paintState(decision);
      return;
    }
    paintSkeleton();
    var result;
    try {
      result = await g.load(epoch);
    } catch (error) {
      if (error && error.name === "AbortError") return;
      result = { ok: false, items: [] };
    }
    if (token !== paintToken || epoch !== g.epoch() || owner !== g.ownerId()) return;
    if (!result.ok) {
      paintState("error");
      return;
    }
    if (!result.items.length) {
      show(false);
      setBusy(false);
      stage.innerHTML = "";
      return;
    }
    paintBooks(result.items);
    g.scheduleFavorites(result.items.map(function (book) { return book.id; }), epoch, owner);
  }

  /* Keep the current cards so the next recheck can restore them; show the note above. */
  function showUnavailable() {
    show(true);
    setBusy(false);
    var note = '<div class="empty-state shop-section-empty" data-gift-state="unavailable">بۇ سوۋغا ھازىر ئىشلەتكىلى بولمايدۇ.</div>';
    var cards = stage.querySelector("ul.kt-covers");
    if (!cards) {
      stage.innerHTML = note;
      return;
    }
    var old = stage.querySelector("[data-gift-state='unavailable']");
    if (old) old.remove();
    stage.insertAdjacentHTML("afterbegin", note);
  }

  /* Gift request: re-check the offer, then open WhatsApp with the request text. */
  async function requestGift(button) {
    var g = gifts();
    if (!g) return;
    var bookId = button.getAttribute("data-gift-request");
    if (!bookId) return;
    var epoch = g.epoch();
    var owner = g.ownerId();
    button.disabled = true;
    try {
      if (g.viewerDecision() !== "member" || epoch !== g.epoch() || owner !== g.ownerId()) {
        refresh();
        return;
      }
      var verified = await g.verify(bookId, epoch);
      if (epoch !== g.epoch() || owner !== g.ownerId()) return;
      if (!verified.ok) {
        if (verified.reason === "unavailable") {
          showUnavailable();
        } else {
          paintState("error");
        }
        return;
      }
      var url = g.requestUrl(verified.book);
      var popup = window.open(url, "_blank");
      if (popup) popup.opener = null;
      else location.href = url;
    } catch (error) {
      if (error && error.name === "AbortError") return;
      if (epoch === g.epoch()) paintState("error");
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  }

  stage.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var retry = target.closest("[data-gift-retry]");
    if (retry) {
      event.preventDefault();
      refresh();
      return;
    }
    var request = target.closest("[data-gift-request]");
    if (request) {
      event.preventDefault();
      requestGift(request);
      return;
    }
    var fav = target.closest("[data-fav-id]");
    var api = shop();
    if (fav && api) {
      event.preventDefault();
      event.stopPropagation();
      api.toggleFav(fav.getAttribute("data-fav-id"));
      paintFavoriteStates();
    }
  });

  function onMemberChange() {
    if (!gifts()) return;
    var changed = syncOwner();
    /* Refresh on owner change, before boot, and while the viewer is still unresolved. */
    if (changed || !booted || currentPaint === "unresolved") refresh();
  }

  function boot() {
    if (booted || !gifts()) return;
    booted = true;
    syncOwner();
    refresh();
  }

  document.addEventListener("kutadgu-member-change", onMemberChange);
  document.addEventListener("kutadgu-member-state-synced", onMemberChange);
  document.addEventListener("kutadgu:favorites-changed", paintFavoriteStates);
  document.addEventListener("kutadgu:shop-bridge-ready", boot);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
  window.addEventListener("pageshow", function (event) {
    if (event.persisted) onMemberChange();
  });
})();
