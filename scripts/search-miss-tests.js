#!/usr/bin/env node
"use strict";
// POST /api/search-miss (cloudflare/search-miss.js) through the real dispatcher, with stand-ins for the rate limiting
// bindings and for the database. Nothing leaves this machine.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const dispatch = require(path.join(root, "cloudflare", "preview-dispatch.js"));
const searchMiss = require(path.join(root, "cloudflare", "search-miss.js"));

const URL_LIVE = "https://www.kutadgubilik.com/api/search-miss";

// like Workers' binding: so many for one key (the window never ends inside a test)
function limiter(limit) {
  const counts = new Map();
  const keys = [];
  return { keys, limit: async ({ key }) => { keys.push(key); counts.set(key, (counts.get(key) || 0) + 1); return { success: counts.get(key) <= limit }; } };
}

function world(extra) {
  const calls = [];
  const env = Object.assign({
    KUTADGU_HOST_MODE: "production", SUPABASE_SECRET_KEY: "SERVICE",
    SEARCH_MISS_CALLER: limiter(10), SEARCH_MISS_ALL: limiter(60)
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
  assert.match(w.env.SEARCH_MISS_CALLER.keys[0], /^[0-9a-f]{64}$/, "the limiter gets a scrambled name, never the address");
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

  // --- sixty for everyone together
  w = world();
  let kept = 0;
  for (let i = 1; i <= 70; i += 1) kept += (await w.send({ ip: "192.0.2." + i })).status === 204 ? 1 : 0;
  assert.deepStrictEqual([kept, w.calls.length], [60, 60]);

  // --- anything missing or broken records nothing
  for (const extra of [{ SUPABASE_SECRET_KEY: "" }, { SEARCH_MISS_CALLER: undefined }, { SEARCH_MISS_ALL: undefined },
    { SEARCH_MISS_CALLER: { limit: async () => { throw new Error("down"); } } }]) {
    w = world(extra);
    assert.strictEqual((await w.send()).status, 503);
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

  // --- the hourly job
  w = world();
  assert.deepStrictEqual(await searchMiss.sweep(w.env, { fetchImpl: w.fetchImpl }), { ok: true });
  assert.ok(w.calls[0].url.endsWith("/rest/v1/rpc/purge_kutadgu_search_misses"));
  assert.strictEqual(w.calls[0].init.headers.Authorization, "Bearer SERVICE");
  for (const extra of [{ KUTADGU_HOST_MODE: "preview" }, { SUPABASE_SECRET_KEY: "" }]) {
    w = world(extra);
    assert.deepStrictEqual(await searchMiss.sweep(w.env, { fetchImpl: w.fetchImpl }), { ok: false });
    assert.strictEqual(w.calls.length, 0);
  }
  const worker = fs.readFileSync(path.join(root, "cloudflare", "worker.js"), "utf8");
  assert.ok(worker.indexOf("searchMiss.sweep(") !== -1 && worker.indexOf("searchMiss.sweep(") < worker.indexOf("% 6 !== 0) return;"), "every hourly run clears, not only every sixth");

  // --- the live Worker has both limiters
  const config = JSON.parse(fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));
  assert.deepStrictEqual(config.env.production.ratelimits.map((x) => [x.name, x.simple.limit, x.simple.period]),
    [["SEARCH_MISS_CALLER", 10, 60], ["SEARCH_MISS_ALL", 60, 60]]);

  console.log("search miss tests: PASS");
})().catch((e) => { console.error(e); process.exit(1); });
