"use strict";

// Free-reading API: public catalog/manifest/page delivery and staff-only upload + preview bytes.
//
// Authorisation model
//   * Staff routes forward the caller's own Supabase JWT to the Stage 141 RPCs. Those RPCs require is_kutadgu_admin() and an AAL2
//     session, so this file never decides who is staff and cannot be talked into skipping the check.
//   * Public routes use only the publishable key and the reading_public_* RPCs, which return published editions and approved
//     public fields. Every page image is authorised per request (reading_public_asset), so a guessed or leaked URL stops working
//     the moment the edition is hidden or the version is no longer served. Nothing here reads books.is_active or stock.
//   * The original PDFs and page images live in a PRIVATE bucket bound as READING. It is never routed by /__r2/.

const images = require("../kutadgu-image-storage.js");
const stockRules = require("../kutadgu-stock.js");
const readingCover = require("../kutadgu-reading-cover.js");
const forum = require("./forum-api.js");
const coverEdit = require("./reading-cover-edit.js");

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PDF_BYTES = 1024 * 1024 * 1024;
const MIN_PART_BYTES = 5 * 1024 * 1024;
const MAX_PART_BYTES = 100 * 1024 * 1024;
// Short isolate memo for the public asset gate. It bounds the time a hide takes to reach an isolate that just served the page.
const GATE_MEMO_MS = 10 * 1000;
const PAGE_CACHE_SECONDS = 300;

const gateMemo = new Map();

// Automatic preparation dispatch. The preparation runner is a GitHub Actions workflow.
//  - Production: this Worker calls workflow_dispatch for reading-prepare.yml on main. It needs the secret READING_WORKFLOW_TOKEN (a
//    fine-grained GitHub token for this repository only, Actions: write, never sent to a browser or logged). Without it: off.
//  - Preview: a push of the trigger file to the feature branch, using the secret READING_DISPATCH_TOKEN (contents: write).
const DISPATCH_REPO = "kutadgubiligkitab/kutadgu-bilig-kitabevi";
const DISPATCH_BRANCH = "claude/free-reading-backend";
const DISPATCH_PATH = ".github/reading-preview/prepare.trigger";
const PRODUCTION_PREPARE_WORKFLOW = "reading-prepare.yml";
const PRODUCTION_PREPARE_REF = "main";
const DISPATCH_MIN_GAP_MS = 15 * 1000;
let lastDispatchAt = 0;

// reading-prepare.yml starts PREPARE_SLOTS jobs, one per slot, and a slot with no book to take ends at once. GitHub holds one waiting
// job per slot (a further dispatch replaces it), so a dispatch adds nothing only when EVERY slot already has a job waiting. While any
// slot has none it is dispatched: that slot may be idle, and only a new run lets it take the next queued book.
const PREPARE_SLOTS = 5;
const RUN_WAITING = ["queued", "pending", "waiting", "requested"];
const RUN_FRESH_MS = 2 * 60 * 60 * 1000;   // an older run that still "waits" is stuck, and must not hold preparation back

// True when each of the slots already has a job that has not started. Any doubt answers false: dispatch.
async function everyPrepareSlotWaiting(fetchImpl, repoUrl, headers) {
  try {
    const list = await fetchImpl(repoUrl + "/actions/workflows/" + PRODUCTION_PREPARE_WORKFLOW + "/runs?per_page=10", { headers });
    if (!list.ok) return false;
    const runs = ((await list.json()).workflow_runs || []).filter((r) => r && Date.now() - Date.parse(r.created_at) < RUN_FRESH_MS
      && (r.status === "in_progress" || RUN_WAITING.includes(r.status)));
    const slots = new Set();
    for (const run of runs) {
      const res = await fetchImpl(repoUrl + "/actions/runs/" + encodeURIComponent(run.id) + "/jobs?per_page=10", { headers });
      if (!res.ok) continue;
      const jobs = (await res.json()).jobs || [];
      // a run so new that its jobs are not listed yet will take every slot
      if (!jobs.length && RUN_WAITING.includes(run.status)) return true;
      for (const j of jobs) if (j && RUN_WAITING.includes(j.status)) slots.add(j.name);
    }
    return slots.size >= PREPARE_SLOTS;
  } catch (err) {
    return false;
  }
}

async function dispatchPrepare(env, fetchImpl, userToken) {
  const production = !isPreviewWorker(env);
  const secret = env && (production ? env.READING_WORKFLOW_TOKEN : env.READING_DISPATCH_TOKEN);
  if (!secret) return { status: 501, body: { error: "dispatch_unconfigured" } };
  // Only a signed-in AAL2 admin may ask; the RPC refuses everyone else. It also tells us whether any job is waiting.
  const pending = await rpc(fetchImpl, "reading_admin_pending_jobs", {}, userToken);
  if (!pending.ok) return { status: pending.status === 401 || pending.status === 403 ? 403 : 502, body: { error: pending.status === 401 || pending.status === 403 ? "forbidden" : "backend_error" } };
  const waiting = Number(pending.body) || 0;
  if (waiting === 0) return { status: 200, body: { dispatched: false, pending: 0 } };
  const now = Date.now();
  if (now - lastDispatchAt < DISPATCH_MIN_GAP_MS) return { status: 200, body: { dispatched: false, pending: waiting, throttled: true } };
  const base = String((env && env.READING_DISPATCH_API) || "https://api.github.com").replace(/\/+$/, "");
  const headers = { Authorization: "Bearer " + secret, Accept: "application/vnd.github+json", "User-Agent": "kutadgu-reading-preview", "X-GitHub-Api-Version": "2022-11-28" };
  if (production) {
    if (await everyPrepareSlotWaiting(fetchImpl, base + "/repos/" + DISPATCH_REPO, headers)) return { status: 200, body: { dispatched: false, pending: waiting, waiting: true } };
    // workflow_dispatch answers 204 No Content when the run is queued. Nothing from GitHub is returned to the browser.
    try {
      const run = await fetchImpl(base + "/repos/" + DISPATCH_REPO + "/actions/workflows/" + PRODUCTION_PREPARE_WORKFLOW + "/dispatches", {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, headers),
        body: JSON.stringify({ ref: PRODUCTION_PREPARE_REF })
      });
      if (!run.ok) return { status: 502, body: { error: "dispatch_failed" } };
    } catch (err) {
      return { status: 502, body: { error: "dispatch_failed" } };
    }
    lastDispatchAt = now;
    return { status: 200, body: { dispatched: true, pending: waiting } };
  }
  const url = base + "/repos/" + DISPATCH_REPO + "/contents/" + DISPATCH_PATH;
  try {
    const cur = await fetchImpl(url + "?ref=" + encodeURIComponent(DISPATCH_BRANCH), { headers });
    let sha;
    if (cur.ok) { const info = await cur.json(); sha = info && info.sha; } else if (cur.status !== 404) return { status: 502, body: { error: "dispatch_failed" } };
    const put = await fetchImpl(url, {
      method: "PUT",
      headers: Object.assign({ "Content-Type": "application/json" }, headers),
      body: JSON.stringify({ message: "chore: start reading preparation", content: btoa(new Date().toISOString() + "\n"), branch: DISPATCH_BRANCH, sha })
    });
    if (!put.ok) return { status: 502, body: { error: "dispatch_failed" } };
  } catch (err) {
    return { status: 502, body: { error: "dispatch_failed" } };
  }
  lastDispatchAt = now;
  return { status: 200, body: { dispatched: true, pending: waiting } };
}

