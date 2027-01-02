"use strict";

// POST /api/reading/admin/cover/:editionId  -> stores a new cover for a reading book that is NOT linked to a shop book.
//
// The body is either a picture (JPEG, PNG or WebP bytes) or {"versionId": "<version>", "page": "<page id>" | null} to use a
// page of that version of the book's own PDF (null: its PDF cover). Either way the picture is decoded and written again as a
// JPEG, never stored as sent, and never cropped. The answer is the public address of the stored picture; the admin then
// saves it with reading_admin_save_details, which accepts only a picture recorded here as stored, for this book.
// With "preview": true nothing is stored: the PDF picture itself is returned, from the same version the save will use.
//
// Authorisation: the caller's own token runs the admin reads, which require an admin with AAL2 and refuse a linked book.
// The service key only keeps the record of stored pictures (Stage 205), so that a browser cannot write that record.
// A new picture is stored under reading-pending/, a folder no cover address can name: every version of the cover reader,
// including those of old preview Workers on the same bucket, serves book-covers/ keys only. It is moved to its own
// book-covers/reading-edit/ key once a save has taken it (at the first view, or by the scheduled pass). One that no book
// uses is removed after an hour (sweepCoverUploads).

const { productionUpload, canonicalCoverUrl } = require("./r2-cover-upload.js");

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_SIDE = 12000;
const MAX_PIXELS = 40 * 1000 * 1000;
const OUTPUT = Object.freeze({ width: 1200, height: 1800, quality: 85 });
const UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"];
const PAGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIX = "book-covers/reading-edit/";
const KEY_RE = /^book-covers\/reading-edit\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
const PENDING_PREFIX = "reading-pending/";
const UNUSED_MINUTES = 60;

/** Where a picture waits for its save: the same name, outside book-covers/. */
const pendingKey = (key) => PENDING_PREFIX + String(key).slice(PREFIX.length);

/** The signed-in person's id. Read only after the database has accepted the same token as an admin's. */
function subjectOf(token) {
  try {
    const part = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const sub = JSON.parse(atob(part + "=".repeat((4 - (part.length % 4)) % 4))).sub;
    return UUID_RE.test(String(sub || "")) ? String(sub) : "";
  } catch (err) {
    return "";
  }
}

/** Moves a picture a save has taken from the waiting folder to its public key. Nothing to do when it is not waiting. */
async function moveToPublic(covers, key) {
  const object = await covers.get(pendingKey(key));
  if (!object) return;
  await covers.put(key, await new Response(object.body).arrayBuffer(),
    { httpMetadata: { contentType: "image/jpeg", cacheControl: "public, max-age=31536000, immutable" } });
  await covers.delete(pendingKey(key));
}

/** The same, for a viewer's request (the caller has checked that a save took it). Only the shop's own site writes. */
async function publishCover(env, request, key) {
  if (!productionUpload(request, env) || !KEY_RE.test(String(key || ""))) return false;
  await moveToPublic(env.COVERS, key);
  return true;
}

/**
 * Removes the stored pictures that no book came to use, and moves to their public key the saved ones nobody has viewed yet.
 * service(name, args) calls the database with the service key.
 */
async function sweepCoverUploads(service, covers) {
  if (!covers || typeof covers.delete !== "function") return { ok: false, removed: 0 };
  const due = await service("reading_cover_uploads_expired", { p_minutes: UNUSED_MINUTES });
  if (!due.ok || !Array.isArray(due.body)) return { ok: false, removed: 0 };
  const gone = [];
  for (const key of due.body) {
    if (!KEY_RE.test(String(key))) continue;
    try { await covers.delete([pendingKey(key), key]); gone.push(key); } catch (err) { /* returned again by the next pass */ }
  }
  if (gone.length) await service("reading_cover_uploads_removed", { p_keys: gone });
  if (typeof covers.list === "function") {
    const page = await covers.list({ prefix: PENDING_PREFIX, limit: 100 });
    const waiting = (page.objects || []).map((o) => PREFIX + o.key.slice(PENDING_PREFIX.length)).filter((k) => KEY_RE.test(k));
    const used = waiting.length ? await service("reading_cover_files_in_use", { p_keys: waiting }) : null;
    if (used && used.ok && Array.isArray(used.body)) {
      for (const key of waiting) {
        if (used.body.indexOf(key) === -1) continue;
        try { await moveToPublic(covers, key); } catch (err) { /* the next pass tries again */ }
      }
    }
  }
  return { ok: true, removed: gone.length };
}

