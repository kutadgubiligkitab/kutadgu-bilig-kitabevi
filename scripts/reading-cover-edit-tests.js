"use strict";
// The cover upload for a reading book that is not linked to a shop book: who may use it, what it accepts, and that only a
// re-encoded picture is ever stored. The database and the Images binding are stand-ins.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const api = require("../cloudflare/reading-api.js");
const edit = require("../cloudflare/reading-cover-edit.js");

const ED = "aaaaaaaa-0000-4000-8000-000000000001";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');

function world(over) {
  const puts = [], calls = [], transforms = [];
  const state = Object.assign({ linked: false, source: "reading/x/p1/zoom.webp", size: { width: 2000, height: 3000 } }, over);
  const fetchImpl = async (url, init) => {
    const name = String(url).split("/rpc/")[1];
    const auth = init.headers.Authorization;
    calls.push({ name, args: JSON.parse(init.body), auth });
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
    // the database refuses anyone who is not an admin with AAL2, whatever the Worker is asked
    if (auth !== "Bearer ADMIN") return reply(403, { code: "42501" });
    if (name === "reading_admin_details") return reply(200, { id: ED, linked: state.linked });
    if (name === "reading_admin_cover_source") return reply(200, state.source);
    return reply(404, null);
  };
  const IMAGES = {
    async info() { if (state.broken) throw new Error("not an image"); return Object.assign({ format: "image/jpeg" }, state.size); },
    input() {
      return { transform(t) { return { async output(o) { transforms.push({ t, o }); return { response: () => new Response(JPEG) }; } }; } };
    }
  };
  const env = {
    KUTADGU_HOST_MODE: "production", KUTADGU_R2_UPLOAD_ENABLED: "true", IMAGES,
    COVERS: { async put(key, bytes, opts) { puts.push({ key, bytes: Buffer.from(bytes), opts }); } },
    READING: { async get(key) { return key === state.source ? { body: WEBP } : null; } }
  };
  const send = async (o) => {
    const headers = {};
    if (o.token !== null) headers.Authorization = "Bearer " + (o.token || "ADMIN");
    if (o.type) headers["Content-Type"] = o.type;
    const request = new Request((o.origin || "https://www.kutadgubilik.com") + "/api/reading/admin/cover/" + (o.id || ED),
      { method: o.method || "POST", headers, body: o.method === "GET" ? undefined : o.body });
    const response = await api.handleReading(request, o.env || env, { fetchImpl });
    return { status: response.status, body: await response.json() };
  };
  return { send, puts, calls, transforms, env };
}