// Reader browser harness (static files under /reading-preview-harness/). Preview Worker only: without READING_PREVIEW_KEY every path is a 404,
// so a production Worker never serves it even though the files ship with the assets.
const HARNESS_FILES = { "index.html": "text/html; charset=utf-8", "reader.js": "text/javascript; charset=utf-8", "UKIJCJK.ttf": "font/ttf", "Ionicons.ttf": "font/ttf" };
async function handleHarness(request, env) {
  const notFound = () => ({ status: 404, body: "Not found", headers: new Headers({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }) });
  if (!isPreviewWorker(env) || !(env && env.READING_PREVIEW_KEY) || !env.ASSETS) return notFound();
  const rest = new URL(request.url).pathname.replace(/^\/reading-preview-harness\/?/, "");
  const name = rest === "" ? "index.html" : rest;
  if (!Object.prototype.hasOwnProperty.call(HARNESS_FILES, name)) return notFound();
  const type = HARNESS_FILES[name];
  const res = await env.ASSETS.fetch(new Request(new URL("/reading-preview-harness/" + name, request.url).toString(), { method: "GET" }));
  if (!res.ok) return notFound();
  const headers = new Headers({ "Content-Type": name === "index.html" ? "text/html; charset=utf-8" : type, "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  return { status: 200, body: await res.arrayBuffer(), headers };
}

// Admin publish, delete and cleanup retry (POST /api/reading/admin/publish/:id, /admin/delete/:id, /admin/cleanup/:id).
// Production Worker only: it needs the preview bucket bound as READING_SOURCE. The database enforces the Admin role, AAL2 and the
// protected-edition rules for every call. A write needs a body with confirm: true; a dry run needs dryRun: true and writes nothing.
const readingAdminOps = require("./reading-admin-ops");
const ADMIN_ACTIONS = { publish: true, delete: true, cleanup: true, check: true };
// Database calls for admin actions use the server-side service key (secret SUPABASE_SECRET_KEY). It is sent only to Supabase, never
// returned, and never logged. The caller's own token is used for one check first: an admin read that requires AAL2.
/**
 * Other editions (not editionId) whose published version is one of versionIds. Used before a preview delete. Read through
 * reading_admin_published_refs: the service key has no right to read the reading tables directly. Invalid ids are refused without a query.
 */
function serviceEditionRefs(fetchImpl, versionIds, editionId, serviceKey) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!Array.isArray(versionIds) || !versionIds.every(function (v) { return uuid.test(String(v)); }) || !uuid.test(String(editionId))) {
    return Promise.resolve({ ok: false, status: 400, body: null });
  }
  return serviceRpc(fetchImpl, "reading_admin_published_refs", { p_version_ids: versionIds, p_edition_id: editionId }, serviceKey);
}

function serviceRpc(fetchImpl, name, args, serviceKey) {
  return fetchImpl(images.SUPABASE_ORIGIN + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(args || {})
  }).then(async function (response) {
    let body = null;
    try { body = await response.json(); } catch (err) { body = null; }
    return { ok: response.ok, status: response.status, body: body };
  });
}
async function handleAdmin(request, env, deps, parts, method) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const token = bearer(request);
  if (!token) return fail(401, "unauthorized");
  if (method !== "POST") return fail(405, "method_not_allowed");
  if (parts.length === 2 && parts[1] === "sign-covers") return await handleSignCovers(request, env, fetchImpl, token);
  if (parts.length === 2 && parts[1] === "lock") return await handleAdminLock(request, env, fetchImpl, token);
  if (parts.length === 2 && parts[1] === "notice") return await handleAdminNotice(request, env, fetchImpl, token);
  if (parts.length === 3 && parts[1] === "cover") {
    const coverKey = env.SUPABASE_SECRET_KEY;
    return await coverEdit.handleCoverEdit(request, env, { editionId: parts[2], token, fetchImpl, rpc, rpcFailure, json, fail, bucket: readingBucket(env),
      service: coverKey ? function (name, args) { return serviceRpc(fetchImpl, name, args, coverKey); } : null });
  }
  if (parts.length !== 3 || !ADMIN_ACTIONS[parts[1]]) return fail(404, "not_found");
  const target = readingBucket(env);
  const serviceKey = env.SUPABASE_SECRET_KEY;
  // Preview may run only delete, for its own preview editions (the owner's manual test). Publish and cleanup stay refused on preview.
  // On preview the preview bucket is also the source for the delete's file cleanup.
  const previewDelete = isPreviewWorker(env) && parts[1] === "delete";
  if (isPreviewWorker(env) && !previewDelete) return fail(503, "reading_admin_unconfigured");
  const source = previewDelete ? target : env.READING_SOURCE;
  if (!target || !source || typeof source.list !== "function") return fail(503, "reading_admin_unconfigured");
  if (!serviceKey) return fail(503, "reading_admin_service_key_missing");
  let body = null;
  try { body = await request.json(); } catch (err) { body = null; }
  const dryRun = !!(body && body.dryRun === true);
  // "check" only reads, so it needs no confirmation.
  if (!dryRun && parts[1] !== "check" && (!body || body.confirm !== true)) return fail(400, "confirmation_required");
  // 1) the caller must be an admin with AAL2: an admin read run with the caller's own token.
  const gate = await rpc(fetchImpl, "reading_admin_books", { p_limit: 1 }, token);
  if (!gate.ok) return rpcFailure(gate);
  // 2) everything after this uses the service key.
  const ops = {
    rpc: function (name, args) { return serviceRpc(fetchImpl, name, args, serviceKey); },
    publicRpc: function (name, args) { return rpc(fetchImpl, name, args, null); },
    source: source,
    target: target,
    // where a deleted book may also have files: the preview bucket and the cropped covers
    preview: isPreviewWorker(env) ? null : env.READING_PREVIEW,
    covers: env.COVERS,
    // Copy and delete run only when the two buckets are proven distinct (see reading-admin-ops.js bucketsDistinct).
    distinctBuckets: readingAdminOps.bucketsDistinct(env, source, target),
    // Before a preview delete: refuses if another edition's published version is one of this edition's versions.
    publishedRefs: function (versionIds, editionId) { return serviceEditionRefs(fetchImpl, versionIds, editionId, serviceKey); },
    log: function (entry) { console.log(JSON.stringify(entry)); }
  };
  let result;
  if (parts[1] === "check") {
    result = await readingAdminOps.checkVersionFiles(parts[2], ops, body && body.versionId);
  } else if (parts[1] === "cleanup") {
    result = dryRun ? { ok: false, code: "invalid_request", status: 400 } : await readingAdminOps.retryStorageCleanup(parts[2], ops);
  } else if (parts[1] === "publish") {
    result = dryRun ? await readingAdminOps.planPublish(parts[2], ops) : await readingAdminOps.publishEdition(parts[2], ops, body.versionId);
  } else {
    // onlyEmpty: the clean-up after a cancelled upload; it may only remove a book that was never published.
    const onlyEmpty = !!(body && body.onlyEmpty === true);
    // Any book (published, hidden or preview) can be deleted on the production Worker. The preview Worker cannot reach the
    // files of public books, so it stays with preview editions.
    result = dryRun ? await readingAdminOps.planDelete(parts[2], ops)
      : (!onlyEmpty && !isPreviewWorker(env)) ? await readingAdminOps.deleteEdition(parts[2], ops)
      : await readingAdminOps.deletePreviewEdition(parts[2], ops, { onlyDraft: onlyEmpty });
  }
  if (result.ok) return json(200, Object.assign({}, result, { dryRun: dryRun }));
  return json(result.status || 502, { code: result.code, stage: result.stage || "", jobId: result.jobId || "", cleanupId: result.cleanupId || "", rolledBack: !!result.rolledBack });
}

/** Whether a save has taken this stored reading cover: true, false, or null when the database cannot be asked. */
async function savedCover(env, key, deps) {
  const serviceKey = env && env.SUPABASE_SECRET_KEY;
  if (!serviceKey) return null;
  const used = await serviceRpc((deps && deps.fetchImpl) || fetch, "reading_cover_files_in_use", { p_keys: [key] }, serviceKey);
  return used.ok && Array.isArray(used.body) ? used.body.indexOf(key) !== -1 : null;
}

/**
 * A cover address whose file is not there yet: a picture the edit window stored moves there once a save has taken it.
 * true: look again; false: nothing to show; null: the database cannot be asked.
 */
async function releaseCover(env, request, key, deps) {
  if (!coverEdit.KEY_RE.test(String(key || "")) || !env || !env.COVERS || typeof env.COVERS.head !== "function") return false;
  // not waiting: it does not exist, or another view has just moved it
  if (!(await env.COVERS.head(coverEdit.pendingKey(key)))) return true;
  const saved = await savedCover(env, key, deps);
  if (saved !== true) return saved;
  return coverEdit.publishCover(env, request, key);
}

/** Scheduled pass (production): removes the edit window's stored covers that no book came to use. */
async function sweepUnusedCovers(env, deps) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const serviceKey = env && env.SUPABASE_SECRET_KEY;
  if (!serviceKey || isPreviewWorker(env) || !env.COVERS) return { ok: false, removed: 0 };
  return coverEdit.sweepCoverUploads(function (name, args) { return serviceRpc(fetchImpl, name, args, serviceKey); }, env.COVERS);
}

/** Scheduled pass (production): removes the files of deleted books that are still waiting. */
async function sweepDeletedBooks(env, deps) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const serviceKey = env && env.SUPABASE_SECRET_KEY;
  if (!serviceKey || isPreviewWorker(env) || !env.READING || !env.READING_SOURCE) return { ok: false, cleaned: 0 };
  return readingAdminOps.sweepCleanups({
    rpc: function (name, args) { return serviceRpc(fetchImpl, name, args, serviceKey); },
    source: env.READING_SOURCE,
    target: env.READING,
    preview: env.READING_PREVIEW,
    covers: env.COVERS,
    log: function (entry) { console.log(JSON.stringify(entry)); }
  });
}

