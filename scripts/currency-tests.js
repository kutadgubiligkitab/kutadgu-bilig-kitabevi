"use strict";
const assert = require("assert");
const C = require("../cloudflare/currency.js");

const NOW = Date.parse("2026-12-20T12:00:00Z");
const fresh = (rates) => ({ fetched_at: "2026-12-20T06:00:00Z", rates });
const RATES = { USD: 0.0235, EUR: 0.0201, GBP: 0.0174, CAD: 0.0324, JPY: 3.6, KWD: 0.0072, KZT: 12.1, SEK: 0.22 };

// country -> currency
const cc = C.currencyForCountry;
assert.strictEqual(cc("DE"), "EUR"); assert.strictEqual(cc("BG"), "EUR"); assert.strictEqual(cc("FR"), "EUR");
assert.strictEqual(cc("GB"), "GBP"); assert.strictEqual(cc("SE"), "SEK"); assert.strictEqual(cc("NO"), "NOK"); assert.strictEqual(cc("DK"), "DKK");
assert.strictEqual(cc("CH"), "CHF"); assert.strictEqual(cc("KZ"), "KZT"); assert.strictEqual(cc("KG"), "KGS"); assert.strictEqual(cc("UZ"), "UZS");
assert.strictEqual(cc("US"), "USD"); assert.strictEqual(cc("CA"), "CAD"); assert.strictEqual(cc("AU"), "AUD"); assert.strictEqual(cc("JP"), "JPY");
["SA:SAR", "AE:AED", "QA:QAR", "KW:KWD", "TR:TRY"].forEach((x) => { const [a, b] = x.split(":"); assert.strictEqual(cc(a), b); });
assert.strictEqual(cc("BR"), "TRY"); assert.strictEqual(cc("CN"), "TRY");                  // no listed currency: lira
assert.strictEqual(cc(""), ""); assert.strictEqual(cc("XX"), ""); assert.strictEqual(cc("T1"), ""); assert.strictEqual(cc(undefined), "");

// symbols are not confusable, decimals
assert.notStrictEqual(C.CURRENCIES.USD[0], C.CURRENCIES.CAD[0]);
assert.notStrictEqual(C.CURRENCIES.USD[0], C.CURRENCIES.AUD[0]);
assert.strictEqual(C.CURRENCIES.JPY[0], "JP\u00a5"); assert.strictEqual(C.CURRENCIES.JPY[1], 0); assert.strictEqual(C.CURRENCIES.KWD[1], 3); assert.strictEqual(C.CURRENCIES.EUR[1], 2);
assert.strictEqual(C.CURRENCIES.TRY[0], "\u20ba");

// answers
const ua = "Mozilla/5.0 (iPhone)";
let a = C.answer(fresh(RATES), "DE", ua, NOW);
assert.strictEqual(a.enabled, true); assert.strictEqual(a.local, "EUR"); assert.ok(a.rates.EUR > 0 && a.rates.USD > 0);
a = C.answer(fresh(RATES), "CA", ua, NOW); assert.strictEqual(a.local, "CAD");
a = C.answer(fresh(RATES), "TR", ua, NOW);                                              // Turkey: lira by default, rates for the switch
assert.strictEqual(a.enabled, true); assert.strictEqual(a.local, "TRY"); assert.ok(a.rates.USD > 0 && !a.rates.TRY);
assert.strictEqual(C.answer(fresh(RATES), "TR", "Googlebot", NOW).enabled, false);
assert.strictEqual(C.answer(fresh(RATES), "", ua, NOW).enabled, false);                  // unknown country
assert.strictEqual(C.answer(fresh(RATES), "DE", "Googlebot/2.1", NOW).enabled, false);   // crawlers see lira
assert.strictEqual(C.answer(null, "DE", ua, NOW).enabled, false);
assert.strictEqual(C.answer({ fetched_at: "2026-12-16T11:00:00Z", rates: RATES }, "DE", ua, NOW).enabled, false); // older than 3 days
assert.strictEqual(C.answer({ fetched_at: "2026-12-18T00:00:00Z", rates: RATES }, "DE", ua, NOW).enabled, true);
a = C.answer(fresh(RATES), "BR", ua, NOW);                                              // unlisted: lira, with the switch
assert.strictEqual(a.enabled, true); assert.strictEqual(a.local, "TRY"); assert.deepStrictEqual(Object.keys(a.rates).sort(), ["EUR", "USD"]);
// no rate for the local currency -> USD
a = C.answer(fresh({ USD: 0.0235, EUR: 0.0201 }), "JP", ua, NOW); assert.strictEqual(a.local, "USD");

