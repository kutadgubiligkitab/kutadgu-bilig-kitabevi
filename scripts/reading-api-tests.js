"use strict";
// Worker reading API: public delivery, hidden/unpublished refusal, staff auth forwarding, streaming multipart upload.
const assert = require("assert");
const api = require("../cloudflare/reading-api.js");
const dispatch = require("../cloudflare/preview-dispatch.js");
const { takePages, releasePages, takeDaily } = require("../cloudflare/page-meter.js");

// An in-memory stand-in for the READING_METER Durable Object namespace: the same decision as the real object.
function fakeMeter(now) {
  const store = new Map(); const names = [];
  return { names, store, idFromName: (n) => n, get: (id) => ({ fetch: async (_u, init) => {
    names.push(id);
    const b = JSON.parse(init.body);
    if (b.op === "release") {
      store.set(id, releasePages(store.get(id), b.counted));
      return new Response(JSON.stringify({ ok: true, scope: null }), { headers: { "content-type": "application/json" } });
    }
    if (b.op === "day") {
      const d = takeDaily(store.get(id), b);
      if (d.ok) store.set(id, d.state);
      return new Response(JSON.stringify({ ok: d.ok, scope: d.ok ? null : "day" }), { headers: { "content-type": "application/json" } });
    }
    const r = takePages(store.get(id), { owner: b.owner, edition: b.edition, pages: b.pages, minuteLimit: b.minuteLimit, hourLimit: b.hourLimit, now: now() });
    if (r.ok) store.set(id, r.state);
    return new Response(JSON.stringify({ ok: r.ok, scope: r.scope, counted: r.counted }), { headers: { "content-type": "application/json" } });
  } }) };
}

// The Worker fails closed: public reading routes need the signing secret (and the meter for manifests and windows). These helpers
// supply them for the tests that are not about signing or metering themselves.
const SIGN_KEY = "t".repeat(48);
function cfg(env) {
  return Object.assign({ READING_URL_SECRET: SIGN_KEY, READING_METER: fakeMeter(() => 1000) }, env);
}
/** A page-image path with a valid, unexpired signature for `now` (the same signature the Worker issues). */
async function signedAsset(path, now) {
  const parts = path.split("/");
  const s = await api.__signAssets(SIGN_KEY, parts[4], parts[5], parts[6], now);
  return `${path}?exp=${s.exp}&sig=${s.sig}`;
}

function fakeBucket(seed) {
  const objects = new Map(Object.entries(seed || {}));
  const uploads = new Map();
  return {
    objects, uploads,
    async get(key, opts) {
      const v = objects.get(key); if (v == null) return null;
      const buf = Buffer.isBuffer(v) ? v : Buffer.from(v);
      const slice = opts && opts.range ? buf.subarray(opts.range.offset, opts.range.offset + opts.range.length) : buf;
      return { body: slice, size: buf.length, etag: "e", httpEtag: '"e"', arrayBuffer: async () => slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.length) };
    },
    async head(key) { const v = objects.get(key); return v == null ? null : { size: Buffer.from(v).length, body: null }; },
    async delete(key) { objects.delete(key); },
    async createMultipartUpload(key) { const id = "mp" + uploads.size; uploads.set(id, { key, parts: new Map() }); return { uploadId: id, abort: async () => uploads.delete(id) }; },
    resumeMultipartUpload(key, id) {
      const u = uploads.get(id);
      return {
        async uploadPart(n, body) { const chunks = []; for await (const c of body) chunks.push(Buffer.from(c)); const b = Buffer.concat(chunks); u.parts.set(n, b); return { partNumber: n, etag: "etag" + n }; },
        async complete(list) { const b = Buffer.concat(list.map((p) => u.parts.get(p.partNumber))); objects.set(key, b); return { size: b.length }; },
        async abort() { uploads.delete(id); }
      };
    }
  };
}

const PKEY = "preview-key-0123456789abcdef0123456789abcdef";
function backend(state) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const name = String(url).split("/rpc/")[1];
    const args = JSON.parse(init.body || "{}");
    const auth = init.headers.Authorization;
    calls.push({ name, args, auth });
    const staff = auth === "Bearer STAFF";
    const reply = (body, status = 200, code) => ({ ok: status < 400, status, json: async () => (code ? { code } : body) });
    if (name.startsWith("reading_admin_") && !staff) return reply(null, 403, "42501");
    switch (name) {
      case "reading_public_editions": return reply(state.editions);
      case "reading_public_edition": return reply(state.manifest[args.p_edition_key] || null);
      case "reading_public_asset": return reply(state.assets[[args.p_edition_key, args.p_version, args.p_page_id, args.p_variant].join("/")] || null);
      case "reading_preview_editions": return reply(args.p_key === PKEY ? state.previewEditions : []);
      case "reading_preview_edition": return reply(args.p_key === PKEY ? (state.previewManifest[args.p_edition_key] || null) : null);
      case "reading_preview_asset": return reply(args.p_key === PKEY ? (state.previewAssets[[args.p_edition_key, args.p_version, args.p_page_id, args.p_variant].join("/")] || null) : null);
      case "reading_admin_upload_state": return reply(state.upload);
      case "reading_admin_mark_storage": state.storage = args.p_storage; return reply(null, 204);
      case "reading_admin_attach_r2_upload": state.upload.r2UploadId = args.p_r2_upload_id; return reply(null, 204);
      case "reading_admin_record_part": state.upload.parts.push({ partNumber: args.p_part_number, etag: args.p_etag, bytes: args.p_bytes }); return reply(null, 204);
      case "reading_admin_complete_upload": state.upload.status = "completed"; return reply({ status: "queued" });
      case "reading_admin_abort_upload": state.aborted = true; return reply({ r2UploadId: state.upload.r2UploadId, sourceKey: state.upload.sourceKey });
      case "reading_admin_cancel_preparation": return reply(state.cancel);
      case "reading_admin_preview_asset": return reply(state.previewKey);
      default: return reply(null, 404);
    }
  };
  return { fetchImpl, calls };
}

const UP = "11111111-2222-4333-8444-555555555555";
const VER = "99999999-2222-4333-8444-555555555555";
const req = (path, init) => new Request("https://www.kutadgubilik.com" + path, init);
const PUB = { editionId: "bk-1", version: "v3", title: "T", author: "A", cover: "/covers/1.webp", bookId: 1, pageCount: 2, publishedAt: "x" };

