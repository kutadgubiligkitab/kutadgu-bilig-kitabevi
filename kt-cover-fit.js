/*
  Storefront: every book cover fills its frame without being cut (rule in kutadgu-cover-meta.js).

  It watches cover pictures wherever any script draws them (shelves, grids, carousels, book page, favorites, search,
  cart), looks up their shape and edge colors with get_cover_meta, and sets object-fit and the band colors on the
  picture itself. Frames keep their size. A picture without an entry is left exactly as the page's CSS draws it.
*/
(function(){
  "use strict";

  const api = window.KutadguCoverMeta;
  if (!api || window.__ktCoverFit) return;
  window.__ktCoverFit = true;

  const CANONICAL = "https://www.kutadgubilik.com/__r2/";
  const STORE_KEY = "kt_cover_meta_v1";
  const STORE_MAX = 1200;
  const BATCH = 100;
  /* Full-screen viewers size the picture to itself; there is no frame to fill. */
  const VIEWERS = ".kt-lightbox, .cover-zoom-overlay";
  /*
    Frames whose CSS lets the picture size itself (leaving the frame's own background around it). Inside these the
    picture is given the whole frame, so that the same rule can fill it.
  */
  const FRAMES = ".cart-item-cover img";

  const known = new Map();   /* stored picture address -> meta or null */
  const pending = new Set();
  const waiting = new Map(); /* address -> pictures to draw when the answer arrives */
  let timer = 0;
  let off = false;
  let waited = 0;

  /* Addresses are immutable (every upload has its own name), so an entry that was found stays right. */
  try {
    const stored = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
    Object.keys(stored).forEach(function(key){ if (api.validMeta(stored[key])) known.set(key, stored[key]); });
  } catch (error) {}

  function remember(){
    try {
      const out = {};
      let n = 0;
      const keys = Array.from(known.keys()).reverse();
      for (let i = 0; i < keys.length && n < STORE_MAX; i++) {
        const meta = known.get(keys[i]);
        if (meta) { out[keys[i]] = meta; n++; }
      }
      localStorage.setItem(STORE_KEY, JSON.stringify(out));
    } catch (error) {}
  }

  /* The stored address of the cover a picture shows (also when it shows one of the small copies), else "". */
  function coverKey(src){
    if (!src) return "";
    let path;
    try { path = new URL(src, location.href).pathname; } catch (error) { return ""; }
    const at = path.indexOf("/__r2/");
    if (at < 0) return "";
    path = path.slice(at + 6);
    if (path.indexOf("book-covers/") !== 0 || path.indexOf("book-covers/hero/") === 0) return "";
    let small = /^book-covers\/variants\/v\d+\/w\d+\/(.+)\.webp$/.exec(path);
    if (small) path = "book-covers/" + small[1];
    else {
      small = /^(book-covers\/staff\/[^/]+)\/variants\/v\d+\/w\d+\/(.+)\.webp$/.exec(path);
      if (small) path = small[1] + "/" + small[2];
    }
    return CANONICAL + path;
  }

  const PROPS = ["object-fit", "object-position", "background", "background-origin", "background-clip", "width", "height", "max-width", "max-height", "padding", "aspect-ratio"];

  function clear(img){
    if (!img.dataset.ktFit) return;
    delete img.dataset.ktFit;
    delete img.dataset.ktBg;
    PROPS.forEach(function(name){ img.style.removeProperty(name); });
  }

  function set(img, name, value){
    if (img.style.getPropertyValue(name) !== value) img.style.setProperty(name, value, "important");
  }

  const sizes = typeof ResizeObserver === "function"
    ? new ResizeObserver(function(entries){ entries.forEach(function(entry){ draw(entry.target); }); })
    : null;

  function draw(img){
    if (!img.complete || !img.naturalWidth || img.closest(VIEWERS)) return;
    const key = coverKey(img.currentSrc || img.src);
    if (!key) { clear(img); return; }
    /* A picture reused for another cover must not keep the old one's colors while the answer is on its way. */
    if (!known.has(key)) { clear(img); ask(key, img); return; }
    const meta = known.get(key);
    if (!meta) { clear(img); return; }

    if (FRAMES && img.matches(FRAMES)) {
      set(img, "width", "100%");
      set(img, "height", "100%");
      set(img, "max-width", "none");
      set(img, "max-height", "none");
      set(img, "aspect-ratio", "auto");
      set(img, "padding", "0px");
      img.dataset.ktFit = "1";
    }
    const style = getComputedStyle(img);
    const width = img.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = img.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (sizes) sizes.observe(img);
    const fit = api.fitFor(meta, width, height);
    if (!fit) return;
    img.dataset.ktFit = "1";
    set(img, "object-fit", fit.fit);
    set(img, "object-position", "50% 50%");
    if (fit.background) {
      if (img.dataset.ktBg !== fit.background) {
        img.dataset.ktBg = fit.background;
        img.style.setProperty("background", fit.background, "important");
      }
      set(img, "background-origin", "content-box");
      set(img, "background-clip", "content-box");
    } else {
      delete img.dataset.ktBg;
      img.style.removeProperty("background");
    }
  }

  function ask(key, img){
    if (off) return;
    let list = waiting.get(key);
    if (!list) { list = new Set(); waiting.set(key, list); pending.add(key); }
    list.add(img);
    if (!timer) timer = setTimeout(flush, 40);
  }

  async function flush(){
    timer = 0;
    const config = window.KUTADGU_SUPABASE_CONFIG;
    if (!config || !config.url || !config.anonKey) {
      /*
        This script runs before supabase-config.js, and a picture that has already loaded asks right away. The
        questions stay queued until the settings are there: all deferred scripts have run once the page is complete,
        and a few more tries cover a late one.
      */
      if (document.readyState !== "complete" || waited++ < 50) timer = setTimeout(flush, 100);
      return;
    }
    const keys = Array.from(pending).slice(0, BATCH);
    keys.forEach(function(key){ pending.delete(key); });
    if (pending.size) timer = setTimeout(flush, 0);
    if (!keys.length) return;
    let found = null;
    try {
      const response = await fetch(String(config.url).replace(/\/+$/, "") + "/rest/v1/rpc/get_cover_meta", {
        method: "POST",
        headers: { apikey: config.anonKey, Authorization: "Bearer " + config.anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ p_urls: keys })
      });
      if (response.ok) found = await response.json();
      else if (response.status === 404) off = true; /* database without Stage 192: stop asking */
    } catch (error) {}
    keys.forEach(function(key){
      const meta = found && api.validMeta(found[key]) ? found[key] : null;
      known.set(key, meta);
      const list = waiting.get(key);
      waiting.delete(key);
      if (list) list.forEach(draw);
    });
    if (found) remember();
  }

  document.addEventListener("load", function(event){
    const target = event.target;
    if (target && target.tagName === "IMG") draw(target);
  }, true);
  Array.prototype.forEach.call(document.images, draw);
})();
