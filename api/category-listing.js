"use strict";

const listing = require("../kutadgu-category-listing.js");

// Extensionless category routes (/romanlar, /tarikhiy-romanlar, ...) no longer render their own
// listing. They redirect to the catalog filter /books?category=<file>, the same target as the
// legacy .html routes in vercel.json. /adabiyat is a hub with no catalog source, so it goes to /books.
module.exports = async function categoryListing(req, res) {
  const slug = listing.parseCategorySlug(req);
  if (!slug) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", listing.FAILURE_CACHE_CONTROL);
    res.setHeader("X-Robots-Tag", "noindex, follow");
    res.end(listing.failureDocument(""));
    return;
  }
  const target = slug === "adabiyat" ? "/books" : "/books?category=" + encodeURIComponent(slug + ".html");
  res.statusCode = 301;
  res.setHeader("Location", target);
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.setHeader("X-Robots-Tag", "noindex, follow");
  res.end();
};
