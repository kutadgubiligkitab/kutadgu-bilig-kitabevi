"use strict";

/* POST /api/search-miss: the app reports a search that found nothing.
 *
 *   body  {"query": "<the words as typed, up to 200 characters>", "area": "shop" | "reading"}
 *   reply 204 accepted (also when it is then left out), 400/413/415 bad request, 429 too many, 503 not available
 *
 * The database function behind it can only be called with the service key, so this is the one way in. The source is
 * always the app: the caller cannot choose it. Nothing reaches the database before all of these have passed:
 *   1. Workers' rate limiting bindings (wrangler.jsonc): 10 a minute for one caller, 60 a minute together. They are
 *      cheap but counted in each Cloudflare location and only approximate.
 *   2. The same text check as the database: a search that looks like an e-mail address, a telephone number or a password
 *      is dropped here.
 *   3. One Durable Object that counts for the whole world (page-meter.js, SEARCH_LIMITS): 60 a minute, 3000 in 24 hours,
 *      and 100 in 24 hours for one caller. If it does not answer, nothing is recorded.
 *
 * A caller is the network address Cloudflare itself reports (CF-Connecting-IP, never X-Forwarded-For), turned into a
 * keyed hash (HMAC with the secret SEARCH_MISS_KEY). The address itself is never stored, logged or sent on. */

const images = require("../kutadgu-image-storage.js");
const { SEARCH_METER_NAME } = require("./page-meter.js");
const { networkOf } = require("./reading-api.js");

const MAX_BODY = 2048;
const MAX_QUERY = 200;
const MIN_KEY = 32;
const AREAS = new Set(["shop", "reading"]);
const DB_TIMEOUT_MS = 5000;
const METER_TIMEOUT_MS = 3000;

function done(status) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

async function readBounded(request) {
  if (Number(request.headers.get("content-length") || 0) > MAX_BODY) return null;
  if (!request.body || !request.body.getReader) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    size += step.value.byteLength;
    if (size > MAX_BODY) { await reader.cancel(); return null; }
    chunks.push(step.value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  chunks.forEach((chunk) => { all.set(chunk, at); at += chunk.byteLength; });
  return new TextDecoder().decode(all);
}

/** {query, area}, exactly these two, or null. */
function parseInput(text) {
  let body;
  try { body = JSON.parse(text); } catch (err) { return null; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  if (Object.keys(body).sort().join() !== "area,query") return null;
  const query = body.query;
  // \p{Cs} is half a surrogate pair; it and the zero character cannot be stored as text.
  if (typeof query !== "string" || !query.trim() || Array.from(query).length > MAX_QUERY || /[\u0000\p{Cs}]/u.test(query)) return null;
  if (!AREAS.has(body.area)) return null;
  return { query, area: body.area };
}

// The same steps and patterns as record_kutadgu_search_miss (Stage 206): keep the two in step.
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
function looksPrivate(query) {
  const text = query.normalize("NFKC").replace(/\p{Cc}/gu, " ").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  const ascii = text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) & 15));
  if (text.includes("@") || /(password|passwd|parol|secret|token|email)/i.test(text)
    || /(پارول|ئېلېكترونلۇق خەت|ئېلېكتىرونلۇق خەت|تېلېفون|ئادرېس)/.test(text)) return true;
  // nine or more digits is a telephone number, unless the whole text is a book number (ISBN-13)
  return ascii.replace(/[^0-9]/g, "").length >= 9 && !/^97[89][0-9]{10}$/.test(ascii.replace(/[\s-]/g, ""));
}

// The limiters count per network (an IPv6 household or phone holds many addresses), under a keyed hash: without the
// secret, the name cannot be turned back into an address by trying them all.
async function callerKey(request, secret) {
  const network = networkOf(request.headers.get("cf-connecting-ip"));
  const encoder = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode("search-miss:" + network));
  return Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Asks the one counting object. Any failure is "unavailable": the request is then refused, never let through. */
async function meter(env, body) {
  try {
    const ns = env.READING_METER;
    const stub = ns.get(ns.idFromName(SEARCH_METER_NAME));
    const response = await stub.fetch("https://meter.internal/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(METER_TIMEOUT_MS) });
    const reply = response.ok ? await response.json() : null;
    return reply && typeof reply.ok === "boolean" ? reply : { ok: false, scope: "unavailable" };
  } catch (err) {
    return { ok: false, scope: "unavailable" };
  }
}

function serviceRpc(fetchImpl, serviceKey, name, args) {
  return fetchImpl(images.SUPABASE_ORIGIN + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(DB_TIMEOUT_MS)
  });
}

