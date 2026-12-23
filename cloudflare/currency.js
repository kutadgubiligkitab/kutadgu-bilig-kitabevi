"use strict";

/*
  Prices stay in lira. This module only answers "which currency would this visitor like to see, and at what
  rate", from the visitor's country (Cloudflare request.cf.country), using rates kept in KV.
   - rates come from two free mid-market sources (fawazahmed0 currency API, open.er-api.com), checked
     against the Turkish central bank USD/TRY, and are refreshed by a cron trigger every 6 hours
   - a sudden jump is held back until the next run confirms it
   - rates older than 3 days are not used: the page then shows lira only
   - the answer is never cached (it depends on the visitor) and carries no personal data
*/

const KV_KEY = "rates:v1";
const MAX_AGE_MS = 3 * 24 * 3600 * 1000;
const MAX_STEP = 0.05;      // a change above 5% is held until the next run confirms it
const CONFIRM_TOL = 0.01;   // ... within 1%
const SOURCE_TOL = 0.03;    // the two sources must agree within 3%
const TCMB_TOL = 0.03;      // USD/TRY against the central bank

// code: [symbol, decimals, symbol before the number?, number locale]
const CURRENCIES = Object.freeze({
  TRY: ["₺", 2, false, "tr-TR"],
  EUR: ["€", 2, false, "de-DE"],
  GBP: ["£", 2, true, "en-GB"],
  SEK: ["kr", 2, false, "sv-SE"],
  NOK: ["kr", 2, false, "nb-NO"],
  DKK: ["kr", 2, false, "da-DK"],
  CHF: ["CHF", 2, true, "de-CH"],
  KZT: ["₸", 2, false, "ru-KZ"],
  KGS: ["KGS", 2, false, "ru-KG"],
  UZS: ["UZS", 2, false, "uz-UZ"],
  USD: ["$", 2, true, "en-US"],
  CAD: ["C$", 2, true, "en-CA"],
  AUD: ["A$", 2, true, "en-AU"],
  JPY: ["JP¥", 0, true, "ja-JP"],
  SAR: ["SAR", 2, false, "en-US"],
  AED: ["AED", 2, false, "en-US"],
  QAR: ["QAR", 2, false, "en-US"],
  KWD: ["KWD", 3, false, "en-US"]
});

const EURO = "AT BE BG HR CY EE FI FR DE GR IE IT LV LT LU MT NL PT SK SI ES AD MC SM VA ME XK".split(" ");
const COUNTRY_CURRENCY = Object.freeze(Object.assign(
  { TR: "TRY", GB: "GBP", SE: "SEK", NO: "NOK", DK: "DKK", CH: "CHF", LI: "CHF", KZ: "KZT", KG: "KGS", UZ: "UZS",
    US: "USD", CA: "CAD", AU: "AUD", JP: "JPY", SA: "SAR", AE: "AED", QA: "QAR", KW: "KWD" },
  Object.fromEntries(EURO.map((c) => [c, "EUR"]))
));
const WANTED = Object.keys(CURRENCIES).filter((c) => c !== "TRY");

function currencyForCountry(country) {
  const c = String(country || "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === "XX" || c === "T1") return "";
  return COUNTRY_CURRENCY[c] || "TRY";   // a country with no currency of its own here sees lira, like Turkey
}

const BOT = /bot|crawl|spider|slurp|bing|yandex|baidu|duckduck|facebookexternalhit|preview|lighthouse|headless/i;

function ageOk(store, now) {
  return !!(store && store.fetched_at && now - Date.parse(store.fetched_at) <= MAX_AGE_MS);
}

/* The answer for one request. store = the object kept in KV. */
function answer(store, country, userAgent, now) {
  const off = { enabled: false };
  if (BOT.test(String(userAgent || ""))) return off;
  if (!ageOk(store, now) || !store.rates) return off;
  let code = currencyForCountry(country);
  if (!code) return off;
  if (code === "TRY") {
    // Turkey and countries without a listed currency see lira by default; the dollar and euro rates are given for the switch
    const tr = { enabled: true, local: "TRY", rates: {}, asof: store.fetched_at };
    ["USD", "EUR"].forEach((c) => { if (store.rates[c] > 0) tr.rates[c] = store.rates[c]; });
    return tr.rates.USD || tr.rates.EUR ? tr : off;
  }
  if (!(store.rates[code] > 0)) code = "USD";
  if (!(store.rates[code] > 0)) return off;
  const out = { enabled: true, local: code, rates: {} };
  [code, "USD", "EUR"].forEach((c) => { if (store.rates[c] > 0) out.rates[c] = store.rates[c]; });
  out.asof = store.fetched_at;
  return out;
}

/* ---------- fetching ---------- */

async function getJson(fetchImpl, url, ms) {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms || 8000) : 0;
  try {
    const res = await fetchImpl(url, { signal: ctl ? ctl.signal : undefined, headers: { accept: "application/json" } });
    if (!res.ok) throw new Error("status " + res.status);
    return await res.json();
  } finally { if (timer) clearTimeout(timer); }
}
async function getText(fetchImpl, url, ms) {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms || 8000) : 0;
  try {
    const res = await fetchImpl(url, { signal: ctl ? ctl.signal : undefined });
    if (!res.ok) throw new Error("status " + res.status);
    return await res.text();
  } finally { if (timer) clearTimeout(timer); }
}

