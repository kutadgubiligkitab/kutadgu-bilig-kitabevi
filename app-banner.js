/* «ئەپنى چۈشۈرۈڭ»: a thin bar at the top of the website on phones. It shows only when the admin has turned it on and typed
   at least one store address (table store_app_banner). × hides it for 30 days. Never on the admin, cart or order pages, and
   not on a page the app itself opened (?from=app). */
(function (root) {
  "use strict";

  var CLOSED_KEY = "kutadgu-app-bar-closed";
  var ROW_KEY = "kutadgu-app-bar-row";
  var APP_KEY = "kutadgu-from-app";
  var CLOSED_MS = 30 * 24 * 60 * 60 * 1000;
  var ROW_MS = 10 * 60 * 1000;
  var STORES = [
    { field: "ios_url", label: "App Store", pattern: /^https:\/\/apps\.apple\.com\/[A-Za-z0-9._~\/?=&%-]+$/ },
    { field: "android_url", label: "Google Play", pattern: /^https:\/\/play\.google\.com\/[A-Za-z0-9._~\/?=&%-]+$/ }
  ];
  var SKIP = /^(admin|admin-new|admin-classic|book-staff|cart|order-info|reset-password|delete-account|privacy)(\.html)?$/i;

  function isPhone(ua) { return /iPhone|iPod|Android.*Mobile|Windows Phone/.test(String(ua || "")); }
  function links(row) {
    if (!row || row.enabled !== true) return [];
    return STORES.filter(function (s) { return s.pattern.test(String(row[s.field] || "")); })
      .map(function (s) { return { label: s.label, href: String(row[s.field]) }; });
  }
  function skippedPage(path) {
    return SKIP.test(String(path || "").replace(/\/+$/, "").split("/").pop() || "");
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { isPhone: isPhone, links: links, skippedPage: skippedPage, CLOSED_MS: CLOSED_MS };
  if (!root || !root.document) return;
  var doc = root.document;

  function store(kind, key, value) {
    try {
      var s = root[kind];
      if (value === undefined) return s.getItem(key);
      s.setItem(key, value);
    } catch (e) { /* private mode: nothing is remembered */ }
    return null;
  }

  function readRow() {
    var cached = null;
    try { cached = JSON.parse(store("sessionStorage", ROW_KEY) || "null"); } catch (e) { cached = null; }
    if (cached && Date.now() - cached.at < ROW_MS) return Promise.resolve(cached.row);
    var cfg = root.KUTADGU_SUPABASE_CONFIG || {};
    if (!cfg.url || !cfg.anonKey) return Promise.resolve(null);
    return root.fetch(cfg.url + "/rest/v1/store_app_banner?select=enabled,ios_url,android_url&id=eq.1", {
      headers: { apikey: cfg.anonKey, Authorization: "Bearer " + cfg.anonKey }
    }).then(function (res) {
      if (!res.ok) return null;
      return res.json().then(function (rows) {
        var row = Array.isArray(rows) && rows[0] ? rows[0] : null;
        store("sessionStorage", ROW_KEY, JSON.stringify({ at: Date.now(), row: row }));
        return row;
      });
    }).catch(function () { return null; });
  }

  function draw(list) {
    if (!doc.body || doc.querySelector(".kt-appbar")) return;
    var css = doc.createElement("style");
    css.textContent = ".kt-appbar{display:flex;align-items:center;gap:8px;direction:rtl;padding:6px 10px;background:#FBF8F0;border-bottom:1px solid #D8C58F;color:#24463A;font-size:13px;line-height:1.5}"
      + ".kt-appbar span{flex:1;min-width:0}"
      + ".kt-appbar a,.kt-appbar button{position:relative;flex:0 0 auto;font:inherit;cursor:pointer}"
      + ".kt-appbar a::after,.kt-appbar button::after{content:\"\";position:absolute;inset:-8px -3px}"
      + ".kt-appbar a{padding:3px 10px;border-radius:999px;background:#1F5A45;color:#FBF8F0!important;text-decoration:none!important;font-size:12px;white-space:nowrap;direction:ltr}"
      + ".kt-appbar button{width:24px;height:24px;padding:0;border:0;background:transparent;color:#7A7466;font-size:17px;line-height:24px}"
      + "html[data-theme=\"night\"] .kt-appbar{background:#231E18;border-bottom-color:#5C4F31;color:#EFE7D8}";
    doc.head.appendChild(css);
    var bar = doc.createElement("div");
    bar.className = "kt-appbar";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "دېتالنى چۈشۈرۈڭ");
    var close = doc.createElement("button");
    close.type = "button";
    close.setAttribute("aria-label", "تاقاش");
    close.textContent = "\u00d7";
    close.addEventListener("click", function () {
      store("localStorage", CLOSED_KEY, String(Date.now()));
      bar.remove();
    });
    var text = doc.createElement("span");
    text.textContent = "دېتالنى چۈشۈرۈڭ";
    bar.appendChild(close);
    bar.appendChild(text);
    list.forEach(function (link) {
      var a = doc.createElement("a");
      a.href = link.href;
      a.rel = "noopener";
      a.textContent = link.label;
      bar.appendChild(a);
    });
    doc.body.insertBefore(bar, doc.body.firstChild);
  }

  function start() {
    // a page the app opened in the phone's browser carries from=app; remember it for this tab
    if (/[?&]from=app(&|$)/.test(root.location.search)) store("sessionStorage", APP_KEY, "1");
    if (/[?&]from=app(&|$)/.test(root.location.search) || store("sessionStorage", APP_KEY) === "1") return;
    if (!isPhone(root.navigator.userAgent) || skippedPage(root.location.pathname)) return;
    var closed = Number(store("localStorage", CLOSED_KEY) || 0);
    if (closed && Date.now() - closed < CLOSED_MS) return;
    readRow().then(function (row) {
      var list = links(row);
      if (list.length) draw(list);
    });
  }

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start);
  else start();
})(typeof window !== "undefined" ? window : null);