// Only the live site records: a preview Worker must never write into the live list.
function serviceKeyOf(env) {
  return env && images.hostMode(env) === "production" ? env.SUPABASE_SECRET_KEY : "";
}

async function handle(request, env, deps) {
  if (!env || images.hostMode(env) !== "production") return done(404);
  const serviceKey = serviceKeyOf(env);
  const secret = String(env.SEARCH_MISS_KEY || "");
  // Without the keys, both rate limiters and the counting object, nothing is recorded.
  if (!serviceKey || secret.length < MIN_KEY || !env.SEARCH_MISS_CALLER || !env.SEARCH_MISS_ALL || !env.READING_METER) return done(503);
  try {
    // The caller's limit comes first: a refused caller costs no body read, no counting object and no database call.
    const caller = await callerKey(request, secret);
    if (!(await env.SEARCH_MISS_CALLER.limit({ key: caller })).success) return done(429);
    if (!/^application\/json\b/i.test(request.headers.get("content-type") || "")) return done(415);
    const text = await readBounded(request);
    if (text === null) return done(413);
    const input = parseInput(text);
    if (!input) return done(400);
    // dropped without a word, like the database does: nothing of it goes any further
    if (looksPrivate(input.query)) return done(204);
    if (!(await env.SEARCH_MISS_ALL.limit({ key: "all" })).success) return done(429);
    const allowed = await meter(env, { op: "search", caller });
    if (!allowed.ok) return done(allowed.scope === "unavailable" || allowed.scope === "invalid" ? 503 : 429);
    const response = await serviceRpc((deps && deps.fetchImpl) || fetch, serviceKey, "record_kutadgu_search_miss",
      { p_query: input.query, p_area: input.area });
    if (!response.ok) {
      console.warn(JSON.stringify({ event: "search_miss_not_recorded", status: response.status }));
      return done(503);
    }
    return done(204);
  } catch (err) {
    console.warn(JSON.stringify({ event: "search_miss_not_recorded" }));
    return done(503);
  }
}

/** Sends one error to Sentry (SENTRY_DSN), with fixed words only: no search text, no caller, no address. */
async function reportToSentry(env, fetchImpl, part, status) {
  try {
    const dsn = new URL(String(env.SENTRY_DSN || ""));
    const project = /^\/(\d+)$/.exec(dsn.pathname);
    if (dsn.protocol !== "https:" || !dsn.hostname.endsWith(".sentry.io") || !dsn.username || !project) return;
    const id = globalThis.crypto.randomUUID().replace(/-/g, "");
    const event = {
      event_id: id, timestamp: Date.now() / 1000, platform: "javascript", level: "error", logger: "kutadgu-worker",
      environment: "production", message: { formatted: "search-miss hourly cleanup failed" },
      tags: { component: "search-miss", part, status }, fingerprint: ["search-miss-cleanup", part]
    };
    await fetchImpl("https://" + dsn.hostname + "/api/" + project[1] + "/envelope/", {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": "Sentry sentry_version=7, sentry_client=kutadgu-worker/1, sentry_key=" + dsn.username },
      body: [{ event_id: id }, { type: "event" }, event].map((line) => JSON.stringify(line)).join("\n") + "\n",
      signal: AbortSignal.timeout(DB_TIMEOUT_MS)
    });
  } catch (err) { /* the console line below remains */ }
}

/** The hourly job: the database and the counting object remove what is old, with or without any traffic. */
async function sweep(env, deps) {
  const serviceKey = serviceKeyOf(env);
  if (!serviceKey) return { ok: false };
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const failed = [];
  try {
    const response = await serviceRpc(fetchImpl, serviceKey, "purge_kutadgu_search_misses", {});
    if (!response.ok) failed.push(["database", String(response.status)]);
  } catch (err) {
    failed.push(["database", "unreachable"]);
  }
  if (!env.READING_METER || !(await meter(env, { op: "search-purge" })).ok) failed.push(["counter", "unavailable"]);
  for (const [part, status] of failed) {
    console.error(JSON.stringify({ event: "search_miss_cleanup_failed", part, status }));
    await reportToSentry(env, fetchImpl, part, status);
  }
  return { ok: failed.length === 0 };
}

module.exports = { MAX_BODY, MAX_QUERY, looksPrivate, handle, sweep };
