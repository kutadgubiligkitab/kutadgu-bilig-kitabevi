#!/usr/bin/env node
"use strict";
// Unit tests for admin publish, delete and cleanup retry. Storage buckets and the database are in-memory mocks; nothing real is written.
// FakeDb mirrors the rules of STAGE148 (state moves, the protected edition, the verified-only route to public). The SQL itself is not
// executed here; the SQL checks at the end read the file and confirm the rules are written into it. Run the SQL on a Supabase test
// branch before it is applied anywhere.
const assert = require("assert");
const fs = require("fs");
const { createHash } = require("node:crypto");
const { ReadingMeter } = require("../cloudflare/page-meter.js");
const path = require("path");
const ops = require("../cloudflare/reading-admin-ops.js");
const api = require("../cloudflare/reading-api.js");

const EDITION = "11111111-1111-4111-8111-111111111111";
const VERSION = "22222222-2222-4222-8222-222222222222";
const PROTECTED_ID = "99999999-9999-4999-8999-999999999999";
const PROTECTED_KEY = "dg-e52331f985";
const PREFIX = "reading-pages/" + VERSION + "/";
const COVER = PREFIX + "cover.webp";
const PAGE_KEYS = [PREFIX + "p1.fit.webp", PREFIX + "p1.zoom.webp", PREFIX + "p2.fit.webp"];

function files(extra) {
  const out = {};
  for (const k of PAGE_KEYS.concat([COVER])) out[k] = Buffer.alloc(10, k.length);
  return Object.assign(out, extra || {});
}

function bucket(initial, events, name) {
  const store = new Map(Object.entries(initial || {}));
  const b = {
    store: store, writes: 0, failPutAt: -1, puts: 0, failDelete: false, wrongChecksumOnPut: false,
    async list(opts) {
      const objects = [...store.keys()].filter((k) => k.startsWith(opts.prefix)).sort().map((key) => ({ key: key, etag: createHash("md5").update(store.get(key)).digest("hex") }));
      return { objects: objects, truncated: false };
    },
    async get(key) {
      if (!store.has(key)) return null;
      const bytes = store.get(key);
      return { size: bytes.length, arrayBuffer: async () => bytes.slice(0) };
    },
    async put(key, bytes) {
      b.puts += 1; b.writes += 1;
      if (b.failPutAt === b.puts) throw new Error("put failed");
      const data = Buffer.from(bytes);
      store.set(key, b.wrongChecksumOnPut ? Buffer.alloc(data.length, 255) : data);
    },
    async delete(keys) {
      if (events) events.push((name || "bucket") + ":delete");
      if (b.failDelete) throw new Error("r2 unavailable");
      b.writes += 1;
      for (const k of [].concat(keys)) store.delete(k);
    }
  };
  return b;
}

