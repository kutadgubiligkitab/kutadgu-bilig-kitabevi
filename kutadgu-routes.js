/*
  kutadgu-routes.js: the one place that knows the public addresses.
  Used by the pages in the browser, by the Cloudflare Worker and by the local server.

    /                      home
    /books                 all books        /books/<category>
    /search?q=…            search
    /book/<id>             one book         /series/<name>
    /author/<name>         also /translator/<name> and /publisher/<name>
    /cart /favorites /account /my-books /about /order-info /privacy
    /returns /delete-account /feedback /scan /book-staff

  Old addresses (with .html or the old query forms) are sent to these with a 301.
  reset-password.html and the admin pages keep their addresses.
*/
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.KutadguRoutes = api;
})(typeof window !== "undefined" ? window : null, function () {
  "use strict";

  /* Pages whose public address is the file name without ".html". */
  var PAGE_NAMES = ["about", "account", "book-staff", "books", "cart", "delete-account", "favorites",
    "feedback", "my-books", "order-info", "privacy", "returns", "scan"];
  var CATEGORY_NAMES = ["adabiyat-roman", "children", "dastanlar", "derslik", "dictionary", "dini",
    "dunya-edebiyati", "grammar", "hekayiler", "iqtisad", "romanlar", "sheirlar", "taamlar",
    "tarikhiy-romanlar", "terbiye", "tibb", "universal", "uyghur-adabiyati"];
  /* One old hand-made book page. */
  var OLD_BOOK_PAGES = { "ozumuzni-etirap-qilayli": "508" };
  var ROLES = ["author", "translator", "publisher"];
  var SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function has(list, value) { return list.indexOf(value) >= 0; }

  function trimPath(pathname) {
    return String(pathname || "/").split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  }

  function categorySlug(source) {
    var slug = String(source == null ? "" : source).trim().toLowerCase().replace(/(\.html)+$/, "");
    return SLUG.test(slug) ? slug : "";
  }

  function categoryPath(source) {
    var slug = categorySlug(source);
    return !slug || slug === "adabiyat" ? "/books" : "/books/" + slug;
  }

  /* "/books/grammar" -> "grammar.html" (the value books are stored with). */
  function pathCategory(pathname) {
    var match = /^\/books\/([a-z0-9-]+)$/.exec(trimPath(pathname));
    return match && SLUG.test(match[1]) ? match[1] + ".html" : "";
  }

  function creditFromPath(pathname) {
    var match = /^\/(author|translator|publisher)\/([a-z0-9-]+)$/.exec(trimPath(pathname));
    if (!match || UUID.test(match[2]) || !SLUG.test(match[2])) return null;
    return { role: match[1], slug: match[2] };
  }

  function creditPath(role, slug) {
    return has(ROLES, role) && SLUG.test(String(slug || "")) ? "/" + role + "/" + slug : "";
  }

  /* The file that draws an address, for code that asks "which page am I on?".
     The home page stays "" as before; anything unknown keeps its last part. */
  function pageFile(pathname) {
    var path = trimPath(pathname);
    if (path === "/") return "";
    if (path === "/search" || pathCategory(path) || creditFromPath(path)) return "books.html";
    var last = path.split("/").pop();
    return path === "/" + last && has(PAGE_NAMES, last) ? last + ".html" : last;
  }

  function queryString(params) {
    var text = params.toString();
    return text ? "?" + text : "";
  }

  /* Where an old address goes. null: not an old address.
     { location } when the answer is known at once,
     { role, name, rest } or { role, id, rest } when a name has to be looked up first. */
  function legacyRedirect(pathname, search) {
    var path = String(pathname || "/");
    var params = new URLSearchParams(String(search || ""));
    var keep = String(search || "") === "?" ? "" : String(search || "");
    if (path === "/index.html") return { location: "/" + keep };
    if (path === "/books" || path === "/books.html" || path === "/credit-books.html") {
      return booksRedirect(path, params, keep);
    }
    if (path === "/book-shell.html") {
      var shellId = String(params.get("id") || "").trim();
      params.delete("id");
      return { location: (/^\d+$/.test(shellId) ? "/book/" + shellId : "/books") + queryString(params) };
    }
    var uuidPath = /^\/(author|translator|publisher)\/([^/]+)\/?$/.exec(path);
    if (uuidPath && UUID.test(uuidPath[2])) return { role: uuidPath[1], id: uuidPath[2].toLowerCase(), rest: keep };
    var file = /^\/([a-z0-9-]+)\.html$/.exec(path);
    var bare = /^\/([a-z0-9-]+)\/?$/.exec(path);
    var name = file ? file[1] : "";
    if (name) {
      if (has(PAGE_NAMES, name)) return { location: "/" + name + keep };
      if (name === "adabiyat") return { location: "/books" + keep };
      var numbered = /^(.+)-\d+$/.exec(name);
      var category = has(CATEGORY_NAMES, name) ? name : (numbered && has(CATEGORY_NAMES, numbered[1]) ? numbered[1] : "");
      if (category) return { location: "/books/" + category + keep };
      if (Object.prototype.hasOwnProperty.call(OLD_BOOK_PAGES, name)) return { location: "/book/" + OLD_BOOK_PAGES[name] + keep };
      return null;
    }
    if (bare && bare[1] === "adabiyat") return { location: "/books" + keep };
    if (bare && has(CATEGORY_NAMES, bare[1])) return { location: "/books/" + bare[1] + keep };
    return null;
  }

  /* /books?category=…, ?q=…, ?author=… (and the same on books.html). */
  function booksRedirect(path, params, keep) {
    var i;
    for (i = 0; i < ROLES.length; i++) {
      var value = String(params.get(ROLES[i]) || "").trim();
      if (!value) continue;
      params.delete(ROLES[i]);
      var found = { role: ROLES[i], rest: queryString(params) };
      if (UUID.test(value)) found.id = value.toLowerCase();
      else found.name = value;
      return found;
    }
    var base = "/books";
    if (params.has("category")) {
      var slug = categorySlug(params.get("category"));
      params.delete("category");
      base = categoryPath(slug);
    }
    if (base === "/books" && String(params.get("q") || "").trim()) base = "/search";
    var location = base + queryString(params);
    if (base === "/books" && path === "/books") {
      /* Already a clean address (maybe with sort or page): leave it alone. */
      return location === path + keep || !/[?&]category=/.test(keep) ? null : { location: location };
    }
    return { location: location };
  }

  return {
    PAGE_NAMES: PAGE_NAMES,
    CATEGORY_NAMES: CATEGORY_NAMES,
    ROLES: ROLES,
    categorySlug: categorySlug,
    categoryPath: categoryPath,
    pathCategory: pathCategory,
    creditFromPath: creditFromPath,
    creditPath: creditPath,
    pageFile: pageFile,
    legacyRedirect: legacyRedirect
  };
});
