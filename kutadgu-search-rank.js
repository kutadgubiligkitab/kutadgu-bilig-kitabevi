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

  // Comparison form: the same rules as the database helper kutadgu_search_key and the admin suggestions
  // (ي/ى, ە/ې/ه, ك/ڭ, و/ۇ/ۆ/ۈ, a missing hamza ئ, zero-width marks, dashes and extra spaces).
  var KEY_FROM = "\u064a\u0649\u06cc\u06d2\u06d0\u06d5\u0647\u06be\u06c1\u0643\u06a9\u06ad\u06c7\u06c6\u06c8";
  var KEY_TO = "\u0649\u0649\u0649\u0649\u06d5\u06d5\u06d5\u06d5\u06d5\u0643\u0643\u0643\u0648\u0648\u0648";
  function searchKey(value) {
    var text = String(value == null ? "" : value).toLowerCase();
    text = text.replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff\u00ad\u0640\u064b-\u065f\u0670]/g, "").replace(/\u0626/g, "");
    var out = "";
    for (var i = 0; i < text.length; i++) {
      var at = KEY_FROM.indexOf(text.charAt(i));
      out += at >= 0 ? KEY_TO.charAt(at) : text.charAt(i);
    }
    return out.replace(/[\s.,\u060c;:!?'"\u00ab\u00bb()\[\]{}_\/\\|\u00b7\u2022%*+=<>-]+/g, " ").trim();
  }
  // every word of the query is inside the text; words of 1-2 letters must start a word
  function variantMatch(text, query) {
    var q = searchKey(query);
    if (!q) return false;
    var t = searchKey(text);
    if (!t) return false;
    var words = q.split(" ");
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (!w) continue;
      if (w.length < 3 ? (" " + t).indexOf(" " + w) < 0 : t.indexOf(w) < 0) return false;
    }
    return true;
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
    if (isbnQ && isbnB && isbnQ === isbnB) return SCORE.isbnExact;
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

  var api = {
    SCORE: SCORE,
    normalizeText: normalizeText,
    searchKey: searchKey,
    variantMatch: variantMatch,
    postgrestPattern: postgrestPattern,
    isbnDigits: isbnDigits,
    scoreHit: scoreHit,
    rankHits: rankHits,
    usesSearchRelevance: usesSearchRelevance
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.KutadguSearchRank = api;
})(typeof window !== "undefined" ? window : typeof global !== "undefined" ? global : this);
