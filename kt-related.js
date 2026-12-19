/* Related books for the book page: how many fit the shelf at this width, and which books fill it.
   Pure functions, no DOM and no network. kt-book.js reads the rows and renders them. */
(function (root) {
  "use strict";

  /* Visible books per row, same breakpoints as the homepage shelves (kt-home.css). */
  var SLOT_RULES = [
    { maxWidth: 768, slots: 7 },
    { maxWidth: 1099, slots: 6 },
    { maxWidth: 1279, slots: 4 },
    { maxWidth: 1679, slots: 5 },
    { maxWidth: Infinity, slots: 6 }
  ];

  function slotCount(width) {
    var w = Number(width) || 0;
    for (var i = 0; i < SLOT_RULES.length; i += 1) {
      if (w <= SLOT_RULES[i].maxWidth) return SLOT_RULES[i].slots;
    }
    return SLOT_RULES[SLOT_RULES.length - 1].slots;
  }

  function norm(value) {
    return String(value == null ? "" : value).trim().toLowerCase();
  }

  function idOf(value) {
    return String(value == null ? "" : value).trim();
  }

  /* Tier 0: same category (any storefront-visible book, as before).
     Tier 1: same author, in stock. Tier 2: same publisher, in stock. Tier 3: any other in-stock book.
     Ties keep the order the candidates arrived in (newest first from the queries). */
  function tierOf(book, item, inStock) {
    var category = norm(book.category);
    var author = norm(book.author);
    var publisher = norm(book.publisher);
    if (category && norm(item.category) === category) return 0;
    if (!inStock) return -1;
    if (author && norm(item.author) === author) return 1;
    if (publisher && norm(item.publisher) === publisher) return 2;
    return 3;
  }

  /* book: the current book row. candidates: normalized rows from any mix of queries.
     isVisible(item) and isInStock(item) come from shop.js. Returns at most `limit` rows. */
  function select(book, candidates, limit, isVisible, isInStock) {
    var max = Math.max(0, Number(limit) || 0);
    if (!book || !max || !Array.isArray(candidates)) return [];
    var self = idOf(book.id);
    var best = {};
    var order = [];
    candidates.forEach(function (item, index) {
      if (!item) return;
      var id = idOf(item.id);
      if (!id || id === self) return;
      if (typeof isVisible === "function" && !isVisible(item)) return;
      var inStock = typeof isInStock === "function" ? !!isInStock(item) : true;
      var tier = tierOf(book, item, inStock);
      if (tier < 0) return;
      if (!best[id]) {
        best[id] = { item: item, tier: tier, index: order.length };
        order.push(id);
      } else if (tier < best[id].tier) {
        best[id].tier = tier;
        best[id].item = item;
      }
    });
    return order
      .map(function (id) { return best[id]; })
      .sort(function (a, b) { return a.tier - b.tier || a.index - b.index; })
      .slice(0, max)
      .map(function (entry) { return entry.item; });
  }

  var api = { slotCount: slotCount, select: select, SLOT_RULES: SLOT_RULES };
  if (typeof module === "object" && module.exports) module.exports = api;
  root.KutadguRelated = api;
})(typeof window !== "undefined" ? window : globalThis);
