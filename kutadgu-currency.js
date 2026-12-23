/*
  Shows an estimate of each lira price in the visitor's own currency.
   - Prices stay in lira everywhere (stored, ordered, paid). This only adds a converted figure on screen.
   - The page is the same for everybody and is cached as usual. After it loads, GET /api/currency answers
     (never cached) with the visitor's currency and the rates; if it says "off" (Turkey, crawlers, unknown country,
     rates older than 3 days) nothing is changed and the page keeps showing lira only.
   - Rates are mid-market, converted exactly: the result is cut down to the currency's own smallest unit, never
     rounded up, and no margin is added. The rate itself is never shown.
   - The visitor can choose: local currency / lira / dollar / euro. The choice is kept on their own phone.
  Public API: window.KutadguCurrency = { choice, setChoice, convert, format, state, refresh, CURRENCIES }.
*/
(function (root, factory) {
  var api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KutadguCurrency = api;
  if (typeof document !== "undefined" && api.autoStart) api.autoStart();
})(typeof window !== "undefined" ? window : this, function (root) {
  "use strict";

  // code: [symbol, decimals, symbol before the number?, number locale]  (same table as cloudflare/currency.js)
  var CURRENCIES = {
    TRY: ["\u20ba", 2, false, "tr-TR"], EUR: ["\u20ac", 2, false, "de-DE"], GBP: ["\u00a3", 2, true, "en-GB"],
    SEK: ["kr", 2, false, "sv-SE"], NOK: ["kr", 2, false, "nb-NO"], DKK: ["kr", 2, false, "da-DK"],
    CHF: ["CHF", 2, true, "de-CH"], KZT: ["\u20b8", 2, false, "ru-KZ"], KGS: ["KGS", 2, false, "ru-KG"],
    UZS: ["UZS", 2, false, "uz-UZ"], USD: ["$", 2, true, "en-US"], CAD: ["C$", 2, true, "en-CA"],
    AUD: ["A$", 2, true, "en-AU"], JPY: ["JP\u00a5", 0, true, "ja-JP"], SAR: ["SAR", 2, false, "en-US"],
    AED: ["AED", 2, false, "en-US"], QAR: ["QAR", 2, false, "en-US"], KWD: ["KWD", 3, false, "en-US"]
  };
  var LIRA = "\u20ba";
  var NOTE = "تەخمىنەن"; // "approximately", written directly before the converted amount
  var CHOICE_KEY = "kutadgu-currency";
  var CACHE_KEY = "kutadgu-currency-answer";
  var CACHE_MS = 30 * 60 * 1000;
  var DEC = [0, 1, 10, 100, 1000];

  var state = { enabled: false, local: "", rates: {}, asof: "" };

  function getChoice() {
    try { var c = root.localStorage.getItem(CHOICE_KEY); if (c === "TRY" || c === "USD" || c === "EUR" || c === "local") return c; } catch (e) { /* storage blocked */ }
    return "local";
  }
  // which currency is shown now: "" means lira only
  function activeCode() {
    if (!state.enabled) return "";
    var c = getChoice();
    if (c === "TRY") return "";
    if (c === "USD" || c === "EUR") return state.rates[c] > 0 ? c : "";
    return state.rates[state.local] > 0 ? state.local : "";
  }

  // exact conversion, cut down (never up) to the currency's smallest unit
  function convert(lira, code, rate) {
    var meta = CURRENCIES[code];
    if (!meta || !(rate > 0) || !(lira >= 0)) return null;
    var unit = Math.pow(10, meta[1]);
    // rate is given with at most ~10 significant digits; work in integer micro-units to avoid float drift
    var scaled = Math.floor(lira * rate * unit * (1 + 1e-12));
    return scaled / unit;
  }
  function format(amount, code) {
    var meta = CURRENCIES[code];
    if (!meta || amount == null) return "";
    var num;
    try {
      num = new Intl.NumberFormat(meta[3], { minimumFractionDigits: meta[1], maximumFractionDigits: meta[1], useGrouping: true }).format(amount);
    } catch (e) { num = amount.toFixed(meta[1]); }
    return meta[2] ? meta[0] + num : num + "\u00a0" + meta[0];
  }
  // "1.200" "324,90" "280" (Turkish format) -> number
  function parseLira(text) {
    var t = String(text).replace(/\u00a0|\s/g, "");
    if (!/^\d[\d.]*(,\d{1,2})?$/.test(t)) return NaN;
    return parseFloat(t.replace(/\./g, "").replace(",", "."));
  }

  /* ---------- page upgrade ---------- */

  var SKIP = "script,style,noscript,textarea,input,select,option,button,[data-no-currency],.kc-main,.kc-sub,.kc-inline,.premium-wizard-step,.kc-switch,.kc-switch *";
  var EXACT = /^\s*(\d[\d.]*(?:,\d{1,2})?)\s*\u20ba\s*$/;
  var PART = /(\d[\d.]*(?:,\d{1,2})?)\s*\u20ba/;
  var busy = false, obs = null, scheduled = 0;

  function bdi(text) { var b = document.createElement("bdi"); b.setAttribute("dir", "ltr"); b.textContent = text; return b; }

  function upgradeNode(node, code) {
    var el = node.parentElement;
    if (!el || el.closest(SKIP)) return;
    // prices inside a label stay lira, except where data-currency-estimate asks (the volume list of a set)
    if (el.closest("label") && !el.closest("[data-currency-estimate]")) return;
    var nx = node.nextSibling;
    if (nx && nx.nodeType === 1 && nx.className === "kc-inline") return; // already upgraded
    var text = node.nodeValue;
    var exact = EXACT.exec(text);
    if (exact) {
      var lira = parseLira(exact[1]);
      var conv = convert(lira, code, state.rates[code]);
      if (conv == null || !(lira > 0)) return;
      var holder = document.createElement("span");
      holder.className = "kc-wrap";
      holder.setAttribute("data-kc-orig", text.trim());
      var main = document.createElement("span"); main.className = "kc-main";
      var adv = document.createElement("span"); adv.className = "kc-adv"; adv.textContent = NOTE;
      main.appendChild(adv); main.appendChild(document.createTextNode(" ")); main.appendChild(bdi(format(conv, code)));
      var sub = document.createElement("span"); sub.className = "kc-sub";
      sub.appendChild(bdi(text.trim()));
      holder.appendChild(main); holder.appendChild(sub);
      node.parentNode.replaceChild(holder, node);
      return;
    }
    var part = PART.exec(text);
    if (part && text.length < 160) {
      var l2 = parseLira(part[1]);
      var c2 = convert(l2, code, state.rates[code]);
      if (c2 == null || !(l2 > 0)) return;
      var i = part.index, j = i + part[0].length;
      var frag = document.createDocumentFragment();
      frag.appendChild(document.createTextNode(text.slice(0, j)));
      var inl = document.createElement("span"); inl.className = "kc-inline";
      inl.setAttribute("data-kc-after", text.slice(i, j));
      inl.appendChild(document.createTextNode(" \u00b7 " + NOTE + " "));
      inl.appendChild(bdi(format(c2, code)));
      frag.appendChild(inl);
      frag.appendChild(document.createTextNode(text.slice(j)));
      node.parentNode.replaceChild(frag, node);
    }
  }
  function restoreAll(rootEl) {
    var scope = rootEl || document;
    Array.prototype.forEach.call(scope.querySelectorAll(".kc-wrap"), function (w) {
      w.parentNode.replaceChild(document.createTextNode(w.getAttribute("data-kc-orig") || ""), w);
    });
    Array.prototype.forEach.call(scope.querySelectorAll(".kc-inline"), function (n) { n.parentNode.removeChild(n); });
  }
  function run() {
    scheduled = 0;
    if (!document.body) return;
    try { renderChrome(); } catch (e) { /* the note is optional */ }
    busy = true;
    try {
      var code = activeCode();
      if (!code) { restoreAll(); return; }
      // a change of currency: rebuild from the lira text
      var cur = document.documentElement.getAttribute("data-kc-code");
      if (cur && cur !== code) restoreAll();
      document.documentElement.setAttribute("data-kc-code", code);
      var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
      var nodes = [], n;
      while ((n = walker.nextNode())) { if (n.nodeValue.indexOf(LIRA) !== -1) nodes.push(n); }
      nodes.forEach(function (x) { upgradeNode(x, code); });
    } finally { busy = false; }
  }
  function schedule() {
    if (scheduled || busy) return;
    scheduled = root.setTimeout(run, 60);
  }
  function startObserver() {
    if (obs || typeof MutationObserver === "undefined") return;
    obs = new MutationObserver(function () { if (!busy) schedule(); });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  /* ---------- note and switch ---------- */

  var NOTE_TEXT = "ھەممە دۆلەتكە ئورتاق باھا. پوچتا ھەققى ئايرىم.";
  var SWITCH_LABEL = "پۇل تۈرى";
  function chipList() {
    var chips = [];
    var local = state.local;
    if (local && local !== "TRY" && local !== "USD" && local !== "EUR" && state.rates[local] > 0) chips.push(["local", CURRENCIES[local][0] === local ? local : CURRENCIES[local][0] + " " + local]);
    chips.push(["TRY", LIRA]);
    if (state.rates.USD > 0) chips.push(["USD", "$"]);
    if (state.rates.EUR > 0) chips.push(["EUR", "\u20ac"]);
    return chips;
  }
  function buildSwitch() {
    var wrap = document.createElement("div");
    wrap.className = "kc-switch";
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", SWITCH_LABEL);
    var cur = getChoice();
    var shown = activeCode();
    chipList().forEach(function (c) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "kc-chip";
      b.setAttribute("data-kc-choice", c[0]);
      b.textContent = c[1];
      var on = c[0] === cur || (c[0] === "local" && cur === "local");
      if (cur === "local" && !shown && c[0] === "TRY") on = true;
      if (cur === "local" && shown && c[0] === "local") on = true;
      if (cur === "local" && shown && (shown === "USD" || shown === "EUR") && c[0] === shown) on = true;
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.addEventListener("click", function () { setChoice(c[0]); });
      wrap.appendChild(b);
    });
    return wrap;
  }
  function renderChrome() {
    var hosts = Array.prototype.slice.call(document.querySelectorAll("[data-kc-note],[data-kc-switch]"));
    var generic = null;
    if (!hosts.length) {
      var main = document.querySelector("main");
      if (main) {
        generic = main.querySelector(".kc-bar");
        if (!generic) { generic = document.createElement("div"); generic.className = "kc-bar"; main.appendChild(generic); }
        hosts = [generic];
      }
    }
    hosts.forEach(function (h) {
      var sig = [state.enabled, getChoice(), activeCode(), chipList().map(function (c) { return c[0]; }).join(",")].join("|");
      if (h.getAttribute("data-kc-sig") === sig) return; // nothing changed: do not rebuild (avoids a render loop)
      h.setAttribute("data-kc-sig", sig);
      h.textContent = "";
      var show = state.enabled && chipList().length > 1;
      h.hidden = !show;
      if (!show) return;
      if (activeCode() && h.hasAttribute("data-kc-note")) {
        var p = document.createElement("p");
        p.className = "kc-note-text";
        p.textContent = NOTE_TEXT;
        h.appendChild(p);
      }
      h.appendChild(buildSwitch());
    });
  }
  // for the order message: "(≈ €12.34)" in the visitor's currency, or "" when lira only
  function estimateText(lira) {
    var code = activeCode();
    if (!code) return "";
    var c = convert(Number(lira), code, state.rates[code]);
    return c == null ? "" : "\u200e" + format(c, code) + "\u200e";
  }

  function injectCss() {
    if (document.getElementById("kcCss")) return;
    var st = document.createElement("style");
    st.id = "kcCss";
    st.textContent =
      ".kc-wrap{display:inline-flex;flex-direction:column;align-items:inherit;line-height:1.25;vertical-align:baseline}" +
      ".kc-main{font-weight:inherit;white-space:nowrap}.kc-adv{font-size:.72em;font-weight:400;opacity:.85}.kc-main bdi,.kc-inline bdi{white-space:nowrap}" +
      ".kc-sub{font-size:.68em;font-weight:400;opacity:.8;white-space:nowrap}" +
      ".kc-inline{font-size:.85em;opacity:.9}" +
      ".kc-bar,[data-kc-note]{margin:14px 0}.kc-bar[hidden],[data-kc-note][hidden],[data-kc-switch][hidden]{display:none}" +
      ".kc-note-text{margin:0 0 8px;font-size:14px;line-height:1.7;color:inherit;opacity:.85}" +
      // a small segmented pill; each button still gives a 44px tap area
      ".kc-switch{display:inline-flex;position:relative;isolation:isolate}" +
      ".kc-switch::before{content:'';position:absolute;inset:6px 0;border:1px solid rgba(127,127,127,.35);border-radius:999px;z-index:-1;pointer-events:none}" +
      ".kc-chip{position:relative;z-index:0;min-width:44px;min-height:44px;margin:0;padding:0 4px;border:0;background:transparent;color:inherit;font:inherit;font-size:14px;line-height:1;cursor:pointer}" +
      ".kc-chip::before{content:'';position:absolute;inset:9px 3px;border-radius:999px;z-index:-1}" +
      ".kc-chip[aria-pressed=true]{font-weight:700;color:#fff}" +
      ".kc-chip[aria-pressed=true]::before{background:var(--lapis-fill,#1F3A5F)}";
    document.head.appendChild(st);
  }

  /* ---------- answer from the Worker ---------- */

  function apply(answer) {
    var a = answer && answer.enabled && answer.rates ? answer : { enabled: false };
    state.enabled = !!a.enabled;
    state.local = a.local || "";
    state.rates = a.rates || {};
    state.asof = a.asof || "";
    rememberReserve();
    schedule();
    try { root.dispatchEvent(new CustomEvent("kutadgu-currency", { detail: { code: activeCode() } })); } catch (e) { /* old browser */ }
  }
  function readCache() {
    try {
      var c = JSON.parse(root.sessionStorage.getItem(CACHE_KEY) || "null");
      if (c && c.at && Date.now() - c.at < CACHE_MS && c.answer) return c.answer;
    } catch (e) { /* none */ }
    return null;
  }
  function refresh() {
    var cached = readCache();
    if (cached) { apply(cached); return Promise.resolve(cached); }
    if (typeof root.fetch !== "function") return Promise.resolve(null);
    return root.fetch("/api/currency", { credentials: "omit", cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : { enabled: false }; })
      .catch(function () { return { enabled: false }; })
      .then(function (a) {
        try { root.sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), answer: a })); } catch (e) { /* private mode */ }
        apply(a);
        return a;
      });
  }
  function setChoice(c) {
    if (c !== "local" && c !== "TRY" && c !== "USD" && c !== "EUR") return;
    try { root.localStorage.setItem(CHOICE_KEY, c); } catch (e) { /* storage blocked */ }
    setReserve(!!activeCode());
    run();
    try { root.dispatchEvent(new CustomEvent("kutadgu-currency", { detail: { code: activeCode() } })); } catch (e) { /* old browser */ }
  }

  /* Room for the two-line estimate is kept on shelf prices before it arrives, so the page does not move when it does.
     Known from the last visit (a hint kept on this phone) or from the page itself (the Worker marks a visit from outside
     Turkey with data-kc-reserve, a plain yes/no, never a currency). */
  var HINT_KEY = "kutadgu-currency-hint";
  function setReserve(on) {
    try { document.documentElement.classList.toggle("kc-reserve", !!on); } catch (e) { /* no document */ }
  }
  function earlyReserve() {
    var on = false;
    try { on = document.documentElement.hasAttribute("data-kc-reserve") || root.localStorage.getItem(HINT_KEY) === "1"; } catch (e) { /* storage blocked */ }
    if (on && getChoice() === "TRY") on = false;
    setReserve(on);
  }
  function rememberReserve() {
    var on = !!activeCode();
    setReserve(on);
    try { root.localStorage.setItem(HINT_KEY, on ? "1" : "0"); } catch (e) { /* storage blocked */ }
  }

  function autoStart() {
    earlyReserve();
    var start = function () { injectCss(); startObserver(); refresh(); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  }

  return {
    CURRENCIES: CURRENCIES, convert: convert, format: format, parseLira: parseLira,
    choice: getChoice, setChoice: setChoice, state: function () { return state; }, activeCode: activeCode,
    refresh: refresh, apply: apply, run: run, autoStart: autoStart, NOTE: NOTE, NOTE_TEXT: NOTE_TEXT, estimateText: estimateText
  };
});