function json(status, payload, extra) {
  const headers = new Headers(extra || {});
  headers.set("Content-Type", "application/json; charset=utf-8");
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(payload), { status, headers });
}

function fail(status, code) {
  return json(status, { error: code });
}

function bearer(request) {
  const m = String(request.headers.get("authorization") || "").match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : "";
}

async function rpc(fetchImpl, name, args, token) {
  const response = await fetchImpl(images.SUPABASE_ORIGIN + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: {
      apikey: images.SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + (token || images.SUPABASE_PUBLISHABLE_KEY),
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify(args || {})
  });
  let body = null;
  try { body = await response.json(); } catch (err) { body = null; }
  return { ok: !!response.ok, status: response.status, body };
}

function rpcFailure(result) {
  if (result.status === 401 || result.status === 403) return fail(result.status, "forbidden");
  const code = result.body && result.body.code;
  if (code === "42501") return fail(403, "forbidden");
  if (code === "P0002") return fail(404, "not_found");
  if (code === "55006") return fail(409, "invalid_state");
  if (code === "22023") return fail(400, "invalid_request");
  return fail(502, "backend_error");
}

function origin(request) {
  return new URL(request.url).origin;
}

function absoluteCover(value, base) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (/^https:\/\//i.test(raw)) return raw;
  if (raw.charAt(0) === "/" && raw.charAt(1) !== "/") return base + raw;
  return null;
}

function assetUrl(base, editionId, version, pageId, variant) {
  return base + "/api/reading/asset/" + encodeURIComponent(editionId) + "/" + encodeURIComponent(version) + "/" +
    encodeURIComponent(pageId) + "/" + variant + ".webp";
}

function summaryOf(item, base) {
  const author = String(item.author || "").trim();
  return {
    editionId: item.editionId,
    version: item.version,
    title: item.title,
    authors: author ? [author] : [],
    cover: absoluteCover(item.cover, base) ? { uri: absoluteCover(item.cover, base) } : null,
    // useOwnCover (Stage 201): the PDF's page is shown instead of the shop's picture. Absent before that stage is applied.
    ...(typeof item.ownCover === "boolean" ? { ownCover: item.ownCover } : {}),
    bookId: item.bookId == null ? null : item.bookId,
    pageCount: item.pageCount,
    // When the edition was first published (Stage 147). Null until that stage is applied: the app then shows no 'new' label.
    firstPublishedAt: typeof item.firstPublishedAt === "string" ? item.firstPublishedAt : null,
    // Stage 149: a locked edition stays in the list (so the app can show it with a lock) but its pages are refused with 423.
    locked: item.locked === true,
    lockedNote: item.locked === true ? (String(item.lockedNote || "").trim() || null) : null,
    // Stage 149: the reader count is sent only when the database sends it (it does so only above 50). Never a zero or a guess.
    ...(Number.isSafeInteger(item.readerCount) && item.readerCount > 50 ? { readerCount: item.readerCount } : {})
  };
}

// ---- short-lived page URLs ---------------------------------------------------------------------------------------------
// Page images are only reachable through signed URLs that expire after ASSET_URL_TTL_SECONDS. The signature is an HMAC-SHA256 over
// "<editionId>/<version>/<exp>" with the secret READING_URL_SECRET (>= 32 chars), so one signature covers every page of the manifest it
// was issued with. The app asks for a fresh manifest before the URLs run out. Publication is still checked on every request.
// Without the secret the Worker serves unsigned URLs exactly as before (and says so in the preview report): it never invents a key.
const ASSET_URL_TTL_SECONDS = 600;

function urlSecretOf(env) {
  const k = env && env.READING_URL_SECRET;
  return typeof k === "string" && k.length >= 32 ? k : "";
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
  let out = "";
  for (let i = 0; i < sig.length; i += 1) out += (sig[i] < 16 ? "0" : "") + sig[i].toString(16);
  return out;
}

