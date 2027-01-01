/* The one rule for a reading book's cover on the website (the Worker's share page and the admin lists).
   The app keeps the same rule in lib/reading/bookCover.ts. Each picture is tried when the one before it does not load:
     1. the PDF's page, when the book is set to use it instead of the shop's picture (useOwnCover)
     2. the linked shop book's picture
     3. the cover the reading service gives (the uploaded one, else the PDF's page)
     4. the PDF's page
   «no cover» is only for a book that has none of these. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KutadguReadingCover = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const PDF_COVER_RE = /\/api\/reading\/asset\/[^?#]+\/cover\.webp(?:[?#]|$)/;
  const clean = (value) => String(value == null ? "" : value).trim();
  const isPdfCover = (url) => PDF_COVER_RE.test(clean(url));

  // The address of a version's PDF cover. It opens only once signed, and only for the version that is published.
  function pdfCoverPath(editionKey, version) {
    if (!clean(editionKey) || !clean(version)) return "";
    return "/api/reading/asset/" + encodeURIComponent(editionKey) + "/" + encodeURIComponent(version) + "/cover/cover.webp";
  }

  // book: { editionKey, cover, pdfCover, ownCover, shop } -> the addresses to try, first choice first.
  function coverSources(book) {
    const b = book || {};
    const shop = clean(b.shop), server = clean(b.cover);
    const pdf = clean(b.pdfCover) || (isPdfCover(server) ? server : "");
    // A service that does not say: a shop-book edition is only given its PDF page over a shop picture when it was chosen.
    const own = typeof b.ownCover === "boolean" ? b.ownCover : isPdfCover(server) && !!shop && clean(b.editionKey).indexOf("bk-") === 0;
    const seen = new Set(), out = [];
    [own ? pdf : "", shop, server, pdf].forEach(function (url) {
      const place = url.split("?")[0];
      if (!url || seen.has(place)) return;
      seen.add(place);
      out.push(url);
    });
    return out;
  }

  return { coverSources, pdfCoverPath, isPdfCover };
});