class FakeDb {
  constructor(events) {
    this.editions = new Map();
    this.manifests = new Map();
    this.jobs = [];
    this.tombstones = [];
    this.calls = [];
    this.writes = 0;
    this.events = events || [];
    this.publicListed = null;   // null = derive from audience; true/false = force
    this.revertNoop = false;
    this.revertRpcFails = false;
    this.failRpc = {};
    this.seq = 0;
  }
  addEdition(e) { this.editions.set(e.id, Object.assign({ status: "published", publishedVersionId: VERSION }, e)); return this; }
  addManifest(versionId, pageKeys, coverKey) {
    this.manifests.set(versionId, { versionId: versionId, prefix: "reading-pages/" + versionId + "/", version: versionId, coverKey: coverKey, pageKeys: pageKeys, pageCount: pageKeys.length });
    return this;
  }
  nid() { this.seq += 1; return "00000000-0000-4000-8000-" + String(this.seq).padStart(12, "0"); }
  err(status, code) { return { ok: false, status: status, body: { code: code } }; }
  ok(body) { return { ok: true, status: 200, body: body }; }
  applyAudience(e, next, flag) {
    if (e.editionKey === PROTECTED_KEY && next !== e.audience) return this.err(403, "42501");
    if (next === "public" && e.audience !== "public" && !flag) return this.err(403, "42501");
    this.writes += 1;
    e.audience = next;
    return null;
  }
  async rpc(name, args, role = "service_role") {
    if (/^(reading_publish_|reading_storage_cleanup_|reading_admin_publish_manifest|reading_admin_delete_preview_edition|reading_delete_plan)/.test(name) && role !== "service_role") return this.err(403, "42501");
    if (["reading_admin_hide", "reading_admin_publish"].includes(name)) {
      const e = this.editions.get(args.p_edition_id);
      if (e.editionKey === PROTECTED_KEY) return this.err(403, "42501");
      e.status = name === "reading_admin_hide" ? "hidden" : "published";
      e.publishedVersionId = args.p_version_id || e.publishedVersionId;
      return this.ok({});
    }
    if (name === "reading_publish_inventory") {
      const j = this.jobs.findLast((x) => x.editionId === args.p_edition_id && x.versionId === args.p_version_id &&
        x.inventory && ["verified", "public", "cleanup_pending", "done"].includes(x.state));
      return this.ok(j ? { inventory: j.inventory, state: j.state } : null);
    }
    this.calls.push(name);
    this.events.push("rpc:" + name);
    if (this.failRpc[name]) return { ok: false, status: 500, body: {} };
    if (name === "reading_admin_get") {
      const e = this.editions.get(args.p_edition_id);
      if (!e) return this.err(404, "P0002");
      return this.ok({ edition: { id: e.id, editionKey: e.editionKey, audience: e.audience, status: e.status, publishedVersionId: e.publishedVersionId } });
    }
    if (name === "reading_admin_publish_manifest") {
      const m = this.manifests.get(args.p_version_id);
      return m ? this.ok(m) : this.err(409, "55006");
    }
    if (name === "reading_publish_begin") {
      const e = this.editions.get(args.p_edition_id);
      if (!e || e.status !== "published") return this.err(409, "55006");
      if (e.publishedVersionId !== args.p_expected_version_id) return this.err(409, "55006");
      let j = this.jobs.find((x) => x.editionId === e.id && x.versionId === args.p_expected_version_id && ["copying", "verified", "public", "cleanup_pending", "failed", "done"].includes(x.state));
      if (!j) { j = { id: this.nid(), editionId: e.id, versionId: args.p_expected_version_id, state: e.audience === "public" ? "public" : "copying", files: null, detail: "" }; this.jobs.push(j); this.writes += 1; }
      else if (j.state === "failed") { j.state = "copying"; }
      return this.ok({ jobId: j.id, state: j.state, editionKey: e.editionKey, audience: e.audience, versionId: e.publishedVersionId });
    }
    if (name === "reading_publish_record") {
      const j = this.jobs.find((x) => x.id === args.p_job_id);
      if (!j) return this.err(404, "P0002");
      const s = j.state, t = args.p_state;
      const allowed = (t === "verified" && s === "copying") || (t === "failed" && ["copying", "verified"].includes(s)) ||
        (t === "public" && s === "public" && !j.inventory) || (t === "cleanup_pending" && ["public", "cleanup_pending"].includes(s)) || (t === "done" && ["public", "cleanup_pending"].includes(s));
      if (!allowed) return this.err(409, "55006");
      if (args.p_inventory) j.inventory = args.p_inventory;
      j.state = t; j.detail = args.p_detail; if (args.p_files != null) j.files = args.p_files; this.writes += 1;
      return this.ok({ jobId: j.id, state: t });
    }
    if (name === "reading_publish_mark_public") {
      const j = this.jobs.find((x) => x.id === args.p_job_id);
      if (!j) return this.err(404, "P0002");
      if (!["verified", "public", "cleanup_pending"].includes(j.state)) return this.err(409, "55006");
      const e = this.editions.get(j.editionId);
      if (e.status !== "published" || e.publishedVersionId !== j.versionId) return this.err(409, "55006");
      if (e.audience !== "public") {
        const r = this.applyAudience(e, "public", true);
        if (r) return r;
        this.events.push("mark_public");
      }
      if (j.state === "verified") j.state = "public";
      return this.ok({ jobId: j.id, audience: "public", editionKey: e.editionKey });
    }
    if (name === "reading_publish_revert") {
      const j = this.jobs.find((x) => x.id === args.p_job_id);
      if (!j || j.state !== "public") return this.err(409, "55006");
      if (this.revertRpcFails) return this.err(500, "XX000");
      const e = this.editions.get(j.editionId);
      if (e.editionKey === PROTECTED_KEY) return this.err(403, "42501");
      if (!this.revertNoop) { e.audience = "preview"; this.writes += 1; }
      j.state = "rolled_back"; j.detail = "public verification failed";
      return this.ok({ jobId: j.id, audience: "preview", editionKey: e.editionKey });
    }
    if (name === "reading_admin_set_audience") {
      const e = this.editions.get(args.p_edition_id);
      const r = this.applyAudience(e, args.p_audience, false);
      return r || this.ok({});
    }
    if (name === "reading_delete_plan") {
      const e = this.editions.get(args.p_edition_id);
      if (!e) {
        const t = this.tombstones.find((x) => x.editionId === args.p_edition_id);
        return t ? this.ok({ ...t, cleanupId: t.id }) : this.err(404, "P0002");
      }
      if (e.audience !== "preview" || e.editionKey === PROTECTED_KEY) return this.err(403, "42501");
      return this.ok({ editionKey: e.editionKey, versionIds: [e.publishedVersionId] });
    }
    if (name === "reading_admin_delete_preview_edition") {
      const e = this.editions.get(args.p_edition_id);
      if (!e) {
        const t = this.tombstones.find((x) => x.editionId === args.p_edition_id);
        return t ? this.ok({ cleanupId: t.id, versionIds: t.versionIds, state: t.state }) : this.err(404, "P0002");
      }
      if (e.editionKey === PROTECTED_KEY) return this.err(403, "42501");
      if (e.audience !== "preview") return this.err(409, "55006");
      const id = this.nid();
      this.tombstones.push({ id: id, editionId: e.id, editionKey: e.editionKey, versionIds: [e.publishedVersionId], state: "pending", attempts: 0 });
      this.events.push("tombstone");
      this.writes += 1;
      this.editions.delete(e.id);
      this.events.push("row_deleted");
      return this.ok({ editionKey: e.editionKey, cleanupId: id, versionIds: [e.publishedVersionId] });
    }
    if (name === "reading_storage_cleanup_get") {
      const t = this.tombstones.find((x) => x.id === args.p_cleanup_id);
      return t ? this.ok({ cleanupId: t.id, editionKey: t.editionKey, versionIds: t.versionIds, state: t.state, attempts: t.attempts }) : this.err(404, "P0002");
    }
    if (name === "reading_storage_cleanup_done") {
      const t = this.tombstones.find((x) => x.id === args.p_cleanup_id);
      if (!t || t.state !== "pending") return this.err(409, "55006");
      t.state = "done"; this.writes += 1; return this.ok({ state: "done" });
    }
    if (name === "reading_storage_cleanup_failed") {
      const t = this.tombstones.find((x) => x.id === args.p_cleanup_id);
      if (!t || t.state !== "pending") return this.err(409, "55006");
      t.attempts += 1; this.writes += 1; return this.ok({ state: "pending" });
    }
    return this.err(404, "unknown");
  }
  async publicRpc() {
    const list = [...this.editions.values()].filter((e) => e.audience === "public" && e.status === "published").map((e) => ({ editionId: e.editionKey, version: e.publishedVersionId }));
    if (this.publicListed === true) return this.ok([{ editionId: PROTECTED_KEY }].concat(list.filter((x) => x.editionId !== PROTECTED_KEY)));
    if (this.publicListed === false) return this.ok([]);
    return this.ok(list);
  }
}