function sameString(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// One signature per PAGE (and per cover): a signed URL opens exactly one image, so a leaked or scraped URL is worth one page.
const PAGE_WINDOW_MAX = 11;        // a window request returns at most this many pages: the current page plus or minus 5
const MANIFEST_SIGNED_PAGES = 4;   // the manifest signs only the first pages, so the reader can start; the rest come by window

async function signAssets(secret, editionId, version, pageId, nowMs) {
  const exp = Math.floor(nowMs / 1000) + ASSET_URL_TTL_SECONDS;
  return { exp: exp, sig: await hmacHex(secret, editionId + "/" + version + "/" + pageId + "/" + exp) };
}

/** true when `exp` is still in the future and `sig` is the signature issued for this edition, version and page (or cover). */
async function assetSignatureValid(secret, editionId, version, pageId, exp, sig, nowMs) {
  if (!/^[0-9]{9,12}$/.test(String(exp || "")) || !/^[0-9a-f]{64}$/.test(String(sig || ""))) return false;
  if (Number(exp) <= Math.floor(nowMs / 1000)) return false;
  return sameString(await hmacHex(secret, editionId + "/" + version + "/" + pageId + "/" + exp), String(sig));
}

// Admin only. The admin list reads each edition's cover from the database as an unsigned asset path, which the asset route refuses,
// so the thumbnails broke. This signs those paths for the admin list. The caller's own token is checked first (an admin read that
// needs AAL2). Only /api/reading/asset/<key>/<version>/<page>/fit.webp or cover.webp paths are signed. Nothing is read or written.
const ADMIN_COVER_PATH = /^\/api\/reading\/asset\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/(?:fit|cover)\.webp$/;
async function handleSignCovers(request, env, fetchImpl, token) {
  const gate = await rpc(fetchImpl, "reading_admin_books", { p_limit: 1 }, token);
  if (!gate.ok) return rpcFailure(gate);
  const secret = urlSecretOf(env);
  if (!secret) return fail(503, "reading_signing_unconfigured");
  let body = null;
  try { body = await request.json(); } catch (err) { body = null; }
  const urls = body && Array.isArray(body.urls) ? body.urls.slice(0, 200) : [];
  const signed = {};
  const nowMs = Date.now();
  for (const raw of urls) {
    if (typeof raw !== "string") continue;
    const path = raw.split("?")[0];
    const m = ADMIN_COVER_PATH.exec(path);
    if (!m) continue;
    const q = await signAssets(secret, decodeURIComponent(m[1]), decodeURIComponent(m[2]), decodeURIComponent(m[3]), nowMs);
    signed[raw] = path + "?exp=" + q.exp + "&sig=" + q.sig;
  }
  return json(200, { urls: signed });
}

/** A listed book whose cover is a shop or uploaded picture also names its PDF's page, for when that picture does not load. */
function withPdfCover(summary, base) {
  if (!summary.cover || readingCover.isPdfCover(summary.cover.uri)) return summary;
  const path = readingCover.pdfCoverPath(summary.editionId, summary.version);
  return path ? Object.assign({}, summary, { pdfCover: { uri: base + path } }) : summary;
}

/** Covers served by this Worker (generated covers and the first-page fallback) carry the same signature as the page images. */
async function signedCover(cover, editionId, version, base, secret, nowMs) {
  if (!cover || !secret || cover.uri.indexOf(base + "/api/reading/asset/") !== 0) return cover;
  // The cover is signed under the page id that is in its own URL, which is the id the asset route checks.
  const coverPage = decodeURIComponent(cover.uri.split("/").slice(-2)[0]);
  const q = await signAssets(secret, editionId, version, coverPage, nowMs);
  return { uri: cover.uri + "?exp=" + q.exp + "&sig=" + q.sig };
}

async function signedSummary(summary, editionId, version, base, secret, nowMs) {
  const out = Object.assign({}, summary, { cover: await signedCover(summary.cover, editionId, version, base, secret, nowMs) });
  if (summary.pdfCover) out.pdfCover = await signedCover(summary.pdfCover, editionId, version, base, secret, nowMs);
  return out;
}

/** One page entry. `signed` pages carry their own signed URLs; the others carry `source: null` and are fetched by window. */
async function pageEntry(p, m, base, secret, nowMs, signed) {
  const fitSuffix = signed && secret ? await suffixFor(secret, m, p.id, nowMs) : "";
  const zoomSuffix = signed && secret ? fitSuffix : "";
  const sourced = signed || !secret;
  return {
    id: p.id,
    number: p.number,
    blank: !!p.blank,
    fit: { source: sourced ? { uri: assetUrl(base, m.editionId, m.version, p.id, "fit") + fitSuffix } : null, width: p.fit.w, height: p.fit.h },
    zoom: p.zoom ? { source: sourced ? { uri: assetUrl(base, m.editionId, m.version, p.id, "zoom") + zoomSuffix } : null, width: p.zoom.w, height: p.zoom.h } : null
  };
}

async function suffixFor(secret, m, pageId, nowMs) {
  const q = await signAssets(secret, m.editionId, m.version, pageId, nowMs);
  return "?exp=" + q.exp + "&sig=" + q.sig;
}

async function manifestOf(m, base, secret, nowMs) {
  const out = await signedSummary(summaryOf(m, base), m.editionId, m.version, base, secret, nowMs);
  out.direction = "rtl";
  const pages = m.pages || [];
  out.pages = [];
  for (let i = 0; i < pages.length; i += 1) out.pages.push(await pageEntry(pages[i], m, base, secret, nowMs, i < MANIFEST_SIGNED_PAGES));
  return out;
}

/** The pages numbered from..to (1-based, inclusive), each with its own signed URLs. At most PAGE_WINDOW_MAX pages. */
async function windowOf(m, base, secret, from, to, nowMs) {
  const pages = (m.pages || []).filter(function (p) { return p.number >= from && p.number <= to; });
  const out = [];
  for (const p of pages) out.push(await pageEntry(p, m, base, secret, nowMs, true));
  return out;
}

function readingBucket(env) {
  const b = env && env.READING;
  return b && typeof b.get === "function" ? b : null;
}

function objectResponse(object, request, cacheControl) {
  const headers = new Headers();
  headers.set("Content-Type", "image/webp");
  headers.set("Cache-Control", cacheControl);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Disposition", "inline");
  const etag = object.httpEtag || object.etag;
  if (etag) headers.set("ETag", etag);
  if (object.size != null) headers.set("Content-Length", String(object.size));
  return new Response(String(request.method).toUpperCase() === "HEAD" ? null : object.body, { status: 200, headers });
}

// A Worker that holds the secret READING_PREVIEW_KEY reads the PREVIEW audience through the key-gated reading_preview_* RPCs; every other
// Worker (production included) reads only the public audience through reading_public_*. The key never reaches a client.
function previewKeyOf(env) {
  // Production ignores preview credentials even if one is set on the Worker: only the preview Worker (KUTADGU_HOST_MODE=preview) reads
  // the preview audience. Everywhere else the public RPCs are the only path.
  if (!isPreviewWorker(env)) return "";
  const k = env && env.READING_PREVIEW_KEY;
  return typeof k === "string" && k.length >= 32 ? k : "";
}
function isPreviewWorker(env) {
  return String((env && env.KUTADGU_HOST_MODE) || "") === "preview";
}

// Page-signing limits: every signed page counts (see page-meter.js). A refused request is answered with a friendly 429 and signs nothing.
const DEVICE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const { METER_LIMITS, ReadingMeter } = require("./page-meter.js");
function rateLimited(scope) {
  return json(429, { error: "rate_limited", scope: scope, message: "Too many page requests. Wait a minute and try again." }, { "Retry-After": "60", "Cache-Control": "no-store" });
}
async function meterCall(env, name, body) {
  // Any failure (a throw, a network error, a non-OK reply) is "unavailable": the caller then refuses, it never skips the limit.
  try {
    const ns = env.READING_METER;
    const stub = ns.get(ns.idFromName(name));
    const r = await stub.fetch("https://meter.internal/take", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) return { ok: false, scope: "unavailable" };
    return await r.json();
  } catch (err) {
    return { ok: false, scope: "unavailable" };
  }
}
/** Gives back one request's ownership of what it was counted for. Never throws: a failed give-back only over-counts (the safe side). */
async function giveBack(env, name, counted) {
  try { await meterCall(env, name, { op: "release", counted: counted }); } catch (err) { /* over-count only, never under-count */ }
}
/**
 * Counts `pageIds` of `editionId` against the device and the IP, together: the device is counted first, and if the IP then refuses
 * (or the IP meter is down or throws), the request's ownership of the device's pages is given back, so a refused request uses no
 * quota. Each request has its own owner id, so a give-back never removes a page another request received (see page-meter.js).
 * Returns null when allowed, else a 429 (or 503 when the meter is down). Without the meter binding nothing is served.
 */
async function meterPages(env, request, editionId, pageIds) {
  if (pageIds.length === 0) return null;
  if (!env || !env.READING_METER) return fail(503, "reading_meter_unconfigured");
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const device = request.headers.get("X-Reading-Device") || "";
  const deviceKey = "d:" + (DEVICE_RE.test(device) ? device : "none:" + ip);
  const ipKey = "ip:" + ip;
  const L = METER_LIMITS;
  const owner = globalThis.crypto.randomUUID();
  const now = Date.now();
  const byDevice = await meterCall(env, deviceKey, { owner, edition: editionId, pages: pageIds, minuteLimit: L.devicePagesPerMinute, hourLimit: L.devicePagesPerEditionHour });
  if (byDevice.scope === "unavailable") {
    // The device may have counted before the reply was lost: give back this request's ownership in any case.
    await giveBack(env, deviceKey, { owner, edition: editionId, pages: pageIds, minute: Math.floor(now / 60000), hour: Math.floor(now / 3600000) });
    return fail(503, "meter_unavailable");
  }
  if (!byDevice.ok) return rateLimited(byDevice.scope);
  const byIp = await meterCall(env, ipKey, { owner, edition: editionId, pages: pageIds, minuteLimit: L.ipPagesPerMinute, hourLimit: L.ipPagesPerEditionHour });
  if (!byIp.ok) {
    // Nothing is delivered for this request, so the device gives back this request's ownership of the pages it counted.
    await giveBack(env, deviceKey, byDevice.counted || { owner, edition: editionId, pages: pageIds, minute: Math.floor(now / 60000), hour: Math.floor(now / 3600000) });
    if (byIp.scope === "unavailable") return fail(503, "meter_unavailable");
    return rateLimited(byIp.scope);
  }
  return null;
}

// The preview Worker serves both audiences: preview editions and public editions. A preview edition wins when an id exists in both.
// Production (no preview key) reads the public audience only. Each read below asks the preview RPC first and falls back to public.
function publicOnly(args) {
  const copy = Object.assign({}, args);
  delete copy.p_key;
  return copy;
}
async function editionsList(fetchImpl, pk) {
  if (!pk) return rpc(fetchImpl, "reading_public_editions", {});
  const [pv, pub] = await Promise.all([rpc(fetchImpl, "reading_preview_editions", { p_key: pk }), rpc(fetchImpl, "reading_public_editions", {})]);
  if (!pv.ok || !Array.isArray(pv.body)) return pv;
  if (!pub.ok || !Array.isArray(pub.body)) return pub;
  const seen = new Set(pv.body.map(function (i) { return String(i.editionId || ""); }));
  const merged = pv.body.concat(pub.body.filter(function (i) { return !seen.has(String(i.editionId || "")); }));
  merged.sort(function (a, b) { return String(b.publishedAt || "") < String(a.publishedAt || "") ? -1 : String(b.publishedAt || "") > String(a.publishedAt || "") ? 1 : 0; });
  return { ok: true, status: 200, body: merged };
}
async function editionRead(fetchImpl, pk, name, args) {
  if (!pk) return rpc(fetchImpl, "reading_public_" + name, publicOnly(args));
  const pv = await rpc(fetchImpl, "reading_preview_" + name, args);
  if (!pv.ok || pv.body) return pv;
  return rpc(fetchImpl, "reading_public_" + name, publicOnly(args));
}

async function publicAssetKey(fetchImpl, params, now, previewKey) {
  const memoKey = (previewKey ? "pv:" : "") + params.join("/");
  const hit = gateMemo.get(memoKey);
  if (hit && now - hit.at < GATE_MEMO_MS) return hit.key;
  const args = { p_edition_key: params[0], p_version: params[1], p_page_id: params[2], p_variant: params[3] };
  if (previewKey) args.p_key = previewKey;
  let r = previewKey ? await rpc(fetchImpl, "reading_preview_asset", args) : null;
  if (!r || !(typeof r.body === "string" && r.body)) r = await rpc(fetchImpl, "reading_public_asset", publicOnly(args));
  if (!r.ok) return undefined;
  const key = typeof r.body === "string" && r.body ? r.body : null;
  if (gateMemo.size > 2000) gateMemo.clear();
  gateMemo.set(memoKey, { at: now, key });
  return key;
}

async function handlePublic(request, env, deps, parts, method) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const now = (deps && deps.now) ? deps.now() : Date.now();
  const base = origin(request);
  const pk = previewKeyOf(env);
  const shared = pk ? "private, no-store" : "public, max-age=60";
  if (method !== "GET" && method !== "HEAD") return fail(405, "method_not_allowed");
  // Fail closed: without the signing secret nothing is served (no unsigned pages or covers); without the bucket no image, and without
  // the meter no manifest or window, since those would skip the page limits.
  if (!urlSecretOf(env)) return fail(503, "reading_signing_unconfigured");
  if (parts[0] === "asset" && !readingBucket(env)) return fail(503, "reading_storage_unconfigured");
  if (parts[0] === "editions" && parts.length >= 2 && !(env && env.READING_METER)) return fail(503, "reading_meter_unconfigured");

  if (parts[0] === "editions" && parts.length === 1) {
    const r = await editionsList(fetchImpl, pk);
    if (!r.ok || !Array.isArray(r.body)) return fail(502, "backend_error");
    const secret = urlSecretOf(env);
    const items = r.body.filter(function (i) { return ID_RE.test(String(i.editionId || "")); });
    const list = await Promise.all(items.map(function (i) { return signedSummary(withPdfCover(summaryOf(i, base), base), i.editionId, i.version, base, secret, now); }));
    // With signed covers the list is private, like the manifest: a shared cache must not hold a URL past its lifetime.
    return json(200, list, { "Cache-Control": secret ? "private, no-store" : shared });
  }
  if (parts[0] === "editions" && parts.length === 2) {
    if (!ID_RE.test(parts[1])) return fail(404, "not_found");
    const r = await editionRead(fetchImpl, pk, "edition", { p_key: pk, p_edition_key: parts[1] });
    if (!r.ok) return fail(502, "backend_error");
    if (!r.body) return fail(404, "not_found");
    if (r.body.locked === true) return fail(423, "edition_locked");
    const signedIds = (r.body.pages || []).slice(0, MANIFEST_SIGNED_PAGES).map((p) => p.id);
    const limited = await meterPages(env, request, parts[1], signedIds);
    if (limited) return limited;
    // Signed URLs are per page and short-lived: never let a shared cache hold a manifest for longer than a fraction of the URL lifetime.
    return json(200, await manifestOf(r.body, base, urlSecretOf(env), now), { "Cache-Control": urlSecretOf(env) ? "private, no-store" : shared });
  }
  // Pages in a window (the current page plus or minus 5), each with its own signed URLs. Published editions only, like the manifest.
  if (parts[0] === "editions" && parts.length === 3 && parts[2] === "pages") {
    if (!ID_RE.test(parts[1])) return fail(404, "not_found");
    const q = new URL(request.url).searchParams;
    const from = Number(q.get("from")), to = Number(q.get("to"));
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to - from + 1 > PAGE_WINDOW_MAX) return fail(400, "bad_window");
    const r = await editionRead(fetchImpl, pk, "edition", { p_key: pk, p_edition_key: parts[1] });
    if (!r.ok) return fail(502, "backend_error");
    if (!r.body) return fail(404, "not_found");
    if (r.body.locked === true) return fail(423, "edition_locked");
    const windowIds = (r.body.pages || []).filter((p) => p.number >= from && p.number <= to).map((p) => p.id);
    const limited = await meterPages(env, request, parts[1], windowIds);
    if (limited) return limited;
    return json(200, { pages: await windowOf(r.body, base, urlSecretOf(env), from, to, now) }, { "Cache-Control": "private, no-store" });
  }
  if (parts[0] === "asset" && parts.length === 5) {
    const variant = parts[4] === "fit.webp" ? "fit" : parts[4] === "zoom.webp" ? "zoom" : parts[4] === "cover.webp" ? "cover" : "";
    const ids = [parts[1], parts[2], parts[3]];
    if (!variant || !ids.every(function (v) { return ID_RE.test(v); })) return fail(404, "not_found");
    const urlSecret = urlSecretOf(env);
    if (urlSecret) {
      const q = new URL(request.url).searchParams;
      if (!(await assetSignatureValid(urlSecret, parts[1], parts[2], parts[3], q.get("exp"), q.get("sig"), now))) return fail(403, "url_expired");
    }
    const bucket = readingBucket(env);
    if (!bucket) return fail(503, "reading_storage_unconfigured");
    const key = await publicAssetKey(fetchImpl, ids.concat([variant]), now, pk);
    if (key === undefined) return fail(502, "backend_error");
    if (!key) return fail(404, "not_found");
    const object = String(method) === "HEAD" && typeof bucket.head === "function" ? await bucket.head(key) : await bucket.get(key);
    if (!object) return fail(404, "not_found");
    // private: browsers/the app may keep a copy briefly, shared caches (CDN) may not, so a hide cannot be undone by an edge cache.
    return objectResponse(object, request, "private, max-age=" + PAGE_CACHE_SECONDS);
  }
  return fail(404, "not_found");
}

