"use strict";
// Search: spelling variants, partial words, translator/publisher, one event per search.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Rank = require("../kutadgu-search-rank.js");
const Core = require("../kutadgu-analytics-core.js");

let failed = 0;
function test(name, fn) {
  try { fn(); console.log("ok - " + name); } catch (e) { failed++; console.error("not ok - " + name + "\n" + (e && e.stack || e)); }
}

test("comparison form ignores the same spelling differences as the admin suggestions", () => {
  const k = Rank.searchKey;
  assert.strictEqual(k("يۇسۇپ"), k("يوسۇپ"));
  assert.strictEqual(k("رومى"), k("رۇمى"));
  assert.strictEqual(k("غۇرۇر"), k("غورۇر"));
  assert.strictEqual(k("ئابدۇ"), k("ابدۇ"));
  assert.strictEqual(k("گۈزەل - سەنئەت"), k("گۈزەل-سەنئەت"));
  assert.strictEqual(k("نەشرىيات"), k("نەشرىيات"));
  assert.strictEqual(k("ئۇيغۇر\u200b  تىلى"), k("ئۇيغۇر تىلى"));
  assert.strictEqual(k("ئېلى"), k("ئىلى"));
  assert.ok(Rank.variantMatch("ئېلى", "ەلى"), "ې also still stands in for ە");
  assert.strictEqual(k("ھەسەن"), k("هەسەن"));
  assert.strictEqual(k("كىتاب"), k("ڭىتاب"));
});

test("يۇسۇپ finds the يوسۇپ books and رومى finds رۇمى", () => {
  assert.ok(Rank.variantMatch("بەخت يوسۇپ خاس", "يۇسۇپ"));
  assert.ok(Rank.variantMatch("جالالىدىن رۇمى", "رومى"));
  assert.ok(Rank.scoreHit({ title: "قىسسەئى يوسۇپ", author: "x" }, "يۇسۇپ") > 0);
  assert.ok(Rank.scoreHit({ title: "جالالىدىن رۇمى", author: "x" }, "رومى") > 0);
});

test("a publisher or a translator name finds the book", () => {
  const book = { title: "بىر كىتاب", author: "ئاپتور", translator: "نۇرئالىيە ئابدۇكېرىم", publisher: "شىنجاڭ ياشلار - ئۆسمۈرلەر نەشرىياتى" };
  assert.ok(Rank.scoreHit(book, "ياشلار") > 0);
  assert.ok(Rank.scoreHit(book, "نۇر ئالىيە") > 0);
  assert.ok(Rank.scoreHit(book, "ئابدۇكېرىم نۇرئالىيە") > 0);
  assert.strictEqual(Rank.scoreHit({ title: "باشقا", author: "ئۇ" }, "ياشلار"), 0);
});

test("partial words find books, very short words must start a word, unrelated words find nothing", () => {
  assert.ok(!Rank.variantMatch("ئۈنۈمدار كىشىلەرنىڭ يەتتە ئادىتى", "تەف"));
  assert.ok(Rank.variantMatch("تەفھىمۇل قۇرئان", "تەف"));
  assert.ok(Rank.variantMatch("سۆيگۈم ۋە غورۇرۇم", "غۇرۇر"));
  assert.ok(Rank.variantMatch("ئوكسىگىن قوللىنىشچان", "ئۆك"));
  assert.ok(!Rank.variantMatch("ئوكسىگىن", "تىبا"));
  assert.ok(Rank.variantMatch("بودەك مۈشۈك دېڭىز بويىدا", "دېڭىز بويىدا"));
  assert.ok(!Rank.variantMatch("كىتاب", ""));
});

test("exact matches rank before variant and partial matches", () => {
  const exact = { title: "يۇسۇپ ۋە زۇلەيخا", author: "a" };
  const variant = { title: "قىسسەئى يوسۇپ", author: "b" };
  const authorVariant = { title: "باشقا كىتاب", author: "يوسۇپ خاس ھاجىپ" };
  const rows = Rank.rankHits([authorVariant, variant, exact], "يۇسۇپ");
  assert.strictEqual(rows[0], exact);
  assert.strictEqual(rows[1], variant);
  assert.strictEqual(rows[2], authorVariant);
});