(async () => {
  // --- public catalog + manifest: shape is the mobile contract, with absolute https URLs and no private keys
  let st = { editions: [PUB], manifest: { "bk-1": { editionId: "bk-1", version: "v3", title: "T", author: "A", cover: "https://x/c.webp", bookId: 1, pageCount: 2,
      pages: [{ id: "p1", number: 1, blank: false, fit: { w: 1170, h: 1600 }, zoom: { w: 1945, h: 2660 } }, { id: "p2", number: 2, blank: true, fit: { w: 1170, h: 1600 }, zoom: null }] } },
    assets: { "bk-1/v3/p1/fit": "reading-pages/V/p1.fit.webp" }, upload: null };
  let b = backend(st); let bucket = fakeBucket({ "reading-pages/V/p1.fit.webp": "IMG" });
  api.__resetGateMemo();
  let r = await api.handleReading(req("/api/reading/editions"), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  let j = await r.json();
  assert.strictEqual(r.status, 200);
  // a shop cover also names the PDF's page (signed), for when the shop picture does not load
  assert.match(j[0].pdfCover.uri, /^https:\/\/www\.kutadgubilik\.com\/api\/reading\/asset\/bk-1\/v3\/cover\/cover\.webp\?exp=\d+&sig=[0-9a-f]{64}$/);
  delete j[0].pdfCover;
  assert.deepStrictEqual(j[0], { editionId: "bk-1", version: "v3", title: "T", authors: ["A"], cover: { uri: "https://www.kutadgubilik.com/covers/1.webp" }, bookId: 1, pageCount: 2, firstPublishedAt: null, locked: false, lockedNote: null });
  assert.ok(b.calls.every((c) => c.auth.includes("sb_publishable")), "public routes must not use a user token");
  r = await api.handleReading(req("/api/reading/editions/bk-1"), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  j = await r.json();
  assert.strictEqual(j.direction, "rtl");
  assert.ok(j.pages[0].fit.source.uri.startsWith("https://www.kutadgubilik.com/api/reading/asset/bk-1/v3/p1/fit.webp?exp="), "the page image URL is signed");
  assert.strictEqual(j.pages[1].zoom, null);
  assert.ok(!/reading-pages|reading-source|\.pdf|rights|evidence|fingerprint/i.test(JSON.stringify(j).replace(/api\/reading\/asset/g, "")), "private key leaked");
  r = await api.handleReading(req("/api/reading/editions/nope"), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 404);

  // --- asset delivery: authorised per request; cache is private; hidden => 404 even for a known url
  r = await api.handleReading(req(await signedAsset("/api/reading/asset/bk-1/v3/p1/fit.webp", 1700000000000)), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl, now: () => 1700000000000 });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get("content-type"), "image/webp");
  assert.match(r.headers.get("cache-control"), /^private, max-age=300$/);
  delete st.assets["bk-1/v3/p1/fit"]; // edition hidden
  r = await api.handleReading(req(await signedAsset("/api/reading/asset/bk-1/v3/p1/fit.webp", 1700000000000)), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl, now: () => 1700000000000 + api.GATE_MEMO_MS - 1 });
  assert.strictEqual(r.status, 200, "inside the memo window the previous decision may still be used (<=10s)");
  r = await api.handleReading(req(await signedAsset("/api/reading/asset/bk-1/v3/p1/fit.webp", 1700000000000)), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl, now: () => 1700000000000 + api.GATE_MEMO_MS + 1 });
  assert.strictEqual(r.status, 404, "after the memo window a hidden edition serves nothing");
  for (const bad of ["/api/reading/asset/bk-1/v3/p1/orig.webp", "/api/reading/asset/bk-1/v3/..%2Fp1/fit.webp", "/api/reading/asset/bk-1/v3/p1/fit.pdf", "/api/reading/asset/bk-1/v3"]) {
    r = await api.handleReading(req(bad), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl, now: () => 5e6 });
    assert.strictEqual(r.status, 404, bad);
  }
  r = await api.handleReading(req(await signedAsset("/api/reading/asset/bk-1/v3/p1/fit.webp", 1000)), {}, { fetchImpl: b.fetchImpl, now: () => 9e6 });
  assert.strictEqual(r.status, 503);

  // --- staff routes need a Bearer, forward it, and a non-staff token is refused by the RPC
  st.upload = { status: "open", r2UploadId: null, sourceKey: "reading-source/E/V.pdf", declaredBytes: 5242880 + 100, partSize: 5242880, parts: [] };
  b = backend(st); bucket = fakeBucket();
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/init", { method: "POST" }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 401);
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/init", { method: "POST", headers: { authorization: "Bearer USER" } }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(bucket.uploads.size, 0, "unauthorised caller must not open an upload");
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/init", { method: "POST", headers: { authorization: "Bearer STAFF" } }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(st.storage, "production", "the upload is labelled for the production preparation runner");
  const staff = { authorization: "Bearer STAFF" };
  // wrong part length refused before any bytes are stored
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/part/1", { method: "PUT", headers: { ...staff, "content-length": "10" }, body: Buffer.alloc(10), duplex: "half" }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 400);
  const p1 = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(5242880 - 5)]);
  const p2 = Buffer.alloc(100, 1);
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/part/1", { method: "PUT", headers: { ...staff, "content-length": String(p1.length) }, body: p1, duplex: "half" }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200);
  // complete with a missing part is refused (interrupted upload)
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/complete", { method: "POST", headers: staff }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 409);
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/state", { headers: staff }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.deepStrictEqual((await r.json()).parts.map((p) => p.partNumber), [1], "resume state lists the stored part");
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/part/2", { method: "PUT", headers: { ...staff, "content-length": "100" }, body: p2, duplex: "half" }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200);
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/complete", { method: "POST", headers: staff }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(bucket.objects.get("reading-source/E/V.pdf").length, p1.length + 100);
  // the reply was lost and the browser asks again: success, nothing assembled or queued a second time
  const completions = () => b.calls.filter((c) => c.name === "reading_admin_complete_upload").length;
  assert.strictEqual(completions(), 1);
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/complete", { method: "POST", headers: staff }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  j = await r.json();
  assert.strictEqual(r.status, 200); assert.strictEqual(j.repeated, true); assert.strictEqual(completions(), 1);
  // the file was assembled but recording it failed: the next call finds the object and records it
  st.upload.status = "open";
  bucket.resumeMultipartUpload = () => ({ complete: async () => { throw new Error("already completed"); } });
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/complete", { method: "POST", headers: staff }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200); assert.strictEqual(completions(), 2);

  // not a PDF: object is deleted and the upload aborted
  st.upload = { status: "open", r2UploadId: "mp0", sourceKey: "reading-source/E/X.pdf", declaredBytes: 6, partSize: 5242880, parts: [{ partNumber: 1, etag: "etag1", bytes: 6 }] };
  b = backend(st); bucket = fakeBucket();
  await bucket.createMultipartUpload("reading-source/E/X.pdf");
  await bucket.resumeMultipartUpload("reading-source/E/X.pdf", "mp0").uploadPart(1, [Buffer.from("GIF89a")]);
  r = await api.handleReading(req("/api/reading/upload/" + UP + "/complete", { method: "POST", headers: staff }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 422); assert.ok(!bucket.objects.has("reading-source/E/X.pdf")); assert.ok(st.aborted);

  // staff preview serves any prepared version only to staff
  st.previewKey = "reading-pages/V2/p1.fit.webp"; bucket = fakeBucket({ "reading-pages/V2/p1.fit.webp": "IMG2" }); b = backend(st);
  r = await api.handleReading(req("/api/reading/preview/" + VER + "/p1/fit.webp", { headers: { authorization: "Bearer USER" } }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 403);
  r = await api.handleReading(req("/api/reading/preview/" + VER + "/p1/fit.webp", { headers: staff }), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get("cache-control"), "private, no-store");


  // --- preview/public separation: a Worker without the preview key never reads the preview audience; one with the key never reads the public one
  const pv = { ...PUB, editionId: "dg-prev1", title: "Preview Only" };
  const stp = { editions: [PUB], assets: { "bk-1/v3/p1/fit": "reading-pages/V/p1.fit.webp" }, manifest: { "bk-1": st.manifest["bk-1"] },
    previewEditions: [pv], previewManifest: { "dg-prev1": { ...st.manifest["bk-1"], editionId: "dg-prev1", title: "Preview Only" } }, previewAssets: { "dg-prev1/v1/p1/fit": "reading-pages/PV/p1.fit.webp" } };
  b = backend(stp); bucket = fakeBucket({ "reading-pages/V/p1.fit.webp": "IMG", "reading-pages/PV/p1.fit.webp": "PIMG" }); api.__resetGateMemo();
  r = await api.handleReading(req("/api/reading/editions"), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.deepStrictEqual((await r.json()).map((x) => x.editionId), ["bk-1"], "no key: public audience only");
  r = await api.handleReading(req("/api/reading/editions/dg-prev1"), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 404, "no key: a preview manifest is not served");
  r = await api.handleReading(req(await signedAsset("/api/reading/asset/dg-prev1/v1/p1/fit.webp", Date.now())), cfg({ READING: bucket }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 404, "no key: a preview image is not served");
  assert.ok(b.calls.every((c) => !c.name.startsWith("reading_preview_") && !("p_key" in c.args)), "no key: the preview RPCs are never called");
  b = backend(stp); api.__resetGateMemo();
  const env = cfg({ READING: bucket, READING_PREVIEW_KEY: PKEY, KUTADGU_HOST_MODE: "preview" });
  r = await api.handleReading(req("/api/reading/editions"), env, { fetchImpl: b.fetchImpl });
  assert.deepStrictEqual((await r.json()).map((x) => x.editionId).sort(), ["bk-1", "dg-prev1"], "with key: preview and public audiences");
  assert.strictEqual(r.headers.get("cache-control"), "private, no-store");
  r = await api.handleReading(req("/api/reading/editions/dg-prev1"), env, { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200);
  // the preview Worker serves both audiences: the public edition is listed and readable here too; production stays public-only
  r = await api.handleReading(req("/api/reading/editions"), env, { fetchImpl: b.fetchImpl });
  assert.deepStrictEqual((await r.json()).map((x) => x.editionId).sort(), ["bk-1", "dg-prev1"], "with key: preview and public editions");
  r = await api.handleReading(req("/api/reading/editions/bk-1"), env, { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200, "with key: a public edition's manifest is served");
  r = await api.handleReading(req("/api/reading/editions/bk-1/pages?from=1&to=1"), env, { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200, "with key: a public edition's pages are served");
  r = await api.handleReading(req("/api/reading/editions/nope-1"), env, { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 404, "with key: an unknown edition is still not found");
  assert.ok(b.calls.some((c) => c.name === "reading_public_editions"), "with key: the public list is read too");
  // production (no key, public Worker) never reads the preview RPCs for the list and only lists the public edition
  const prodB = backend(stp);
  r = await api.handleReading(req("/api/reading/editions"), cfg({ READING: bucket, KUTADGU_HOST_MODE: "production" }), { fetchImpl: prodB.fetchImpl });
  assert.deepStrictEqual((await r.json()).map((x) => x.editionId), ["bk-1"], "production: public editions only");
  assert.ok(prodB.calls.every((c) => !c.name.startsWith("reading_preview_")), "production: no preview RPC is called");
  r = await api.handleReading(req(await signedAsset("/api/reading/asset/dg-prev1/v1/p1/fit.webp", Date.now())), env, { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200); assert.match(r.headers.get("cache-control"), /^private/);
  r = await api.handleReading(req(await signedAsset("/api/reading/asset/bk-1/v3/p1/fit.webp", Date.now())), env, { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.status, 200, "with key: a public edition's page image is served by the preview Worker");
  // with the key, the preview asset is tried first; the public RPC is used only when it is not a preview asset (no duplicate signing paths)
  assert.ok(b.calls.filter((c) => c.name === "reading_preview_asset").length >= 1, "with key: the preview asset RPC is tried first");
  r = await api.handleReading(req("/api/reading/editions"), cfg({ READING: bucket, READING_PREVIEW_KEY: "short" }), { fetchImpl: b.fetchImpl });
  assert.deepStrictEqual((await r.json()).map((x) => x.editionId), ["bk-1"], "a too-short key is ignored");
  assert.ok(!JSON.stringify(await (await api.handleReading(req("/api/reading/editions"), env, { fetchImpl: b.fetchImpl })).text()).includes(PKEY), "the key never appears in a response");

  // automatic preparation dispatch: off without the secret, admin-only, no-op without queued jobs, throttled, one commit of the trigger file
  {
    const gh = []; let pendingJobs = 2;
    const mk = () => async (url, init) => {
      if (String(url).includes("/rpc/")) {
        const staff = init.headers.Authorization === "Bearer STAFF";
        return { ok: staff, status: staff ? 200 : 403, json: async () => (staff ? pendingJobs : { code: "42501" }) };
      }
      gh.push({ url: String(url), method: (init && init.method) || "GET", auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : null });
      if (!init.method) return { ok: true, status: 200, json: async () => ({ sha: "abc123" }) };
      return { ok: true, status: 201, json: async () => ({}) };
    };
    const call = (env, token) => api.handleReading(req("/api/reading/prepare", { method: "POST", headers: token ? { authorization: "Bearer " + token } : {} }), env, { fetchImpl: mk() });
    api.__resetGateMemo();
    r = await call(cfg({ READING: bucket }), "STAFF");
    assert.strictEqual(r.status, 501); assert.deepStrictEqual(await r.json(), { error: "dispatch_unconfigured" });
    assert.strictEqual(gh.length, 0, "no secret: nothing is sent to GitHub");
    const denv = { READING: bucket, READING_DISPATCH_TOKEN: "ghp_test_secret_value", READING_DISPATCH_API: "https://gh.test", KUTADGU_HOST_MODE: "preview" };
    // production never dispatches, even with the token present: nothing is sent to GitHub
    r = await call(Object.assign({}, denv, { KUTADGU_HOST_MODE: "production" }), "STAFF");
    assert.strictEqual(r.status, 501, "production with a dispatch token still does not dispatch"); assert.strictEqual(gh.length, 0);
    r = await call(denv, "");
    assert.strictEqual(r.status, 401);
    r = await call(denv, "USER");
    assert.strictEqual(r.status, 403, "a non-admin cannot trigger preparation"); assert.strictEqual(gh.length, 0);
    pendingJobs = 0;
    r = await call(denv, "STAFF");
    assert.deepStrictEqual(await r.json(), { dispatched: false, pending: 0 }); assert.strictEqual(gh.length, 0, "nothing queued: no commit");
    pendingJobs = 2;
    r = await call(denv, "STAFF");
    assert.deepStrictEqual(await r.json(), { dispatched: true, pending: 2 });
    assert.strictEqual(gh.length, 2);
    assert.match(gh[0].url, /^https:\/\/gh\.test\/repos\/kutadgubiligkitab\/kutadgu-bilig-kitabevi\/contents\/\.github\/reading-preview\/prepare\.trigger\?ref=claude%2Ffree-reading-backend$/);
    assert.strictEqual(gh[1].method, "PUT"); assert.strictEqual(gh[1].body.branch, "claude/free-reading-backend"); assert.strictEqual(gh[1].body.sha, "abc123");
    assert.ok(gh.every((g) => g.auth === "Bearer ghp_test_secret_value"));
    assert.ok(!JSON.stringify(await (await call(denv, "STAFF")).text()).includes("ghp_test_secret_value"), "the token never appears in a response");
    r = await call(denv, "STAFF");
    assert.strictEqual((await r.json()).throttled, true, "a second dispatch within the gap is skipped"); assert.strictEqual(gh.length, 2);
    r = await api.handleReading(req("/api/reading/prepare"), denv, { fetchImpl: mk() });
    assert.strictEqual(r.status, 401);
    r = await api.handleReading(req("/api/reading/prepare", { method: "GET", headers: { authorization: "Bearer STAFF" } }), denv, { fetchImpl: mk() });
    assert.strictEqual(r.status, 405);
  }

  // cancelling a book that waits or is being prepared: the database decides, then only its private PDF is removed
  {
    const ED = "33333333-3333-4333-8333-333333333333", PDF = "reading-source/E/V.pdf";
    const run = async (state, headers, method) => {
      const store = fakeBucket({ [PDF]: "%PDF-", "reading-pages/V/p1.fit.webp": "IMG" }), be = backend(state);
      const res = await api.handleReading(req("/api/reading/prepare/cancel/" + ED, { method: method || "POST", headers }), cfg({ READING: store }), { fetchImpl: be.fetchImpl });
      return { status: res.status, body: await res.json(), store, calls: be.calls };
    };
    const staff = { authorization: "Bearer STAFF" };
    let x = await run({ cancel: { state: "cancelled", wasRunning: true, versionId: "V", sourceKey: PDF } }, staff);
    assert.deepStrictEqual([x.status, x.body], [200, { state: "cancelled" }], "the storage key is not sent to the browser");
    assert.deepStrictEqual([...x.store.objects.keys()], ["reading-pages/V/p1.fit.webp"]);
    assert.deepStrictEqual(x.calls.map((c) => [c.name, c.args]), [["reading_admin_cancel_preparation", { p_edition_id: ED }]]);
    x = await run({ cancel: { state: "prepared" } }, staff);
    assert.deepStrictEqual(x.body, { state: "prepared" }); assert.ok(x.store.objects.has(PDF), "a finished book is left alone");
    x = await run({ cancel: { state: "cancelled", sourceKey: "reading-pages/V/p1.fit.webp" } }, staff);
    assert.strictEqual(x.store.objects.size, 2, "only a source PDF can be removed here");
    x = await run({ cancel: { state: "cancelled", sourceKey: PDF } }, { authorization: "Bearer USER" });
    assert.strictEqual(x.status, 403); assert.ok(x.store.objects.has(PDF));
    assert.strictEqual((await run({}, {})).status, 401);
    assert.strictEqual((await run({}, staff, "GET")).status, 405);
  }

  // production preparation dispatch: the reading-prepare workflow on main, through its own token secret (never the preview token)
  {
    const gh = [], reads = []; let pendingJobs = 2, runs = [], runJobs = {};
    const mk = () => async (url, init) => {
      if (String(url).includes("/rpc/")) {
        const staff = init.headers.Authorization === "Bearer STAFF";
        return { ok: staff, status: staff ? 200 : 403, json: async () => (staff ? pendingJobs : { code: "42501" }) };
      }
      if (!init.method) {   // reads of the workflow's runs and their slots
        reads.push(String(url));
        return { ok: true, status: 200, json: async () => { const m = String(url).match(/runs\/(\d+)\/jobs\?/); return m ? { jobs: runJobs[m[1]] || [] } : { workflow_runs: runs }; } };
      }
      gh.push({ url: String(url), method: (init && init.method) || "GET", auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : null });
      return { ok: true, status: 204, json: async () => ({}) };
    };
    const call = (env, token) => api.handleReading(req("/api/reading/prepare", { method: "POST", headers: token ? { authorization: "Bearer " + token } : {} }), env, { fetchImpl: mk() });
    const penv = { READING: bucket, READING_WORKFLOW_TOKEN: "ghp_prod_workflow_value", READING_DISPATCH_API: "https://gh.test", KUTADGU_HOST_MODE: "production" };
    api.__resetGateMemo();
    // only the preview token present: production still does nothing
    r = await call(Object.assign({}, penv, { READING_WORKFLOW_TOKEN: undefined, READING_DISPATCH_TOKEN: "ghp_preview_only" }), "STAFF");
    assert.strictEqual(r.status, 501, "production never uses the preview token"); assert.strictEqual(gh.length, 0);
    // a non-admin cannot start it
    r = await call(penv, "USER");
    assert.strictEqual(r.status, 403); assert.strictEqual(gh.length, 0);
    // nothing queued: nothing sent
    pendingJobs = 0;
    r = await call(penv, "STAFF");
    assert.deepStrictEqual(await r.json(), { dispatched: false, pending: 0 }); assert.strictEqual(gh.length, 0);
    // queued: one workflow_dispatch on main, no commit to any branch
    pendingJobs = 2;
    r = await call(penv, "STAFF");
    assert.deepStrictEqual(await r.json(), { dispatched: true, pending: 2 });
    assert.strictEqual(gh.length, 1, "exactly one request to GitHub: the workflow dispatch");
    assert.strictEqual(gh[0].method, "POST");
    assert.strictEqual(gh[0].url, "https://gh.test/repos/kutadgubiligkitab/kutadgu-bilig-kitabevi/actions/workflows/reading-prepare.yml/dispatches");
    assert.deepStrictEqual(gh[0].body, { ref: "main" });
    assert.strictEqual(gh[0].auth, "Bearer ghp_prod_workflow_value");
    assert.ok(!gh.some((g) => /contents\//.test(g.url)), "production never commits the preview trigger file");
    // throttled right after
    r = await call(penv, "STAFF");
    assert.strictEqual((await r.json()).throttled, true); assert.strictEqual(gh.length, 1);
    // nothing is dispatched only when every one of the five slots already has a job waiting
    const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
    const again = async (nextRuns, nextJobs) => { runs = nextRuns; runJobs = nextJobs || {}; api.__resetGateMemo(); gh.length = 0; reads.length = 0; return (await call(penv, "STAFF")).json(); };
    const slot = (n, status) => ({ name: "prepare (" + n + ")", status });
    const slots = (...statuses) => statuses.map((status, i) => slot(i + 1, status));   // slots 1, 2, 3 …
    const all = (status) => slots(status, status, status, status, status);
    const run = (id, status, min) => ({ id, status, created_at: ago(min || 5) });
    for (const status of ["queued", "pending", "waiting", "requested"]) {
      assert.deepStrictEqual(await again([run(1, status)], { 1: all(status) }), { dispatched: false, pending: 2, waiting: true }, status);
      assert.strictEqual(gh.length, 0, status + ": no dispatch");
    }
    assert.strictEqual(reads[0], "https://gh.test/repos/kutadgubiligkitab/kutadgu-bilig-kitabevi/actions/workflows/reading-prepare.yml/runs?per_page=10");
    assert.strictEqual(reads[1], "https://gh.test/repos/kutadgubiligkitab/kutadgu-bilig-kitabevi/actions/runs/1/jobs?per_page=10");
    // the waiting jobs may belong to different runs
    assert.strictEqual((await again([run(9, "pending"), run(7, "in_progress")], { 9: slots("completed", "completed", "pending", "completed", "pending"), 7: slots("queued", "pending", "in_progress", "waiting", "in_progress") })).waiting, true);
    assert.strictEqual(gh.length, 0);
    // a run so new that its jobs are not listed yet will take every slot
    assert.strictEqual((await again([run(1, "queued")])).waiting, true);
    // one slot busy with a long book and waited for, the other four idle: dispatched, so the idle four take the next books
    assert.strictEqual((await again([run(9, "pending"), run(7, "in_progress")], { 9: slots("completed", "completed", "pending", "completed", "completed"), 7: slots("completed", "completed", "in_progress", "completed", "completed") })).dispatched, true);
    assert.strictEqual(gh.length, 1);
    // four slots waited for and one not: still dispatched
    assert.strictEqual((await again([run(9, "pending")], { 9: slots("pending", "pending", "pending", "pending", "completed") })).dispatched, true);
    // slots that run with nothing waiting behind them, an old stuck run, finished runs or nothing at all: dispatched
    assert.strictEqual((await again([run(7, "in_progress")], { 7: all("in_progress") })).dispatched, true);
    assert.strictEqual((await again([run(2, "queued", 300)])).dispatched, true); assert.strictEqual(gh.length, 1);
    assert.strictEqual((await again([run(6, "completed")])).dispatched, true); assert.strictEqual(reads.length, 1, "a finished run's jobs are not read");
    assert.strictEqual((await again([])).dispatched, true);
    // GitHub not answering the question does not hold preparation back
    const noList = async (url, init) => (String(url).includes("/rpc/") ? { ok: true, status: 200, json: async () => 2 } : init.method ? { ok: true, status: 204 } : { ok: false, status: 500 });
    api.__resetGateMemo();
    r = await api.handleReading(req("/api/reading/prepare", { method: "POST", headers: { authorization: "Bearer STAFF" } }), penv, { fetchImpl: noList });
    assert.strictEqual((await r.json()).dispatched, true);
    runs = []; runJobs = {};
    // a failed dispatch is reported as a bad gateway without the token
    pendingJobs = 2; api.__resetGateMemo();
    const failing = async (url, init) => (String(url).includes("/rpc/") ? { ok: true, status: 200, json: async () => 2 } : { ok: false, status: 422, json: async () => ({ message: "no" }) });
    r = await api.handleReading(req("/api/reading/prepare", { method: "POST", headers: { authorization: "Bearer STAFF" } }), penv, { fetchImpl: failing });
    assert.strictEqual(r.status, 502); assert.ok(!(await r.text()).includes("ghp_prod_workflow_value"));
  }

  // reader browser harness: preview Worker only
  {
    const fs = require("fs"), path = require("path");
    const assets = { fetch: async (rq) => { const f = path.join(__dirname, "..", new URL(rq.url).pathname); return fs.existsSync(f) && fs.statSync(f).isFile() ? new Response(fs.readFileSync(f)) : new Response("nf", { status: 404 }); } };
    const hv = (p, env, m) => dispatch.dispatch(new Request("https://www.kutadgubilik.com" + p, { method: m || "GET" }), Object.assign({ KUTADGU_HOST_MODE: "production", ASSETS: assets }, env), { fetchImpl: async () => new Response("[]") });
    let r = await hv("/reading-preview-harness/", {});
    assert.strictEqual(r.status, 404, "a Worker without the preview key must not serve the harness");
    r = await hv("/reading-preview-harness/reader.js", {});
    assert.strictEqual(r.status, 404);
    r = await hv("/reading-preview-harness/", { READING_PREVIEW_KEY: "k".repeat(40) });
    assert.strictEqual(r.status, 404, "production with a preview key still does not serve the harness");
    const pv = (p, env, m) => dispatch.dispatch(new Request("https://kutadgu-reading-preview.kutadgu-preview.workers.dev" + p, { method: m || "GET" }), Object.assign({ KUTADGU_HOST_MODE: "preview", ASSETS: assets }, env), { fetchImpl: async () => new Response("[]") });
    r = await pv("/reading-preview-harness/", { READING_PREVIEW_KEY: "k".repeat(40) });
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get("content-type"), /text\/html/); assert.match(r.headers.get("x-robots-tag"), /noindex/); assert.strictEqual(r.headers.get("cache-control"), "no-store");
    assert.match(await r.text(), /BROWSER HARNESS/);
    r = await pv("/reading-preview-harness/reader.js", { READING_PREVIEW_KEY: "k".repeat(40) });
    assert.strictEqual(r.status, 200); assert.match(r.headers.get("content-type"), /javascript/);
    for (const bad of ["/reading-preview-harness/..%2Fadmin.html", "/reading-preview-harness/secret.txt", "/reading-preview-harness/index.html/x"]) {
      assert.strictEqual((await hv(bad, { READING_PREVIEW_KEY: "k".repeat(40) })).status === 200, false, bad);
    }
    assert.strictEqual((await hv("/reading-preview-harness/", { READING_PREVIEW_KEY: "k".repeat(40) }, "POST")).status === 200, false, "GET/HEAD only");
    assert.ok(/"\/reading-preview-harness\/\*"/.test(fs.readFileSync(path.join(__dirname, "..", "wrangler.jsonc"), "utf8")), "the Worker must run first for the harness path, or assets would bypass the gate");
  }

  // --- short-lived signed page URLs (READING_URL_SECRET): manifest URLs carry exp+sig, assets need a valid unexpired signature
  {
    const SECRET = "s".repeat(48);
    const T0 = 1700000000000;
    const st = { editions: [PUB], manifest: { "bk-1": { editionId: "bk-1", version: "v3", title: "T", author: "A", cover: "https://x/c.webp", bookId: 1, pageCount: 2,
      pages: [{ id: "p1", number: 1, blank: false, fit: { w: 1170, h: 1600 }, zoom: { w: 1945, h: 2660 } }, { id: "p2", number: 2, blank: true, fit: { w: 1170, h: 1600 }, zoom: null }] } },
      assets: { "bk-1/v3/p1/fit": "reading-pages/V/p1.fit.webp" }, upload: null };
    const b = backend(st); const bucket = fakeBucket({ "reading-pages/V/p1.fit.webp": "IMG" });
    const env = cfg({ READING: bucket, READING_URL_SECRET: SECRET });
    api.__resetGateMemo();
    let m = await api.handleReading(req("/api/reading/editions/bk-1"), env, { fetchImpl: b.fetchImpl, now: () => T0 });
    const mj = await m.json();
    assert.strictEqual(m.headers.get("cache-control"), "private, no-store", "signed manifests are never shared-cached");
    const u = new URL(mj.pages[0].fit.source.uri);
    const exp = Number(u.searchParams.get("exp"));
    assert.strictEqual(exp, Math.floor(T0 / 1000) + 600, "URLs live 10 minutes");
    assert.match(u.searchParams.get("sig"), /^[0-9a-f]{64}$/);
    assert.notStrictEqual(new URL(mj.pages[1].fit.source.uri).searchParams.get("sig"), u.searchParams.get("sig"), "one signature per page, not per edition version");
    const get = (uriOrPath, now) => api.handleReading(req(uriOrPath.replace("https://www.kutadgubilik.com", "")), env, { fetchImpl: b.fetchImpl, now: () => now });
    r = await get(mj.pages[0].fit.source.uri, T0 + 599000);
    assert.strictEqual(r.status, 200, "valid just before expiry");
    api.__resetGateMemo();
    r = await get(mj.pages[0].fit.source.uri, T0 + 601000);
    assert.strictEqual(r.status, 403, "expired");
    assert.strictEqual((await r.json()).error, "url_expired");
    r = await get("/api/reading/asset/bk-1/v3/p1/fit.webp", T0);
    assert.strictEqual(r.status, 403, "unsigned is refused once a secret is configured");
    const tampered = mj.pages[0].fit.source.uri.replace(/sig=./, (x) => x.slice(0, 4) + (x[4] === "0" ? "1" : "0"));
    r = await get(tampered, T0);
    assert.strictEqual(r.status, 403, "tampered signature");
    r = await get(mj.pages[0].fit.source.uri.replace("exp=" + exp, "exp=" + (exp + 3600)), T0);
    assert.strictEqual(r.status, 403, "extended expiry");
    r = await get(mj.pages[0].fit.source.uri.replace("/bk-1/v3/", "/bk-2/v3/"), T0);
    assert.strictEqual(r.status, 403, "signature of another edition");
    r = await get(mj.pages[0].fit.source.uri.replace("/bk-1/v3/", "/bk-1/v4/"), T0);
    assert.strictEqual(r.status, 403, "signature of another version");
    // a fresh manifest gives fresh URLs
    m = await api.handleReading(req("/api/reading/editions/bk-1"), env, { fetchImpl: b.fetchImpl, now: () => T0 + 400000 });
    assert.strictEqual(Number(new URL((await m.json()).pages[0].fit.source.uri).searchParams.get("exp")), Math.floor((T0 + 400000) / 1000) + 600);
    // publication is still enforced for a valid signature
    delete st.assets["bk-1/v3/p1/fit"]; api.__resetGateMemo();
    r = await get(mj.pages[0].fit.source.uri, T0 + 1000);
    assert.strictEqual(r.status, 404, "a hidden edition serves nothing even with a valid URL");
  }

  // --- per-page signing: each page has its own signature, the manifest signs only its first pages, windows give the rest, limits apply
  {
    const SECRET = "p".repeat(48);
    const T0 = 1700000000000;
    const pages = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => ({ id: "p" + n, number: n, blank: false, fit: { w: 1170, h: 1600 }, zoom: null }));
    const pst = { editions: [PUB], manifest: { "bk-1": { editionId: "bk-1", version: "v3", title: "T", author: "A", cover: "https://x/c.webp", bookId: 1, pageCount: 12, pages } },
      assets: {}, upload: null };
    const pb = backend(pst); const pbucket = fakeBucket({});
    const env = cfg({ READING: pbucket, READING_URL_SECRET: SECRET });
    const fetchOpts = { fetchImpl: pb.fetchImpl, now: () => T0 };
    api.__resetGateMemo();
    const mj = await (await api.handleReading(req("/api/reading/editions/bk-1"), env, fetchOpts)).json();
    assert.ok(mj.pages[0].fit.source && mj.pages[3].fit.source, "the first pages are signed in the manifest");
    assert.strictEqual(mj.pages[4].fit.source, null, "later pages are not in the manifest: they come by window");
    const sig = (uri) => new URL(uri).searchParams.get("sig");
    assert.notStrictEqual(sig(mj.pages[0].fit.source.uri), sig(mj.pages[1].fit.source.uri), "one signature per page");

    const wr = await api.handleReading(req("/api/reading/editions/bk-1/pages?from=6&to=11"), env, fetchOpts);
    assert.strictEqual(wr.status, 200);
    assert.strictEqual(wr.headers.get("cache-control"), "private, no-store");
    const wj = await wr.json();
    assert.deepStrictEqual(wj.pages.map((p) => p.number), [6, 7, 8, 9, 10, 11]);
    assert.ok(wj.pages.every((p) => p.fit.source && /^[0-9a-f]{64}$/.test(sig(p.fit.source.uri))), "every window page is signed");
    const w6 = new URL(wj.pages[0].fit.source.uri);
    // the signature opens page 6 only: the same query on page 7 is refused
    api.__resetGateMemo();
    let rr = await api.handleReading(req(w6.pathname + w6.search), env, fetchOpts);
    assert.strictEqual(rr.status, 404, "valid for page 6 (no image in this fixture, so not found, not refused)");
    rr = await api.handleReading(req(w6.pathname.replace("/p6/", "/p7/") + w6.search), env, fetchOpts);
    assert.strictEqual(rr.status, 403, "a page 6 signature does not open page 7");
    // windows are bounded and validated
    for (const q of ["from=1&to=12", "from=0&to=3", "from=5&to=2", "from=x&to=3", ""]) {
      assert.strictEqual((await api.handleReading(req("/api/reading/editions/bk-1/pages?" + q), env, fetchOpts)).status, 400, "bad window: " + q);
    }
    // page signing is metered per device and per IP (page-meter.js): a friendly 429, and nothing is signed when refused
    const meterNow = () => T0;
    const menv = (meter) => ({ READING: pbucket, READING_URL_SECRET: SECRET, READING_METER: meter });
    const dev = new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1/pages?from=1&to=11",
      { headers: { "X-Reading-Device": "device-abcdef12", "cf-connecting-ip": "203.0.113.7" } });
    // the minute limit counts distinct pages: asking again for pages already counted is free (limits lowered to 10 for the test)
    const L = require("../cloudflare/page-meter.js").METER_LIMITS;
    const savedDevice = L.devicePagesPerMinute, savedIp = L.ipPagesPerMinute;
    L.devicePagesPerMinute = 10; L.ipPagesPerMinute = 10;
    try {
      const win = (from, to, device = "device-abcdef12", ip = "203.0.113.7") => new Request(`https://www.kutadgubilik.com/api/reading/editions/bk-1/pages?from=${from}&to=${to}`,
        { headers: { "X-Reading-Device": device, "cf-connecting-ip": ip } });
      const meter = fakeMeter(meterNow);
      assert.strictEqual((await api.handleReading(win(1, 5), menv(meter), fetchOpts)).status, 200);
      assert.strictEqual((await api.handleReading(win(6, 10), menv(meter), fetchOpts)).status, 200);
      assert.strictEqual((await api.handleReading(win(1, 5), menv(meter), fetchOpts)).status, 200, "asking again for counted pages is free");
      assert.strictEqual((await api.handleReading(win(6, 10), menv(meter), fetchOpts)).status, 200, "and again");
      rr = await api.handleReading(win(11, 15), menv(meter), fetchOpts);
      assert.strictEqual(rr.status, 429, "the device is over its new distinct pages a minute");
      assert.strictEqual((await rr.json()).error, "rate_limited");
      assert.strictEqual(rr.headers.get("retry-after"), "60");
      assert.ok(meter.names.includes("d:device-abcdef12"), "the device meter is keyed by the device id");
      // a new device on the same IP: the IP meter stops it once the IP has asked for 10 new pages
      const ipMeter = fakeMeter(meterNow); let last = null;
      for (let i = 0; i < 3; i += 1) {
        last = await api.handleReading(win(1 + 5 * i, 5 + 5 * i, "device-" + i + "abcdefgh"), menv(ipMeter), fetchOpts);
      }
      assert.strictEqual(last.status, 429, "the same IP cannot sign more than 10 new pages a minute by changing device ids");
      assert.ok(ipMeter.names.includes("ip:203.0.113.7"));
    } finally {
      L.devicePagesPerMinute = savedDevice; L.ipPagesPerMinute = savedIp;
    }
    // a fresh meter allows the same window again (the limit is per device, not per request)
    const refused = await api.handleReading(dev, menv(fakeMeter(meterNow)), fetchOpts);
    assert.strictEqual(refused.status, 200);
    // the manifest is metered too, but its four pages are counted once a minute: eight manifests in a minute are fine
    const mm = fakeMeter(meterNow);
    for (let i = 0; i < 8; i += 1) rr = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1", { headers: { "X-Reading-Device": "device-manifest1" } }), menv(mm), fetchOpts);
    assert.strictEqual(rr.status, 200, "repeated manifests re-sign the same four pages: not counted again");
    // a missing meter binding fails closed: pages are not served, so the limits can never be skipped
    rr = await api.handleReading(dev, { READING: pbucket, READING_URL_SECRET: SECRET }, fetchOpts);
    assert.strictEqual(rr.status, 503, "without the meter binding nothing is served");
    assert.strictEqual((await rr.json()).error, "reading_meter_unconfigured");
  }

  // --- fail closed: a missing signing secret, bucket or meter serves nothing (no unsigned pages, no unmetered windows)
  {
    const fb = backend({ editions: [PUB], manifest: { "bk-1": { editionId: "bk-1", version: "v3", title: "T", author: "A", cover: "https://x/c.webp", bookId: 1, pageCount: 2, pages: [{ id: "p1", number: 1, blank: false, fit: { w: 1170, h: 1600 }, zoom: null }, { id: "p2", number: 2, blank: false, fit: { w: 1170, h: 1600 }, zoom: null }] } }, assets: {}, upload: null });
    const nowFn = () => 1700000000000;
    api.__resetGateMemo();
    let rr = await api.handleReading(req("/api/reading/editions"), {}, { fetchImpl: fb.fetchImpl, now: nowFn });
    assert.strictEqual(rr.status, 503); assert.strictEqual((await rr.json()).error, "reading_signing_unconfigured");
    rr = await api.handleReading(req("/api/reading/editions/bk-1"), { READING_URL_SECRET: SIGN_KEY }, { fetchImpl: fb.fetchImpl, now: nowFn });
    assert.strictEqual(rr.status, 503, "a manifest without the meter is not served");
    assert.strictEqual((await rr.json()).error, "reading_meter_unconfigured");
    rr = await api.handleReading(req(await signedAsset("/api/reading/asset/bk-1/v3/p1/fit.webp", 1700000000000)), { READING_URL_SECRET: SIGN_KEY }, { fetchImpl: fb.fetchImpl, now: nowFn });
    assert.strictEqual(rr.status, 503, "an image without the bucket is not served");
    assert.strictEqual((await rr.json()).error, "reading_storage_unconfigured");
  }

  // --- a refused request gives back the device quota it reserved when the IP then refuses (no quota used for undelivered pages)
  {
    const L = require("../cloudflare/page-meter.js").METER_LIMITS;
    const savedDevice = L.devicePagesPerMinute, savedIp = L.ipPagesPerMinute;
    const T = 1700000000000;
    const pages = Array.from({ length: 11 }, (_, i) => ({ id: "p" + (i + 1), number: i + 1, blank: false, fit: { w: 1170, h: 1600 }, zoom: null }));
    const fb = backend({ editions: [PUB], manifest: { "bk-1": { editionId: "bk-1", version: "v3", title: "T", author: "A", cover: "https://x/c.webp", bookId: 1, pageCount: 11, pages } }, assets: {}, upload: null });
    const meter = fakeMeter(() => T);
    const env = { READING: fakeBucket({}), READING_URL_SECRET: SIGN_KEY, READING_METER: meter };
    const win = (from, to) => new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1/pages?from=" + from + "&to=" + to, { headers: { "X-Reading-Device": "device-quota001", "cf-connecting-ip": "198.51.100.9" } });
    L.devicePagesPerMinute = 10; L.ipPagesPerMinute = 2;
    try {
      api.__resetGateMemo();
      let rr = await api.handleReading(win(1, 3), env, { fetchImpl: fb.fetchImpl, now: () => T });
      assert.strictEqual(rr.status, 429, "the IP refuses three new pages when it allows two");
      assert.strictEqual((await rr.json()).scope, "minute");
      assert.deepStrictEqual(meter.store.get("d:device-quota001").mseen, [], "the device's reservation was given back");
      L.ipPagesPerMinute = 10;
      rr = await api.handleReading(win(1, 10), env, { fetchImpl: fb.fetchImpl, now: () => T });
      assert.strictEqual(rr.status, 200, "the device still has its ten pages for the minute");
    } finally {
      L.devicePagesPerMinute = savedDevice; L.ipPagesPerMinute = savedIp;
    }
  }

  // dispatch wiring: the route exists and is not shadowed
  const res = await dispatch.dispatch(req("/api/reading/editions"), { KUTADGU_HOST_MODE: "production" }, { fetchImpl: backend({ editions: [] }).fetchImpl });
  // without the signing secret the route answers fail-closed (503), which also proves it is this route
  assert.strictEqual(res.status, 503);
  assert.strictEqual((await res.json()).error, "reading_signing_unconfigured");
    // --- generated covers: signed with the same secret as the page images; the cover variant is served through the same gate
  {
    const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";
    const cst = { editions: [{ editionId: "bk-1", version: "v3", title: "T", author: "A", cover: "/api/reading/asset/bk-1/v3/cover/cover.webp", bookId: 1, pageCount: 2 }],
      manifest: {}, assets: { "bk-1/v3/cover/cover": "reading-pages/V/cover.webp" }, upload: null };
    const cb = backend(cst); const cbucket = fakeBucket({ "reading-pages/V/cover.webp": "COVER" });
    api.__resetGateMemo();
    const env = { READING: cbucket, READING_URL_SECRET: SECRET };
    const now = () => 1700000000000; // a real epoch clock: the expiry in the URL has 10 digits
    let rr = await api.handleReading(req("/api/reading/editions"), env, { fetchImpl: cb.fetchImpl, now });
    assert.strictEqual(rr.status, 200);
    assert.strictEqual(rr.headers.get("cache-control"), "private, no-store", "signed covers are never held by a shared cache");
    const u = new URL((await rr.json())[0].cover.uri);
    assert.strictEqual(u.pathname, "/api/reading/asset/bk-1/v3/cover/cover.webp");
    assert.ok(u.searchParams.get("exp") && /^[0-9a-f]{64}$/.test(u.searchParams.get("sig")), "the cover URL is signed");
    rr = await api.handleReading(new Request("https://www.kutadgubilik.com" + u.pathname + u.search), env, { fetchImpl: cb.fetchImpl, now });
    assert.strictEqual(rr.status, 200);
    assert.strictEqual(rr.headers.get("content-type"), "image/webp");
    rr = await api.handleReading(req(u.pathname), env, { fetchImpl: cb.fetchImpl, now });
    assert.strictEqual(rr.status, 403, "an unsigned cover request is refused when signing is on");
    rr = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/asset/bk-1/v3/cover/fit.webp" + u.search), env, { fetchImpl: cb.fetchImpl, now });
    assert.strictEqual(rr.status, 404, "a validly signed request for a page named cover finds no page image");
    rr = await api.handleReading(req("/api/reading/editions"), { READING: cbucket }, { fetchImpl: cb.fetchImpl, now });
    assert.strictEqual(rr.status, 503, "without a secret nothing is served (fails closed)");
    const firsts = await (await api.handleReading(req("/api/reading/editions"), { READING: cbucket, READING_URL_SECRET: SECRET }, { fetchImpl: async () => ({ ok: true, status: 200, json: async () => [{ ...PUB, firstPublishedAt: "2026-12-01T10:00:00Z" }, { ...PUB, editionId: "bk-9" }] }), now })).json();
    assert.strictEqual(firsts[0].firstPublishedAt, "2026-12-01T10:00:00Z", "the first publication date is passed to the app");
    assert.strictEqual(firsts[1].firstPublishedAt, null, "absent before Stage 147 is applied");
  }

  // useOwnCover: the list says so when the database does, and a PDF cover is not named twice
  {
    const own = { editionId: "bk-690", version: "v1", title: "T", bookId: 690, ownCover: true, cover: "/api/reading/asset/bk-690/v1/cover/cover.webp", pageCount: 1 };
    const only = { editionId: "dg-1", version: "v1", title: "T", bookId: null, ownCover: false, cover: "/api/reading/asset/dg-1/v1/cover/cover.webp", pageCount: 1 };
    api.__resetGateMemo();
    const listed = await (await api.handleReading(req("/api/reading/editions"), { READING: fakeBucket({}), READING_URL_SECRET: "0123456789abcdef0123456789abcdef" }, { fetchImpl: backend({ editions: [own, only] }).fetchImpl })).json();
    assert.deepStrictEqual(listed.map((i) => [i.ownCover, i.pdfCover]), [[true, undefined], [false, undefined]]);
    for (const i of listed) assert.match(i.cover.uri, /\/cover\/cover\.webp\?exp=\d+&sig=[0-9a-f]{64}$/, i.editionId);
  }

  // share page: /read/<editionId> is an HTML page for people without the app; it never carries page images or a PDF
  {
    const sb = backend({ editions: [], previewEditions: [], previewManifest: {}, previewAssets: {}, assets: {}, upload: {}, previewKey: null, manifest: {
      "bk-1": { editionId: "bk-1", version: "v3", title: "Q<script>\"x\"", cover: "https://img.example/c.webp", pages: [{ id: "p1" }] },
      "bk-2": { editionId: "bk-2", version: "v1", title: "Gen", cover: "/api/reading/asset/bk-2/v1/cover/cover.webp?exp=1&sig=ab", pages: [] },
      "bk-3": { editionId: "bk-3", version: "v1", title: "Page1", cover: "https://www.kutadgubilik.com/p0001/fit.webp", pages: [] },
      "bk-4": { editionId: "bk-4", version: "v1", title: "Page1Signed", cover: "/api/reading/asset/bk-4/v1/p0001/fit.webp?exp=1&sig=ab", pages: [] },
      "bk-5": { editionId: "bk-5", version: "v1", title: "Zoom", cover: "https://www.kutadgubilik.com/api/reading/asset/bk-5/v1/p0002/zoom.webp", pages: [] },
      "bk-6": { editionId: "bk-6", version: "v1", title: "Cropped", cover: "https://www.kutadgubilik.com/__r2/book-covers/reading-crop/p1s0-0123456789abcdef-aaaaaaaa.jpg", pages: [] }
    } });
    // the store badges follow the website's app bar settings (store_app_banner)
    const bar = (row) => async (url, init) => String(url).includes("/rest/v1/store_app_banner?")
      ? { ok: true, status: 200, json: async () => (row ? [row] : []) } : sb.fetchImpl(url, init);
    for (const row of [null, { enabled: false, ios_url: "https://apps.apple.com/app/id6836555580", android_url: "" }, { enabled: true, ios_url: "", android_url: "" },
      { enabled: true, ios_url: "https://evil.example/x", android_url: "" }]) {
      const off = await api.handleShare(req("/read/bk-1"), {}, { fetchImpl: bar(row) });
      assert.ok(!off.body.includes("apps.apple.com") && !off.body.includes("app-store-badge.svg") && !off.body.includes("Google Play"), "no store badge: " + JSON.stringify(row));
    }
    const both = await api.handleShare(req("/read/bk-1"), {}, { fetchImpl: bar({ enabled: true, ios_url: "", android_url: "https://play.google.com/store/apps/details?id=x" }) });
    assert.ok(both.body.includes('href="https://play.google.com/store/apps/details?id=x">Google Play</a>') && !both.body.includes("app-store-badge.svg"), "only the filled store");
    let sr = await api.handleShare(req("/read/bk-1"), {}, { fetchImpl: bar({ enabled: true, ios_url: "https://apps.apple.com/app/id6836555580", android_url: "" }) });
    assert.strictEqual(sr.status, 200);
    assert.match(sr.headers.get("content-type"), /text\/html/);
    assert.ok(sr.body.includes("بۇ كىتابنى قۇتادغۇبىلىك دېتالىدا ھەقسىز ئوقۇغىلى بولىدۇ."), "the free-to-read note");
    const html = sr.body;
    assert.ok(html.includes("Q&lt;script&gt;&quot;x&quot;"), "the title is escaped");
    assert.ok(!html.includes("<script>"), "no raw script from the title");
    assert.ok(html.includes("https://apps.apple.com/app/id6836555580"), "App Store link");
    assert.ok(html.includes("/assets/app/app-store-badge.svg"), "official badge");
    assert.ok(html.includes('class="cover" src="https://img.example/c.webp"'), "the explicit cover is shown");
    assert.ok(!html.includes("/api/reading/"), "no page or asset URL in the page");
    assert.ok(!/\.pdf/i.test(html), "no PDF reference");
    assert.strictEqual(sr.headers.get("cache-control"), "public, max-age=60");
    // a book whose only cover is its PDF's cover picture shows it, with a signed link; without the signing secret nothing unsigned appears
    const signing = { READING_URL_SECRET: "0123456789abcdef0123456789abcdef" };
    sr = await api.handleShare(req("/read/bk-2"), signing, { fetchImpl: sb.fetchImpl });
    assert.strictEqual(sr.status, 200);
    assert.match(sr.body, /class="cover" src="https:\/\/www\.kutadgubilik\.com\/api\/reading\/asset\/bk-2\/v1\/cover\/cover\.webp\?exp=\d+&amp;sig=[0-9a-f]{64}"/);
    sr = await api.handleShare(req("/read/bk-2"), {}, { fetchImpl: sb.fetchImpl });
    assert.ok(!sr.body.includes('class="cover"') && !sr.body.includes("/api/reading/"), "unsigned is never shown");
    sr = await api.handleShare(req("/read/bk-6"), signing, { fetchImpl: sb.fetchImpl });
    assert.ok(sr.body.includes('class="cover" src="https://www.kutadgubilik.com/__r2/book-covers/reading-crop/p1s0-0123456789abcdef-aaaaaaaa.jpg"'), "a cover cut for the book is its cover");
    for (const id of ["bk-3", "bk-4", "bk-5"]) {
      sr = await api.handleShare(req("/read/" + id), {}, { fetchImpl: sb.fetchImpl });
      assert.strictEqual(sr.status, 200, id);
      assert.ok(!sr.body.includes('class="cover"'), id + ": a page image is never shown as the share cover");
      assert.ok(!/\/p\d+\/(fit|zoom)\.webp|\/api\/reading\//.test(sr.body), id + ": no reading-asset URL in the page");
    }
    // a shop book: the same order as everywhere. Its own PDF cover was chosen (useOwnCover), so the shop picture stands behind it
    {
      const shop = (rows) => async (url, init) => String(url).includes("/rest/v1/books?")
        ? (assert.ok(String(url).endsWith("select=image_url,stock,stock_status&id=eq.690"), url), { ok: true, status: 200, json: async () => rows })
        : { ok: true, status: 200, json: async () => ({ editionId: "bk-690", version: "v1", title: "T", bookId: 690, cover: "/api/reading/asset/bk-690/v1/cover/cover.webp", pages: [] }) };
      const pdf = /class="cover" src="https:\/\/www\.kutadgubilik\.com\/api\/reading\/asset\/bk-690\/v1\/cover\/cover\.webp\?exp=\d+&amp;sig=[0-9a-f]{64}"/;
      let shared = await api.handleShare(req("/read/bk-690"), signing, { fetchImpl: shop([{ image_url: "https://www.kutadgubilik.com/__r2/book-covers/x.webp" }]) });
      assert.match(shared.body, pdf, "the chosen PDF cover");
      assert.ok(shared.body.includes('style="background-image:url(&quot;https://www.kutadgubilik.com/__r2/book-covers/x.webp&quot;)"'), "the shop picture shows if it does not load");
      for (const rows of [[], [{ image_url: "" }], [{ image_url: "/api/reading/asset/bk-690/v1/p0001/fit.webp" }]]) {
        shared = await api.handleShare(req("/read/bk-690"), signing, { fetchImpl: shop(rows) });
        assert.match(shared.body, pdf, "no shop cover: the PDF cover " + JSON.stringify(rows));
        assert.ok(!shared.body.includes("fit.webp"), "never a page image");
      }
      // without the signing secret the shop picture is what is left
      shared = await api.handleShare(req("/read/bk-690"), {}, { fetchImpl: shop([{ image_url: "https://www.kutadgubilik.com/__r2/book-covers/x.webp" }]) });
      assert.ok(shared.body.includes('class="cover" src="https://www.kutadgubilik.com/__r2/book-covers/x.webp"'));
      assert.ok(shared.body.includes('property="og:image" content="https://www.kutadgubilik.com/__r2/book-covers/x.webp"'));
      // the quiet line to the printed book: only when a copy can be bought, never with a price or a box
      for (const [row, shown] of [[{ stock: 5 }, true], [{ stock: 1, stock_status: "low_stock" }, true], [{ stock: null }, true],
        [{ stock: 0 }, false], [{ stock: 5, stock_status: "out_of_stock" }, false], [null, false]]) {
        shared = await api.handleShare(req("/read/bk-690"), {}, { fetchImpl: shop(row ? [row] : []) });
        assert.strictEqual(shared.body.includes('<a class="print" href="/book/690">باسما نۇسخىسى بار ›</a>'), shown, JSON.stringify(row));
      }
    }
    sr = await api.handleShare(req("/read/nope"), {}, { fetchImpl: sb.fetchImpl });
    assert.strictEqual(sr.status, 404, "an unpublished or unknown edition is not shown");
    assert.ok(sr.body.includes("بۇ كىتاب ئەمدى يوق") && sr.body.includes('dir="rtl"'), "an old link gets a calm page in Uyghur");
    assert.strictEqual(sr.headers.get("cache-control"), "no-store");
    sr = await api.handleShare(req("/read/%E0%A4%A"), {}, { fetchImpl: sb.fetchImpl });
    assert.strictEqual(sr.status, 404, "a malformed id is refused");
    sr = await api.handleShare(new Request("https://www.kutadgubilik.com/read/bk-1", { method: "POST" }), {}, { fetchImpl: sb.fetchImpl });
    assert.strictEqual(sr.status, 405);
    sr = await api.handleShare(new Request("https://www.kutadgubilik.com/read/bk-1", { method: "HEAD" }), {}, { fetchImpl: sb.fetchImpl });
    assert.strictEqual(sr.status, 200);
  }

  // --- page meter: normal reading never reaches a limit; a script does
  {
    const { METER_LIMITS, takePages } = require("../cloudflare/page-meter.js");
    const L = METER_LIMITS;
    assert.deepStrictEqual(L, { devicePagesPerMinute: 60, ipPagesPerMinute: 120, devicePagesPerEditionHour: 200, ipPagesPerEditionHour: 300 });
    // a reader turning one page every 2.5 seconds to page 60: a new page per turn (about 24 a minute), the manifest's four pages
    // re-signed every 30 seconds, and the window refreshed every 4 minutes; nothing is refused
    {
      let sr = null, tr = 1700000000000, refusedFast = 0, pageNo = 0;
      for (let turn = 0; turn < 60; turn += 1) {
        const now = tr + turn * 2500;
        const pages = [];
        if (turn % 12 === 0) for (let k = 1; k <= 4; k += 1) pages.push("p" + String(k).padStart(4, "0"));
        const want = Math.min(330, turn + 6);
        for (let p = Math.max(pageNo + 1, 1); p <= want; p += 1) pages.push("p" + String(p).padStart(4, "0"));
        pageNo = Math.max(pageNo, want);
        const r = takePages(sr, { edition: "e", pages, minuteLimit: L.devicePagesPerMinute, hourLimit: L.devicePagesPerEditionHour, now });
        if (!r.ok) refusedFast += 1; else sr = r.state;
      }
      assert.strictEqual(refusedFast, 0, "a reader at one page every 2.5 seconds to page 60 is never limited");
    }
    // a reader at 3 pages a minute for an hour: one new page per turn, the window refreshed every 4 minutes (11 pages)
    let st = null, t = 1700000000000, refused = 0;
    for (let minute = 0; minute < 60; minute += 1) {
      const pages = [];
      for (let k = 0; k < 3; k += 1) pages.push("p" + String(minute * 3 + k + 6).padStart(4, "0"));
      if (minute % 4 === 0) for (let k = 0; k < 11; k += 1) pages.push("p" + String(minute * 3 + k).padStart(4, "0"));
      const r = takePages(st, { edition: "e", pages, minuteLimit: L.devicePagesPerMinute, hourLimit: L.devicePagesPerEditionHour, now: t + minute * 60000 });
      if (!r.ok) refused += 1; else st = r.state;
    }
    assert.strictEqual(refused, 0, "a normal reader (3 pages a minute, an hour) is never limited");
    // a script: 60 new pages a minute at most, and at most 200 distinct pages of one edition in an hour
    let s2 = null, ok = 0;
    for (let i = 0; i < 40; i += 1) {
      const pages = Array.from({ length: 11 }, (_, k) => "q" + (i * 11 + k));
      const r = takePages(s2, { edition: "e", pages, minuteLimit: L.devicePagesPerMinute, hourLimit: L.devicePagesPerEditionHour, now: t });
      if (r.ok) { s2 = r.state; ok += 1; }
    }
    assert.strictEqual(ok, 5, "five windows (55 new pages) fit in the minute; the rest are refused");
    let s3 = null, distinct = 0;
    for (let i = 0; i < 200; i += 1) { const r = takePages(s3, { edition: "e", pages: ["h" + i], minuteLimit: 1000, hourLimit: L.devicePagesPerEditionHour, now: t + Math.floor(i / 10) * 60000 }); assert.ok(r.ok, "pages up to the hour cap are allowed"); s3 = r.state; distinct += 1; }
    assert.strictEqual(takePages(s3, { edition: "e", pages: ["h200"], minuteLimit: 1000, hourLimit: L.devicePagesPerEditionHour, now: t + 19 * 60000 }).scope, "hour", "the 201st distinct page of the hour is refused");
    assert.ok(takePages(s3, { edition: "e", pages: ["h5"], minuteLimit: 1000, hourLimit: L.devicePagesPerEditionHour, now: t + 19 * 60000 }).ok, "a page already counted this hour does not count again");
    assert.ok(takePages(s3, { edition: "other", pages: ["h200"], minuteLimit: 1000, hourLimit: L.devicePagesPerEditionHour, now: t + 19 * 60000 }).ok, "the hour cap is per edition");
    assert.ok(takePages(s3, { edition: "e", pages: ["h200"], minuteLimit: 1000, hourLimit: L.devicePagesPerEditionHour, now: t + 3600000 }).ok, "a new hour starts a new count");
    assert.strictEqual(takePages(s3, { edition: "e", pages: ["x"], minuteLimit: 0, hourLimit: 9, now: t }).scope, "minute", "a refused request consumes nothing");
  }

  // the Durable Object runs the same decision, one request at a time, and stores only its counters
  {
    const { ReadingMeter } = require("../cloudflare/page-meter.js");
    const mem = new Map();
    const obj = new ReadingMeter({ storage: { get: async (k) => mem.get(k), put: async (k, v) => { mem.set(k, v); } } });
    const call = (body) => obj.fetch(new Request("https://meter.internal/take", { method: "POST", body: JSON.stringify(body) })).then((r) => r.json());
    const call2 = (body) => call(body).then((x) => ({ ok: x.ok, scope: x.scope }));
    const base = { edition: "e", minuteLimit: 30, hourLimit: 200 };
    assert.deepStrictEqual(await call2({ ...base, owner: "req-owner-a", pages: Array.from({ length: 11 }, (_, i) => "a" + i) }), { ok: true, scope: null });
    assert.deepStrictEqual(await call2({ ...base, owner: "req-owner-b", pages: Array.from({ length: 11 }, (_, i) => "b" + i) }), { ok: true, scope: null });
    assert.deepStrictEqual(await call2({ ...base, owner: "req-owner-c", pages: Array.from({ length: 11 }, (_, i) => "c" + i) }), { ok: false, scope: "minute" });
    assert.deepStrictEqual(Object.keys(mem.get("s")).sort(), ["editions", "hour", "hown", "minute", "mown", "mseen"], "only counters are stored");
    assert.strictEqual((await obj.fetch(new Request("https://meter.internal/take", { method: "POST", body: JSON.stringify({ ...base, pages: ["z"] }) }))).status, 400, "a request without an owner is refused");
    assert.strictEqual((await obj.fetch(new Request("https://meter.internal/take", { method: "POST", body: "nope" }))).status, 400);
    const day = (key, date) => call2({ op: "day", day: date || "2027-01-01", key, limit: 2 });
    assert.deepStrictEqual(await day("k1"), { ok: true, scope: null });
    assert.deepStrictEqual(await day("k2"), { ok: true, scope: null });
    assert.deepStrictEqual(await day("k3"), { ok: false, scope: "day" });
    assert.deepStrictEqual(await day("k1"), { ok: true, scope: null });
    assert.deepStrictEqual(await day("k3", "2027-01-02"), { ok: true, scope: null });
    assert.deepStrictEqual(mem.get("d"), { day: "2027-01-02", seen: ["k3"] }, "only the current day is kept");
    assert.strictEqual((await obj.fetch(new Request("https://meter.internal/take", { method: "POST", body: JSON.stringify({ op: "day", day: "today", key: "k", limit: 2 }) }))).status, 400);
  }

  // --- kill switch: READING_DISABLED turns every reading route off before any reading logic (no meter, no R2)
  {
    const kill = require("../cloudflare/reading-api.js");
    let touched = 0;
    const trap = { get() { touched += 1; throw new Error("touched"); }, head() { touched += 1; throw new Error("touched"); } };
    const boom = { get: async () => { touched += 1; throw new Error("touched"); }, head: async () => { touched += 1; throw new Error("touched"); } };
    const meterTrap = { idFromName() { touched += 1; throw new Error("touched"); }, get() { touched += 1; throw new Error("touched"); } };
    for (const v of ["1", "true", "TRUE"]) {
      const env = { READING_DISABLED: v, READING: boom, READING_METER: meterTrap, READING_URL_SECRET: SIGN_KEY };
      // The bare editions list is the one exception: it answers like an empty catalog instead of 503 (see below). Every other
      // route, including a single edition's manifest, still refuses.
      for (const path of ["/api/reading/editions/bk-1", "/api/reading/asset/bk-1/v3/p1/fit.webp", "/api/reading/upload/x"]) {
        const r = await kill.handleReading(new Request("https://www.kutadgubilik.com" + path, { method: "GET", headers: { "X-Reading-Device": "device-kill0001" } }), env, { fetchImpl: async () => { touched += 1; throw new Error("touched"); } });
        assert.strictEqual(r.status, 503, v + " " + path + " is refused");
        assert.strictEqual((await r.json()).error, "reading_disabled", v + " " + path + " says why");
      }
      for (const method of ["GET", "HEAD"]) {
        const r = await kill.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions", { method }), env, { fetchImpl: async () => { touched += 1; throw new Error("touched"); } });
        assert.strictEqual(r.status, 200, v + " editions list " + method + " answers 200");
        assert.strictEqual(r.headers.get("Cache-Control"), "private, no-store");
        if (method === "GET") assert.deepStrictEqual(await r.json(), [], v + " editions list is an empty array, not an error");
      }
      const posted = await kill.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions", { method: "POST" }), env, { fetchImpl: async () => { touched += 1; throw new Error("touched"); } });
      assert.strictEqual(posted.status, 503, v + " a POST to editions still refuses (the exception is GET/HEAD only)");
    }
    assert.strictEqual(touched, 0, "a disabled reader touches no meter, no R2 and no origin, including the softened editions list");
    const onEnv = { READING_DISABLED: "0", READING: { get: async () => null, head: async () => null }, READING_METER: meterTrap };
    const off = await kill.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions/nope"), onEnv, { fetchImpl: async () => { throw new Error("no origin"); } });
    assert.notStrictEqual((await off.json()).error, "reading_disabled", "READING_DISABLED=0 leaves reading on");
  }

  // --- repeated re-signs: the stored record stays bounded (pending owners are kept only for the grace window, then collapse)
  {
    const { METER_LIMITS: ML, takePages: tp } = require("../cloudflare/page-meter.js");
    const t0 = 1700000000000; const pages = Array.from({ length: 11 }, (_, i) => "r" + i);
    let st = null, maxBytes = 0, maxOwners = 0;
    for (let i = 0; i < 2000; i += 1) {
      const r = tp(st, { edition: "e", pages, minuteLimit: ML.devicePagesPerMinute, hourLimit: ML.devicePagesPerEditionHour, owner: "resign-" + i + "-abcdefgh", now: t0 + i * 1000 });
      assert.ok(r.ok, "re-sign " + i + " of the same pages is allowed");
      st = r.state;
      maxBytes = Math.max(maxBytes, JSON.stringify(st).length);
      for (const k of Object.keys(st.mown)) maxOwners = Math.max(maxOwners, st.mown[k].o.length);
    }
    assert.ok(maxOwners <= 32, "pending owners per page stay within the grace window (" + maxOwners + ")");
    assert.ok(maxBytes < 40000, "the stored record stays small after 2000 re-signs (" + maxBytes + " bytes)");
  }

  // --- overlapping requests: a refund removes only its own ownership; pages another request received stay counted
  {
    const { takePages: tp, releasePages: rp } = require("../cloudflare/page-meter.js");
    const now = 1700000000000;
    const lim = { edition: "e", minuteLimit: 100, hourLimit: 2, now };
    const a = tp(null, { ...lim, owner: "owner-A-111", pages: ["p1"] });
    assert.ok(a.ok);
    const b = tp(a.state, { ...lim, owner: "owner-B-222", pages: ["p1"] });
    assert.ok(b.ok, "p1 is already counted, so B's request for it is free");
    const afterRefund = rp(b.state, a.counted); // A is refused by the IP and gives back its pages
    const c = tp(afterRefund, { ...lim, owner: "owner-C-333", pages: ["p2"] });
    assert.ok(c.ok, "p1 is still counted for B, so p2 fits the two-page hour");
    assert.strictEqual(tp(c.state, { ...lim, owner: "owner-D-444", pages: ["p3"] }).scope, "hour", "p1 and p2 are counted: p3 is refused");
    const bOnly = rp(c.state, b.counted); // B gives back too: nobody owns p1 any more
    assert.ok(tp(bOnly, { ...lim, owner: "owner-D-444", pages: ["p3"] }).ok, "p1 is freed once no request owns it");
    // giving back the same request twice changes nothing more
    assert.deepStrictEqual(rp(afterRefund, a.counted), afterRefund, "a second refund of the same request is a no-op");
  }

  // --- a throwing IP meter: the device gives back its pages, the response is a 503, and no quota is used
  {
    const T = 1700000000000;
    const pages = Array.from({ length: 3 }, (_, i) => ({ id: "p" + (i + 1), number: i + 1, blank: false, fit: { w: 1170, h: 1600 }, zoom: null }));
    const fb = backend({ editions: [PUB], manifest: { "bk-1": { editionId: "bk-1", version: "v3", title: "T", author: "A", cover: "https://x/c.webp", bookId: 1, pageCount: 3, pages } }, assets: {}, upload: null });
    const meter = fakeMeter(() => T);
    const realGet = meter.get;
    meter.get = (id) => (id.startsWith("ip:") ? { fetch: async () => { throw new Error("ip meter down"); } } : realGet(id));
    const env = { READING: fakeBucket({}), READING_URL_SECRET: SIGN_KEY, READING_METER: meter };
    const rq = new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1/pages?from=1&to=3", { headers: { "X-Reading-Device": "device-throw0001", "cf-connecting-ip": "198.51.100.10" } });
    api.__resetGateMemo();
    const rr = await api.handleReading(rq, env, { fetchImpl: fb.fetchImpl, now: () => T });
    assert.strictEqual(rr.status, 503, "a throwing IP meter refuses the request");
    assert.strictEqual((await rr.json()).error, "meter_unavailable");
    assert.deepStrictEqual(meter.store.get("d:device-throw0001").mseen, [], "the device's pages were given back after the IP meter threw");
    assert.deepStrictEqual(meter.store.get("d:device-throw0001").mown, {}, "no ownership is left behind");
  }

  // --- Stage 149: a locked edition is listed with locked:true, refused with 423 before any signature or count, and its assets are refused
  {
    const T = 1700000000000;
    const pages = [{ id: "p1", number: 1, blank: false, fit: { w: 1170, h: 1600 }, zoom: null }];
    const lockedManifest = { editionId: "bk-1", version: "v3", title: "T", author: "A", cover: "https://x/c.webp", bookId: 1, pageCount: 1, locked: true, lockedNote: "  يېقىندا  ", pages };
    const fb = backend({ editions: [{ ...PUB, locked: true, lockedNote: "  يېقىندا  " }], manifest: { "bk-1": lockedManifest }, assets: {}, upload: null });
    const meter = fakeMeter(() => T);
    const env = { READING: fakeBucket({}), READING_URL_SECRET: SIGN_KEY, READING_METER: meter };
    const list = await api.handleReading(req("/api/reading/editions"), env, { fetchImpl: fb.fetchImpl, now: () => T });
    const items = await list.json();
    assert.strictEqual(items.length, 1, "a locked edition still appears in the list");
    assert.strictEqual(items[0].locked, true);
    assert.strictEqual(items[0].lockedNote, "يېقىندا", "the note is trimmed and carried");
    const manifest = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1", { headers: { "X-Reading-Device": "device-lock0001" } }), env, { fetchImpl: fb.fetchImpl, now: () => T });
    assert.strictEqual(manifest.status, 423, "a locked manifest is refused");
    assert.strictEqual((await manifest.json()).error, "edition_locked");
    const win = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1/pages?from=1&to=1", { headers: { "X-Reading-Device": "device-lock0001" } }), env, { fetchImpl: fb.fetchImpl, now: () => T });
    assert.strictEqual(win.status, 423, "a locked page window is refused");
    assert.strictEqual(meter.store.get("d:device-lock0001"), undefined, "a refused locked request is never counted against the reader's page limit");
    const unlocked = { ...lockedManifest, locked: false, lockedNote: null };
    const fu = backend({ editions: [PUB], manifest: { "bk-1": unlocked }, assets: {}, upload: null });
    const ok = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1", { headers: { "X-Reading-Device": "device-lock0002" } }), env, { fetchImpl: fu.fetchImpl, now: () => T });
    assert.strictEqual(ok.status, 200, "an unlocked edition opens as before");
    const listed = await (await api.handleReading(req("/api/reading/editions"), env, { fetchImpl: fu.fetchImpl, now: () => T })).json();
    assert.strictEqual(listed[0].locked, false, "the list says locked:false when the edition is not locked");
    assert.strictEqual(listed[0].lockedNote, null);
  }

  // --- Stage 149: readerCount reaches the app only when the database sends it (above 50); below that the field is absent
  {
    const counted = (n) => backend({ editions: [{ ...PUB, readerCount: n }], manifest: {}, assets: {}, upload: null });
    for (const n of [51, 500]) {
      const cb = counted(n);
      api.__resetGateMemo();
      const r = await api.handleReading(req("/api/reading/editions"), cfg({}), { fetchImpl: cb.fetchImpl });
      const j = await r.json();
      assert.strictEqual(j[0].readerCount, n, "a count above 50 is passed through");
    }
    for (const n of [undefined, null, 50, 0, -3, 2.5, "120"]) {
      const cb = counted(n);
      api.__resetGateMemo();
      const r = await api.handleReading(req("/api/reading/editions"), cfg({}), { fetchImpl: cb.fetchImpl });
      const j = await r.json();
      assert.ok(!("readerCount" in j[0]), "no readerCount is sent for " + String(n));
    }
  }

  // --- Stage 149: a cover is not content, so a locked edition still serves its cover (the page images stay refused by the database)
  {
    const T = 1700000000000;
    const cb = backend({ editions: [{ ...PUB, locked: true, lockedNote: "x" }], manifest: {}, assets: { "bk-1/v3/cover/cover": "reading-pages/V/cover.webp" }, upload: null });
    const cbucket = fakeBucket({ "reading-pages/V/cover.webp": "IMG" });
    const cenv = { READING: cbucket, READING_URL_SECRET: SIGN_KEY, READING_METER: fakeMeter(() => T) };
    const cr = await api.handleReading(req(await signedAsset("/api/reading/asset/bk-1/v3/cover/cover.webp", T)), cenv, { fetchImpl: cb.fetchImpl, now: () => T });
    assert.strictEqual(cr.status, 200, "a locked edition's signed cover is served");
    assert.strictEqual(cr.headers.get("content-type"), "image/webp");
  }

  // --- Stage 149: the notice is its own endpoint, object-shaped, and never added to the editions list
  {
    const notice = (body) => async (url) => { if (String(url).endsWith("/rpc/reading_public_notice")) return { ok: true, status: 200, json: async () => body }; throw new Error("unexpected " + url); };
    const env = { READING_URL_SECRET: SIGN_KEY, READING_METER: fakeMeter(() => 1000) };
    const on = await api.handleReading(req("/api/reading/notice"), env, { fetchImpl: notice({ active: true, message: "  سالام  " }) });
    assert.strictEqual(on.status, 200);
    assert.deepStrictEqual(await on.json(), { active: true, message: "سالام" });
    const off = await api.handleReading(req("/api/reading/notice"), env, { fetchImpl: notice({ active: false, message: "old" }) });
    assert.deepStrictEqual(await off.json(), { active: false, message: null }, "an inactive notice never sends its text");
    const empty = await api.handleReading(req("/api/reading/notice"), env, { fetchImpl: notice({ active: true, message: "" }) });
    assert.deepStrictEqual(await empty.json(), { active: false, message: null }, "an active notice with no text is not shown");
    const post = await api.handleReading(req("/api/reading/notice", { method: "POST" }), env, { fetchImpl: notice({}) });
    assert.strictEqual(post.status, 405);
  }

  // --- Stage 149: a reader view is recorded as an opaque HMAC, one per device per edition per day, never the raw device id
  {
    const T = 1700000000000;
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push({ name: String(url).split("/rpc/")[1], args: JSON.parse(init.body || "{}"), headers: init.headers }); return { ok: true, status: 200, json: async () => null }; };
    const env = { READING_URL_SECRET: SIGN_KEY, READING_METER: fakeMeter(() => T), SUPABASE_SECRET_KEY: "test-server-key" };
    const view = (device) => new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1/view", { method: "POST", headers: { "X-Reading-Device": device, "cf-connecting-ip": "198.51.100.20" } });
    const r = await api.handleReading(view("device-view0001"), env, { fetchImpl, now: () => T });
    assert.strictEqual(r.status, 204, "a view answers 204 with no body");
    const rec = calls.find((c) => c.name === "reading_record_view");
    assert.ok(rec, "the view is recorded through the RPC");
    assert.match(rec.args.p_session_hash, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(calls).includes("device-view0001"), "the raw device id is never sent to the database");
    await api.handleReading(view("device-view0001"), env, { fetchImpl, now: () => T + 60000 });
    const again = calls.filter((c) => c.name === "reading_record_view").map((c) => c.args.p_session_hash);
    assert.strictEqual(again[0], again[1], "the same device on the same day gives the same key (the database de-duplicates it)");
    await api.handleReading(view("device-view0001"), env, { fetchImpl, now: () => T + 86400000 });
    const nextDay = calls.filter((c) => c.name === "reading_record_view").map((c) => c.args.p_session_hash);
    assert.notStrictEqual(nextDay[2], nextDay[0], "the key changes the next UTC day, so it cannot be linked across days");
    const bad = await api.handleReading(view("x"), env, { fetchImpl, now: () => T });
    assert.strictEqual(bad.status, 400, "a malformed device id is refused");
    const getView = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1/view", { headers: { "X-Reading-Device": "device-view0001" } }), env, { fetchImpl, now: () => T });
    assert.strictEqual(getView.status, 405, "a view is recorded only by POST");
    assert.strictEqual(rec.headers.apikey, "test-server-key", "the view is recorded with the server key");
    assert.strictEqual(rec.headers.Authorization, "Bearer test-server-key");
    assert.ok(!(await r.text()) && !r.headers.get("apikey"), "the server key is not returned");
  }

  // --- one network has 20 counted devices per book per day; without the server key nothing is recorded
  {
    const T = 1700000000000;
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push(JSON.parse(init.body).p_session_hash); return { ok: true, status: 200, json: async () => null }; };
    let now = T;
    const env = { READING_URL_SECRET: SIGN_KEY, READING_METER: fakeMeter(() => now), SUPABASE_SECRET_KEY: "test-server-key" };
    const view = async (device, ip, book) => {
      const r = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions/" + (book || "bk-1") + "/view",
        { method: "POST", headers: { "X-Reading-Device": device, "cf-connecting-ip": ip } }), env, { fetchImpl, now: () => now });
      assert.strictEqual(r.status, 204);
    };
    const recorded = async (...args) => { const before = calls.length; await view(...args); return calls.length - before; };
    for (let i = 0; i < 20; i++) assert.strictEqual(await recorded("device-cap-" + String(i).padStart(4, "0"), "198.51.100.30"), 1, "device " + i + " is counted");
    assert.strictEqual(await recorded("device-cap-9999", "198.51.100.30"), 0, "the 21st device of a network is not counted");
    assert.strictEqual(await recorded("device-cap-0000", "198.51.100.30"), 1, "a device already counted stays allowed (the database de-duplicates it)");
    assert.strictEqual(await recorded("device-cap-9999", "198.51.100.31"), 1, "another network counts");
    now = T + 3600000;
    assert.strictEqual(await recorded("device-cap-9998", "198.51.100.30"), 0, "the cap lasts the whole day, not one hour");
    assert.strictEqual(await recorded("device-cap-9999", "198.51.100.30", "bk-2"), 1, "another book counts");
    now = T + 86400000;
    assert.strictEqual(await recorded("device-cap-9999", "198.51.100.30"), 1, "the next day counts again");
    // an IPv6 line has a whole /64 to change addresses in: it is one network
    for (let i = 0; i < 20; i++) await view("device-six-" + String(i).padStart(4, "0"), "2001:db8:1:2::" + (i + 1).toString(16));
    assert.strictEqual(await recorded("device-six-9999", "2001:0db8:0001:0002:ffff:eeee:dddd:cccc"), 0, "the same /64 shares one allowance");
    assert.strictEqual(await recorded("device-six-9999", "2001:db8:1:3::1"), 1, "another /64 counts");
    for (const missing of [undefined, ""]) {
      const noKey = { READING_URL_SECRET: SIGN_KEY, READING_METER: fakeMeter(() => T), SUPABASE_SECRET_KEY: missing };
      const before = calls.length;
      const r = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1/view", { method: "POST", headers: { "X-Reading-Device": "device-view0002" } }), noKey, { fetchImpl, now: () => T });
      assert.strictEqual(r.status, 204);
      assert.strictEqual(calls.length, before, "without the server key nothing is sent with the public key instead");
    }
    // a database that cannot be reached never breaks reading
    const down = { READING_URL_SECRET: SIGN_KEY, READING_METER: fakeMeter(() => T), SUPABASE_SECRET_KEY: "test-server-key" };
    const r = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/editions/bk-1/view", { method: "POST", headers: { "X-Reading-Device": "device-view0003" } }), down, { fetchImpl: async () => { throw new Error("offline"); }, now: () => T });
    assert.strictEqual(r.status, 204);
  }

  // --- Stage 149: admin lock and notice use the caller's own token, refuse invalid bodies, and are never served by the preview Worker
  {
    const calls = [];
    const fetchImpl = async (url, init) => { const name = String(url).split("/rpc/")[1]; calls.push({ name, auth: init.headers.Authorization, args: JSON.parse(init.body || "{}") }); return { ok: true, status: 200, json: async () => ({ locked: true }) }; };
    const env = { READING_URL_SECRET: SIGN_KEY, READING_METER: fakeMeter(() => 1000) };
    const lockReq = (body) => new Request("https://www.kutadgubilik.com/api/reading/admin/lock", { method: "POST", headers: { Authorization: "Bearer STAFF", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const id = "5f9c1b2e-1111-4222-8333-444455556666";
    const ok = await api.handleReading(lockReq({ editionId: id, locked: true, note: "يېقىندا" }), env, { fetchImpl });
    assert.strictEqual(ok.status, 200);
    const lock = calls.find((c) => c.name === "reading_admin_lock");
    assert.strictEqual(lock.auth, "Bearer STAFF", "the lock RPC runs with the caller's own token, never the service key");
    assert.deepStrictEqual(lock.args, { p_edition_id: id, p_locked: true, p_note: "يېقىندا" });
    assert.strictEqual((await api.handleReading(lockReq({ editionId: "nope", locked: true }), env, { fetchImpl })).status, 400, "a bad edition id is refused");
    assert.strictEqual((await api.handleReading(lockReq({ editionId: id, locked: "yes" }), env, { fetchImpl })).status, 400, "a non-boolean lock is refused");
    assert.strictEqual((await api.handleReading(lockReq({ editionId: id, locked: true, note: "x".repeat(201) }), env, { fetchImpl })).status, 400, "a note over 200 characters is refused");
    const anon = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/admin/lock", { method: "POST", body: "{}" }), env, { fetchImpl });
    assert.strictEqual(anon.status, 401, "lock without a token is refused before any call");
    const preview = await api.handleReading(lockReq({ editionId: id, locked: true }), { ...env, KUTADGU_HOST_MODE: "preview", READING_PREVIEW_KEY: PKEY }, { fetchImpl });
    assert.strictEqual(preview.status, 503, "the preview Worker never changes a lock");
    const n = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/admin/notice", { method: "POST", headers: { Authorization: "Bearer STAFF" }, body: JSON.stringify({ active: true, body: "سالام" }) }), env, { fetchImpl });
    assert.strictEqual(n.status, 200);
    assert.deepStrictEqual(calls.find((c) => c.name === "reading_admin_set_notice").args, { p_active: true, p_body: "سالام" });
  }

  // --- Stage 175: keeping a book on the phone: a member only, signed page links by batch, the database's three-a-day answer
  {
    api.__resetGateMemo();
    const at = 1700000000000;
    const calls = [];
    let answer = { manifest: { editionId: "bk-1", version: "v3", title: "T", author: "A", cover: "/api/reading/asset/bk-1/v3/p1/cover.webp", bookId: null, pageCount: 2, dailyLimit: false,
      pages: [{ id: "p1", number: 1, blank: false, fit: { w: 1170, h: 1600, bytes: 100 }, zoom: { w: 1945, h: 2660, bytes: 300 } }, { id: "p2", number: 2, blank: true, fit: { w: 1170, h: 1600, bytes: 10 }, zoom: null }] },
      pages: { result: "ok", version: "v3", ids: ["p1", "p2"] } };
    let status = 200;
    const fetchImpl = async (url, init) => {
      const name = String(url).split("/rpc/")[1];
      calls.push({ name, args: JSON.parse(init.body), auth: init.headers.Authorization });
      return { ok: status < 400, status, json: async () => (name === "reading_download_manifest" ? answer.manifest : answer.pages) };
    };
    const env = cfg({ READING: fakeBucket({}) });
    const get = (path, token) => api.handleReading(req(path, token ? { headers: { Authorization: "Bearer " + token } } : undefined), env, { fetchImpl, now: () => at });
    const post = (body, token) => api.handleReading(req("/api/reading/download/bk-1/pages", { method: "POST", headers: token ? { Authorization: "Bearer " + token } : {}, body: typeof body === "string" ? body : JSON.stringify(body) }), env, { fetchImpl, now: () => at });

    let r = await get("/api/reading/download/bk-1");
    assert.strictEqual(r.status, 401, "a guest is refused");
    assert.strictEqual((await post({ ids: ["p1"] })).status, 401);
    assert.strictEqual(calls.length, 0, "without a token nothing is asked");

    r = await get("/api/reading/download/bk-1", "MEMBER");
    let j = await r.json();
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get("cache-control"), "private, no-store");
    assert.strictEqual(calls[0].auth, "Bearer MEMBER", "the member's own token decides");
    assert.deepStrictEqual(j.pages[0], { id: "p1", number: 1, blank: false, fit: { width: 1170, height: 1600, bytes: 100 }, zoom: { width: 1945, height: 2660, bytes: 300 } });
    assert.strictEqual(j.pages[1].zoom, null);
    assert.strictEqual(j.dailyLimit, false);
    assert.strictEqual(j.direction, "rtl");
    assert.match(j.cover.uri, /cover\.webp\?exp=\d+&sig=[0-9a-f]{64}$/);
    assert.ok(!/\/(fit|zoom)\.webp/.test(JSON.stringify(j.pages)), "the manifest carries no page links");

    r = await post({ ids: ["p1", "p2"] }, "MEMBER");
    j = await r.json();
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(calls[1].args, { p_edition_key: "bk-1", p_page_ids: ["p1", "p2"] });
    assert.strictEqual(j.version, "v3");
    assert.deepStrictEqual(j.pages.map((p) => p.id), ["p1", "p2"]);
    for (const u of [j.pages[0].fit, j.pages[0].zoom]) {
      const q = new URL(u);
      const s = await api.__signAssets(SIGN_KEY, "bk-1", "v3", "p1", at);
      assert.strictEqual(q.searchParams.get("sig"), s.sig, "signed as online pages are: short-lived, one page");
      assert.strictEqual(Number(q.searchParams.get("exp")), s.exp);
    }

    const before = calls.length;
    for (const bad of [{}, { ids: [] }, { ids: "p1" }, { ids: ["../x"] }, { ids: [1] }, { ids: Array.from({ length: 21 }, (_, i) => "p" + i) }, "not json"]) {
      assert.strictEqual((await post(bad, "MEMBER")).status, 400, JSON.stringify(bad));
    }
    assert.strictEqual(calls.length, before);

    for (const [result, code, error] of [["limit", 429, "daily_limit"], ["locked", 423, "edition_locked"], ["gone", 404, "not_found"], ["odd", 502, "backend_error"]]) {
      answer = { ...answer, pages: { result } };
      r = await post({ ids: ["p1"] }, "MEMBER");
      assert.strictEqual(r.status, code, result);
      assert.strictEqual((await r.json()).error, error);
    }
    answer = { manifest: { locked: true }, pages: null };
    assert.strictEqual((await get("/api/reading/download/bk-1", "MEMBER")).status, 423);
    answer = { manifest: null, pages: null };
    assert.strictEqual((await get("/api/reading/download/bk-1", "MEMBER")).status, 404);
    status = 401;
    assert.strictEqual((await get("/api/reading/download/bk-1", "OLD")).status, 401, "an expired token asks the member to sign in");
    status = 200;

    assert.strictEqual((await get("/api/reading/download/bk-1/pages", "MEMBER")).status, 404, "pages are asked by POST");
    assert.strictEqual((await api.handleReading(req("/api/reading/download/bk-1", { headers: { Authorization: "Bearer M" } }), cfg({}), { fetchImpl })).status, 503, "no storage, nothing served");
    assert.strictEqual((await api.handleReading(req("/api/reading/download/bk-1", { headers: { Authorization: "Bearer M" } }), { ...env, READING_DISABLED: "1" }, { fetchImpl })).status, 503, "the switch turns it off too");
  }

console.log("reading api tests: PASS");
})().catch((e) => { console.error(e); process.exit(1); });
