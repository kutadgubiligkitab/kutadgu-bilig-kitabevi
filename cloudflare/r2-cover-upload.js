"use strict";

const images = require("../kutadgu-image-storage.js");
const variants = require("../kutadgu-cover-variants.js");

const MAX_BYTES = 50 * 1024 * 1024;
const HERO_MAX_BYTES = 5 * 1024 * 1024;
const HERO_KEY_RE = /^book-covers\/hero\/store-slides\/slot-[123]-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpg|jpeg|png|webp)$/i;
const SERIES_DRAFT_KEY_RE = /^book-covers\/series-new\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/part-[1-9][0-9]{0,2}-[A-Za-z0-9._-]+\.(?:webp|jpe?g|png)$/i;
const IMAGE_TYPES = Object.freeze({
  "image/webp": ".webp",
  "image/jpeg": ".jpg",
  "image/png": ".png"
});

const CANONICAL_COVER_ORIGIN = "https://www.kutadgubilik.com";
// The reading edit window's covers (reading-cover-edit.js) are decoded, written again and recorded by that endpoint alone.
// Nothing sent here may write in such a folder, whether as the file itself or as a rendition of it.
const RESERVED_KEY_RE = /(?:^|\/)reading-edit(?:\/|$)/i;

function uploadEnabled(env) {
  return String((env && env.KUTADGU_R2_UPLOAD_ENABLED) || "") === "true";
}

function requestHost(request) {
  try {
    return String(new URL(request.url).hostname || "")
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/^\[|\]$/g, "");
  } catch (err) {
    return "";
  }
}

function productionUpload(request, env) {
  if (images.hostMode(env) !== "production" || !uploadEnabled(env)) return false;
  const host = requestHost(request);
  return host === "www.kutadgubilik.com" || host === "kutadgubilik.com";
}

function canonicalCoverUrl(key) {
  const path = images.privateReadPath(key);
  if (!path) return "";
  return CANONICAL_COVER_ORIGIN + path;
}

function staffOwnedKey(key, userId) {
  const id = String(userId || "").trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return false;
  return String(key || "").toLowerCase().indexOf("book-covers/staff/" + id + "/") === 0;
}

function overwriteEnabled(env) {
  return String((env && env.KUTADGU_R2_OVERWRITE) || "") === "true";
}

function bearerToken(request) {
  const header = String(request.headers.get("authorization") || "");
  const match = header.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : "";
}

function decodeJwtPayload(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  const body = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  const padded = body + "=".repeat((4 - (body.length % 4)) % 4);
  try {
    const json = typeof Buffer !== "undefined"
      ? Buffer.from(padded, "base64").toString("utf8")
      : atob(padded);
    const payload = JSON.parse(json);
    return payload && typeof payload === "object" ? payload : null;
  } catch (err) {
    return null;
  }
}

function isHeroObjectKey(raw) {
  return HERO_KEY_RE.test(String(raw || ""));
}

function isSeriesDraftKey(raw) {
  return SERIES_DRAFT_KEY_RE.test(String(raw || "").trim());
}

function objectByteLimit(key) {
  return isHeroObjectKey(key) ? HERO_MAX_BYTES : MAX_BYTES;
}

function safeObjectKey(raw, contentType) {
  const key = String(raw || "").trim().replace(/^\/+/, "");
  if (!key || key.length > 512) return "";
  if (key.indexOf("..") !== -1 || key.indexOf("\\") !== -1) return "";
  if (!/^book-covers\/[A-Za-z0-9._/-]+$/.test(key)) return "";
  if (RESERVED_KEY_RE.test(key)) return "";
  const expected = IMAGE_TYPES[String(contentType || "").toLowerCase()];
  if (!expected) return "";
  const lower = key.toLowerCase();
  if (expected === ".jpg" && !/\.(?:jpg|jpeg)$/.test(lower)) return "";
  if (expected !== ".jpg" && !lower.endsWith(expected)) return "";
  return key;
}

function jsonResponse(status, payload, env, extra) {
  const headers = new Headers(extra || {});
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return { status, headers, body: JSON.stringify(payload) };
}

async function readJson(response) {
  if (!response || typeof response.json !== "function") return null;
  try {
    return await response.json();
  } catch (err) {
    return null;
  }
}

async function rpcFlag(fetchImpl, token, name) {
  const response = await fetchImpl(images.SUPABASE_ORIGIN + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: {
      apikey: images.SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: "{}"
  });
  if (!response || !response.ok) return false;
  return (await readJson(response)) === true;
}

