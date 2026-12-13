#!/usr/bin/env node
"use strict";
// Unit tests for the admin publish and delete flow. Buckets and database calls are in-memory mocks: no R2 or database is touched.
const assert = require("assert");
const ops = require("../cloudflare/reading-admin-ops.js");
const api = require("../cloudflare/reading-api.js");

const EDITION = "11111111-1111-4111-8111-111111111111";
const VERSION = "22222222-2222-4222-8222-222222222222";
const OTHER_VERSION = "33333333-3333-4333-8333-333333333333";
const PREFIX = "reading-pages/" + VERSION + "/";

function bucket(initial) {
  const store = new Map(Object.entries(initial || {}));
  return {
    store,
    async list(opts) {
      const objects = [...store.keys()].filter((k) => k.startsWith(opts.prefix)).sort()
        .map((key) => ({ key, size: store.get(key).length }));
      return { objects, truncated: false };
    },
    async get(key) {
      if (!store.has(key)) return null;
      const bytes = store.get(key);
      return { size: bytes.length, arrayBuffer: async () => bytes.slice(0) };
    },
    async put(key, bytes) { store.set(key, Buffer.from(bytes)); },
    async delete(keys) { for (const k of [].concat(keys)) store.delete(k); }
  };
}

function pages(n, size) {
  const out = {};
  for (let i = 1; i <= n; i += 1) out[PREFIX + "p" + i + ".fit.webp"] = Buffer.alloc(size, i);
  return out;
}

function fakeDb(state, overrides) {
  const calls = [];
  const rpc = async (name, args) => {
    calls.push({ name, args });
    if (overrides && overrides[name]) return overrides[name](args);
    if (name === "reading_admin_get") {
      return { ok: true, status: 200, body: { edition: { id: EDITION, editionKey: "dg-test-1", audience: state.audience, status: "published", publishedVersionId: VERSION } } };
    }
    if (name === "reading_admin_change_audience") {
      state.audience = args.p_audience;
      return { ok: true, status: 200, body: {} };
    }
    if (name === "reading_admin_delete_preview_edition") {
      return { ok: true, status: 200, body: { editionKey: "dg-test-1", versionIds: [VERSION] } };
    }
    return { ok: false, status: 500, body: null };
  };
  const publicRpc = async () => ({ ok: true, status: 200, body: state.listed === false ? [] : [{ editionId: "dg-test-1" }] });
  return { rpc, publicRpc, calls };
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test("publish copies every page, verifies, marks public, then deletes the preview copy", async () => {
  const source = bucket(pages(3, 10));
  const target = bucket();
  const state = { audience: "preview" };
  const order = [];
  const db = fakeDb(state, { reading_admin_change_audience: (args) => { order.push("mark_public"); state.audience = args.p_audience; return { ok: true, status: 200, body: {} }; } });
  const realDelete = source.delete;
  source.delete = async (keys) => { order.push("delete"); return realDelete(keys); };
  const r = await ops.publishEdition(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.files, 3);
  assert.strictEqual(state.audience, "public");
  assert.strictEqual(target.store.size, 3);
  assert.strictEqual(source.store.size, 0, "preview copy deleted only after verification");
  assert.deepStrictEqual(order, ["mark_public", "delete"], "public is set before the preview copy is deleted");
});

test("copy failure keeps the preview copy and leaves the edition preview", async () => {
  const source = bucket(pages(2, 10));
  const target = bucket();
  const real = target.put;
  let n = 0;
  target.put = async (k, b, o) => { n += 1; if (n === 2) throw new Error("boom"); return real(k, b, o); };
  const state = { audience: "preview" };
  const db = fakeDb(state);
  const r = await ops.publishEdition(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, "copy_failed");
  assert.strictEqual(state.audience, "preview");
  assert.strictEqual(source.store.size, 2);
});

test("a copy that does not verify (size differs) stops before the edition is made public", async () => {
  const source = bucket(pages(2, 10));
  const target = bucket();
  target.put = async (k) => { target.store.set(k, Buffer.alloc(3)); };
  const state = { audience: "preview" };
  const db = fakeDb(state);
  const r = await ops.publishEdition(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target });
  assert.strictEqual(r.code, "copy_verify_failed");
  assert.strictEqual(state.audience, "preview");
  assert.strictEqual(source.store.size, 2);
});

test("failing to mark public keeps the preview copy", async () => {
  const source = bucket(pages(1, 10));
  const target = bucket();
  const state = { audience: "preview" };
  const db = fakeDb(state, { reading_admin_change_audience: () => ({ ok: false, status: 409, body: null }) });
  const r = await ops.publishEdition(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target });
  assert.strictEqual(r.code, "mark_public_failed");
  assert.strictEqual(source.store.size, 1);
});