(async () => {
  // --- an admin uploads a picture: it is written again as a JPEG into this book's own folder
  for (const [type, bytes] of [["image/jpeg", JPEG], ["image/png", PNG], ["image/webp", WEBP]]) {
    const w = world();
    const r = await w.send({ type, body: bytes });
    assert.strictEqual(r.status, 201, type);
    assert.match(r.body.url, new RegExp("^https://www\\.kutadgubilik\\.com/__r2/book-covers/reading-edit/" + ED + "/[0-9a-f-]{36}\\.jpg$"));
    assert.strictEqual(w.puts.length, 1);
    assert.strictEqual(r.body.url.slice(r.body.url.indexOf("book-covers/")), w.puts[0].key);
    assert.deepStrictEqual(w.puts[0].bytes, JPEG, "what is stored is the re-encoded picture, not what was sent");
    assert.strictEqual(w.puts[0].opts.httpMetadata.contentType, "image/jpeg");
    assert.strictEqual(w.transforms[0].t.fit, "scale-down", "never cropped, never enlarged");
    assert.strictEqual(w.transforms[0].o.format, "image/jpeg");
  }

  // --- or picks a page of the book's PDF, or the PDF's cover
  for (const page of ["p1", null]) {
    const w = world();
    const r = await w.send({ type: "application/json", body: JSON.stringify({ page }) });
    assert.strictEqual(r.status, 201);
    assert.deepStrictEqual(w.calls.find((c) => c.name === "reading_admin_cover_source").args, { p_edition_id: ED, p_page_id: page });
    assert.strictEqual(w.puts.length, 1);
  }

  // --- anyone else is refused and nothing is written
  for (const [token, status] of [[null, 401], ["MEMBER", 403], ["STAFF", 403]]) {
    for (const send of [{ type: "image/jpeg", body: JPEG }, { type: "application/json", body: '{"page":"p1"}' }]) {
      const w = world();
      const r = await w.send(Object.assign({ token }, send));
      assert.strictEqual(r.status, status, String(token));
      assert.strictEqual(w.puts.length, 0);
      assert.ok(!w.calls.some((c) => c.name === "reading_admin_cover_source"), "no storage key is read for a refused caller");
    }
  }

  // --- a linked book takes its cover from the shop: nothing is stored for it here
  let w = world({ linked: true });
  let r = await w.send({ type: "image/jpeg", body: JPEG });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(w.puts.length, 0);

  // --- only real JPEG, PNG and WebP pictures of a sensible size
  w = world();
  for (const [send, status] of [
    [{ type: "image/svg+xml", body: SVG }, 415],
    [{ type: "image/png", body: SVG }, 415],
    [{ type: "image/jpeg", body: PNG }, 415],
    [{ type: "image/gif", body: Buffer.from("GIF89a......") }, 415],
    [{ type: "text/plain", body: "x" }, 415],
    [{ type: "image/jpeg", body: Buffer.alloc(0) }, 400],
    [{ type: "image/jpeg", body: Buffer.concat([JPEG, Buffer.alloc(edit.MAX_BYTES)]) }, 413],
    [{ type: "application/json", body: "not json" }, 400],
    [{ type: "application/json", body: '{"page":"../x"}' }, 400],
    [{ type: "application/json", body: '{"key":"reading-source/E/V.pdf"}' }, 400],
    [{ id: "nope", type: "image/jpeg", body: JPEG }, 404],
    [{ method: "GET" }, 405]
  ]) {
    assert.strictEqual((await w.send(send)).status, status, JSON.stringify([send.type, send.id, send.method]));
  }
  assert.strictEqual(w.puts.length, 0);
  for (const over of [{ broken: true }, { size: { width: 20000, height: 10 } }, { size: { width: 9000, height: 9000 } }, { size: {} }]) {
    w = world(over);
    assert.strictEqual((await w.send({ type: "image/jpeg", body: JPEG })).status, 415, JSON.stringify(over));
    assert.strictEqual(w.puts.length, 0);
  }
  w = world({ source: null });
  assert.strictEqual((await w.send({ type: "application/json", body: '{"page":"p9"}' })).status, 404);

  // --- the live covers bucket is written only by the production Worker on the shop's address
  w = world();
  for (const env of [
    Object.assign({}, w.env, { KUTADGU_HOST_MODE: "preview" }),
    Object.assign({}, w.env, { KUTADGU_R2_UPLOAD_ENABLED: "false" }),
    Object.assign({}, w.env, { IMAGES: undefined })
  ]) {
    assert.strictEqual((await w.send({ env, type: "image/jpeg", body: JPEG })).status, 503);
  }
  assert.strictEqual((await w.send({ origin: "https://example.workers.dev", type: "image/jpeg", body: JPEG })).status, 503);
  assert.strictEqual(w.puts.length, 0);

  const config = fs.readFileSync(path.join(__dirname, "..", "wrangler.jsonc"), "utf8");
  const parsed = JSON.parse(config);
  assert.deepStrictEqual([parsed.images, parsed.env.production.images], [{ binding: "IMAGES" }, { binding: "IMAGES" }], "the Images binding is not inherited: both need it");

  console.log("reading cover edit tests: PASS");
})().catch((e) => { console.error(e); process.exit(1); });