function setup(opts) {
  const o = opts || {};
  const events = [];
  const db = new FakeDb(events);
  const pubAudience = o.audience || "preview";
  db.addEdition({ id: EDITION, editionKey: "dg-test-1", audience: pubAudience, publishedVersionId: VERSION });
  db.addManifest(VERSION, PAGE_KEYS, COVER);
  db.addEdition({ id: PROTECTED_ID, editionKey: PROTECTED_KEY, audience: "public", publishedVersionId: "77777777-7777-4777-8777-777777777777" });
  const source = bucket(o.source || files(), events, "source");
  const target = bucket(o.target || {}, events, "target");
  const logs = [];
  const deps = { rpc: (n, a) => db.rpc(n, a), publicRpc: (n, a) => db.publicRpc(n, a), source: source, target: target, log: (e) => logs.push(e) };
  return { db: db, source: source, target: target, deps: deps, events: events, logs: logs };
}

const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

// ---------- publish ----------

test("publish: copies every expected file, verifies, marks public, verifies the list, then deletes the preview copy", async () => {
  const s = setup();
  const r = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.files, PAGE_KEYS.length + 1, "cover counted");
  assert.strictEqual(s.db.editions.has(EDITION) && s.db.editions.get(EDITION).audience, "public");
  for (const k of PAGE_KEYS.concat([COVER])) assert.ok(s.target.store.has(k), "production has " + k);
  assert.strictEqual(s.source.store.size, 0, "preview copy removed");
  assert.strictEqual(s.db.jobs[0].state, "done");
  const markAt = s.events.indexOf("mark_public");
  const delAt = s.events.indexOf("source:delete");
  assert.ok(markAt > -1 && delAt > markAt, "preview delete happens only after mark_public");
});