// ---- Stage 175: keeping a book on the phone ---------------------------------------------------------------------------------
// Signed-in members only. The member's own token goes to the database, which decides: whether the book may be downloaded, that
// there is a member at all, and the three different books a day. The pages themselves are served by the asset route with the same
// short-lived signed URLs as online reading, so no permanent file address exists.
//   GET  /api/reading/download/:edition         what the book is and how big each page is (no links)
//   POST /api/reading/download/:edition/pages   { ids: [...up to 20] } -> a signed link for each of those pages
const DOWNLOAD_BATCH_MAX = 20;
function downloadRefused(r) {
  if (r.status === 401 || r.status === 403) return fail(401, "sign_in_required");
  return fail(502, "backend_error");
}
async function handleDownload(request, env, deps, parts, method) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const now = (deps && deps.now) ? deps.now() : Date.now();
  const base = origin(request);
  const secret = urlSecretOf(env);
  if (!secret) return fail(503, "reading_signing_unconfigured");
  if (!readingBucket(env)) return fail(503, "reading_storage_unconfigured");
  const manifest = parts.length === 2 && (method === "GET" || method === "HEAD");
  const pages = parts.length === 3 && parts[2] === "pages" && method === "POST";
  if (!manifest && !pages) return fail(404, "not_found");
  if (!ID_RE.test(parts[1])) return fail(404, "not_found");
  const token = bearer(request);
  if (!token) return fail(401, "sign_in_required");

  if (manifest) {
    const r = await rpc(fetchImpl, "reading_download_manifest", { p_edition_key: parts[1] }, token);
    if (!r.ok) return downloadRefused(r);
    const m = r.body;
    if (!m) return fail(404, "not_found");
    if (m.locked === true) return fail(423, "edition_locked");
    const out = await signedSummary(summaryOf(m, base), m.editionId, m.version, base, secret, now);
    out.direction = "rtl";
    out.dailyLimit = m.dailyLimit === true;
    out.pages = (m.pages || []).map(function (p) {
      return {
        id: p.id, number: p.number, blank: !!p.blank,
        fit: { width: p.fit.w, height: p.fit.h, bytes: p.fit.bytes },
        zoom: p.zoom ? { width: p.zoom.w, height: p.zoom.h, bytes: p.zoom.bytes } : null
      };
    });
    return json(200, out, { "Cache-Control": "private, no-store" });
  }

  let body = null;
  try { body = await request.json(); } catch (err) { body = null; }
  const ids = body && Array.isArray(body.ids) ? body.ids : null;
  if (!ids || !ids.length || ids.length > DOWNLOAD_BATCH_MAX || !ids.every(function (v) { return typeof v === "string" && ID_RE.test(v); })) return fail(400, "bad_pages");
  const r = await rpc(fetchImpl, "reading_download_pages", { p_edition_key: parts[1], p_page_ids: ids }, token);
  if (!r.ok) return downloadRefused(r);
  const result = r.body && r.body.result;
  if (result === "limit") return fail(429, "daily_limit");
  if (result === "locked") return fail(423, "edition_locked");
  if (result === "gone") return fail(404, "not_found");
  if (result !== "ok") return fail(502, "backend_error");
  const m = { editionId: parts[1], version: r.body.version };
  const out = [];
  for (const id of r.body.ids || []) {
    const suffix = await suffixFor(secret, m, id, now);
    out.push({ id: id, fit: assetUrl(base, m.editionId, m.version, id, "fit") + suffix, zoom: assetUrl(base, m.editionId, m.version, id, "zoom") + suffix });
  }
  return json(200, { version: m.version, pages: out }, { "Cache-Control": "private, no-store" });
}

// ---- staff: resumable multipart upload ---------------------------------------------------------------------------------

async function uploadState(fetchImpl, uploadId, token) {
  const r = await rpc(fetchImpl, "reading_admin_upload_state", { p_upload_id: uploadId }, token);
  return r;
}

