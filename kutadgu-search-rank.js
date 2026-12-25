/**
 * Storefront search relevance ranking (Stage Search 1A).
 * Scores the full matching hit list in JavaScript. Does not change RLS.
 */
(function (root) {
  "use strict";

  var SCORE = {
    isbnExact: 1000,
    titleExact: 900,
    titlePrefix: 800,
    titleContains: 700,
    authorExact: 600,
    authorPrefix: 500,
    authorContains: 400,
    translator: 300,
    publisher: 200,
    category: 100,
    // spelling-variant or partial matches rank after every exact match
    titleVariantPrefix: 90,
    titleVariant: 80,
    authorVariant: 70,
    otherVariant: 60
  };

  function normalizeText(value) {
    return String(value == null ? "" : value)
      .toLocaleLowerCase("ug")
      .replace(/[%_*,()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  // Comparison form: the same rules as the database helper kutadgu_search_key (scripts/stage185-search-run.sh checks that the
  // two agree): Arabic letter shapes, ي/ى/ې, ە/ه/ھ/ة, ك/ک/ڭ, و/ۇ/ۆ/ۈ, أ/إ/آ as ا, a missing hamza ئ, vowel and zero-width
  // marks, punctuation and extra spaces.
  var KEY_FROM = "\u064a\u0649\u06cc\u06d2\u06d0\u06d5\u0647\u06be\u06c1\u0629\u06c0\u0643\u06a9\u06ad\u06c7\u06c6\u06c8\u0624\u0622\u0623\u0625\u0671";
  var KEY_TO = "\u0649\u0649\u0649\u0649\u0649\u06d5\u06d5\u06d5\u06d5\u06d5\u06d5\u0643\u0643\u0643\u0648\u0648\u0648\u0648\u0627\u0627\u0627\u0627";
  function searchKey(value) {
    var text = String(value == null ? "" : value);
    if (text.normalize) text = text.normalize("NFKC");
    text = text.toLowerCase().replace(/[\u00ad\u0610-\u061a\u0621\u0626\u0640\u064b-\u065f\u0670\u06d6-\u06ed\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, "");
    var out = "";
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code >= 0x660 && code <= 0x669) { out += String(code - 0x660); continue; }
      if (code >= 0x6f0 && code <= 0x6f9) { out += String(code - 0x6f0); continue; }
      var at = KEY_FROM.indexOf(text.charAt(i));
      out += at >= 0 ? KEY_TO.charAt(at) : text.charAt(i);
    }
    return out.replace(/[\s.,\u060c\u061b\u061f\u06d4\u2013\u2014;:!?'"\u00ab\u00bb()\[\]{}_\/\\|\u00b7\u2022%*+=<>-]+/g, " ").trim();
  }
  function wordIn(t, w) { return w.length < 3 ? (" " + t).indexOf(" " + w) >= 0 : t.indexOf(w) >= 0; }
  // every word of the query is inside the text (words of 1-2 letters must start a word), or the two differ only in spaces
  function keyMatch(t, q) {
    if (!q || !t) return false;
    if (q.split(" ").every(function (w) { return wordIn(t, w); })) return true;
    var packed = q.replace(/ /g, "");
    return packed.length >= 4 && t.replace(/ /g, "").indexOf(packed) >= 0;
  }
  // ې counts as ى (the key's rule) and, on a second look, as ە
  function variantMatch(text, query) {
    if (keyMatch(searchKey(text), searchKey(query))) return true;
    var a = String(text == null ? "" : text), b = String(query == null ? "" : query);
    if ((a + b).indexOf("\u06d0") < 0) return false;
    return keyMatch(searchKey(a.replace(/\u06d0/g, "\u06d5")), searchKey(b.replace(/\u06d0/g, "\u06d5")));
  }

  // one letter missing, extra or wrong, or two neighbouring letters swapped
  function oneEdit(a, b) {
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    var i = 0;
    while (i < Math.min(a.length, b.length) && a.charAt(i) === b.charAt(i)) i++;
    if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
    if (b.length > a.length) return a.slice(i) === b.slice(i + 1);
    return a.slice(i + 1) === b.slice(i + 1) ||
      (a.charAt(i) === b.charAt(i + 1) && a.charAt(i + 1) === b.charAt(i) && a.slice(i + 2) === b.slice(i + 2));
  }
  // the database's kutadgu_search_near: all words but one are there as typed, and that one is one typo away
  function nearMatch(text, query) {
    var t = searchKey(text), words = searchKey(query).split(" ").filter(Boolean);
    if (!words.length || words.length > 8) return false;
    var missed = words.filter(function (w) { return !wordIn(t, w); });
    if (missed.length !== 1) return false;
    var m = missed[0], n = m.length;
    if (n < 5 || /[0-9]/.test(m)) return false;
    return t.split(" ").some(function (word) {
      if (word.length < n - 1) return false;
      if (oneEdit(m, word)) return true;
      return n >= 6 && word.length > n + 1 &&
        (oneEdit(m, word.slice(0, n - 1)) || oneEdit(m, word.slice(0, n)) || oneEdit(m, word.slice(0, n + 1)));
    });
  }
  // For the admin's own lists: what matches as typed (also by the list's earlier rule, alsoMatches); only when nothing
  // does, what is one typo away.
  function searchList(items, query, textOf, alsoMatches) {
    var list = items || [];
    var direct = list.filter(function (item) { return (alsoMatches && alsoMatches(item)) || variantMatch(textOf(item), query); });
    if (direct.length) return { items: direct, near: false };
    var near = list.filter(function (item) { return nearMatch(textOf(item), query); });
    return { items: near, near: near.length > 0 };
  }

  function postgrestPattern(value) {
    var text = normalizeText(value);
    if (!text) return "";
    return "*" + text.split(" ").filter(Boolean).join("*") + "*";
  }

  function isbnDigits(value) {
    var lib = root && root.KutadguBibliography;
    if (lib && typeof lib.normalizeIsbnDigits === "function") return lib.normalizeIsbnDigits(value);
    return String(value == null ? "" : value).trim().replace(/[\s-]+/g, "").replace(/[^0-9Xx]/g, "").toUpperCase();
  }

  function fieldLevel(value, query) {
    var text = normalizeText(value);
    if (!text || !query) return 0;
    if (text === query) return 3;
    if (text.indexOf(query) === 0) return 2;
    if (text.indexOf(query) >= 0) return 1;
    return 0;
  }

  function scoreHit(book, rawQuery) {
    var query = normalizeText(rawQuery);
    if (!query) return 0;
    var isbnQ = isbnDigits(rawQuery);
    var isbnB = isbnDigits(book && book.isbn);
    var bib = root && root.KutadguBibliography;
    if (isbnQ && isbnB && (isbnQ === isbnB || (bib && bib.sameIsbn && bib.sameIsbn(isbnQ, isbnB)))) return SCORE.isbnExact;
    var title = fieldLevel(book && book.title, query);
    if (title === 3) return SCORE.titleExact;
    if (title === 2) return SCORE.titlePrefix;
    if (title === 1) return SCORE.titleContains;
    var author = fieldLevel(book && book.author, query);
    if (author === 3) return SCORE.authorExact;
    if (author === 2) return SCORE.authorPrefix;
    if (author === 1) return SCORE.authorContains;
    if (fieldLevel(book && book.translator, query)) return SCORE.translator;
    if (fieldLevel(book && book.publisher, query)) return SCORE.publisher;
    if (fieldLevel(book && book.category, query)) return SCORE.category;
    if (variantMatch(book && book.title, rawQuery)) {
      var tk = searchKey(book && book.title), qk = searchKey(rawQuery);
      return tk.indexOf(qk) === 0 ? SCORE.titleVariantPrefix : SCORE.titleVariant;
    }
    if (variantMatch(book && book.author, rawQuery)) return SCORE.authorVariant;
    var rest = [book && book.translator, book && book.publisher, book && book.category].filter(Boolean).join(" ");
    if (rest && variantMatch(rest, rawQuery)) return SCORE.otherVariant;
    return 0;
  }

  function rankHits(hits, rawQuery) {
    return (hits || []).slice().sort(function (a, b) {
      var diff = scoreHit(b, rawQuery) - scoreHit(a, rawQuery);
      if (diff) return diff;
      var titles = String((a && a.title) || "").localeCompare(String((b && b.title) || ""), "ug");
      if (titles) return titles;
      return String((a && a.id) || "").localeCompare(String((b && b.id) || ""), "en");
    });
  }

  function usesSearchRelevance(state) {
    state = state || {};
    if (!normalizeText(state.search)) return false;
    var sort = String(state.sort == null ? "" : state.sort);
    return sort === "relevance";
  }

  // ---- "Ask the bookshop" block for searches that find no book ----
  var ASK_MESSAGE = "بۇ كىتاب تور بېتىمىزدە يوق. كىتابخانىمىزدىن سوراڭ.";
  var ASK_BUTTON = "WhatsApp ئارقىلىق سوراش";
  var ASK_NOTE = "كىتاب ناملىرى ئۇيغۇرچە تىزىلغان؛ ئۇيغۇرچە يېزىلىشى بىلەن ئىزدەپ بېقىڭ.";

  function needsUyghurNote(query) {
    // Latin (with Turkish letters), Cyrillic or Chinese characters
    return /[A-Za-z\u00C0-\u024F\u0400-\u04FF\u3400-\u9FFF]/.test(String(query == null ? "" : query));
  }

  function whatsappAskUrl(win) {
    var w = win || (typeof window !== "undefined" ? window : {});
    var cfg = w.KUTADGU_CONTACT_CONFIG || {};
    var digits = String(cfg.whatsapp || w.KUTADGU_WHATSAPP_NUMBER || "").replace(/\D/g, "");
    // No text parameter on purpose: the customer types the book name.
    return digits ? "https://wa.me/" + digits : "https://wa.me/";
  }

  function askBookHtml(query, win) {
    var note = needsUyghurNote(query) ? '<p class="kt-ask-note">' + ASK_NOTE + "</p>" : "";
    return '<div class="kt-ask-book" data-ask-book="1"><p class="kt-ask-msg">' + ASK_MESSAGE + "</p>" + note +
      '<a class="kt-ask-btn" data-ask-book-btn="1" href="' + whatsappAskUrl(win) + '" target="_blank" rel="noopener noreferrer">' + ASK_BUTTON + "</a></div>";
  }

  var askBound = false;
  var askLast = 0;
  function bindAskBook() {
    if (askBound || typeof document === "undefined") return;
    askBound = true;
    var css = document.createElement("style");
    css.textContent = ".kt-ask-book{margin:14px auto 4px;max-width:420px;text-align:center}" +
      ".kt-ask-msg{margin:0 0 10px;font-weight:700;color:var(--ink,var(--site-text,#2b2a26))}" +
      ".kt-ask-note{margin:0 0 10px;font-size:14px;color:var(--ink-2,var(--site-text-soft,#7a7466))}" +
      ".kt-ask-btn{display:inline-flex;align-items:center;justify-content:center;min-height:46px;padding:0 22px;border-radius:12px;" +
      "background:var(--lapis,#1f6f55);color:var(--cream,#fff)!important;text-decoration:none!important;font-weight:700}" +
      ".kt-ask-btn:focus-visible{outline:2px solid currentColor;outline-offset:3px}";
    document.head.appendChild(css);
    document.addEventListener("click", function (event) {
      var link = event.target && event.target.closest ? event.target.closest("[data-ask-book-btn]") : null;
      if (!link) return;
      var now = Date.now();
      if (now - askLast < 1500) return; // a double tap counts once
      askLast = now;
      try {
        var a = window.KutadguAnalytics;
        if (a && typeof a.track === "function") a.track("contact_click", { category: "ask_book" });
      } catch (e) { /* never blocks the link */ }
    }, true);
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bindAskBook);
    else bindAskBook();
  }

  var api = {
    SCORE: SCORE,
    normalizeText: normalizeText,
    searchKey: searchKey,
    variantMatch: variantMatch,
    nearMatch: nearMatch,
    searchList: searchList,
    postgrestPattern: postgrestPattern,
    isbnDigits: isbnDigits,
    scoreHit: scoreHit,
    rankHits: rankHits,
    usesSearchRelevance: usesSearchRelevance,
    ASK_MESSAGE: ASK_MESSAGE,
    needsUyghurNote: needsUyghurNote,
    whatsappAskUrl: whatsappAskUrl,
    askBookHtml: askBookHtml
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.KutadguSearchRank = api;
})(typeof window !== "undefined" ? window : typeof global !== "undefined" ? global : this);