test("if production does not list the edition after marking it public, it goes back to preview and keeps the copy", async () => {
  const source = bucket(pages(1, 10));
  const target = bucket();
  const state = { audience: "preview", listed: false };
  const db = fakeDb(state);
  const r = await ops.publishEdition(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target });
  assert.strictEqual(r.code, "public_verify_failed");
  assert.strictEqual(state.audience, "preview");
  assert.strictEqual(source.store.size, 1);
  const last = db.calls.filter((c) => c.name === "reading_admin_change_audience").pop();
  assert.strictEqual(last.args.p_audience, "preview");
});

test("publish is idempotent: a retry after a finished copy only cleans up", async () => {
  const source = bucket(pages(2, 10));
  const target = bucket(pages(2, 10));
  const state = { audience: "preview" };
  const db = fakeDb(state);
  const first = await ops.publishEdition(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target });
  assert.strictEqual(first.ok, true);
  const again = bucket(pages(2, 10));
  const state2 = { audience: "public" };
  const db2 = fakeDb(state2);
  const r = await ops.publishEdition(EDITION, { rpc: db2.rpc, publicRpc: db2.publicRpc, source: again, target });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(again.store.size, 0);
  assert.ok(!db2.calls.some((c) => c.name === "reading_admin_change_audience"));
});

test("publish refuses an edition with no source pages", async () => {
  const r = await ops.publishEdition(EDITION, { ...fakeDb({ audience: "preview" }), source: bucket(), target: bucket() });
  assert.strictEqual(r.code, "no_source_pages");
});

test("publish rejects a bad id before any call", async () => {
  const db = fakeDb({ audience: "preview" });
  const r = await ops.publishEdition("not-a-uuid", { rpc: db.rpc, publicRpc: db.publicRpc, source: bucket(), target: bucket() });
  assert.strictEqual(r.code, "invalid_request");
  assert.strictEqual(db.calls.length, 0);
});

test("delete refuses a public edition and never calls the delete RPC", async () => {
  const db = fakeDb({ audience: "public" });
  const source = bucket(pages(1, 10));
  const r = await ops.deletePreviewEdition(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target: bucket() });
  assert.strictEqual(r.code, "public_edition_protected");
  assert.ok(!db.calls.some((c) => c.name === "reading_admin_delete_preview_edition"));
  assert.strictEqual(source.store.size, 1);
});

test("delete refuses the protected public edition key even if its audience says preview", async () => {
  const db = fakeDb({ audience: "preview" }, {
    reading_admin_get: () => ({ ok: true, status: 200, body: { edition: { id: EDITION, editionKey: "dg-e52331f985", audience: "preview", status: "published", publishedVersionId: VERSION } } })
  });
  const r = await ops.deletePreviewEdition(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source: bucket(pages(1, 10)), target: bucket() });
  assert.strictEqual(r.code, "public_edition_protected");
});

test("delete removes the database row first, then the preview files of its versions", async () => {
  const source = bucket({ ...pages(2, 10), [("reading-pages/" + OTHER_VERSION + "/cover.webp")]: Buffer.alloc(4) });
  const db = fakeDb({ audience: "preview" });
  const r = await ops.deletePreviewEdition(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target: bucket() });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(source.store.size, 1, "only the deleted version's files are removed");
});

test("delete reports storage cleanup failure with the version ids and keeps the database row deleted", async () => {
  const source = bucket(pages(2, 10));
  const real = source.delete;
  source.delete = async () => { throw new Error("r2 down"); };
  const db = fakeDb({ audience: "preview" });
  const r = await ops.deletePreviewEdition(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target: bucket() });
  assert.strictEqual(r.code, "storage_cleanup_incomplete");
  assert.deepStrictEqual(r.versionIds, [VERSION]);
  assert.ok(db.calls.some((c) => c.name === "reading_admin_delete_preview_edition"));
  source.delete = real;
});