test("publish: a partial copy keeps the edition preview, keeps the preview copy, and never marks public", async () => {
  const s = setup();
  s.target.failPutAt = 2;
  const r = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "copy_failed");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.ok(!s.db.calls.includes("reading_publish_mark_public"));
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1);
  assert.strictEqual(s.db.jobs[0].state, "failed");
});

test("publish: a copy that does not verify (same size but different checksum in production) stops before the edition is made public", async () => {
  const s = setup();
  s.target.wrongChecksumOnPut = true;
  const r = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "copy_verify_failed");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.ok(!s.db.calls.includes("reading_publish_mark_public"));
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1);
});

test("publish: a missing cover in the preview bucket is refused before any job or write", async () => {
  const src = files();
  delete src[COVER];
  const s = setup({ source: src });
  const r = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "source_incomplete");
  assert.ok(!s.db.calls.includes("reading_publish_begin"));
  assert.strictEqual(s.db.writes, 0);
  assert.strictEqual(s.target.writes, 0);
});

test("publish: if the mark-public call fails, the edition stays preview and the retry resumes the same job", async () => {
  const s = setup();
  s.db.failRpc.reading_publish_mark_public = true;
  const first = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(first.code, "mark_public_failed");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1, "preview copy kept");
  delete s.db.failRpc.reading_publish_mark_public;
  const second = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(second.ok, true, JSON.stringify(second));
  assert.strictEqual(s.db.jobs.length, 1, "same job reused");
  assert.strictEqual(s.db.jobs[0].state, "done");
});

test("publish: public listing does not show it -> revert, confirm preview, report rolled back; preview copy kept", async () => {
  const s = setup();
  s.db.publicListed = false;
  const r = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "public_verify_failed");
  assert.strictEqual(r.rolledBack, true);
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.strictEqual(s.db.jobs[0].state, "rolled_back");
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1);
});

test("publish: rollback RPC fails -> reported as not confirmed, never as rolled back", async () => {
  const s = setup();
  s.db.publicListed = false;
  s.db.revertRpcFails = true;
  const r = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "revert_unconfirmed");
  assert.ok(!r.rolledBack);
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1);
});

test("publish: rollback call says ok but the edition is still public -> reported as not confirmed", async () => {
  const s = setup();
  s.db.publicListed = false;
  s.db.revertNoop = true;
  const r = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "revert_unconfirmed");
  assert.ok(!r.rolledBack);
});