test("a search with no results is one event, not two", () => {
  const zero = Core.searchEvents("يوق كىتاب", 0);
  assert.deepStrictEqual(zero.map((e) => e.name), ["search"]);
  assert.strictEqual(zero[0].data.results, 0);
  assert.deepStrictEqual(Core.searchEvents("بار", 5).map((e) => e.name), ["search"]);
});

test("half-typed words are not logged: only the last word after a pause, or at once on submit", () => {
  const sent = [];
  let t = 1000;
  const timers = [];
  const realSet = global.setTimeout, realClear = global.clearTimeout;
  global.setTimeout = (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length; };
  global.clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1].live = false; };
  try {
    const log = Core.createSearchLogger((q, n) => sent.push([q, n]), { now: () => t });
    ["ت", "تە", "تەج", "تەجۋ"].forEach((q) => log.record(q, 0, false));
    assert.deepStrictEqual(sent, []);
    const live = timers.filter((x) => x.live);
    assert.strictEqual(live.length, 1);
    assert.strictEqual(live[0].ms, 1500);
    live[0].fn();
    assert.deepStrictEqual(sent, [["تەجۋ", 0]]);
    // the same words sent by the pause timer again are not logged twice
    t += 5000;
    log.record("تەجۋ", 0, false);
    log.flush();
    assert.strictEqual(sent.length, 1);
    // a different search on submit is logged at once
    log.record("تەجۋىد", 3, true);
    assert.deepStrictEqual(sent[1], ["تەجۋىد", 3]);
    // the same search a minute later counts again
    t += 61000;
    log.record("تەجۋىد", 3, true);
    assert.strictEqual(sent.length, 3);
    // flush (page hide) sends the waiting one
    log.record("ئاخىرقى", 1, false);
    log.flush();
    assert.deepStrictEqual(sent[3], ["ئاخىرقى", 1]);
    // sensitive and empty queries are never logged
    log.record("", 0, true);
    log.record("test@example.com", 0, true);
    assert.strictEqual(sent.length, 4);
  } finally { global.setTimeout = realSet; global.clearTimeout = realClear; }
});

test("the storefront and the catalog pages log through the pause logger", () => {
  const shop = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");
  assert.match(shop, /createSearchLogger/);
  assert.match(shop, /markSearchSubmitted\(\);run\(false\)/);
  const kt = fs.readFileSync(path.join(__dirname, "../kt-catalog.js"), "utf8");
  assert.match(kt, /createSearchLogger/);
  assert.doesNotMatch(kt, /zero_result_search/);
});

test("the admin zero-search list still reads one event per search (old double rows are ignored)", () => {
  const sql = fs.readFileSync(path.join(__dirname, "../STAGE116_ADMIN_ANALYTICS_LISTS.sql"), "utf8");
  assert.match(sql, /event_name = 'search'/);
  assert.match(sql, /v_has_search/);
});

test("the database migration keeps the old match and adds variants, translator and publisher", () => {
  const sql = fs.readFileSync(path.join(__dirname, "../STAGE152_SEARCH_VARIANTS.sql"), "utf8");
  assert.match(sql, /kutadgu_search_key/);
  assert.match(sql, /kutadgu_search_match/);
  assert.match(sql, /b\.translator, b\.publisher/);
  assert.match(sql, /ILIKE '%' \|\| v_search \|\| '%'/);
  assert.doesNotMatch(sql, /\b(UPDATE|DELETE|INSERT)\s+(INTO\s+)?public\.books/i);
  assert.ok(fs.existsSync(path.join(__dirname, "../STAGE152_SEARCH_VARIANTS_ROLLBACK.sql")));
});

if (failed) { console.error(failed + " failed"); process.exit(1); }
console.log("search variants tests passed");
