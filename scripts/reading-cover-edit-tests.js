"use strict";
// The cover upload for a reading book that is not linked to a shop book: who may use it, what it accepts, and that only a
// re-encoded picture is ever stored, that it is recorded with the service key, that the reserved folder cannot be written
// by the general cover upload, and that unused and referenced pictures are handled. The database and Images are stand-ins.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const api = require("../cloudflare/reading-api.js");
const edit = require("../cloudflare/reading-cover-edit.js");
const upload = require("../cloudflare/r2-cover-upload.js");
const ops = require("../cloudflare/reading-admin-ops.js");

const ED = "aaaaaaaa-0000-4000-8000-000000000001";
const VERSION = "bbbbbbbb-0000-4000-8000-000000000001";
const ACTOR = "cccccccc-0000-4000-8000-000000000001";
const token = (name) => "h." + Buffer.from(JSON.stringify({ sub: ACTOR, name })).toString("base64url") + ".s";
const ADMIN = token("admin");
const pick = (page, extra) => ({ type: "application/json", body: JSON.stringify(Object.assign({ versionId: VERSION, page }, extra)) });
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');

function world(over) {
  const puts = [], calls = [], transforms = [], deleted = [];
  const state = Object.assign({ linked: false, source: "reading/x/p1/zoom.webp", size: { width: 2000, height: 3000 }, due: [] }, over);
  const fetchImpl = async (url, init) => {
    const name = String(url).split("/rpc/")[1];
    const auth = init.headers.Authorization;
    calls.push({ name, args: JSON.parse(init.body), auth, stored: puts.length });
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
    // the upload record is written and cleaned with the service key only
    if (/^reading_cover_upload/.test(name)) {
      if (auth !== "Bearer SERVICE") return reply(403, { code: "42501" });
      if (state.fails === name) return reply(400, { code: "55006" });
      return reply(200, name === "reading_cover_uploads_expired" ? state.due : null);
    }
    // the database refuses anyone who is not an admin with AAL2, whatever the Worker is asked
    if (auth !== "Bearer " + ADMIN) return reply(403, { code: "42501" });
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
    KUTADGU_HOST_MODE: "production", KUTADGU_R2_UPLOAD_ENABLED: "true", IMAGES, SUPABASE_SECRET_KEY: "SERVICE",
    COVERS: {
      async put(key, bytes, opts) { puts.push({ key, bytes: Buffer.from(bytes), opts }); },
      async delete(keys) { deleted.push(...[].concat(keys)); }
    },
    READING: { async get(key) { return key === state.source ? { body: WEBP } : null; } }
  };
  const send = async (o) => {
    const headers = {};
    if (o.token !== null) headers.Authorization = "Bearer " + (o.token || ADMIN);
    if (o.type) headers["Content-Type"] = o.type;
    const request = new Request((o.origin || "https://www.kutadgubilik.com") + "/api/reading/admin/cover/" + (o.id || ED),
      { method: o.method || "POST", headers, body: o.method === "GET" ? undefined : o.body });
    const response = await api.handleReading(request, o.env || env, { fetchImpl });
    const kind = response.headers.get("content-type") || "";
    return { status: response.status, kind, cache: response.headers.get("cache-control"),
      body: /json/.test(kind) ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  };
  return { send, puts, calls, transforms, deleted, env, fetchImpl };
}

(async () => {
  // --- an admin uploads a picture: it is written again as a JPEG into this book's own folder
  for (const [type, bytes] of [["image/jpeg", JPEG], ["image/png", PNG], ["image/webp", WEBP]]) {
    const w = world();
    const r = await w.send({ type, body: bytes });
    assert.strictEqual(r.status, 201, type);
    assert.match(r.body.url, new RegExp("^https://www\\.kutadgubilik\\.com/__r2/book-covers/reading-edit/" + ED + "/[0-9a-f-]{36}\\.jpg$"));
    assert.strictEqual(w.puts.length, 1);
    // it waits outside book-covers/, which no cover address can name, until a save takes it
    const key = r.body.url.slice(r.body.url.indexOf("book-covers/"));
    assert.strictEqual(w.puts[0].key, "reading-pending/" + key.slice("book-covers/reading-edit/".length));
    assert.deepStrictEqual(w.puts[0].bytes, JPEG, "what is stored is the re-encoded picture, not what was sent");
    assert.strictEqual(w.puts[0].opts.httpMetadata.contentType, "image/jpeg");
    assert.strictEqual(w.puts[0].opts.httpMetadata.cacheControl, "no-store");
    assert.strictEqual(w.transforms[0].t.fit, "scale-down", "never cropped, never enlarged");
    assert.strictEqual(w.transforms[0].o.format, "image/jpeg");
    // recorded before the file is written and confirmed after it, with the service key and the admin's own id
    const begun = w.calls.find((c) => c.name === "reading_cover_upload_begin"), done = w.calls.find((c) => c.name === "reading_cover_upload_stored");
    assert.deepStrictEqual([begun.args, begun.stored, begun.auth], [{ p_edition_id: ED, p_key: key, p_actor: ACTOR }, 0, "Bearer SERVICE"]);
    assert.deepStrictEqual([done.args, done.stored], [{ p_key: key }, 1]);
  }

  // --- or picks a page of the book's PDF, or the PDF's cover
  for (const page of ["p1", null]) {
    const w = world();
    const r = await w.send(pick(page));
    assert.strictEqual(r.status, 201);
    assert.deepStrictEqual(w.calls.find((c) => c.name === "reading_admin_cover_source").args, { p_edition_id: ED, p_page_id: page, p_version_id: VERSION });
    assert.strictEqual(w.puts.length, 1);
    // the preview is the picture of that same version, and stores nothing
    const p = world();
    const shown = await p.send(pick(page, { preview: true }));
    assert.deepStrictEqual([shown.status, shown.kind, shown.cache], [200, "image/webp", "no-store"]);
    assert.deepStrictEqual(shown.body, WEBP);
    assert.deepStrictEqual(p.calls.find((c) => c.name === "reading_admin_cover_source").args, { p_edition_id: ED, p_page_id: page, p_version_id: VERSION });
    assert.deepStrictEqual([p.puts.length, p.transforms.length, p.calls.filter((c) => /^reading_cover_upload/.test(c.name)).length], [0, 0, 0]);
  }

  // --- anyone else is refused and nothing is written
  for (const [who, status] of [[null, 401], [token("member"), 403], [token("staff"), 403]]) {
    for (const send of [{ type: "image/jpeg", body: JPEG }, pick("p1"), pick("p1", { preview: true })]) {
      const w = world();
      const r = await w.send(Object.assign({ token: who }, send));
      assert.strictEqual(r.status, status, String(who));
      assert.strictEqual(w.puts.length, 0);
      assert.ok(!w.calls.some((c) => c.name === "reading_admin_cover_source" || c.auth === "Bearer SERVICE"), "no storage key is read and the service key is not used for a refused caller");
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
    [pick("../x"), 400],
    [{ type: "application/json", body: '{"page":"p1"}' }, 400],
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
  assert.strictEqual((await w.send(pick("p9"))).status, 404);

  // --- a record that cannot be written: nothing is stored; one that cannot be confirmed: no address is handed out
  w = world({ fails: "reading_cover_upload_begin" });
  assert.strictEqual((await w.send({ type: "image/jpeg", body: JPEG })).status, 409);
  assert.strictEqual(w.puts.length, 0);
  w = world({ fails: "reading_cover_upload_stored" });
  r = await w.send({ type: "image/jpeg", body: JPEG });
  assert.strictEqual(r.status, 409);
  assert.ok(!r.body.url);
  w = world();
  assert.strictEqual((await w.send({ env: Object.assign({}, w.env, { SUPABASE_SECRET_KEY: "" }), type: "image/jpeg", body: JPEG })).status, 503);
  assert.strictEqual(w.puts.length, 0);

  // --- unused pictures are removed: only keys of this folder, and only what the database hands back
  const due = "book-covers/reading-edit/" + ED + "/11111111-2222-4333-8444-555555555555.jpg";
  w = world({ due: [due, "book-covers/hero/other.jpg", "reading-source/x.pdf"] });
  assert.deepStrictEqual(await api.sweepUnusedCovers(w.env, { fetchImpl: w.fetchImpl }), { ok: true, removed: 1 });
  assert.deepStrictEqual(w.deleted, [edit.pendingKey(due), due]);
  assert.deepStrictEqual(w.calls.map((c) => [c.name, c.auth]), [["reading_cover_uploads_expired", "Bearer SERVICE"], ["reading_cover_uploads_removed", "Bearer SERVICE"]]);
  assert.deepStrictEqual(w.calls[1].args, { p_keys: [due] });
  assert.strictEqual((await api.sweepUnusedCovers(Object.assign({}, w.env, { KUTADGU_HOST_MODE: "preview" }), {})).ok, false);

  // --- the pass also moves a saved picture that nobody has viewed yet; one still unsaved stays where no address reaches it
  {
    const saved = due, unsaved = due.replace("11111111", "33333333");
    const store = new Map([[edit.pendingKey(saved), JPEG], [edit.pendingKey(unsaved), PNG]]);
    const covers = {
      async get(k) { return store.has(k) ? { body: new Blob([store.get(k)]).stream() } : null; },
      async put(k, bytes) { store.set(k, Buffer.from(bytes)); },
      async delete(keys) { [].concat(keys).forEach((k) => store.delete(k)); },
      async list(o) { return { objects: [...store.keys()].filter((k) => k.startsWith(o.prefix)).map((key) => ({ key })) }; }
    };
    const asked = [];
    await edit.sweepCoverUploads(async (name, args) => {
      asked.push([name, args]);
      return { ok: true, body: name === "reading_cover_files_in_use" ? [saved] : [] };
    }, covers);
    assert.deepStrictEqual([...store.keys()].sort(), [saved, edit.pendingKey(unsaved)].sort());
    assert.deepStrictEqual(store.get(saved), JPEG);
    assert.deepStrictEqual(asked[1], ["reading_cover_files_in_use", { p_keys: [saved, unsaved] }]);
  }

  // --- the general cover upload cannot write in the edit window's folder, as a file or as a rendition of one
  for (const key of [due, "book-covers/Reading-Edit/x.jpg", "book-covers/variants/v1/w400/reading-edit/" + ED + "/a.jpg.webp", "book-covers/x/reading-edit/a.jpg"]) {
    assert.strictEqual(upload.safeObjectKey(key, /webp$/.test(key) ? "image/webp" : "image/jpeg"), "", key);
  }
  assert.strictEqual(upload.safeObjectKey("book-covers/reading-crop/p1s0-0123456789abcdef-01234567.jpg", "image/jpeg") !== "", true);
  const uploadAs = async (headers) => {
    const put = [];
    const res = await upload.handleR2CoverUpload(new Request("https://www.kutadgubilik.com/api/r2-cover-upload",
      { method: "POST", headers: Object.assign({ Authorization: "Bearer h." + Buffer.from('{"aal":"aal2"}').toString("base64url") + ".s", "Content-Type": "image/jpeg" }, headers), body: JPEG }),
      { KUTADGU_HOST_MODE: "production", KUTADGU_R2_UPLOAD_ENABLED: "true", COVERS: { async head() { return null; }, async put(k) { put.push(k); } } },
      { fetchImpl: async (url) => ({ ok: true, json: async () => (/auth\/v1\/user/.test(url) ? { id: ACTOR } : true) }) });
    return [res.status, put.length];
  };
  assert.deepStrictEqual(await uploadAs({ "x-kutadgu-object-key": "book-covers/a.jpg" }), [201, 1]);
  assert.deepStrictEqual(await uploadAs({ "x-kutadgu-object-key": due }), [400, 0]);
  assert.deepStrictEqual(await uploadAs({ "x-kutadgu-object-key": "book-covers/a.jpg", "x-kutadgu-source-key": due }), [400, 0]);

  // --- deleting a reading book removes its edit covers, saved or waiting, and keeps any that something else still shows
  const other = due.replace("11111111", "22222222"), waiting = edit.pendingKey(due.replace("11111111", "44444444"));
  for (const [inUse, removed] of [[[other], [due, waiting]], [[], [due, other, waiting]], [null, []]]) {
    const files = new Set([due, other, waiting]);
    const covers = { async list(o) { return { objects: [...files].filter((k) => k.startsWith(o.prefix)).map((key) => ({ key })), truncated: false }; },
      async delete(keys) { [].concat(keys).forEach((k) => files.delete(k)); } };
    const empty = { async list() { return { objects: [], truncated: false }; }, async delete() {} };
    const asked = [];
    const result = await ops.retryStorageCleanup(VERSION, { source: empty, target: empty, covers, log() {},
      rpc: async (name, args) => {
        asked.push(name);
        if (name === "reading_storage_cleanup_get") return { ok: true, body: { editionId: ED, editionKey: "dg-x", versionIds: [], state: "pending", coverUrl: null, keptCovers: [] } };
        if (name === "reading_cover_files_in_use") return inUse ? { ok: true, body: inUse } : { ok: false, body: null };
        return { ok: true, body: null };
      } });
    assert.deepStrictEqual([...files].sort(), [due, other, waiting].filter((k) => removed.indexOf(k) === -1).sort(), JSON.stringify(inUse));
    assert.strictEqual(result.ok, !!inUse);
    assert.ok(asked.includes(inUse ? "reading_storage_cleanup_done" : "reading_storage_cleanup_failed"));
  }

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

  assert.deepStrictEqual(parsed.env.production.triggers.crons, ["0 * * * *"]);
  assert.ok(/getUTCHours\(\) % 6 !== 0\) return;/.test(fs.readFileSync(path.join(__dirname, "..", "cloudflare", "worker.js"), "utf8")), "only every sixth hourly run does the older jobs");

  // --- a stored picture is public only once a save has taken it
  {
    const coverRead = require("../cloudflare/r2-cover-read.js");
    const dispatch = require("../cloudflare/preview-dispatch.js");
    const key = "book-covers/reading-edit/" + ED + "/11111111-2222-3333-4444-555555555555.jpg";
    const waits = edit.pendingKey(key);
    const readEnv = Object.assign({}, w.env, { KUTADGU_R2_READ_ENABLED: "true" });
    const bucket = () => {
      const store = new Map([[waits, { bytes: JPEG, httpMetadata: { contentType: "image/jpeg", cacheControl: "no-store" } }]]);
      const as = (o) => o && { body: new Blob([o.bytes]).stream(), httpMetadata: o.httpMetadata, size: o.bytes.length };
      return { store, async get(k) { return as(store.get(k)) || null; }, async head(k) { return as(store.get(k)) || null; },
        async put(k, bytes, opts) { store.set(k, { bytes: Buffer.from(bytes), httpMetadata: opts.httpMetadata }); },
        async delete(k) { store.delete(k); } };
    };
    const asked = [];
    const rpcSaying = (answer) => async (url, init) => {
      asked.push([String(url).split("/rpc/")[1], JSON.parse(init.body), init.headers.Authorization]);
      if (answer === "error") throw new Error("down");
      return { ok: answer !== null, status: answer === null ? 500 : 200, json: async () => (answer ? [key] : []) };
    };
    const get = async (covers, answer, method, path, env) => {
      const here = Object.assign({}, env || readEnv, { COVERS: covers });
      const request = new Request("https://www.kutadgubilik.com/__r2/" + (path || key), { method: method || "GET" });
      const r = await coverRead.handleR2CoverRead(request, here, { releaseCover: (k) => api.releaseCover(here, request, k, { fetchImpl: rpcSaying(answer) }) });
      return { status: r.status, cache: r.headers.get("cache-control"), body: r.body ? Buffer.from(await new Response(r.body).arrayBuffer()) : null };
    };
    // not saved, or the database cannot say: nothing is sent, and nothing moves
    for (const [answer, status] of [[false, 404], [null, 503], ["error", 503]]) {
      const covers = bucket();
      for (const method of ["GET", "HEAD"]) {
        const r = await get(covers, answer, method);
        assert.deepStrictEqual([r.status, r.cache], [status, "no-store"], String(answer));
        assert.ok(!r.body || !r.body.equals(JPEG), "the picture is not sent");
      }
      assert.deepStrictEqual([...covers.store.keys()], [waits], "still waiting");
    }
    // the waiting place itself is no cover address, and a reader without the release (every earlier Worker) finds nothing
    assert.strictEqual((await get(bucket(), true, "GET", waits)).status, 400);
    const old = await coverRead.handleR2CoverRead(new Request("https://www.kutadgubilik.com/__r2/" + key), Object.assign({}, readEnv, { COVERS: bucket() }));
    assert.strictEqual(old.status, 404);

    const covers = bucket();
    asked.length = 0;
    let r = await get(covers, true);
    assert.deepStrictEqual([r.status, r.cache, r.body], [200, "public, max-age=31536000, immutable", JPEG]);
    assert.deepStrictEqual(asked, [["reading_cover_files_in_use", { p_keys: [key] }, "Bearer SERVICE"]]);
    assert.deepStrictEqual([...covers.store.keys()], [key], "moved to its own address");
    r = await get(covers, false);
    assert.deepStrictEqual([r.status, r.body, asked.length], [200, JPEG, 1], "once moved, the database is not asked again");

    // only the shop's own site moves it
    const elsewhere = bucket();
    assert.strictEqual(await edit.publishCover(Object.assign({}, readEnv, { COVERS: elsewhere }), new Request("https://example.workers.dev/__r2/" + key), key), false);
    assert.deepStrictEqual([...elsewhere.store.keys()], [waits]);
    // without the service key it cannot tell
    assert.strictEqual(await api.savedCover(Object.assign({}, w.env, { SUPABASE_SECRET_KEY: "" }), key, { fetchImpl: rpcSaying(true) }), null);
    // an address that is no edit cover never asks
    asked.length = 0;
    assert.strictEqual(await api.releaseCover(Object.assign({}, readEnv, { COVERS: bucket() }), new Request("https://www.kutadgubilik.com/"), "book-covers/a.jpg", { fetchImpl: rpcSaying(true) }), false);
    assert.strictEqual(asked.length, 0);
    const through = await dispatch.dispatch(new Request("https://www.kutadgubilik.com/__r2/" + key),
      Object.assign({}, readEnv, { COVERS: bucket() }), { fetchImpl: rpcSaying(false) });
    assert.strictEqual(through.status, 404, "the route that serves covers applies the rule");
    const served = await dispatch.dispatch(new Request("https://www.kutadgubilik.com/__r2/" + key),
      Object.assign({}, readEnv, { COVERS: bucket() }), { fetchImpl: rpcSaying(true) });
    assert.strictEqual(served.status, 200);
  }

  console.log("reading cover edit tests: PASS");
})().catch((e) => { console.error(e); process.exit(1); });
