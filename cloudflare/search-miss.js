"use strict";

/* POST /api/search-miss: the app reports a search that found nothing.
 *
 *   body  {"query": "<the words as typed, up to 200 characters>", "area": "shop" | "reading"}
 *   reply 204 accepted (also when the database then leaves it out), 400/413/415 bad request, 429 too many, 503 not available
 *
 * The database function behind it can only be called with the service key, so this is the one way in. The source is
 * always the app: the caller cannot choose it. Each caller is limited by the address Cloudflare itself reports
 * (CF-Connecting-IP, never X-Forwarded-For) with Workers' rate limiting binding, before the database is touched: 10 a
 * minute for one caller and 60 a minute for everyone, counted in each Cloudflare location (the limits are in
 * wrangler.jsonc). The address is only used, scrambled, as the limiter's key: it is not stored and not sent on. */

const images = require("../kutadgu-image-storage.js");
const { networkOf } = require("./reading-api.js");

const MAX_BODY = 2048;
const MAX_QUERY = 200;
const AREAS = new Set(["shop", "reading"]);
const DB_TIMEOUT_MS = 5000;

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

// The limiter counts per network (an IPv6 household or phone holds many addresses), under a scrambled name.
async function callerKey(request) {
  const network = networkOf(request.headers.get("cf-connecting-ip"));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode("search-miss:" + network));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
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
  // Without both limiters nothing is recorded.
  if (!serviceKey || !env.SEARCH_MISS_CALLER || !env.SEARCH_MISS_ALL) return done(503);
  try {
    // The caller's limit comes first: a refused caller costs no body read and no database call.
    if (!(await env.SEARCH_MISS_CALLER.limit({ key: await callerKey(request) })).success) return done(429);
    if (!/^application\/json\b/i.test(request.headers.get("content-type") || "")) return done(415);
    const text = await readBounded(request);
    if (text === null) return done(413);
    const input = parseInput(text);
    if (!input) return done(400);
    // Everyone together, counted only for requests that would reach the database.
    if (!(await env.SEARCH_MISS_ALL.limit({ key: "all" })).success) return done(429);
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

/** The hourly job: the database removes old searches and counts, with or without any traffic. */
async function sweep(env, deps) {
  const serviceKey = serviceKeyOf(env);
  if (!serviceKey) return { ok: false };
  const response = await serviceRpc((deps && deps.fetchImpl) || fetch, serviceKey, "purge_kutadgu_search_misses", {});
  return { ok: response.ok };
}

module.exports = { MAX_BODY, MAX_QUERY, handle, sweep };
