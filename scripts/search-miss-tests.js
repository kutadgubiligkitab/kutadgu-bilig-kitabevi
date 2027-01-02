#!/usr/bin/env node
"use strict";
// POST /api/search-miss (cloudflare/search-miss.js) through the real dispatcher and the real counting class
// (page-meter.js), with stand-ins for the rate limiting bindings, the Durable Object storage, the database and Sentry.
// Nothing leaves this machine.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const dispatch = require(path.join(root, "cloudflare", "preview-dispatch.js"));
const searchMiss = require(path.join(root, "cloudflare", "search-miss.js"));
const meterModule = require(path.join(root, "cloudflare", "page-meter.js"));
const vectors = require(path.join(__dirname, "fixtures", "search-miss-privacy.json"));
const crypto = require("crypto");

const SECRET = "k".repeat(40);
const DSN = "https://publickey@o1.ingest.de.sentry.io/77";

const URL_LIVE = "https://www.kutadgubilik.com/api/search-miss";

// like Workers' binding: so many for one key (the window never ends inside a test)
function limiter(limit) {
  const counts = new Map();
  const keys = [];
  return { keys, limit: async ({ key }) => { keys.push(key); counts.set(key, (counts.get(key) || 0) + 1); return { success: counts.get(key) <= limit }; } };
}

// the real class, one instance per name, on a Map instead of the Durable Object's storage
function meterNamespace() {
  const objects = new Map();
  return {
    idFromName: (name) => name,
    get(name) {
      if (!objects.has(name)) {
        const data = new Map();
        const storage = { get: async (k) => data.get(k), put: async (k, v) => { data.set(k, v); }, delete: async (k) => data.delete(k) };
        objects.set(name, { data, meter: new meterModule.ReadingMeter({ storage }) });
      }
      return { fetch: (url, init) => objects.get(name).meter.fetch(new Request(url, init)) };
    },
    objects,
    hits: () => (objects.has(meterModule.SEARCH_METER_NAME) && objects.get(meterModule.SEARCH_METER_NAME).data.get("m")) || []
  };
}

function world(extra) {
  const calls = [];
  const env = Object.assign({
    KUTADGU_HOST_MODE: "production", SUPABASE_SECRET_KEY: "SERVICE", SEARCH_MISS_KEY: SECRET, SENTRY_DSN: DSN,
    SEARCH_MISS_CALLER: limiter(10), SEARCH_MISS_ALL: limiter(60), READING_METER: meterNamespace()
  }, extra);
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), init }); return new Response(null, { status: 204 }); };
  async function send(options) {
    const o = Object.assign({ body: { query: "تېپىلمىغان كىتاب", area: "shop" }, type: "application/json", ip: "203.0.113.5", method: "POST", url: URL_LIVE }, options);
    const headers = Object.assign({}, o.headers);
    if (o.type) headers["content-type"] = o.type;
    if (o.ip) headers["cf-connecting-ip"] = o.ip;
    const init = { method: o.method, headers };
    if (o.method === "POST") init.body = typeof o.body === "string" ? o.body : JSON.stringify(o.body);
    return dispatch.dispatch(new Request(o.url, init), o.env || env, { fetchImpl: o.fetchImpl || fetchImpl });
  }
  return { env, calls, send, fetchImpl };
}

// many Cloudflare locations: their own limiters never say no, so only the counting object is left
const everywhere = () => ({ SEARCH_MISS_CALLER: limiter(1e9), SEARCH_MISS_ALL: limiter(1e9) });