async function handleR2CoverUpload(request, env, deps) {
  const sourceEnv = env || {};
  if (!productionUpload(request, sourceEnv)) {
    return {
      status: 404,
      headers: new Headers({
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store"
      }),
      body: "not found"
    };
  }
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "POST") {
    return jsonResponse(405, { ok: false, error: "method_not_allowed" });
  }
  const token = bearerToken(request);
  if (!token) return jsonResponse(401, { ok: false, error: "auth_required" });
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const userResponse = await fetchImpl(images.SUPABASE_ORIGIN + "/auth/v1/user", {
    method: "GET",
    headers: {
      apikey: images.SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + token
    }
  });
  if (!userResponse || !userResponse.ok) {
    return jsonResponse(401, { ok: false, error: "auth_required" });
  }
  const user = await readJson(userResponse);
  const userId = String(user && user.id || "");
  if (!userId) return jsonResponse(401, { ok: false, error: "auth_required" });
  const payload = decodeJwtPayload(token);
  const aal = String((payload && payload.aal) || "").toLowerCase();
  if (aal !== "aal2") return jsonResponse(403, { ok: false, error: "aal2_required" });
  const isAdmin = await rpcFlag(fetchImpl, token, "is_kutadgu_admin");
  const isStaff = isAdmin ? false : await rpcFlag(fetchImpl, token, "is_kutadgu_book_staff");
  if (!isAdmin && !isStaff) return jsonResponse(403, { ok: false, error: "admin_required" });
  const bucket = sourceEnv.COVERS;
  if (!bucket || typeof bucket.put !== "function" || typeof bucket.head !== "function") {
    return jsonResponse(503, { ok: false, error: "r2_unbound" });
  }
  const contentType = String(request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const key = safeObjectKey(request.headers.get("x-kutadgu-object-key"), contentType);
  if (!key) return jsonResponse(400, { ok: false, error: "invalid_object" });
  if (RESERVED_KEY_RE.test(String(request.headers.get("x-kutadgu-source-key") || "").trim())) {
    return jsonResponse(400, { ok: false, error: "invalid_object" });
  }
  if (key.indexOf("book-covers/hero/") === 0 && !isHeroObjectKey(key)) {
    return jsonResponse(400, { ok: false, error: "invalid_object" });
  }
  if (!isAdmin && !staffOwnedKey(key, userId)) {
    return jsonResponse(403, { ok: false, error: "admin_required" });
  }
  if (!isAdmin && isHeroObjectKey(key)) {
    return jsonResponse(403, { ok: false, error: "admin_required" });
  }
  const limit = objectByteLimit(key);
  const declared = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > limit) {
    return jsonResponse(413, { ok: false, error: "too_large" });
  }
  const bytes = await request.arrayBuffer();
  if (!bytes || bytes.byteLength < 1 || bytes.byteLength > limit) {
    return jsonResponse(413, { ok: false, error: "too_large" });
  }
  const existing = await bucket.head(key);
  if (existing && !overwriteEnabled(sourceEnv)) {
    return jsonResponse(409, { ok: false, error: "exists" });
  }
  await bucket.put(key, bytes, {
    httpMetadata: {
      contentType,
      cacheControl: "public, max-age=31536000, immutable"
    }
  });
  const url = canonicalCoverUrl(key);
  if (!url) return jsonResponse(400, { ok: false, error: "invalid_object" });
  const declaredSource = String(request.headers.get("x-kutadgu-source-key") || "");
  if (!declaredSource) return jsonResponse(201, { ok: true, key, url });
  let published = false;
  try {
    const result = await variants.publishStoredAvailability(bucket, {
      sourceKey: declaredSource,
      sourceWidth: request.headers.get("x-kutadgu-source-width"),
      sourceHeight: request.headers.get("x-kutadgu-source-height"),
      variantKey: key,
      bytes: bytes.byteLength,
      budgetMs: 2000
    });
    published = !!(result && result.published);
  } catch (err) {
    published = false;
  }
  return jsonResponse(201, { ok: true, key, url, availability: published ? "published" : "unpublished" });
}

async function heroReferenced(fetchImpl, token, key) {
  const url = canonicalCoverUrl(key);
  const filter = "or=(object_path.eq." + encodeURIComponent(key) + ",image_url.eq." + encodeURIComponent(url) + ")";
  const response = await fetchImpl(images.SUPABASE_ORIGIN + "/rest/v1/store_hero_store_slides?select=id&" + filter, {
    method: "GET",
    headers: {
      apikey: images.SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + token,
      Accept: "application/json"
    }
  });
  if (!response || !response.ok) return null;
  const rows = await readJson(response);
  if (!Array.isArray(rows)) return null;
  return rows.length > 0;
}