async function handleStaff(request, env, deps, parts, method) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const token = bearer(request);
  if (!token) return fail(401, "unauthorized");
  const bucket = readingBucket(env);

  // GET /api/reading/preview/:versionId/:pageId/:fit|zoom.webp  (staff preview of any prepared version)
  if (parts[0] === "preview" && parts.length === 4) {
    if (method !== "GET") return fail(405, "method_not_allowed");
    const variant = parts[3] === "fit.webp" ? "fit" : parts[3] === "zoom.webp" ? "zoom" : "";
    if (!UUID_RE.test(parts[1]) || !ID_RE.test(parts[2]) || !variant) return fail(404, "not_found");
    const r = await rpc(fetchImpl, "reading_admin_preview_asset", { p_version_id: parts[1], p_page_id: parts[2], p_variant: variant }, token);
    if (!r.ok) return rpcFailure(r);
    if (!r.body) return fail(404, "not_found");
    if (!bucket) return fail(503, "reading_storage_unconfigured");
    const object = await bucket.get(r.body);
    if (!object) return fail(404, "not_found");
    return objectResponse(object, request, "private, no-store");
  }

  // POST /api/reading/prepare -> asks the preparation runner to start (no-op when nothing is queued)
  if (parts[0] === "prepare" && parts.length === 1) {
    if (method !== "POST") return fail(405, "method_not_allowed");
    const d = await dispatchPrepare(env, fetchImpl, token);
    return json(d.status, d.body);
  }

  // POST /api/reading/prepare/cancel/:editionId -> stops the newest version while it waits or is being prepared, and removes
  // its private PDF. The runner notices on its next report and discards what it made.
  if (parts[0] === "prepare" && parts.length === 3 && parts[1] === "cancel" && UUID_RE.test(parts[2])) {
    if (method !== "POST") return fail(405, "method_not_allowed");
    const c = await rpc(fetchImpl, "reading_admin_cancel_preparation", { p_edition_id: parts[2] }, token);
    if (!c.ok) return rpcFailure(c);
    const key = c.body && c.body.state === "cancelled" ? String(c.body.sourceKey || "") : "";
    if (bucket && key.indexOf("reading-source/") === 0) {
      try { await bucket.delete(key); } catch (err) { /* the runner or the retention check removes it */ }
    }
    return json(200, { state: (c.body && c.body.state) || "nothing" });
  }

  if (parts[0] !== "upload" || parts.length < 3 || !UUID_RE.test(parts[1])) return fail(404, "not_found");
  const uploadId = parts[1];
  const action = parts[2];
  if (!bucket || typeof bucket.createMultipartUpload !== "function") return fail(503, "reading_storage_unconfigured");

  // POST /upload/:id/init  -> opens the R2 multipart upload (idempotent: returns the existing upload for a resume)
  if (action === "init" && method === "POST") {
    const st = await uploadState(fetchImpl, uploadId, token);
    if (!st.ok) return rpcFailure(st);
    if (st.body.status !== "open") return fail(409, "invalid_state");
    // Record which storage this upload goes to, so only that environment's preparation runner takes the job.
    const marked = await rpc(fetchImpl, "reading_admin_mark_storage", { p_upload_id: uploadId, p_storage: isPreviewWorker(env) ? "preview" : "production" }, token);
    if (!marked.ok) return rpcFailure(marked);
    if (!st.body.r2UploadId) {
      const mp = await bucket.createMultipartUpload(st.body.sourceKey, { httpMetadata: { contentType: "application/pdf" } });
      const att = await rpc(fetchImpl, "reading_admin_attach_r2_upload", { p_upload_id: uploadId, p_r2_upload_id: mp.uploadId }, token);
      if (!att.ok) {
        try { await mp.abort(); } catch (err) { /* nothing to clean */ }
        return rpcFailure(att);
      }
      st.body.r2UploadId = mp.uploadId;
      st.body.parts = [];
    }
    return json(200, { uploadId, partSize: st.body.partSize, declaredBytes: st.body.declaredBytes, parts: st.body.parts });
  }

  // GET /upload/:id  -> state, used by the page to resume after a reload or lost connection
  if (action === "state" && method === "GET") {
    const st = await uploadState(fetchImpl, uploadId, token);
    if (!st.ok) return rpcFailure(st);
    return json(200, { uploadId, status: st.body.status, partSize: st.body.partSize, declaredBytes: st.body.declaredBytes, parts: st.body.parts });
  }

  // PUT /upload/:id/part/:n  -> streams the body straight to R2; nothing is buffered here.
  if (action === "part" && parts.length === 4 && method === "PUT") {
    const n = Number(parts[3]);
    if (!Number.isInteger(n) || n < 1 || n > 10000) return fail(400, "invalid_request");
    const st = await uploadState(fetchImpl, uploadId, token);
    if (!st.ok) return rpcFailure(st);
    const u = st.body;
    if (u.status !== "open" || !u.r2UploadId) return fail(409, "invalid_state");
    const total = Math.ceil(u.declaredBytes / u.partSize);
    if (n > total) return fail(400, "invalid_request");
    const expected = n < total ? u.partSize : u.declaredBytes - (total - 1) * u.partSize;
    const length = Number(request.headers.get("content-length"));
    if (!Number.isInteger(length) || length !== expected || !request.body) return fail(400, "invalid_part_size");
    const mp = bucket.resumeMultipartUpload(u.sourceKey, u.r2UploadId);
    let uploaded;
    try {
      uploaded = await mp.uploadPart(n, request.body);
    } catch (err) {
      return fail(502, "storage_error");
    }
    const rec = await rpc(fetchImpl, "reading_admin_record_part", { p_upload_id: uploadId, p_part_number: n, p_etag: uploaded.etag, p_bytes: expected }, token);
    if (!rec.ok) return rpcFailure(rec);
    return json(200, { partNumber: n, bytes: expected });
  }

  // POST /upload/:id/complete -> assembles, checks size and the %PDF- signature, then queues preparation
  if (action === "complete" && method === "POST") {
    const st = await uploadState(fetchImpl, uploadId, token);
    if (!st.ok) return rpcFailure(st);
    const u = st.body;
    // Safe to repeat: the browser asks again when the reply to the first call was lost.
    if (u.status === "completed") {
      let again = false;
      try { const d = await dispatchPrepare(env, fetchImpl, token); again = !!(d.body && d.body.dispatched); } catch (err) { /* the queue is durable */ }
      return json(200, { versionId: u.versionId, status: u.versionStatus, repeated: true, dispatched: again });
    }
    if (u.status !== "open" || !u.r2UploadId) return fail(409, "invalid_state");
    const total = Math.ceil(u.declaredBytes / u.partSize);
    if (!Array.isArray(u.parts) || u.parts.length !== total) return fail(409, "upload_incomplete");
    const mp = bucket.resumeMultipartUpload(u.sourceKey, u.r2UploadId);
    let object;
    try {
      object = await mp.complete(u.parts.map(function (p) { return { partNumber: p.partNumber, etag: p.etag }; }));
    } catch (err) {
      // An earlier call may have assembled the file and then failed to record it: the object is there, so carry on.
      try { object = typeof bucket.head === "function" ? await bucket.head(u.sourceKey) : null; } catch (e) { object = null; }
      if (!object || object.size !== u.declaredBytes) return fail(502, "storage_error");
    }
    const head = await bucket.get(u.sourceKey, { range: { offset: 0, length: 5 } });
    const sig = head ? new TextDecoder().decode(await head.arrayBuffer()) : "";
    if (!object || object.size !== u.declaredBytes || sig !== "%PDF-") {
      // Not a PDF or a truncated object: discard it and the version, so nothing unusable stays queued.
      try { await bucket.delete(u.sourceKey); } catch (err) { /* best effort */ }
      await rpc(fetchImpl, "reading_admin_abort_upload", { p_upload_id: uploadId }, token);
      return fail(422, object && object.size === u.declaredBytes ? "not_a_pdf" : "size_mismatch");
    }
    const done = await rpc(fetchImpl, "reading_admin_complete_upload", { p_upload_id: uploadId, p_actual_bytes: object.size }, token);
    if (!done.ok) return rpcFailure(done);
    // Start preparation on the server: a browser that closes right now does not strand the upload.
    let dispatched = false;
    try { const d = await dispatchPrepare(env, fetchImpl, token); dispatched = !!(d.body && d.body.dispatched); } catch (err) { /* the queue is durable; the next dispatch picks it up */ }
    return json(200, Object.assign({}, done.body, { dispatched }));
  }

  // POST /upload/:id/abort
  if (action === "abort" && method === "POST") {
    const ab = await rpc(fetchImpl, "reading_admin_abort_upload", { p_upload_id: uploadId }, token);
    if (!ab.ok) return rpcFailure(ab);
    try {
      if (ab.body && ab.body.r2UploadId) await bucket.resumeMultipartUpload(ab.body.sourceKey, ab.body.r2UploadId).abort();
    } catch (err) { /* already gone */ }
    return json(200, { aborted: true });
  }

  return fail(404, "not_found");
}