(async () => {
  // --- an accepted search reaches the database once, with the service key and nothing about the caller
  let w = world();
  let r = await w.send();
  assert.deepStrictEqual([r.status, r.headers.get("cache-control"), await r.text()], [204, "no-store", ""]);
  assert.strictEqual(r.headers.get("access-control-allow-origin"), null, "other websites get no permission to post");
  assert.strictEqual(w.calls.length, 1);
  assert.ok(w.calls[0].url.endsWith("/rest/v1/rpc/record_kutadgu_search_miss"));
  assert.deepStrictEqual([w.calls[0].init.headers.apikey, w.calls[0].init.headers.Authorization], ["SERVICE", "Bearer SERVICE"]);
  assert.deepStrictEqual(JSON.parse(w.calls[0].init.body), { p_query: "تېپىلمىغان كىتاب", p_area: "shop" });
  assert.doesNotMatch(JSON.stringify(w.calls[0]), /203\.0\.113/);
  const expected = crypto.createHmac("sha256", SECRET).update("search-miss:203.0.113.5").digest("hex").slice(0, 32);
  assert.strictEqual(w.env.SEARCH_MISS_CALLER.keys[0], expected, "the limiters get a keyed hash (HMAC), never the address");
  assert.notStrictEqual(expected, crypto.createHash("sha256").update("search-miss:203.0.113.5").digest("hex").slice(0, 32));
  assert.deepStrictEqual(w.env.READING_METER.hits().map((hit) => hit[1]), [expected], "the counting object keeps the same hash and no address");
  const other = world({ SEARCH_MISS_KEY: "z".repeat(40) });
  await other.send();
  assert.notStrictEqual(other.env.SEARCH_MISS_CALLER.keys[0], expected, "another secret gives another name");
  assert.strictEqual((await w.send({ body: { query: "a", area: "reading" } })).status, 204);

  // --- strict input: nothing else reaches the database
  const bad = [
    [{ body: { query: "a", area: "shop", source: "web" } }, 400], [{ body: { query: "a", area: "shop", p_source: "web" } }, 400],
    [{ body: { query: "a" } }, 400], [{ body: { query: "a", area: "forum" } }, 400], [{ body: { query: "   ", area: "shop" } }, 400],
    [{ body: { query: "a".repeat(201), area: "shop" } }, 400], [{ body: { query: 5, area: "shop" } }, 400],
    [{ body: { query: ["a"], area: "shop" } }, 400], [{ body: { query: "a\u0000b", area: "shop" } }, 400],
    [{ body: "{\"query\":\"\\ud800\",\"area\":\"shop\"}" }, 400], [{ body: "[]" }, 400], [{ body: "null" }, 400], [{ body: "not json" }, 400],
    [{ type: "text/plain" }, 415], [{ type: "" }, 415], [{ body: JSON.stringify({ query: "a", area: "shop" }) + " ".repeat(searchMiss.MAX_BODY) }, 413]
  ];
  for (const [options, status] of bad) {
    w = world();
    assert.strictEqual((await w.send(options)).status, status, JSON.stringify(options).slice(0, 80));
    assert.strictEqual(w.calls.length, 0);
    assert.strictEqual(w.env.SEARCH_MISS_ALL.keys.length, 0, "a refused request does not use up everyone's share");
  }
  w = world();
  assert.strictEqual((await w.send({ body: { query: "ﺏ".repeat(199) + "😀", area: "shop" } })).status, 204, "200 characters, counted as characters");
  for (const method of ["GET", "PUT", "OPTIONS"]) assert.strictEqual((await w.send({ method })).status, 405, method);

  // --- ten for one caller; X-Forwarded-For changes nothing; refused before the database
  w = world();
  const seen = [];
  for (let i = 0; i < 13; i += 1) seen.push((await w.send({ headers: { "x-forwarded-for": "10.0.0." + i } })).status);
  assert.deepStrictEqual(seen, [204, 204, 204, 204, 204, 204, 204, 204, 204, 204, 429, 429, 429]);
  assert.strictEqual(w.calls.length, 10);
  assert.strictEqual(new Set(w.env.SEARCH_MISS_CALLER.keys).size, 1, "X-Forwarded-For is ignored");
  assert.strictEqual((await w.send({ ip: "203.0.113.6" })).status, 204, "another caller is not held back");
  // without Cloudflare's address, whatever X-Forwarded-For says, all share one name
  w = world();
  await w.send({ ip: "", headers: { "x-forwarded-for": "10.1.1.1" } });
  await w.send({ ip: "", headers: { "x-forwarded-for": "10.2.2.2" } });
  assert.strictEqual(new Set(w.env.SEARCH_MISS_CALLER.keys).size, 1);
  // one IPv6 household is one caller
  w = world();
  await w.send({ ip: "2001:db8:1:2::1" });
  await w.send({ ip: "2001:db8:1:2:ffff:ffff:ffff:ffff" });
  await w.send({ ip: "2001:db8:1:3::1" });
  assert.deepStrictEqual([new Set(w.env.SEARCH_MISS_CALLER.keys).size, w.env.SEARCH_MISS_CALLER.keys[0] === w.env.SEARCH_MISS_CALLER.keys[1]], [2, true]);

  // --- each location's limiter: sixty together
  w = world({ READING_METER: meterNamespace() });
  let kept = 0;
  for (let i = 1; i <= 70; i += 1) kept += (await w.send({ ip: "192.0.2." + i })).status === 204 ? 1 : 0;
  assert.deepStrictEqual([kept, w.calls.length], [60, 60]);

  // --- the counting object holds for the whole world, before any database call
  const realNow = Date.now;
  let clock = Date.UTC(2027, 0, 2, 12, 0, 0);
  Date.now = () => clock;
  try {
    w = world(everywhere());
    const statuses = [];
    for (let i = 1; i <= 75; i += 1) statuses.push((await w.send({ ip: "192.0.2." + i })).status);
    assert.deepStrictEqual([statuses.filter((x) => x === 204).length, statuses.filter((x) => x === 429).length, w.calls.length], [60, 15, 60], "60 a minute for everyone");
    assert.strictEqual(w.env.READING_METER.hits().length, 60, "a refused search is not counted");
    clock += 60001;
    assert.strictEqual((await w.send({ ip: "192.0.2.200" })).status, 204, "the next minute");

    // one caller: 100 in 24 hours, and the others still get through
    w = world(everywhere());
    let mine = 0;
    for (let i = 0; i < 130; i += 1) { clock += 61000; mine += (await w.send()).status === 204 ? 1 : 0; }
    assert.deepStrictEqual([mine, w.calls.length], [100, 100], "100 a day for one caller");
    assert.strictEqual((await w.send({ ip: "203.0.113.99" })).status, 204);
    clock += 86400000;
    assert.strictEqual((await w.send()).status, 204, "a day later the same caller records again");

    // everyone: 3000 in 24 hours
    w = world(everywhere());
    let all = 0;
    for (let i = 0; i < 3100; i += 1) {
      if (i % 50 === 0) clock += 61000;
      all += (await w.send({ ip: "10." + (i >> 8) + "." + (i & 255) + ".1" })).status === 204 ? 1 : 0;
    }
    assert.deepStrictEqual([all, w.calls.length], [3000, 3000], "3000 a day for everyone");
    assert.ok(JSON.stringify(w.env.READING_METER.hits()).length < 200000, "what the object stores stays small");

    // the hourly job empties it, with no traffic
    clock += 86400000 + 1;
    assert.deepStrictEqual(await searchMiss.sweep(w.env, { fetchImpl: w.fetchImpl }), { ok: true });
    assert.strictEqual(w.env.READING_METER.objects.get(meterModule.SEARCH_METER_NAME).data.has("m"), false);
  } finally {
    Date.now = realNow;
  }
  assert.strictEqual(meterModule.takeSearch([[1000, "a"]], { caller: "a", now: 1000 + 86400000 }).state.length, 1, "a hit leaves after exactly a day");
  assert.strictEqual((await meterNamespace().get("x").fetch("https://meter.internal/search", { method: "POST", body: JSON.stringify({ op: "search", caller: "203.0.113.5" }) })).status, 400);

  // --- the counting object unavailable, or anything missing: closed, and no database call
  const broken = (fetchFn) => ({ idFromName: (n) => n, get: () => ({ fetch: fetchFn }) });
  for (const extra of [{ SUPABASE_SECRET_KEY: "" }, { SEARCH_MISS_KEY: undefined }, { SEARCH_MISS_KEY: "short" },
    { SEARCH_MISS_CALLER: undefined }, { SEARCH_MISS_ALL: undefined }, { READING_METER: undefined },
    { SEARCH_MISS_CALLER: { limit: async () => { throw new Error("down"); } } },
    { READING_METER: broken(async () => { throw new Error("down"); }) },
    { READING_METER: broken(async () => new Response("no", { status: 500 })) },
    { READING_METER: broken(async () => new Response("not json")) },
    { READING_METER: broken(async () => Response.json({})) }]) {
    w = world(extra);
    assert.strictEqual((await w.send()).status, 503, JSON.stringify(Object.keys(extra)));
    assert.strictEqual(w.calls.length, 0);
  }
  w = world();
  assert.strictEqual((await w.send({ fetchImpl: async () => new Response("{}", { status: 404 }) })).status, 503, "the database says no");
  assert.strictEqual((await w.send({ fetchImpl: async () => { throw new Error("timeout"); } })).status, 503);
  // only the live site records
  w = world({ KUTADGU_HOST_MODE: "preview" });
  assert.strictEqual((await w.send({ url: "https://example.workers.dev/api/search-miss" })).status, 404);
  assert.strictEqual(w.calls.length, 0);
  w = world();
  assert.strictEqual((await w.send({ url: "https://example.com/api/search-miss" })).status, 421, "not through another host name");
  assert.strictEqual(w.calls.length, 0);

  // --- look-alike characters (NFKC): the same list as the database test; private text goes nowhere
  for (const query of vectors.private) {
    assert.strictEqual(searchMiss.looksPrivate(query), true, "private: " + query);
    w = world();
    assert.strictEqual((await w.send({ body: { query, area: "shop" } })).status, 204);
    assert.deepStrictEqual([w.calls.length, w.env.READING_METER.hits().length], [0, 0], "sent nowhere: " + query);
  }
  for (const query of vectors.ordinary) {
    assert.strictEqual(searchMiss.looksPrivate(query), false, "ordinary: " + query);
    w = world();
    assert.strictEqual((await w.send({ body: { query, area: "shop" } })).status, 204);
    assert.strictEqual(w.calls.length, 1, query);
  }

  // --- the hourly job
  w = world();
  assert.deepStrictEqual(await searchMiss.sweep(w.env, { fetchImpl: w.fetchImpl }), { ok: true });
  assert.deepStrictEqual(w.calls.map((c) => c.url.split("/rest/v1/rpc/")[1]), ["purge_kutadgu_search_misses"], "nothing is reported when all is well");
  assert.strictEqual(w.calls[0].init.headers.Authorization, "Bearer SERVICE");
  for (const extra of [{ KUTADGU_HOST_MODE: "preview" }, { SUPABASE_SECRET_KEY: "" }]) {
    w = world(extra);
    assert.deepStrictEqual(await searchMiss.sweep(w.env, { fetchImpl: w.fetchImpl }), { ok: false });
    assert.strictEqual(w.calls.length, 0);
  }
  // a failed clean-up is reported to Sentry, with fixed words only
  const failing = async (database, extra) => {
    const x = world(extra);
    const sent = [];
    const result = await searchMiss.sweep(x.env, { fetchImpl: async (url, init) => {
      sent.push({ url: String(url), init });
      if (String(url).includes("sentry.io")) return new Response("{}");
      return database();
    } });
    return { result, reports: sent.filter((c) => !c.url.includes("/rest/v1/")) };
  };
  let f = await failing(async () => new Response('{"message":"secret words 203.0.113.5"}', { status: 500 }));
  assert.deepStrictEqual([f.result.ok, f.reports.length, f.reports[0].url], [false, 1, "https://o1.ingest.de.sentry.io/api/77/envelope/"]);
  assert.match(f.reports[0].init.headers["X-Sentry-Auth"], /sentry_key=publickey$/);
  const lines = f.reports[0].init.body.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepStrictEqual([lines[1], lines[2].message, lines[2].tags, lines[2].user, lines[2].request],
    [{ type: "event" }, { formatted: "search-miss hourly cleanup failed" }, { component: "search-miss", part: "database", status: "500" }, undefined, undefined]);
  assert.doesNotMatch(f.reports[0].init.body, /secret words|203\.0\.113|SERVICE/);
  f = await failing(async () => { throw new Error("secret words"); }, { READING_METER: broken(async () => { throw new Error("down"); }) });
  assert.deepStrictEqual(f.reports.map((c) => JSON.parse(c.init.body.trim().split("\n")[2]).tags.part), ["database", "counter"]);
  assert.doesNotMatch(f.reports.map((c) => c.init.body).join(), /secret words/);
  for (const dsn of ["", "nonsense", "http://k@o1.ingest.sentry.io/1", "https://k@example.com/1", "https://o1.ingest.sentry.io/1"]) {
    f = await failing(async () => new Response("", { status: 500 }), { SENTRY_DSN: dsn });
    assert.deepStrictEqual([f.result.ok, f.reports.length], [false, 0], dsn);
  }
  const worker = fs.readFileSync(path.join(root, "cloudflare", "worker.js"), "utf8");
  assert.ok(worker.indexOf("searchMiss.sweep(") !== -1 && worker.indexOf("searchMiss.sweep(") < worker.indexOf("% 6 !== 0) return;"), "every hourly run clears, not only every sixth");

  // --- the live Worker has both limiters
  const config = JSON.parse(fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));
  assert.deepStrictEqual(config.env.production.ratelimits.map((x) => [x.name, x.simple.limit, x.simple.period]),
    [["SEARCH_MISS_CALLER", 10, 60], ["SEARCH_MISS_ALL", 60, 60]]);
  // the counting object is another object of the reading meter's class: no new Durable Object migration, so a release
  // can still be rolled back
  assert.deepStrictEqual(config.env.production.migrations, [{ tag: "reading-meter-v1", new_sqlite_classes: ["ReadingMeter"] }]);
  assert.match(config.env.production.vars.SENTRY_DSN, /^https:\/\/[0-9a-f]+@o\d+\.ingest\.de\.sentry\.io\/\d+$/);
  assert.strictEqual(config.env.production.vars.SEARCH_MISS_KEY, undefined, "the key is a secret, never in the repository");

  console.log("search miss tests: PASS");
})().catch((e) => { console.error(e); process.exit(1); });