test("publish retry of an already-public edition: production files are checked again before any preview cleanup", async () => {
  const s = setup({ audience: "public" });
  s.target.store.set(PREFIX + "p1.fit.webp", Buffer.alloc(1));
  const r = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "already_public_but_copy_incomplete");
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1, "no preview cleanup");
  assert.ok(!s.events.includes("source:delete"));
});

test("publish retry of an already-public edition with complete production files: cleans the preview copy", async () => {
  const s = setup({ audience: "public", target: files() });
  s.db.publicListed = true;
  const r = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(s.source.store.size, 0);
});

test("publish: cleanup failure after a verified public edition is a warning, the job is cleanup_pending, and a retry finishes it", async () => {
  const s = setup();
  s.source.failDelete = true;
  const r = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.warning, "preview_cleanup_incomplete");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "public");
  assert.strictEqual(s.db.jobs[0].state, "cleanup_pending");
  s.source.failDelete = false;
  s.source.store.delete(PAGE_KEYS[0]); // first cleanup batch already removed this object
  const dry = await ops.planPublish(EDITION, s.deps);
  assert.strictEqual(dry.counts.cleanupFromPreview, PAGE_KEYS.length);
  const again = await ops.publishEdition(EDITION, s.deps);
  assert.strictEqual(again.ok, true);
  assert.strictEqual(s.db.jobs[0].state, "done");
  assert.strictEqual(s.source.store.size, 0);
});

// ---------- protected edition and the verified-only route ----------

test("protected edition: a direct audience change through the SQL setter is refused", async () => {
  const s = setup();
  const r = await s.db.rpc("reading_admin_set_audience", { p_edition_id: PROTECTED_ID, p_audience: "preview" });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.body.code, "42501");
  assert.strictEqual(s.db.editions.get(PROTECTED_ID).audience, "public");
});

test("protected edition: a direct delete through the SQL delete function is refused, and the Worker never calls it", async () => {
  const s = setup();
  const direct = await s.db.rpc("reading_admin_delete_preview_edition", { p_edition_id: PROTECTED_ID });
  assert.strictEqual(direct.body.code, "42501");
  assert.ok(s.db.editions.has(PROTECTED_ID));
  const writesBefore = s.db.writes;
  const r = await ops.deletePreviewEdition(PROTECTED_ID, s.deps);
  assert.strictEqual(r.code, "public_edition_protected");
  assert.ok(!s.db.calls.slice(-1).includes("reading_admin_delete_preview_edition"));
  assert.strictEqual(s.db.writes, writesBefore);
});

test("protected edition: publish, hide and version changes are refused", async () => {
  const s = setup();
  const PROT_VERSION = "77777777-7777-4777-8777-777777777777";
  const protKeys = [PROT_VERSION].map((v) => "reading-pages/" + v + "/p1.fit.webp");
  const protCover = "reading-pages/" + PROT_VERSION + "/cover.webp";
  s.db.addManifest(PROT_VERSION, protKeys, protCover);
  for (const k of protKeys.concat([protCover])) { s.source.store.set(k, Buffer.alloc(4)); s.target.store.set(k, Buffer.alloc(4)); }
  s.db.publicListed = true;
  const r = await ops.publishEdition(PROTECTED_ID, s.deps);
  assert.strictEqual(r.code, "public_edition_protected");
  const e = s.db.editions.get(PROTECTED_ID);
  for (const name of ["reading_admin_hide", "reading_admin_publish"]) {
    assert.strictEqual((await s.db.rpc(name, { p_edition_id: PROTECTED_ID, p_version_id: VERSION }, "authenticated")).status, 403);
  }
  assert.strictEqual(e.status, "published");
  assert.strictEqual(e.publishedVersionId, PROT_VERSION);
  assert.strictEqual(e.audience, "public");
  assert.ok(!s.db.calls.includes("reading_publish_revert"), "no revert for the protected edition");
  assert.ok(!s.db.calls.includes("reading_admin_set_audience"), "no audience change call");
});