// ---- Stage 149: notice, reader counts, lock ----------------------------------------------------------------------------------
async function handleNotice(request, env, deps) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return fail(405, "method_not_allowed");
  const r = await rpc(fetchImpl, "reading_public_notice", {}, null);
  if (!r.ok || !r.body || typeof r.body !== "object") return fail(502, "backend_error");
  const text = typeof r.body.message === "string" ? r.body.message.trim().slice(0, 500) : "";
  const shown = r.body.active === true && text !== "";
  const cache = previewKeyOf(env) ? "private, no-store" : "public, max-age=60";
  return json(200, { active: shown, message: shown ? text : null }, { "Cache-Control": cache });
}

// One reader view per device per edition per UTC day. The stored key is an HMAC of (device, edition, day) under the Worker's
// signing secret: the raw device id is never written, and the key cannot be reversed or linked across days.
// The Worker records with the server key (Stage 198). One network is also limited to VIEWS_PER_NETWORK_DAY counted devices
// per edition per day.
const VIEWS_PER_NETWORK_DAY = 20;

/** The network a request comes from: the IPv4 address, or the /64 of an IPv6 address (one line holds a whole /64). */
function networkOf(address) {
  const ip = String(address || "").trim().toLowerCase().split("%")[0];
  if (!ip) return "unknown";
  if (ip.indexOf(":") === -1) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return mapped[1];
  const halves = ip.split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const gap = halves.length > 1 ? new Array(Math.max(0, 8 - head.length - tail.length)).fill("0") : [];
  return head.concat(gap, tail).slice(0, 4).map((part) => part.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

async function handleView(request, env, deps, editionKey) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const now = (deps && deps.now) ? deps.now() : Date.now();
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "POST") return fail(405, "method_not_allowed");
  if (!ID_RE.test(editionKey)) return fail(404, "not_found");
  const device = request.headers.get("X-Reading-Device") || "";
  if (!DEVICE_RE.test(device)) return fail(400, "bad_device");
  const secret = urlSecretOf(env);
  const serviceKey = env && env.SUPABASE_SECRET_KEY;
  const nothing = new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  if (!secret || !serviceKey) return nothing;
  // Limits on counting only (a counted read is never shown to the reader). Failure to count is silent.
  const network = networkOf(request.headers.get("cf-connecting-ip"));
  const day = new Date(now).toISOString().slice(0, 10);
  const sessionHash = await hmacHex(secret, "view|" + editionKey + "|" + day + "|" + device);
  const limit = await meterCall(env, "v:" + network, { owner: globalThis.crypto.randomUUID(), edition: editionKey, pages: [sessionHash], minuteLimit: 30, hourLimit: 300 });
  if (!limit.ok) return nothing;
  const daily = await meterCall(env, "vd:" + network + "|" + editionKey, { op: "day", day: day, key: sessionHash, limit: VIEWS_PER_NETWORK_DAY });
  if (!daily.ok) return nothing;
  try {
    const recorded = await serviceRpc(fetchImpl, "reading_record_view", { p_edition_key: editionKey, p_session_hash: sessionHash }, serviceKey);
    if (!recorded.ok) console.warn(JSON.stringify({ event: "reading_view_not_counted", status: recorded.status }));
  } catch (err) {
    console.warn(JSON.stringify({ event: "reading_view_not_counted", status: 0 }));
  }
  return nothing;
}

async function handleAdminLock(request, env, fetchImpl, token) {
  if (isPreviewWorker(env)) return fail(503, "reading_admin_unconfigured");
  let body = null;
  try { body = await request.json(); } catch (err) { body = null; }
  const note = body && body.note != null ? String(body.note) : null;
  if (!body || typeof body.editionId !== "string" || !UUID_RE.test(body.editionId) || typeof body.locked !== "boolean" || (note !== null && note.length > 200)) {
    return fail(400, "invalid_request");
  }
  const r = await rpc(fetchImpl, "reading_admin_lock", { p_edition_id: body.editionId, p_locked: body.locked, p_note: note }, token);
  if (!r.ok) return rpcFailure(r);
  return json(200, r.body);
}

async function handleAdminNotice(request, env, fetchImpl, token) {
  if (isPreviewWorker(env)) return fail(503, "reading_admin_unconfigured");
  let body = null;
  try { body = await request.json(); } catch (err) { body = null; }
  if (!body || typeof body.active !== "boolean" || typeof body.body !== "string" || body.body.length > 500) return fail(400, "invalid_request");
  const r = await rpc(fetchImpl, "reading_admin_set_notice", { p_active: body.active, p_body: body.body }, token);
  if (!r.ok) return rpcFailure(r);
  return json(200, r.body);
}

// Kill switch: the Worker variable or secret READING_DISABLED set to "1" or "true" turns every /api/reading route off. It is checked
// before any other reading logic (no meter, no R2, no signing). Unset or any other value leaves reading on.
function readingDisabled(env) {
  const v = String((env && env.READING_DISABLED) || "").trim().toLowerCase();
  return v === "1" || v === "true";
}

async function handleReading(request, env, deps) {
  const url = new URL(request.url);
  const method = String(request.method || "GET").toUpperCase();
  const parts = url.pathname.replace(/^\/api\/reading\/?/, "").split("/").filter(Boolean);
  if (!parts.length) return fail(404, "not_found");
  let decoded;
  try { decoded = parts.map(decodeURIComponent); } catch (err) { return fail(404, "not_found"); }
  if (decoded.some(function (p) { return p.indexOf("/") !== -1 || p.indexOf("..") !== -1; })) return fail(404, "not_found");
  if (readingDisabled(env)) {
    // Kill switch: every route stays off (503) except the bare editions list, which answers like an empty catalog (200 []) so the
    // app's existing "nothing published" screen shows instead of a generic error. Nothing else here changes: asset, manifest,
    // page-window, staff and admin routes all still refuse with 503 while the switch is on.
    if (decoded.length === 1 && decoded[0] === "editions" && (method === "GET" || method === "HEAD")) {
      return json(200, [], { "Cache-Control": "private, no-store" });
    }
    return fail(503, "reading_disabled");
  }
  try {
    if (decoded.length === 1 && decoded[0] === "notice") return await handleNotice(request, env, deps);
    if (decoded.length === 1 && decoded[0] === "post-image") return await forum.handlePostImage(request, env, deps, forumHelpers);
    if (decoded.length === 1 && decoded[0] === "request-image") return await forum.handleRequestImage(request, env, deps, forumHelpers);
    if (decoded.length === 3 && decoded[0] === "editions" && decoded[2] === "view") return await handleView(request, env, deps, decoded[1]);
    if (decoded[0] === "editions" || decoded[0] === "asset") return await handlePublic(request, env, deps, decoded, method);
    if (decoded[0] === "download") return await handleDownload(request, env, deps, decoded, method);
    if (decoded[0] === "upload" || decoded[0] === "preview" || decoded[0] === "prepare") return await handleStaff(request, env, deps, decoded, method);
    if (decoded[0] === "admin") return await handleAdmin(request, env, deps, decoded, method);
    return fail(404, "not_found");
  } catch (err) {
    return fail(500, "internal_error");
  }
}

const forumHelpers = { json, fail, rpc, serviceRpc, bearer, storeLinks };

// ---- /post/<id>: the page of a shared «سۆھبەت» post ---------------------------------------------------------------------
function handlePostShare(request, env, deps) {
  return forum.handlePostShare(request, env, deps, forumHelpers);
}

// ---- share page: /read/<editionId> --------------------------------------------------------------------------------------
// The link someone sends. On a phone with the app installed, the universal link (apple-app-site-association, path /read/*) opens
// the book in the app. Otherwise this page shows the title, the cover and, while the app bar is on, the store badges. It never includes page
// images or the PDF. The cover is the one the book has everywhere (kutadgu-reading-cover.js), the PDF's cover picture included: that
// one picture is also in the public reading list, and here too it opens only with a signed link.
const PAGE_IMAGE_RE = /\/(?:fit|zoom)\.webp(?:\?|$)/i;