// foreign units per 1 TRY, from the fawazahmed0 currency API (jsDelivr, then its Cloudflare Pages mirror)
async function fromFawaz(fetchImpl) {
  const urls = [
    "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/try.json",
    "https://latest.currency-api.pages.dev/v1/currencies/try.json"
  ];
  let last;
  for (const u of urls) {
    try {
      const j = await getJson(fetchImpl, u);
      const t = j && j.try;
      if (!t) throw new Error("shape");
      const out = {};
      WANTED.forEach((c) => { const v = Number(t[c.toLowerCase()]); if (v > 0) out[c] = v; });
      return { rates: out, date: j.date || "" };
    } catch (e) { last = e; }
  }
  throw last || new Error("fawaz");
}
async function fromOpenEr(fetchImpl) {
  const j = await getJson(fetchImpl, "https://open.er-api.com/v6/latest/TRY");
  if (!j || j.result !== "success" || !j.rates) throw new Error("shape");
  const out = {};
  WANTED.forEach((c) => { const v = Number(j.rates[c]); if (v > 0) out[c] = v; });
  return { rates: out };
}
// USD/TRY mid of the central bank's buying and selling rate
function parseTcmbUsdTry(xml) {
  const m = String(xml || "").match(/<Currency[^>]*CurrencyCode="USD"[^>]*>([\s\S]*?)<\/Currency>/);
  if (!m) return 0;
  const b = Number((m[1].match(/<ForexBuying>([\d.]+)<\/ForexBuying>/) || [])[1]);
  const s = Number((m[1].match(/<ForexSelling>([\d.]+)<\/ForexSelling>/) || [])[1]);
  return b > 0 && s > 0 ? (b + s) / 2 : 0;
}
async function fromTcmb(fetchImpl) {
  return parseTcmbUsdTry(await getText(fetchImpl, "https://www.tcmb.gov.tr/kurlar/today.xml"));
}

function within(a, b, tol) { return a > 0 && b > 0 && Math.abs(a - b) / b <= tol; }

/*
  Merge one fetch into the stored rates. Returns { store, report }.
   - primary and secondary must agree per currency (3%), else that currency is left out of this run
   - USD/TRY must be within 3% of the central bank (its rate is TRY per USD, ours is USD per TRY)
   - a change above 5% against the stored rate is held and only taken when the next run lands within 1% of it
*/
function mergeRates(prev, primary, secondary, tcmbUsdTry, nowIso) {
  const report = { accepted: [], held: [], dropped: [], tcmb: "unchecked" };
  const store = {
    version: 1,
    fetched_at: prev && prev.fetched_at || "",
    rates: Object.assign({}, prev && prev.rates || {}),
    pending: Object.assign({}, prev && prev.pending || {})
  };
  if (!primary) { report.error = "no primary"; return { store, report }; }
  if (tcmbUsdTry > 0 && primary.USD > 0) {
    if (within(1 / primary.USD, tcmbUsdTry, TCMB_TOL)) report.tcmb = "ok";
    else { report.tcmb = "mismatch"; report.error = "USD/TRY differs from the central bank"; return { store, report }; }
  }
  let touched = false;
  WANTED.forEach((c) => {
    const p = primary[c];
    if (!(p > 0)) { report.dropped.push(c + ": missing"); return; }
    if (secondary && secondary[c] > 0 && !within(p, secondary[c], SOURCE_TOL)) { report.dropped.push(c + ": sources differ"); return; }
    const old = store.rates[c];
    if (old > 0 && Math.abs(p - old) / old > MAX_STEP) {
      const pend = store.pending[c];
      if (pend > 0 && within(p, pend, CONFIRM_TOL)) { store.rates[c] = p; delete store.pending[c]; report.accepted.push(c); touched = true; }
      else { store.pending[c] = p; report.held.push(c); }
      return;
    }
    store.rates[c] = p; delete store.pending[c]; report.accepted.push(c); touched = true;
  });
  if (touched) store.fetched_at = nowIso;
  return { store, report };
}

async function refresh(env, fetchImpl, now) {
  if (!env || !env.RATES) return { ok: false, reason: "no KV binding" };
  const nowIso = new Date(now || Date.now()).toISOString();
  let prev = null;
  try { prev = JSON.parse((await env.RATES.get(KV_KEY)) || "null"); } catch (e) { prev = null; }
  let primary = null, secondary = null, tcmb = 0;
  const errors = [];
  try { primary = (await fromFawaz(fetchImpl)).rates; } catch (e) { errors.push("fawaz: " + e.message); }
  try { secondary = (await fromOpenEr(fetchImpl)).rates; } catch (e) { errors.push("open-er: " + e.message); }
  try { tcmb = await fromTcmb(fetchImpl); } catch (e) { errors.push("tcmb: " + e.message); }
  // one source down: use the other as the primary but then it has no second opinion
  if (!primary && secondary) { primary = secondary; secondary = null; }
  const { store, report } = mergeRates(prev, primary, secondary, tcmb, nowIso);
  store.last_run = { at: nowIso, errors, report };
  await env.RATES.put(KV_KEY, JSON.stringify(store));
  return { ok: !report.error && report.accepted.length > 0, store, report, errors };
}

async function handleRequest(request, env, now) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
    "CDN-Cache-Control": "no-store",
    "X-Robots-Tag": "noindex"
  };
  let store = null;
  try { store = env && env.RATES ? JSON.parse((await env.RATES.get(KV_KEY)) || "null") : null; } catch (e) { store = null; }
  const body = answer(store, request.cf && request.cf.country, request.headers.get("user-agent"), now || Date.now());
  return { status: 200, headers, body: JSON.stringify(body) };
}

module.exports = {
  KV_KEY, MAX_AGE_MS, CURRENCIES, COUNTRY_CURRENCY, WANTED,
  currencyForCountry, answer, mergeRates, parseTcmbUsdTry, refresh, handleRequest, ageOk
};