test("route: a free move to public (not through a verified publish) is refused by the database rule", async () => {
  const s = setup();
  const r = await s.db.rpc("reading_admin_set_audience", { p_edition_id: EDITION, p_audience: "public" });
  assert.strictEqual(r.body.code, "42501");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
});

// ---------- delete and cleanup retry ----------

test("delete: the tombstone is written before the edition row is removed, then the preview files go", async () => {
  const s = setup();
  const r = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(s.events.indexOf("tombstone") < s.events.indexOf("row_deleted"));
  assert.strictEqual(s.source.store.size, 0);
  assert.strictEqual(s.db.tombstones[0].state, "done");
});

test("delete retry: failed file cleanup keeps the tombstone; a later retry removes the files and marks it done", async () => {
  const s = setup();
  s.source.failDelete = true;
  const r = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "storage_cleanup_incomplete");
  assert.ok(r.cleanupId, "cleanup id returned for retry");
  assert.ok(!s.db.editions.has(EDITION), "row is gone");
  assert.strictEqual(s.db.tombstones[0].state, "pending");
  s.source.failDelete = false;
  const again = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(again.cleanupId, r.cleanupId);
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.strictEqual(s.db.tombstones[0].state, "done");
  assert.strictEqual(s.source.store.size, 0);
  const third = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(third.cleanupId, r.cleanupId);
  assert.strictEqual(s.db.tombstones.length, 1);
  assert.strictEqual(third.status, "already_cleaned");
});

test("delete refuses a public edition before any write", async () => {
  const s = setup({ audience: "public" });
  const writes = s.db.writes;
  const r = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "public_edition_protected");
  assert.strictEqual(s.db.writes, writes);
  assert.strictEqual(s.source.writes, 0);
});

// ---------- dry runs ----------

test("dry run publish (preview): full plan with copy, skip and cleanup lists, and no writes anywhere", async () => {
  const s = setup();
  s.target.store.set(PREFIX + "p1.fit.webp", files()[PAGE_KEYS[0]]); // already copied with the same checksum
  const r = await ops.planPublish(EDITION, s.deps);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.dryRun, true);
  assert.strictEqual(r.markPublic, true);
  assert.strictEqual(r.alreadyPublicRetry, false);
  assert.strictEqual(r.counts.expected, PAGE_KEYS.length + 1);
  assert.ok(r.copyKeys.includes(COVER));
  assert.ok(r.skipKeys.includes(PREFIX + "p1.fit.webp"), "already-copied file is skipped");
  assert.strictEqual(r.copyKeys.length, PAGE_KEYS.length + 1 - 1);
  assert.deepStrictEqual(r.cleanupKeys.sort(), PAGE_KEYS.concat([COVER]).sort());
  assert.strictEqual(r.writes, 0);
  assert.strictEqual(s.target.writes, 0);
  assert.strictEqual(s.source.writes, 0);
  assert.strictEqual(s.db.writes, 0);
  assert.ok(!s.db.calls.some((c) => c.startsWith("reading_publish_") && c !== "reading_publish_inventory"), "no publish write call");
  assert.ok(!s.db.calls.includes("reading_publish_begin"));
});

test("dry run publish (already public retry): reports no copy, actual cleanup candidates, and the production check", async () => {
  const s = setup({ audience: "public", target: files() });
  const r = await ops.planPublish(EDITION, s.deps);
  assert.strictEqual(r.alreadyPublicRetry, true);
  assert.strictEqual(r.markPublic, false);
  assert.deepStrictEqual(r.copyKeys, []);
  assert.strictEqual(r.cleanupKeys.length, PAGE_KEYS.length + 1);
  assert.strictEqual(r.counts.productionMissingOrWrong, 0);
  assert.strictEqual(r.writes, 0);
  assert.strictEqual(s.db.writes, 0);
  assert.strictEqual(s.target.writes, 0, "dry run does not write to production");
});