/** The picture type the first bytes say this is; "" for anything else (an SVG or other text never matches). */
function sniff(buffer) {
  const b = new Uint8Array(buffer, 0, Math.min(12, buffer.byteLength));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  const word = (at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
  if (b.length === 12 && word(0) === "RIFF" && word(8) === "WEBP") return "image/webp";
  return "";
}

const streamOf = (bytes) => new Blob([bytes]).stream();

/** The picture written again as a JPEG that fits inside OUTPUT (never enlarged, never cropped), or null if it cannot be. */
async function reencode(images, bytes) {
  try {
    const info = await images.info(streamOf(bytes));
    const w = Number(info && info.width), h = Number(info && info.height);
    if (!(w > 0) || !(h > 0) || w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS) return null;
    const result = await images.input(streamOf(bytes))
      .transform({ width: OUTPUT.width, height: OUTPUT.height, fit: "scale-down" })
      .output({ format: "image/jpeg", quality: OUTPUT.quality, background: "#ffffff" });
    const out = await result.response().arrayBuffer();
    return sniff(out) === "image/jpeg" ? out : null;
  } catch (err) {
    return null;
  }
}

/** h: { editionId, token, fetchImpl, rpc, rpcFailure, json, fail, bucket, service } from reading-api.js */
async function handleCoverEdit(request, env, h) {
  const { editionId, token, fetchImpl, rpc, rpcFailure, json, fail, bucket, service } = h;
  if (!UUID_RE.test(editionId)) return fail(404, "not_found");
  const id = editionId.toLowerCase();
  const gate = await rpc(fetchImpl, "reading_admin_details", { p_edition_id: id }, token);
  if (!gate.ok) return rpcFailure(gate);
  if (!gate.body || gate.body.linked !== false) return fail(409, "invalid_state");

  const type = String(request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  let pick = null;
  if (type === "application/json") {
    let body = null;
    try { body = await request.json(); } catch (err) { body = null; }
    const page = body ? body.page : undefined;
    if (page !== null && !(typeof page === "string" && PAGE_ID_RE.test(page))) return fail(400, "invalid_request");
    if (!UUID_RE.test(String(body.versionId || ""))) return fail(400, "invalid_request");
    pick = { page: page, versionId: String(body.versionId).toLowerCase(), preview: body.preview === true };
  }
  // the named picture of the named version, from the private bucket
  const pdfPicture = async () => {
    const source = await rpc(fetchImpl, "reading_admin_cover_source", { p_edition_id: id, p_page_id: pick.page, p_version_id: pick.versionId }, token);
    if (!source.ok) return { refused: rpcFailure(source) };
    if (!source.body) return { refused: fail(404, "not_found") };
    if (!bucket) return { refused: fail(503, "reading_storage_unconfigured") };
    const object = await bucket.get(String(source.body));
    if (!object) return { refused: fail(404, "not_found") };
    return { bytes: await new Response(object.body).arrayBuffer() };
  };
  if (pick && pick.preview) {
    const found = await pdfPicture();
    if (found.refused) return found.refused;
    const kind = sniff(found.bytes);
    if (!kind) return fail(415, "unsupported_type");
    return new Response(found.bytes, { status: 200, headers: { "Content-Type": kind, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }

  // The covers bucket is the live one: only the production Worker on the shop's own address writes it.
  if (!productionUpload(request, env) || !env.IMAGES || !env.COVERS || !service) return fail(503, "cover_upload_unconfigured");
  const actor = subjectOf(token);
  if (!actor) return fail(403, "forbidden");

  let bytes;
  if (pick) {
    const found = await pdfPicture();
    if (found.refused) return found.refused;
    bytes = found.bytes;
  } else {
    if (UPLOAD_TYPES.indexOf(type) === -1) return fail(415, "unsupported_type");
    if (Number(request.headers.get("content-length") || 0) > MAX_BYTES) return fail(413, "too_large");
    bytes = await request.arrayBuffer();
    if (!bytes.byteLength) return fail(400, "invalid_request");
    if (bytes.byteLength > MAX_BYTES) return fail(413, "too_large");
    if (sniff(bytes) !== type) return fail(415, "unsupported_type");
  }

  const picture = await reencode(env.IMAGES, bytes);
  if (!picture) return fail(415, "unsupported_type");
  const key = PREFIX + id + "/" + crypto.randomUUID() + ".jpg";
  // recorded first, so that a file can never be stored without being tracked
  const begun = await service("reading_cover_upload_begin", { p_edition_id: id, p_key: key, p_actor: actor });
  if (!begun.ok) return rpcFailure(begun);
  // private until saved: it waits where no cover address reaches it
  await env.COVERS.put(pendingKey(key), picture, { httpMetadata: { contentType: "image/jpeg", cacheControl: "no-store" } });
  const stored = await service("reading_cover_upload_stored", { p_key: key });
  if (!stored.ok) return rpcFailure(stored);
  console.log(JSON.stringify({ event: "reading_cover_stored", editionId: id, actor: actor, bytes: picture.byteLength }));
  try { await sweepCoverUploads(service, env.COVERS); } catch (err) { /* the scheduled pass does it too */ }
  return json(201, { url: canonicalCoverUrl(key) });
}

module.exports = { handleCoverEdit, publishCover, sweepCoverUploads, pendingKey, sniff, reencode, MAX_BYTES, MAX_SIDE, MAX_PIXELS, OUTPUT, PREFIX, PENDING_PREFIX, KEY_RE };