// The pictures the share page may show, first choice first; a PDF cover is signed here.
async function shareCovers(body, book, id, base, secret, nowMs) {
  const version = String(body.version || "");
  const server = absoluteCover(body.cover, base);
  const list = readingCover.coverSources({
    editionKey: id,
    cover: server,
    pdfCover: server && !readingCover.isPdfCover(server) && readingCover.pdfCoverPath(id, version) ? base + readingCover.pdfCoverPath(id, version) : "",
    ownCover: typeof body.ownCover === "boolean" ? body.ownCover : undefined,
    shop: absoluteCover(book.cover, base)
  }).filter(function (url) { return /^https:\/\//i.test(url) && !PAGE_IMAGE_RE.test(url); });
  const out = [];
  for (const url of list) {
    if (url.indexOf(base + "/api/reading/asset/") !== 0) { out.push(url); continue; }
    if (!secret) continue;
    const signed = await signedCover({ uri: url.split("?")[0] }, id, version, base, secret, nowMs);
    out.push(signed.uri);
  }
  return out;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c];
  });
}

function htmlResult(status, html, cacheControl) {
  const headers = new Headers({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": cacheControl, "X-Content-Type-Options": "nosniff" });
  return { status, headers, body: html };
}

const SHARE_SITE_NAME = "قۇتادغۇبىلىك كىتابخانىسى";
const SHARE_SITE_LOGO = "https://www.kutadgubilik.com/kutadgu-logo.png";

/* What WhatsApp, Telegram and the like show for a shared reading link. */
function sharePreviewTags(title, cover, url) {
  const meta = (kind, name, value) => '<meta ' + kind + '="' + name + '" content="' + escapeHtml(value) + '">';
  return meta("property", "og:site_name", SHARE_SITE_NAME)
    + meta("property", "og:type", "book")
    + meta("property", "og:title", title)
    + meta("property", "og:url", url)
    + meta("property", "og:image", cover || SHARE_SITE_LOGO)
    + meta("name", "twitter:card", cover ? "summary_large_image" : "summary");
}

// The store badges follow the website's app bar settings: none until the admin turns it on with a store address.
async function storeLinks(fetchImpl) {
  try {
    const res = await fetchImpl(images.SUPABASE_ORIGIN + "/rest/v1/store_app_banner?select=enabled,ios_url,android_url&id=eq.1", {
      headers: { apikey: images.SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + images.SUPABASE_PUBLISHABLE_KEY, Accept: "application/json" }
    });
    if (!res.ok) return { ios: "", android: "" };
    const rows = await res.json();
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row || row.enabled !== true) return { ios: "", android: "" };
    const only = (value, pattern) => (pattern.test(String(value || "")) ? String(value) : "");
    return { ios: only(row.ios_url, /^https:\/\/apps\.apple\.com\//), android: only(row.android_url, /^https:\/\/play\.google\.com\//) };
  } catch (err) { return { ios: "", android: "" }; }
}

const SHARE_READ_NOTE = "بۇ كىتابنى قۇتادغۇبىلىك دېتالىدا ھەقسىز ئوقۇغىلى بولىدۇ.";

// printedId: the store book whose printed copy is in stock (0: no line at all).
function sharePage(title, author, covers, url, printedId, links) {
  const safeTitle = escapeHtml(title);
  const cover = covers[0] || "";
  // A picture that does not load leaves the next one showing behind it (no script needed).
  const behind = covers.slice(1).map(function (c) { return "url(&quot;" + escapeHtml(c.replace(/["\\\r\n]/g, encodeURIComponent)) + "&quot;)"; }).join(",");
  const coverHtml = cover ? '<img class="cover" src="' + escapeHtml(cover) + '" alt="" width="240" height="340"' + (behind ? ' style="background-image:' + behind + '"' : "") + '>' : "";
  return '<!doctype html><html lang="ug" dir="rtl"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + safeTitle + '</title>'
    + sharePreviewTags(title, cover, url)
    + '<style>body{font-family:system-ui,sans-serif;margin:0;padding:24px;text-align:center;background:#faf7f2;color:#222}'
    + '.cover{width:200px;height:283px;object-fit:fill;background-size:100% 100%;border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,.15)}'
    + 'h1{font-size:22px;margin:16px 0 8px}.author{margin:0 0 4px;font-size:15px;color:#6b645a}.note{margin:14px 0 20px;font-size:14px;color:#24463a}'
    + 'a.badge{display:inline-block;margin:0 4px}a.badge img{height:40px;width:auto}'
    + 'a.store{display:inline-block;margin:0 4px;padding:9px 16px;border-radius:8px;background:#1f5a45;color:#fbf8f0;font-size:14px;text-decoration:none;vertical-align:top}'
    + 'a.print{display:block;margin:20px auto 0;width:max-content;padding:6px 0;color:#8a6a1f;font-size:14px;font-weight:300;text-decoration:none}</style></head><body>'
    + coverHtml
    + '<h1>' + safeTitle + '</h1>'
    + (author ? '<p class="author">' + escapeHtml(author) + '</p>' : "")
    + '<p class="note">' + SHARE_READ_NOTE + '</p>'
    + (links.ios ? '<a class="badge" href="' + escapeHtml(links.ios) + '"><img src="/assets/app/app-store-badge.svg" alt="Download on the App Store" width="120" height="40"></a>' : "")
    + (links.android ? '<a class="store" href="' + escapeHtml(links.android) + '">Google Play</a>' : "")
    + (printedId ? '<a class="print" href="/book/' + printedId + '">باسما نۇسخىسى بار ›</a>' : "")
    + '</body></html>';
}

// A link to a book that was removed, hidden or never published: a calm page, not an error.
function gonePage() {
  return '<!doctype html><html lang="ug" dir="rtl"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">'
    + '<title>بۇ كىتاب ئەمدى يوق</title>'
    + '<style>body{font-family:system-ui,sans-serif;margin:0;padding:72px 24px;text-align:center;background:#faf7f2;color:#222}'
    + 'h1{font-size:22px;margin:0 0 12px}p{font-size:15px;color:#6b645a;margin:0 0 28px}'
    + 'a.home{color:#8a6a1f;text-decoration:none;font-size:15px}</style></head><body>'
    + '<h1>بۇ كىتاب ئەمدى يوق</h1><p>ئۇ ئوقۇشتىن ئېلىۋېتىلگەن ياكى ھازىر ئوچۇق ئەمەس.</p>'
    + '<a class="home" href="https://www.kutadgubilik.com/">' + SHARE_SITE_NAME + '</a>'
    + '</body></html>';
}

// The shop's own record of an approved, active book (the same public read the storefront uses): its cover ("" when there
// is none) and, when the printed copy can be bought, its id (0 otherwise).
async function shopBook(fetchImpl, bookId) {
  const none = { cover: "", printedId: 0 };
  const id = Number(bookId);
  if (!Number.isSafeInteger(id) || id <= 0) return none;
  try {
    const res = await fetchImpl(images.SUPABASE_ORIGIN + "/rest/v1/books?select=image_url,stock,stock_status&id=eq." + id, {
      headers: { apikey: images.SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + images.SUPABASE_PUBLISHABLE_KEY, Accept: "application/json" }
    });
    if (!res.ok) return none;
    const rows = await res.json();
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return none;
    const inStock = stockRules.storefrontStockInfo(row, { stockEnforcement: true }).canBuy;
    return { cover: typeof row.image_url === "string" ? row.image_url.trim() : "", printedId: inStock ? id : 0 };
  } catch (err) { return none; }
}

async function handleShare(request, env, deps) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return htmlResult(405, "", "no-store");
  let id;
  try { id = decodeURIComponent(new URL(request.url).pathname.replace(/^\/read\//, "").replace(/\/$/, "")); } catch (err) { id = ""; }
  if (!ID_RE.test(id)) return htmlResult(404, "<!doctype html><title>404</title><p>not_found</p>", "no-store");
  const r = await rpc(fetchImpl, "reading_public_edition", { p_edition_key: id });
  if (!r.ok) return htmlResult(502, "", "no-store");
  if (!r.body) return htmlResult(404, gonePage(), "no-store");
  const title = String(r.body.title || "").trim() || "قۇتادغۇبىلىك كىتابخانىسى";
  const [book, links] = await Promise.all([shopBook(fetchImpl, r.body.bookId), storeLinks(fetchImpl)]);
  const now = (deps && deps.now) ? deps.now() : Date.now();
  const covers = await shareCovers(r.body, book, id, origin(request), urlSecretOf(env), now);
  const shareUrl = "https://www.kutadgubilik.com/read/" + encodeURIComponent(id);
  return htmlResult(200, sharePage(title, String(r.body.author || "").trim(), covers, shareUrl, book.printedId, links), "public, max-age=60");
}

module.exports = { handleReading, handleHarness, handleShare, handlePostShare, sweepDeletedBooks, sweepUnusedCovers, savedCover, releaseCover, networkOf, __resetGateMemo: function () { gateMemo.clear(); lastDispatchAt = 0; }, __signAssets: signAssets, GATE_MEMO_MS, PAGE_CACHE_SECONDS };