test("dry run delete: lists the preview files and writes nothing; refuses public", async () => {
  const s = setup();
  const r = await ops.planDelete(EDITION, s.deps);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.writes, 0);
  assert.strictEqual(r.counts.cleanupFiles, PAGE_KEYS.length + 1);
  assert.deepStrictEqual(r.versionIds, [VERSION]);
  assert.strictEqual(s.db.writes, 0);
  assert.strictEqual(s.source.writes, 0);
  const pub = setup({ audience: "public" });
  const p = await ops.planDelete(EDITION, pub.deps);
  assert.strictEqual(p.code, "public_edition_protected");
});

// ---------- route ----------

test("route: publish needs confirm true; preview refuses; only POST; a dry run needs no confirm", async () => {
  const env = { KUTADGU_HOST_MODE: "production", READING: bucket(), READING_SOURCE: bucket(files()) };
  const req = (body, method) => new Request("https://www.example.test/api/reading/admin/publish/" + EDITION, {
    method: method || "POST", headers: { Authorization: "Bearer t0k", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const noConfirm = await api.handleReading(req({}), env, { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  assert.strictEqual(noConfirm.status, 400);
  const getRes = await api.handleReading(req(undefined, "GET"), env, {});
  assert.strictEqual(getRes.status, 405);
  const prev = await api.handleReading(req({ confirm: true }), { ...env, KUTADGU_HOST_MODE: "preview" }, {});
  assert.strictEqual(prev.status, 503);
  const noSource = await api.handleReading(req({ confirm: true }), { KUTADGU_HOST_MODE: "production", READING: bucket() }, {});
  assert.strictEqual(noSource.status, 503);
});

test("route: cleanup retry needs confirm and refuses a dry run; the kill switch still refuses admin calls", async () => {
  const env = { KUTADGU_HOST_MODE: "production", READING: bucket(), READING_SOURCE: bucket() };
  const cleanupUrl = "https://www.example.test/api/reading/admin/cleanup/" + EDITION;
  const noConfirm = await api.handleReading(new Request(cleanupUrl, { method: "POST", headers: { Authorization: "Bearer t" }, body: "{}" }), env, {});
  assert.strictEqual(noConfirm.status, 400);
  const killed = await api.handleReading(new Request(cleanupUrl, { method: "POST", headers: { Authorization: "Bearer t" }, body: "{}" }),
    { ...env, READING_DISABLED: "1" }, {});
  assert.strictEqual(killed.status, 503);
});

// ---------- SQL rules (static: the migration file must contain each rule) ----------

const sqlPath = path.join(__dirname, "..", "STAGE148_READING_ADMIN_PUBLISH_DELETE.sql");
const sql = fs.existsSync(sqlPath) ? fs.readFileSync(sqlPath, "utf8") : "";

test("SQL: a trigger on reading_editions protects dg-e52331f985 from delete and audience change", () => {
  assert.match(sql, /CREATE TRIGGER reading_editions_protect BEFORE UPDATE OR DELETE ON public\.reading_editions/);
  assert.match(sql, /OLD\.edition_key = 'dg-e52331f985' AND NEW IS DISTINCT FROM OLD/);
  assert.match(sql, /IF OLD\.edition_key = 'dg-e52331f985' THEN RAISE EXCEPTION 'Protected public edition cannot be deleted'/);
});

test("SQL: no free audience RPC is created; the only route to public needs a verified job", () => {
  assert.ok(!/reading_admin_change_audience/.test(sql), "free audience RPC must not exist");
  assert.match(sql, /IF NEW\.audience = 'public' AND OLD\.audience IS DISTINCT FROM 'public' THEN/);
  assert.match(sql, /set_config\('kutadgu\.publish_job', j\.id::text, true\)/);
  assert.match(sql, /IF j\.inventory IS NULL OR j\.state NOT IN \('verified', 'public', 'cleanup_pending'\) THEN/);
  assert.match(sql, /IF e\.status <> 'published' OR e\.published_version_id IS DISTINCT FROM j\.version_id THEN/);
});

test("SQL: the delete function writes the cleanup tombstone before it deletes the edition row", () => {
  const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.reading_admin_delete_preview_edition"));
  const body = fn.slice(0, fn.indexOf("$$;", fn.indexOf("$$") + 2));
  const insertAt = body.indexOf("INSERT INTO public.reading_storage_cleanup");
  const deleteAt = body.indexOf("DELETE FROM public.reading_editions");
  assert.ok(insertAt > -1 && deleteAt > -1 && insertAt < deleteAt, "tombstone before row delete");
  assert.match(sql, /IF e\.edition_key = 'dg-e52331f985' OR e\.audience <> 'preview' THEN/);
});

test("SQL: authorization checks the caller, but job and cleanup functions grant execute only to the server", async () => {
  assert.match(sql, /FUNCTION public.reading_admin_authorize_operations[\s\S]*?PERFORM public\._reading_require_admin/);
  assert.match(sql, /\nBEGIN;[\s\S]*\nCOMMIT;/);
  const names = ["reading_admin_publish_manifest", "reading_publish_inventory", "reading_publish_begin", "reading_publish_record",
    "reading_publish_mark_public", "reading_publish_revert", "reading_admin_delete_preview_edition", "reading_delete_plan",
    "reading_storage_cleanup_get", "reading_storage_cleanup_done", "reading_storage_cleanup_failed"];
  for (const name of names) {
    assert.match(sql, new RegExp("REVOKE ALL ON FUNCTION public\\." + name + "\\([^;]+ FROM PUBLIC, anon, authenticated;"));
    assert.match(sql, new RegExp("GRANT EXECUTE ON FUNCTION public\\." + name + "\\([^;]+ TO service_role;"));
    assert.strictEqual((await setup().db.rpc(name, {}, "authenticated")).status, 403);
  }
});

test("HTTP: denied callers never trigger a privileged request, and accepted dry runs split caller and service auth", async () => {
  const env = { KUTADGU_HOST_MODE: "production", READING: bucket(), READING_SOURCE: bucket(files()), SUPABASE_SERVICE_ROLE_KEY: "mock-server-key" };
  const req = () => new Request("https://example.test/api/reading/admin/publish/" + EDITION, {
    method: "POST", headers: { Authorization: "Bearer mock-caller" }, body: '{"dryRun":true}'
  });
  const s = setup();
  for (const allowed of [false, true]) {
    const paths = [];
    const r = await api.handleReading(req(), env, { fetchImpl: async (url, init) => {
      const name = String(url).split("/").pop();
      paths.push(name);
      if (name === "reading_admin_authorize_operations") {
        assert.strictEqual(init.headers.Authorization, "Bearer mock-caller");
        return Response.json(allowed, { status: allowed ? 200 : 403 });
      }
      if (name.startsWith("reading_public_")) return Response.json([]);
      assert.strictEqual(init.headers.Authorization, name === "reading_admin_get" ? "Bearer mock-caller" : "Bearer mock-server-key");
      const reply = await s.db.rpc(name, JSON.parse(init.body));
      return Response.json(reply.body, { status: reply.status });
    } });
    assert.strictEqual(r.status, allowed ? 200 : 403);
    if (!allowed) assert.deepStrictEqual(paths, ["reading_admin_authorize_operations"]);
    else assert.ok(paths.includes("reading_publish_inventory"));
  }
  assert.strictEqual(s.db.writes, 0);
});

test("edition lease: a concurrent undo or delete cannot enter while publish owns the object", async () => {
  const original = api.handleReading;
  let unblock;
  const pending = new Promise((resolve) => { unblock = resolve; });
  const obj = new ReadingMeter({}, {});
  const req = (op) => new Request("https://reading-admin.internal/api/reading/admin/" + op + "/" + EDITION, { method: "POST" });
  api.handleReading = async () => { await pending; return new Response(null, { status: 204 }); };
  try {
    const first = obj.fetch(req("publish"));
    assert.strictEqual((await obj.fetch(req("delete"))).status, 409);
    unblock();
    assert.strictEqual((await first).status, 204);
    assert.strictEqual((await obj.fetch(req("delete"))).status, 204);
  } finally {
    unblock();
    api.handleReading = original;
  }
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