// merge: first run accepts, small change accepted, big change held then confirmed
const ok = { USD: 0.0235, EUR: 0.0201, GBP: 0.0174 };
let m = C.mergeRates(null, ok, ok, 42.55, "T1");
assert.ok(m.report.accepted.includes("USD") && m.store.rates.USD === 0.0235 && m.store.fetched_at === "T1");
m = C.mergeRates(m.store, { USD: 0.0236 }, { USD: 0.0236 }, 0, "T2");
assert.strictEqual(m.store.rates.USD, 0.0236);
let big = C.mergeRates(m.store, { USD: 0.03 }, { USD: 0.03 }, 0, "T3");
assert.strictEqual(big.store.rates.USD, 0.0236); assert.ok(big.report.held.includes("USD"));
let conf = C.mergeRates(big.store, { USD: 0.0301 }, { USD: 0.0301 }, 0, "T4");
assert.strictEqual(conf.store.rates.USD, 0.0301);
let other = C.mergeRates(big.store, { USD: 0.0237 }, { USD: 0.0237 }, 0, "T4");   // back to normal: pending dropped
assert.strictEqual(other.store.rates.USD, 0.0237); assert.ok(!("USD" in other.store.pending));
// two sources disagree -> that currency is not updated
let dis = C.mergeRates(m.store, { USD: 0.0236, EUR: 0.0201 }, { USD: 0.0236, EUR: 0.025 }, 0, "T5");
assert.ok(dis.report.dropped.some((x) => x.startsWith("EUR"))); assert.strictEqual(dis.store.rates.EUR, 0.0201);
// central bank mismatch: nothing changes
const tc = C.mergeRates(m.store, { USD: 0.0236 }, { USD: 0.0236 }, 60, "T6");
assert.ok(tc.report.error); assert.strictEqual(tc.store.fetched_at, m.store.fetched_at);
assert.strictEqual(C.mergeRates(m.store, null, null, 0, "T7").report.error, "no primary");

// TCMB parse
const xml = '<Tarih_Date><Currency CrossOrder="0" Kod="USD" CurrencyCode="USD"><ForexBuying>42.50</ForexBuying><ForexSelling>42.60</ForexSelling></Currency></Tarih_Date>';
assert.strictEqual(C.parseTcmbUsdTry(xml), 42.55); assert.strictEqual(C.parseTcmbUsdTry("<x/>"), 0);

(async () => {
  // refresh with fake sources and KV
  const kv = { data: {}, async get(k) { return this.data[k] || null; }, async put(k, v) { this.data[k] = v; } };
  const fetchImpl = async (url) => {
    if (/jsdelivr|currency-api\.pages/.test(url)) return { ok: true, json: async () => ({ date: "2026-12-20", try: { usd: 0.0235, eur: 0.0201, gbp: 0.0174, cad: 0.0324, jpy: 3.6, kwd: 0.0072 } }) };
    if (/open\.er-api/.test(url)) return { ok: true, json: async () => ({ result: "success", rates: { USD: 0.0236, EUR: 0.0201, GBP: 0.0174, CAD: 0.0324, JPY: 3.6, KWD: 0.0072 } }) };
    if (/tcmb/.test(url)) return { ok: true, text: async () => xml };
    throw new Error("x");
  };
  const r = await C.refresh({ RATES: kv }, fetchImpl, NOW);
  assert.strictEqual(r.ok, true);
  const stored = JSON.parse(kv.data[C.KV_KEY]);
  assert.strictEqual(stored.rates.USD, 0.0235); assert.strictEqual(stored.fetched_at, "2026-12-20T12:00:00.000Z");
  // the first source down: the second is used alone
  const kv2 = { data: {}, get: kv.get, put: kv.put };
  const r2 = await C.refresh({ RATES: kv2 }, async (u) => { if (/jsdelivr|currency-api\.pages/.test(u)) throw new Error("down"); return fetchImpl(u); }, NOW);
  assert.strictEqual(r2.ok, true); assert.ok(r2.errors.some((e) => /fawaz/.test(e)));
  // all sources down: the old rates stay, nothing is invented
  const before = kv.data[C.KV_KEY];
  const r3 = await C.refresh({ RATES: kv }, async () => { throw new Error("down"); }, NOW + 3600e3);
  assert.strictEqual(r3.ok, false); assert.strictEqual(JSON.parse(kv.data[C.KV_KEY]).rates.USD, JSON.parse(before).rates.USD);
  assert.strictEqual((await C.refresh({}, fetchImpl, NOW)).ok, false);
  // the endpoint is never cached and carries no personal data
  const res = await C.handleRequest({ cf: { country: "DE" }, headers: new Map([["user-agent", "Mozilla"]]) }, { RATES: kv }, NOW);
  assert.match(res.headers["Cache-Control"], /no-store/); assert.match(res.headers["Cache-Control"], /private/);
  assert.strictEqual(JSON.parse(res.body).local, "EUR");
  assert.ok(!/country|DE/.test(res.body));
  console.log("currency tests passed");
})().catch((e) => { console.error(e); process.exit(1); });