async function handleR2HeroDelete(request, env, deps) {
  const sourceEnv = env || {};
  if (!productionUpload(request, sourceEnv)) {
    return {
      status: 404,
      headers: new Headers({
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store"
      }),
      body: "not found"
    };
  }
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "POST") return jsonResponse(405, { ok: false, error: "method_not_allowed" });
  const token = bearerToken(request);
  if (!token) return jsonResponse(401, { ok: false, error: "auth_required" });
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const userResponse = await fetchImpl(images.SUPABASE_ORIGIN + "/auth/v1/user", {
    method: "GET",
    headers: {
      apikey: images.SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + token
    }
  });
  if (!userResponse || !userResponse.ok) return jsonResponse(401, { ok: false, error: "auth_required" });
  const user = await readJson(userResponse);
  if (!user || !user.id) return jsonResponse(401, { ok: false, error: "auth_required" });
  const payload = decodeJwtPayload(token);
  const aal = String((payload && payload.aal) || "").toLowerCase();
  if (aal !== "aal2") return jsonResponse(403, { ok: false, error: "aal2_required" });
  const isAdmin = await rpcFlag(fetchImpl, token, "is_kutadgu_admin");
  if (!isAdmin) return jsonResponse(403, { ok: false, error: "admin_required" });
  const key = String(request.headers.get("x-kutadgu-object-key") || "").trim().replace(/^\/+/, "");
  if (!isHeroObjectKey(key)) return jsonResponse(400, { ok: false, error: "invalid_object" });
  const bucket = sourceEnv.COVERS;
  if (!bucket || typeof bucket.delete !== "function") {
    return jsonResponse(503, { ok: false, error: "r2_unbound" });
  }
  const referenced = await heroReferenced(fetchImpl, token, key);
  if (referenced === null) return jsonResponse(503, { ok: false, error: "reference_check_failed" });
  if (referenced) return jsonResponse(409, { ok: false, error: "still_referenced" });
  await bucket.delete(key);
  return jsonResponse(200, { ok: true, key });
}

async function seriesCoverReferenced(fetchImpl, token, key) {
  const url = canonicalCoverUrl(key);
  if (!url) return null;
  const response = await fetchImpl(images.SUPABASE_ORIGIN + "/rest/v1/rpc/series_draft_cover_is_referenced", {
    method: "POST",
    headers: {
      apikey: images.SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ p_image_url: url })
  });
  if (!response || !response.ok) return null;
  const body = await readJson(response);
  if (typeof body !== "boolean") return null;
  return body;
}

async function handleR2SeriesCoverDelete(request, env, deps) {
  const sourceEnv = env || {};
  if (!productionUpload(request, sourceEnv)) {
    return {
      status: 404,
      headers: new Headers({
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store"
      }),
      body: "not found"
    };
  }
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "POST") return jsonResponse(405, { ok: false, error: "method_not_allowed" });
  const token = bearerToken(request);
  if (!token) return jsonResponse(401, { ok: false, error: "auth_required" });
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const userResponse = await fetchImpl(images.SUPABASE_ORIGIN + "/auth/v1/user", {
    method: "GET",
    headers: {
      apikey: images.SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + token
    }
  });
  if (!userResponse || !userResponse.ok) return jsonResponse(401, { ok: false, error: "auth_required" });
  const user = await readJson(userResponse);
  if (!user || !user.id) return jsonResponse(401, { ok: false, error: "auth_required" });
  const payload = decodeJwtPayload(token);
  const aal = String((payload && payload.aal) || "").toLowerCase();
  if (aal !== "aal2") return jsonResponse(403, { ok: false, error: "aal2_required" });
  const isAdmin = await rpcFlag(fetchImpl, token, "is_kutadgu_admin");
  if (!isAdmin) return jsonResponse(403, { ok: false, error: "admin_required" });
  const key = String(request.headers.get("x-kutadgu-object-key") || "").trim().replace(/^\/+/, "");
  if (!isSeriesDraftKey(key) || isHeroObjectKey(key)) return jsonResponse(400, { ok: false, error: "invalid_object" });
  const bucket = sourceEnv.COVERS;
  if (!bucket || typeof bucket.delete !== "function") {
    return jsonResponse(503, { ok: false, error: "r2_unbound" });
  }
  const referenced = await seriesCoverReferenced(fetchImpl, token, key);
  if (referenced === null) return jsonResponse(503, { ok: false, error: "reference_check_failed" });
  if (referenced) return jsonResponse(409, { ok: false, error: "still_referenced" });
  await bucket.delete(key);
  return jsonResponse(200, { ok: true, key });
}

module.exports = {
  MAX_BYTES,
  HERO_MAX_BYTES,
  CANONICAL_COVER_ORIGIN,
  uploadEnabled,
  productionUpload,
  canonicalCoverUrl,
  staffOwnedKey,
  safeObjectKey,
  isHeroObjectKey,
  isSeriesDraftKey,
  handleR2CoverUpload,
  handleR2HeroDelete,
  handleR2SeriesCoverDelete
};
