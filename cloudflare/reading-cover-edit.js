"use strict";

// POST /api/reading/admin/cover/:editionId  -> stores a new cover for a reading book that is NOT linked to a shop book.
//
// The body is either a picture (JPEG, PNG or WebP bytes) or {"page": "<page id>" | null} to use a page of the book's own
// PDF (null: its PDF cover). Either way the picture is decoded and written again as a JPEG, never stored as sent, and never
// cropped. The answer is the public address of the stored picture; the admin then saves it with reading_admin_save_details,
// which accepts only an address under this book's own folder.
//
// Authorisation: the caller's own token runs the Stage 202 reads, which require an admin with AAL2 and refuse a linked
// book. No service key is used here.

const { productionUpload, canonicalCoverUrl } = require("./r2-cover-upload.js");

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_SIDE = 12000;
const MAX_PIXELS = 40 * 1000 * 1000;
const OUTPUT = Object.freeze({ width: 1200, height: 1800, quality: 85 });
const UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"];
const PAGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIX = "book-covers/reading-edit/";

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

/** h: { editionId, token, fetchImpl, rpc, rpcFailure, json, fail, bucket } from reading-api.js */
async function handleCoverEdit(request, env, h) {
  const { editionId, token, fetchImpl, rpc, rpcFailure, json, fail, bucket } = h;
  if (!UUID_RE.test(editionId)) return fail(404, "not_found");
  const id = editionId.toLowerCase();
  const gate = await rpc(fetchImpl, "reading_admin_details", { p_edition_id: id }, token);
  if (!gate.ok) return rpcFailure(gate);
  if (!gate.body || gate.body.linked !== false) return fail(409, "invalid_state");
  // The covers bucket is the live one: only the production Worker on the shop's own address writes it.
  if (!productionUpload(request, env) || !env.IMAGES || !env.COVERS) return fail(503, "cover_upload_unconfigured");

  const type = String(request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  let bytes;
  if (type === "application/json") {
    let body = null;
    try { body = await request.json(); } catch (err) { body = null; }
    const page = body ? body.page : undefined;
    if (page !== null && !(typeof page === "string" && PAGE_ID_RE.test(page))) return fail(400, "invalid_request");
    const source = await rpc(fetchImpl, "reading_admin_cover_source", { p_edition_id: id, p_page_id: page }, token);
    if (!source.ok) return rpcFailure(source);
    if (!source.body) return fail(404, "not_found");
    if (!bucket) return fail(503, "reading_storage_unconfigured");
    const object = await bucket.get(String(source.body));
    if (!object) return fail(404, "not_found");
    bytes = await new Response(object.body).arrayBuffer();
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
  await env.COVERS.put(key, picture, { httpMetadata: { contentType: "image/jpeg", cacheControl: "public, max-age=31536000, immutable" } });
  console.log(JSON.stringify({ event: "reading_cover_stored", editionId: id, bytes: picture.byteLength }));
  return json(201, { url: canonicalCoverUrl(key) });
}

module.exports = { handleCoverEdit, sniff, reencode, MAX_BYTES, MAX_SIDE, MAX_PIXELS, OUTPUT, PREFIX };