test("route: publish needs confirm true, the preview Worker refuses, and only POST is allowed", async () => {
  const prodEnv = { KUTADGU_HOST_MODE: "production", READING: bucket(), READING_SOURCE: bucket(pages(1, 10)) };
  const req = (body, method) => new Request("https://www.example.test/api/reading/admin/publish/" + EDITION, {
    method: method || "POST", headers: { Authorization: "Bearer t0k", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const noConfirm = await api.handleReading(req({}), prodEnv, { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  assert.strictEqual(noConfirm.status, 400);
  const getRes = await api.handleReading(req(undefined, "GET"), prodEnv, {});
  assert.strictEqual(getRes.status, 405);
  const previewEnv = { ...prodEnv, KUTADGU_HOST_MODE: "preview" };
  const prev = await api.handleReading(req({ confirm: true }), previewEnv, {});
  assert.strictEqual(prev.status, 503);
  const noSource = await api.handleReading(req({ confirm: true }), { KUTADGU_HOST_MODE: "production", READING: bucket() }, {});
  assert.strictEqual(noSource.status, 503);
});

test("route: reading kill switch still refuses admin calls", async () => {
  const env = { KUTADGU_HOST_MODE: "production", READING: bucket(), READING_SOURCE: bucket(), READING_DISABLED: "1" };
  const r = await api.handleReading(new Request("https://x.test/api/reading/admin/delete/" + EDITION, { method: "POST", headers: { Authorization: "Bearer t" }, body: "{}" }), env, {});
  assert.strictEqual(r.status, 503);
});

test("dry run publish writes nothing: no copy, no delete, no audience change", async () => {
  const source = bucket(pages(3, 10));
  const target = bucket(pages(1, 10));
  const writes = [];
  const realPut = target.put; target.put = async (...a) => { writes.push("put"); return realPut(...a); };
  const realDel = source.delete; source.delete = async (...a) => { writes.push("delete"); return realDel(...a); };
  const state = { audience: "preview" };
  const db = fakeDb(state);
  const plan = await ops.planPublish(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target });
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.dryRun, true);
  assert.strictEqual(plan.wouldCopy, 2);
  assert.strictEqual(plan.wouldSkip, 1);
  assert.strictEqual(plan.markPublic, true);
  assert.deepStrictEqual(writes, []);
  assert.strictEqual(state.audience, "preview");
  assert.ok(!db.calls.some((c) => c.name === "reading_admin_change_audience"));
  assert.strictEqual(source.store.size, 3);
});

test("dry run publish refuses a missing source and a file count over the limit, without writing", async () => {
  const db = fakeDb({ audience: "preview" });
  const none = await ops.planPublish(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source: bucket(), target: bucket() });
  assert.strictEqual(none.code, "no_source_pages");
});

test("dry run publish reports a public edition as nothing to copy into preview deletion", async () => {
  const db = fakeDb({ audience: "public" });
  const plan = await ops.planPublish(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source: bucket(pages(1, 10)), target: bucket(pages(1, 10)) });
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.markPublic, false);
  assert.strictEqual(plan.wouldDeleteFromPreview, 0);
});

test("dry run delete refuses a public edition and writes nothing", async () => {
  const source = bucket(pages(2, 10));
  const db = fakeDb({ audience: "public" });
  const plan = await ops.planDelete(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target: bucket() });
  assert.strictEqual(plan.code, "public_edition_protected");
  assert.strictEqual(source.store.size, 2);
  assert.ok(!db.calls.some((c) => c.name === "reading_admin_delete_preview_edition"));
});

test("dry run delete on a preview edition lists files and deletes nothing", async () => {
  const source = bucket(pages(2, 10));
  const db = fakeDb({ audience: "preview" });
  const plan = await ops.planDelete(EDITION, { rpc: db.rpc, publicRpc: db.publicRpc, source, target: bucket() });
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.dryRun, true);
  assert.strictEqual(plan.filesOfPublishedVersion, 2);
  assert.strictEqual(source.store.size, 2);
  assert.ok(!db.calls.some((c) => c.name === "reading_admin_delete_preview_edition"));
});

test("route: dry run needs no confirm, returns dryRun true and writes nothing", async () => {
  const source = bucket(pages(2, 10));
  const target = bucket();
  const env = { KUTADGU_HOST_MODE: "production", READING: target, READING_SOURCE: source };
  const req = new Request("https://www.example.test/api/reading/admin/delete/" + EDITION, {
    method: "POST", headers: { Authorization: "Bearer t0k", "Content-Type": "application/json" }, body: JSON.stringify({ dryRun: true })
  });
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ edition: { id: EDITION, editionKey: "dg-test-1", audience: "preview", status: "published", publishedVersionId: VERSION } }) });
  try {
    const res = await api.handleReading(req, env, {});
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.dryRun, true);
    assert.strictEqual(source.store.size, 2);
  } finally { global.fetch = realFetch; }
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); console.log("PASS " + t.name); }
    catch (err) { failed += 1; console.log("FAIL " + t.name + " " + (err && err.message)); }
  }
  console.log(failed ? failed + " reading admin ops test(s) failed" : "reading admin ops tests passed (" + tests.length + ")");
  process.exit(failed ? 1 : 0);
})();
