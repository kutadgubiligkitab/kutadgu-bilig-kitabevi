#!/usr/bin/env node
"use strict";
// Mock-based tests for admin publish, delete and cleanup retry. Storage buckets, the database and REST calls are in-memory fakes.
// FakeDb follows the rules of STAGE148: service-only grants, leases with expiry and heartbeat, exact published-version checks,
// verified-only public, protected edition, child-row triggers on both parents, idempotent delete.
// The SQL itself is not executed here; the SQL checks at the end confirm each rule is written into the migration file.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const ops = require("../cloudflare/reading-admin-ops.js");
const api = require("../cloudflare/reading-api.js");

const EDITION = "11111111-1111-4111-8111-111111111111";
const VERSION = "22222222-2222-4222-8222-222222222222";
const OLD_VERSION = "44444444-4444-4444-8444-444444444444";
const NEWER_VERSION = "33333333-3333-4333-8333-333333333333";
const PROTECTED_ID = "99999999-9999-4999-8999-999999999999";
const PROTECTED_VERSION = "77777777-7777-4777-8777-777777777777";
const PROTECTED_KEY = "dg-e52331f985";
const PREFIX = "reading-pages/" + VERSION + "/";
const COVER = PREFIX + "cover.webp";
const PAGE_KEYS = [PREFIX + "p1.fit.webp", PREFIX + "p1.zoom.webp", PREFIX + "p2.fit.webp"];
const LEASE_TTL = 900;
const SERVICE_ONLY = [
  "reading_publish_state", "reading_admin_publish_manifest", "reading_publish_begin", "reading_publish_record", "reading_publish_mark_public",
  "reading_publish_revert", "reading_publish_release", "reading_publish_heartbeat", "reading_admin_delete_preview_edition",
  "reading_storage_cleanup_get", "reading_storage_cleanup_done", "reading_storage_cleanup_failed"
];
// Stage 171 (its own grants are checked in test 12 SQL)
const SERVICE_ONLY_171 = ["reading_admin_delete_edition", "reading_storage_cleanup_pending"];
const HELPERS = ["_reading_lease_take", "_reading_lease_check"];

function bytesFor(key) { return Buffer.from("content of " + key + " ".repeat(20)); }
function files(keys) {
  const out = {};
  for (const k of (keys || PAGE_KEYS.concat([COVER]))) out[k] = bytesFor(k);
  return out;
}

function bucket(initial, events, name) {
  const store = new Map(Object.entries(initial || {}));
  const b = {
    store: store, writes: 0, puts: 0, deleteCalls: 0, failPutAt: -1, corruptOnPut: false, failDelete: false, partialDelete: false,
    afterPut: null, afterDelete: null,
    async list(opts) {
      const objects = [...store.keys()].filter((k) => k.startsWith(opts.prefix)).sort().map((key) => ({ key: key, size: store.get(key).length }));
      return { objects: objects, truncated: false };
    },
    async get(key) {
      if (!store.has(key)) return null;
      const bytes = store.get(key);
      return { size: bytes.length, arrayBuffer: async () => Uint8Array.from(bytes).buffer };
    },
    async put(key, bytes) {
      b.puts += 1;
      b.writes += 1;
      if (b.failPutAt === b.puts) throw new Error("put failed");
      const data = Buffer.from(bytes);
      if (b.corruptOnPut) { const c = Buffer.from(data); c[0] = c[0] ^ 1; store.set(key, c); }
      else store.set(key, data);
      if (b.afterPut) b.afterPut(key);
    },
    async delete(keys) {
      b.deleteCalls += 1;
      if (events) events.push((name || "bucket") + ":delete");
      if (b.failDelete) throw new Error("r2 unavailable");
      b.writes += 1;
      const list = [].concat(keys);
      if (b.partialDelete) {
        for (const k of list.slice(0, Math.ceil(list.length / 2))) store.delete(k);
        throw new Error("r2 timeout after part of the delete");
      }
      for (const k of list) store.delete(k);
      if (b.afterDelete) b.afterDelete(list);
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
    this.leases = new Map();     // edition id -> { token, until }
    this.clock = 0;              // seconds; a test moves it forward to let a lease expire
    this.versions = new Map();   // edition id -> version ids (default: the published version only)
    this.versionEdition = new Map();
    this.writes = 0;
    this.events = events || [];
    this.publicListed = null;
    this.publicVersionOverride = null; // when set, the public list shows this label instead of the live version
    this.revertNoop = false;
    this.revertRpcFails = false;
    this.failRpc = {};
    this.flagPublish = false;
    this.seq = 0;
  }
  addEdition(e) {
    this.editions.set(e.id, Object.assign({ status: "published", publishedVersionId: VERSION, previousVersionId: null, kind: "digital", bookId: null, title: "T", author: "A", coverUrl: null }, e));
    return this;
  }
  addManifest(versionId, pageKeys, coverKey, label) {
    this.manifests.set(versionId, { versionId: versionId, version: label, prefix: "reading-pages/" + versionId + "/", coverKey: coverKey, pageKeys: pageKeys, pageCount: pageKeys.length });
    return this;
  }
  labelOf(versionId) { const m = this.manifests.get(versionId); return m ? m.version : null; }
  nid() { this.seq += 1; return "00000000-0000-4000-8000-" + String(this.seq).padStart(12, "0"); }
  err(status, code) { return { ok: false, status: status, body: { code: code } }; }
  ok(body) { return { ok: true, status: 200, body: body }; }
  leaseLive(id) { const l = this.leases.get(id); return !!l && l.until > this.clock; }
  holds(id, token) { const l = this.leases.get(id); return !!l && l.token === token && l.until > this.clock; }
  versionIdsOf(editionId) {
    const e = this.editions.get(editionId);
    return this.versions.get(editionId) || (e && e.publishedVersionId ? [e.publishedVersionId] : []);
  }
  protectedVersionIds() {
    return [...this.editions.values()].filter((e) => e.editionKey === PROTECTED_KEY).map((e) => e.publishedVersionId);
  }
  // Mirrors trigger reading_editions_protect: refuses any change to the protected edition that changes what is served.
  updateEdition(e, changes) {
    if (e.editionKey === PROTECTED_KEY) {
      for (const f of Object.keys(changes)) {
        if (["audience", "status", "publishedVersionId", "previousVersionId", "kind", "bookId", "title", "author", "coverUrl"].includes(f) && changes[f] !== e[f]) {
          return this.err(403, "42501");
        }
      }
    }
    if (changes.audience === "public" && e.audience !== "public" && !this.flagPublish) return this.err(403, "42501");
    this.writes += 1;
    Object.assign(e, changes);
    return null;
  }
  // Mirrors trigger reading_versions_protect: the old and the new parent edition are both checked.
  moveVersionEdition(vid, newEditionId) {
    const oldE = this.editions.get(this.versionEdition.get(vid));
    const newE = this.editions.get(newEditionId);
    if ((oldE && oldE.editionKey === PROTECTED_KEY) || (newE && newE.editionKey === PROTECTED_KEY)) return this.err(403, "42501");
    this.versionEdition.set(vid, newEditionId);
    return this.ok({});
  }
  // Mirrors trigger reading_pages_protect: the old and the new version are both checked against the protected published version.
  movePage(fromVersion, toVersion) {
    const pv = this.protectedVersionIds();
    if (pv.includes(fromVersion) || pv.includes(toVersion)) return this.err(403, "42501");
    return this.ok({});
  }
  // Grants: service-only functions and the lease helpers refuse every role except service_role, before the body runs.
  async callAs(role, name, args) {
    if ((SERVICE_ONLY.concat(SERVICE_ONLY_171).includes(name) || HELPERS.includes(name)) && role !== "service_role") return this.err(403, "42501");
    return this.rpc(name, args);
  }
  async rpc(name, args) {
    this.events.push("rpc:" + name);
    if (this.failRpc[name]) return { ok: false, status: 500, body: {} };
    if (name === "reading_admin_books") return this.ok([]);
    if (name === "reading_publish_state") {
      const e = this.editions.get(args.p_edition_id);
      if (!e) return this.err(404, "P0002");
      const j = [...this.jobs].reverse().find((x) => x.editionId === e.id && ["copying", "verified", "public", "cleanup_pending", "failed"].includes(x.state));
      return this.ok({
        edition: { id: e.id, editionKey: e.editionKey, audience: e.audience, status: e.status, publishedVersionId: e.publishedVersionId },
        job: j ? { jobId: j.id, state: j.state, versionId: j.versionId, inventory: j.inventory } : null,
        versionIds: this.versionIdsOf(e.id),
        leaseActive: this.leaseLive(e.id)
      });
    }
    if (name === "reading_admin_publish_manifest") {
      const m = this.manifests.get(args.p_version_id);
      return m ? this.ok(m) : this.err(409, "55006");
    }
    if (name === "reading_publish_begin") {
      const e = this.editions.get(args.p_edition_id);
      if (!e) return this.err(404, "P0002");
      // Stage 156: a preview edition (customers cannot see it) moves to exactly the version named, if it is one of its own.
      if (e.audience === "preview" && args.p_expected_version_id && (e.status !== "published" || e.publishedVersionId !== args.p_expected_version_id)) {
        if (!this.versionIdsOf(e.id).includes(args.p_expected_version_id) || !this.manifests.has(args.p_expected_version_id)) return this.err(409, "55006");
        if (this.leaseLive(e.id)) return this.err(409, "55P03");
        const r = this.updateEdition(e, { status: "published", publishedVersionId: args.p_expected_version_id });
        if (r) return r;
      }
      if (e.status !== "published" || e.publishedVersionId !== args.p_expected_version_id) return this.err(409, "55006");
      if (this.leaseLive(e.id)) return this.err(409, "55P03");
      const token = "lease-" + this.nid();
      this.leases.set(e.id, { token: token, until: this.clock + LEASE_TTL });
      this.writes += 1;
      let j = this.jobs.find((x) => x.editionId === e.id && x.versionId === args.p_expected_version_id && ["copying", "verified", "public", "cleanup_pending", "failed"].includes(x.state));
      if (!j) {
        j = { id: this.nid(), editionId: e.id, versionId: args.p_expected_version_id, state: e.audience === "public" ? "public" : "copying", inventory: null, files: null, detail: "" };
        this.jobs.push(j);
        this.writes += 1;
      } else if (j.state === "failed") {
        j.state = "copying";
      }
      return this.ok({ jobId: j.id, state: j.state, inventory: j.inventory, leaseToken: token, editionKey: e.editionKey, audience: e.audience, versionId: e.publishedVersionId });
    }
    if (name === "reading_publish_heartbeat") {
      const j = this.jobs.find((x) => x.id === args.p_job_id);
      if (!j) return this.err(404, "P0002");
      const e = this.editions.get(j.editionId);
      if (!this.holds(e.id, args.p_lease)) return this.err(409, "55P03");
      if (e.status !== "published" || e.publishedVersionId !== j.versionId) return this.err(409, "55006");
      this.leases.get(e.id).until = this.clock + LEASE_TTL;
      return this.ok({ jobId: j.id, until: this.leases.get(e.id).until });
    }
    if (name === "reading_publish_record") {
      const j = this.jobs.find((x) => x.id === args.p_job_id);
      if (!j) return this.err(404, "P0002");
      if (!this.holds(j.editionId, args.p_lease)) return this.err(409, "55P03");
      const cur = this.editions.get(j.editionId);
      if (cur.status !== "published" || cur.publishedVersionId !== j.versionId) return this.err(409, "55006");
      const s = j.state, t = args.p_state;
      const allowed = (t === "verified" && s === "copying" && Array.isArray(args.p_inventory)) || (t === "failed" && ["copying", "verified"].includes(s)) ||
        (t === "cleanup_pending" && ["public", "cleanup_pending"].includes(s)) || (t === "done" && ["public", "cleanup_pending"].includes(s));
      if (!allowed) return this.err(409, "55006");
      j.state = t;
      j.detail = args.p_detail;
      if (args.p_files != null) j.files = args.p_files;
      if (t === "verified") j.inventory = args.p_inventory;
      this.writes += 1;
      return this.ok({ jobId: j.id, state: t });
    }
    if (name === "reading_publish_mark_public") {
      const j = this.jobs.find((x) => x.id === args.p_job_id);
      if (!j) return this.err(404, "P0002");
      const e = this.editions.get(j.editionId);
      if (!this.holds(e.id, args.p_lease)) return this.err(409, "55P03");
      if (!["verified", "public", "cleanup_pending"].includes(j.state) || !j.inventory) return this.err(409, "55006");
      if (e.status !== "published" || e.publishedVersionId !== j.versionId) return this.err(409, "55006");
      if (e.audience !== "public") {
        this.flagPublish = true;
        const r = this.updateEdition(e, { audience: "public" });
        this.flagPublish = false;
        if (r) return r;
        this.events.push("mark_public");
      }
      if (j.state === "verified") j.state = "public";
      return this.ok({ jobId: j.id, audience: "public", editionKey: e.editionKey });
    }
    if (name === "reading_publish_revert") {
      const j = this.jobs.find((x) => x.id === args.p_job_id);
      if (!j) return this.err(404, "P0002");
      const e = this.editions.get(j.editionId);
      if (!this.holds(e.id, args.p_lease)) return this.err(409, "55P03");
      if (j.state !== "public") return this.err(409, "55006");
      if (e.status !== "published" || e.publishedVersionId !== j.versionId) return this.err(409, "55006");
      if (this.revertRpcFails) return this.err(500, "XX000");
      if (e.editionKey === PROTECTED_KEY) return this.err(403, "42501");
      if (!this.revertNoop) { e.audience = "preview"; this.writes += 1; }
      j.state = "rolled_back";
      j.detail = "public verification failed";
      return this.ok({ jobId: j.id, audience: "preview", editionKey: e.editionKey });
    }
    if (name === "reading_publish_release") {
      const j = this.jobs.find((x) => x.id === args.p_job_id);
      if (j && this.holds(j.editionId, args.p_lease)) this.leases.delete(j.editionId);
      return this.ok({ released: true });
    }
    if (name === "reading_admin_set_audience") {
      const r = this.updateEdition(this.editions.get(args.p_edition_id), { audience: args.p_audience });
      return r || this.ok({});
    }
    if (name === "reading_admin_hide") {
      const r = this.updateEdition(this.editions.get(args.p_edition_id), { status: "hidden" });
      return r || this.ok({});
    }
    if (name === "reading_admin_delete_preview_edition") {
      const e = this.editions.get(args.p_edition_id);
      if (!e) {
        const t = this.tombstones.find((x) => x.editionId === args.p_edition_id);
        if (t) return this.ok({ editionKey: t.editionKey, cleanupId: t.id, versionIds: t.versionIds, repeat: true });
        return this.err(404, "P0002");
      }
      if (e.editionKey === PROTECTED_KEY) return this.err(403, "42501");
      if (e.audience !== "preview") return this.err(409, "55006");
      if (this.leaseLive(e.id)) return this.err(409, "55P03");
      const id = this.nid();
      const vids = this.versionIdsOf(e.id);
      this.tombstones.push({ id: id, editionId: e.id, editionKey: e.editionKey, versionIds: vids, state: "pending", attempts: 0 });
      this.events.push("tombstone");
      this.writes += 1;
      this.editions.delete(e.id);
      this.events.push("row_deleted");
      return this.ok({ editionKey: e.editionKey, cleanupId: id, versionIds: vids, repeat: false });
    }
    if (name === "reading_storage_cleanup_get") {
      const t = this.tombstones.find((x) => x.id === args.p_cleanup_id);
      return t ? this.ok({ cleanupId: t.id, editionId: t.editionId, editionKey: t.editionKey, versionIds: t.versionIds, state: t.state, attempts: t.attempts,
        coverUrl: t.coverUrl || null, keptCovers: this.keptCovers || [] }) : this.err(404, "P0002");
    }
    if (name === "reading_storage_cleanup_pending") {
      this.pendingMinutes = args.p_minutes;
      return this.ok(this.tombstones.filter((x) => x.state === "pending").map((x) => x.id));
    }
    // Stage 171: any edition, whatever its audience or status
    if (name === "reading_admin_delete_edition") {
      const e = this.editions.get(args.p_edition_id);
      if (!e) {
        const t = this.tombstones.find((x) => x.editionId === args.p_edition_id);
        if (t) return this.ok({ editionKey: t.editionKey, cleanupId: t.id, repeat: true });
        return this.err(404, "P0002");
      }
      if (this.leaseLive(e.id)) return this.err(409, "55P03");
      const id = this.nid();
      this.tombstones.push({ id: id, editionId: e.id, editionKey: e.editionKey, versionIds: this.versionIdsOf(e.id), coverUrl: e.coverUrl, state: "pending", attempts: 0 });
      this.events.push("tombstone");
      this.writes += 1;
      this.editions.delete(e.id);
      this.events.push("row_deleted");
      return this.ok({ editionKey: e.editionKey, cleanupId: id, busy: !!this.busy, uploads: this.openUploads || [], repeat: false });
    }
    if (name === "reading_storage_cleanup_done") {
      const t = this.tombstones.find((x) => x.id === args.p_cleanup_id);
      if (!t || t.state !== "pending") return this.err(409, "55006");
      t.state = "done";
      this.writes += 1;
      return this.ok({ state: "done" });
    }
    if (name === "reading_storage_cleanup_failed") {
      const t = this.tombstones.find((x) => x.id === args.p_cleanup_id);
      if (!t || t.state !== "pending") return this.err(409, "55006");
      t.attempts += 1;
      this.writes += 1;
      return this.ok({ state: "pending" });
    }
    return this.err(404, "unknown " + name);
  }
  async publicRpc() {
    const list = [...this.editions.values()].filter((e) => e.audience === "public" && e.status === "published")
      .map((e) => ({ editionId: e.editionKey, version: this.publicVersionOverride || this.labelOf(e.publishedVersionId) }));
    if (this.publicListed === false) return this.ok([]);
    return this.ok(list);
  }
}

function setup(opts) {
  const o = opts || {};
  const events = [];
  const db = new FakeDb(events);
  db.addEdition({ id: EDITION, editionKey: "dg-test-1", audience: o.audience || "preview", publishedVersionId: VERSION });
  db.addManifest(VERSION, PAGE_KEYS, COVER, "v1");
  db.addEdition({ id: PROTECTED_ID, editionKey: PROTECTED_KEY, audience: "public", publishedVersionId: PROTECTED_VERSION });
  db.addManifest(PROTECTED_VERSION, ["reading-pages/" + PROTECTED_VERSION + "/p1.fit.webp"], "reading-pages/" + PROTECTED_VERSION + "/cover.webp", "v-protected");
  db.versionEdition.set(VERSION, EDITION);
  db.versionEdition.set(PROTECTED_VERSION, PROTECTED_ID);
  const source = bucket(o.source || files(), events, "source");
  const target = bucket(o.target || {}, events, "target");
  const logs = [];
  // Two buckets by default, so the earlier tests keep their meaning. A test passes distinct: false (or deletes the flag) for one bucket.
  const distinct = o.distinct === undefined ? true : o.distinct;
  // Same question the Worker asks Supabase: other editions whose published version is one of these ids.
  const publishedRefs = async (ids, editionId) => ({ ok: true, status: 200, body: [...db.editions.values()]
    .filter((e) => e.id !== editionId && ids.includes(e.publishedVersionId))
    .map((e) => ({ edition_key: e.editionKey, published_version_id: e.publishedVersionId })) });
  const deps = { rpc: (n, a) => db.rpc(n, a), publicRpc: (n, a) => db.publicRpc(n, a), source: source, target: target, log: (e) => logs.push(e), distinctBuckets: distinct, publishedRefs: publishedRefs };
  return { db: db, source: source, target: target, deps: deps, events: events, logs: logs };
}

const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

// 1. Grants: job RPCs and helpers are service-only.
test("1 grants: an authenticated admin token cannot call any job, lease, delete or cleanup RPC", async () => {
  const s = setup();
  for (const name of SERVICE_ONLY) {
    const r = await s.db.callAs("authenticated", name, {});
    assert.strictEqual(r.ok, false, name);
    assert.strictEqual(r.body.code, "42501", name);
  }
  assert.strictEqual(s.db.jobs.length, 0);
  assert.strictEqual(s.db.tombstones.length, 0);
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
});

test("1 helpers: the lease helpers are not executable by authenticated (or any browser role)", async () => {
  const s = setup();
  for (const name of HELPERS) {
    for (const role of ["authenticated", "anon", "public"]) {
      const r = await s.db.callAs(role, name, {});
      assert.strictEqual(r.body.code, "42501", name + " as " + role);
    }
  }
});

test("1 route: a caller without an admin token is refused before any service call", async () => {
  const calls = [];
  const env = { KUTADGU_HOST_MODE: "production", READING: bucket(), READING_SOURCE: bucket(files()), SUPABASE_SECRET_KEY: "test-service-value" };
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), key: init.headers.apikey });
    return { ok: false, status: 403, json: async () => ({ code: "42501" }) };
  };
  const req = new Request("https://www.example.test/api/reading/admin/publish/" + EDITION, {
    method: "POST", headers: { Authorization: "Bearer user-token", "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true })
  });
  const r = await api.handleReading(req, env, { fetchImpl: fetchImpl });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(calls.length, 1, "only the caller's own admin check ran");
  assert.ok(!calls.some((c) => c.key === "test-service-value"), "service key never used when the caller is not an admin");
});

// 2. Protected edition, both parents, exact version.
test("2 protected: hide, audience change and a version change are all refused; the row is unchanged", async () => {
  const s = setup();
  const before = Object.assign({}, s.db.editions.get(PROTECTED_ID));
  assert.strictEqual((await s.db.rpc("reading_admin_hide", { p_edition_id: PROTECTED_ID })).body.code, "42501");
  assert.strictEqual((await s.db.rpc("reading_admin_set_audience", { p_edition_id: PROTECTED_ID, p_audience: "preview" })).body.code, "42501");
  const e = s.db.editions.get(PROTECTED_ID);
  assert.strictEqual(s.db.updateEdition(e, { publishedVersionId: NEWER_VERSION }).body.code, "42501");
  assert.strictEqual(e.status, before.status);
  assert.strictEqual(e.audience, before.audience);
  assert.strictEqual(e.publishedVersionId, before.publishedVersionId);
});

test("2 protected: publish and delete never change its status, published version or audience", async () => {
  const s = setup();
  const e0 = s.db.editions.get(PROTECTED_ID);
  const before = { status: e0.status, v: e0.publishedVersionId, a: e0.audience };
  await ops.publishEdition(PROTECTED_ID, s.deps, PROTECTED_VERSION);
  await ops.deletePreviewEdition(PROTECTED_ID, s.deps);
  const e = s.db.editions.get(PROTECTED_ID);
  assert.deepStrictEqual({ status: e.status, v: e.publishedVersionId, a: e.audience }, before);
});

test("2 protected children: a version cannot be moved off or onto the protected edition, and a page cannot be moved off its published version", () => {
  const s = setup();
  assert.strictEqual(s.db.moveVersionEdition(PROTECTED_VERSION, EDITION).body.code, "42501", "moving a version away from the protected edition");
  assert.strictEqual(s.db.moveVersionEdition(VERSION, PROTECTED_ID).body.code, "42501", "moving a version into the protected edition");
  assert.strictEqual(s.db.movePage(PROTECTED_VERSION, VERSION).body.code, "42501", "moving a page off the protected published version");
  assert.strictEqual(s.db.movePage(VERSION, OLD_VERSION).ok, true, "an unrelated page move is still allowed");
  assert.strictEqual(s.db.versionEdition.get(PROTECTED_VERSION), PROTECTED_ID, "protected version still belongs to the protected edition");
});

test("2 protected children: the SQL checks both OLD and NEW parents on versions and pages", () => {
  const sql = fs.readFileSync(path.join(__dirname, "..", "STAGE148_READING_ADMIN_PUBLISH_DELETE.sql"), "utf8");
  assert.match(sql, /CREATE TRIGGER reading_pages_protect BEFORE INSERT OR UPDATE OR DELETE ON public\.reading_pages/);
  assert.match(sql, /CREATE TRIGGER reading_versions_protect BEFORE UPDATE OR DELETE ON public\.reading_versions/);
  assert.match(sql, /vids := ARRAY\[OLD\.version_id, NEW\.version_id\]/);
  assert.match(sql, /k_old IS DISTINCT FROM 'dg-e52331f985' AND k_new IS DISTINCT FROM 'dg-e52331f985'/);
});

// 2b. Exact version: stale jobs cannot revert, record or renew.
// Stage 156: publishing names the version staff previewed.
test("2b publication race: a newer version became current after the preview; the previewed one is what goes public", async () => {
  const s = setup({ distinct: false, target: files() });
  s.db.addManifest(NEWER_VERSION, ["reading-pages/" + NEWER_VERSION + "/p1.fit.webp"], "reading-pages/" + NEWER_VERSION + "/cover.webp", "v2");
  s.db.versions.set(EDITION, [VERSION, NEWER_VERSION]);
  s.db.versionEdition.set(NEWER_VERSION, EDITION);
  assert.ok(!s.db.updateEdition(s.db.editions.get(EDITION), { publishedVersionId: NEWER_VERSION }));
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const e = s.db.editions.get(EDITION);
  assert.strictEqual(e.publishedVersionId, VERSION, "the version staff saw");
  assert.strictEqual(e.audience, "public");
});

test("2b exact version: no version, another edition's version, or a public book's other version is refused and nothing changes", async () => {
  for (const [audience, versionId, code] of [["preview", undefined, "version_required"], ["preview", PROTECTED_VERSION, "state_changed"], ["public", NEWER_VERSION, "state_changed"]]) {
    const s = setup({ audience: audience });
    const before = Object.assign({}, s.db.editions.get(EDITION));
    const r = await ops.publishEdition(EDITION, s.deps, versionId);
    assert.strictEqual(r.code, code, audience + " " + versionId);
    assert.deepStrictEqual(s.db.editions.get(EDITION), before);
    assert.strictEqual(s.db.jobs.length, 0);
  }
});

test("2 stale job: after the published version moves on, the old job cannot revert, record, renew or mark public", async () => {
  const s = setup();
  const b = await s.db.rpc("reading_publish_begin", { p_edition_id: EDITION, p_expected_version_id: VERSION });
  const lease = b.body.leaseToken;
  const jobId = b.body.jobId;
  const job = s.db.jobs.find((j) => j.id === jobId);
  job.state = "public";
  job.inventory = [];
  const e = s.db.editions.get(EDITION);
  e.audience = "public";
  // a newer version is published while this job still holds the lease
  e.publishedVersionId = NEWER_VERSION;
  assert.strictEqual((await s.db.rpc("reading_publish_revert", { p_job_id: jobId, p_lease: lease })).body.code, "55006", "revert");
  assert.strictEqual((await s.db.rpc("reading_publish_record", { p_job_id: jobId, p_lease: lease, p_state: "cleanup_pending", p_detail: "", p_files: null, p_inventory: null })).body.code, "55006", "record");
  assert.strictEqual((await s.db.rpc("reading_publish_heartbeat", { p_job_id: jobId, p_lease: lease })).body.code, "55006", "heartbeat");
  assert.strictEqual((await s.db.rpc("reading_publish_mark_public", { p_job_id: jobId, p_lease: lease })).body.code, "55006", "mark public");
  assert.strictEqual(e.publishedVersionId, NEWER_VERSION, "newer version untouched");
  assert.strictEqual(e.audience, "public", "newer state untouched");
});

// 3. Concurrency, lease fencing, batch resume.
test("3 concurrency: two runs for one edition; the second is refused as busy and writes no second job", async () => {
  const s = setup();
  const [a, b] = await Promise.all([ops.publishEdition(EDITION, s.deps, VERSION), ops.publishEdition(EDITION, s.deps, VERSION)]);
  const results = [a, b];
  assert.strictEqual(results.filter((r) => r.code === "publish_busy").length, 1, JSON.stringify(results));
  assert.strictEqual(results.filter((r) => r.ok === true).length, 1, JSON.stringify(results));
  assert.strictEqual(s.db.jobs.length, 1);
  assert.strictEqual(s.db.leases.size, 0, "lease released at the end");
});

test("3 concurrency: a delete while a publish holds the lease is refused and writes nothing", async () => {
  const s = setup();
  s.db.leases.set(EDITION, { token: "held", until: LEASE_TTL });
  const r = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "publish_busy");
  assert.ok(s.db.editions.has(EDITION));
  assert.strictEqual(s.db.tombstones.length, 0);
});

test("cancelled upload clean-up: only a draft with nothing published can be removed", async () => {
  for (const status of ["published", "hidden"]) {
    const s = setup();
    Object.assign(s.db.editions.get(EDITION), { audience: "preview", status: status });
    const r = await ops.deletePreviewEdition(EDITION, s.deps, { onlyDraft: true });
    assert.strictEqual(r.ok, false, status);
    assert.ok(s.db.editions.has(EDITION), status + " edition is kept");
    assert.strictEqual(s.db.tombstones.length, 0);
  }
  // published once and put back to draft is still a published book
  const s = setup();
  Object.assign(s.db.editions.get(EDITION), { audience: "preview", status: "draft" });
  assert.strictEqual((await ops.deletePreviewEdition(EDITION, s.deps, { onlyDraft: true })).ok, false);
  assert.ok(s.db.editions.has(EDITION));
  const empty = setup();
  Object.assign(empty.db.editions.get(EDITION), { audience: "preview", status: "draft", publishedVersionId: null });
  const r = await ops.deletePreviewEdition(EDITION, empty.deps, { onlyDraft: true });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(!empty.db.editions.has(EDITION));
});

test("3 concurrency: revert with a lease that is not held is refused", async () => {
  const s = setup();
  const b = await s.db.rpc("reading_publish_begin", { p_edition_id: EDITION, p_expected_version_id: VERSION });
  const wrong = await s.db.rpc("reading_publish_revert", { p_job_id: b.body.jobId, p_lease: "not-the-token" });
  assert.strictEqual(wrong.body.code, "55P03");
});

test("3 lease expiry: the lease lapses mid-copy; the next write is refused, nothing more is copied and the edition stays preview", async () => {
  const s = setup();
  s.target.afterPut = () => { s.db.clock += LEASE_TTL + 1; };
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "lease_lost", JSON.stringify(r));
  assert.strictEqual(s.target.puts, 1, "no copy after the lease was lost");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.ok(!s.events.includes("rpc:reading_publish_mark_public"));
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1, "preview originals untouched");
});

test("3 lease expiry: the lease lapses mid-cleanup; no further preview file is deleted, and a new run finishes the rest", async () => {
  const s = setup();
  s.source.afterDelete = () => { s.db.clock += LEASE_TTL + 1; };
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "lease_lost", JSON.stringify(r));
  assert.strictEqual(s.source.deleteCalls, 1, "one delete, then the fence stopped the run");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "public", "the public switch already happened");
  assert.strictEqual(s.db.jobs[0].state, "cleanup_pending", "cleanup recorded before the delete");
  s.source.afterDelete = null;
  const again = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.strictEqual(s.source.store.size, 0);
  assert.strictEqual(s.db.jobs[0].state, "done");
});

test("3 renewal: a run whose lease was taken by another run cannot renew it; its next storage write is refused", async () => {
  const s = setup();
  const b = await s.db.rpc("reading_publish_begin", { p_edition_id: EDITION, p_expected_version_id: VERSION });
  s.db.leases.set(EDITION, { token: "other-run", until: s.db.clock + LEASE_TTL });
  const renew = await s.db.rpc("reading_publish_heartbeat", { p_job_id: b.body.jobId, p_lease: b.body.leaseToken });
  assert.strictEqual(renew.body.code, "55P03", "renewal with the old token is refused");
  assert.strictEqual(s.db.leases.get(EDITION).token, "other-run", "the other run keeps the lease");
});

test("3 renewal: during a live publish, another run taking the lease stops the copy with lease_lost", async () => {
  const s = setup();
  s.target.afterPut = () => { s.db.leases.set(EDITION, { token: "other-run", until: s.db.clock + LEASE_TTL }); };
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "lease_lost", JSON.stringify(r));
  assert.strictEqual(s.target.puts, 1);
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
});

test("3 SQL: renewal is one conditional UPDATE with RETURNING and a NOT FOUND refusal, with no separate check first", () => {
  const body = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.reading_publish_heartbeat"));
  const fn = body.slice(0, body.indexOf("$$;", body.indexOf("$$") + 2));
  assert.match(fn, /UPDATE public\.reading_edition_leases l SET until = now\(\) \+ interval '15 minutes'/);
  assert.match(fn, /AND l\.token = p_lease AND l\.until > now\(\)/);
  assert.match(fn, /AND e\.published_version_id = j\.version_id/);
  assert.match(fn, /RETURNING l\.until INTO until_at;\s*IF NOT FOUND THEN/);
  assert.ok(!/_reading_lease_check/.test(fn), "no separate lease check in the renewal");
});

test("2 verification: the public list showing a different version fails the check; the edition is rolled back to preview", async () => {
  const s = setup();
  s.db.publicVersionOverride = "v-other";
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "public_verify_failed", JSON.stringify(r));
  assert.strictEqual(r.rolledBack, true);
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1, "preview copy kept");
});

test("2 verification: the public list showing the copied version passes", async () => {
  const s = setup();
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

test("2 messages: the two new Uyghur messages are exactly the owner's text", () => {
  const flow = fs.readFileSync(path.join(__dirname, "..", "admin-reading-flow.js"), "utf8");
  assert.ok(flow.includes('lease_lost:"ئېلان قىلىش ۋاقتى توشۇپ، ئىش توختاپ قالدى. قايتا بېسىڭ، قالغان يېرىدىن داۋاملىشىدۇ."'), "lease_lost");
  assert.ok(flow.includes('stale_job:"بۇ كىتابنىڭ نۇسخىسى ئۆزگىرىپتۇ. بەتنى يېڭىلاپ، قايتا سىناڭ."'), "stale_job");
});

test("3 batch resume: a run stopped mid-copy resumes; files already copied are not copied again", async () => {
  const s = setup();
  s.target.afterPut = () => { s.db.clock += LEASE_TTL + 1; };
  const first = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(first.code, "lease_lost");
  s.target.afterPut = null;
  const puts = s.target.puts;
  const again = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.strictEqual(s.target.puts - puts, PAGE_KEYS.length + 1 - 1, "only the files not yet copied are written");
  for (const k of PAGE_KEYS.concat([COVER])) assert.ok(s.target.store.has(k), "production has " + k);
});

test("3 resume: cleanup fails part way; the retry finishes from what remains, without failing on the missing files", async () => {
  const s = setup();
  s.source.partialDelete = true;
  const first = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(first.ok, true);
  assert.strictEqual(first.warning, "preview_cleanup_incomplete");
  assert.strictEqual(s.db.jobs[0].state, "cleanup_pending");
  assert.ok(s.source.store.size > 0 && s.source.store.size < PAGE_KEYS.length + 1, "some originals already removed");
  s.source.partialDelete = false;
  const again = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.strictEqual(s.db.jobs[0].state, "done");
  assert.strictEqual(s.source.store.size, 0);
  for (const k of PAGE_KEYS.concat([COVER])) assert.ok(s.target.store.has(k), "production intact: " + k);
});

test("3 resume: a retry after the preview originals are all gone still verifies production and finishes", async () => {
  const s = setup();
  s.source.failDelete = true;
  const first = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(first.ok, true);
  s.source.store.clear();
  s.source.failDelete = false;
  const again = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.strictEqual(s.db.jobs[0].state, "done");
});

// 4. Checksums.
test("4 checksum: a copy with the right size but different bytes fails verification; edition stays preview, preview copy stays", async () => {
  const s = setup();
  s.target.corruptOnPut = true;
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "copy_verify_failed");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1);
  assert.ok(!s.events.includes("rpc:reading_publish_mark_public"));
});

test("4 checksum: the stored inventory has a SHA-256 for every file", async () => {
  const s = setup();
  await ops.publishEdition(EDITION, s.deps, VERSION);
  const inv = s.db.jobs[0].inventory;
  assert.strictEqual(inv.length, PAGE_KEYS.length + 1);
  for (const item of inv) assert.match(item.sha256, /^[0-9a-f]{64}$/);
});

test("4 checksum: an already-public retry with production bytes changed (same size) is refused before any cleanup", async () => {
  const s = setup();
  await ops.publishEdition(EDITION, s.deps, VERSION);
  s.db.editions.get(EDITION).audience = "public";
  s.db.jobs[0].state = "cleanup_pending";
  s.source.store.set(PAGE_KEYS[0], bytesFor(PAGE_KEYS[0]));
  const corrupt = Buffer.from(s.target.store.get(PAGE_KEYS[0]));
  corrupt[0] ^= 1;
  s.target.store.set(PAGE_KEYS[0], corrupt);
  s.events.length = 0;
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "already_public_but_copy_incomplete");
  assert.ok(!s.events.includes("source:delete"), "no cleanup");
});

// 5. Delete idempotent, all versions, cleanup retry.
test("5 delete: a repeated delete of the same edition returns the same tombstone and does no new work", async () => {
  const s = setup();
  const first = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(first.ok, true, JSON.stringify(first));
  const second = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(second.ok, true, JSON.stringify(second));
  assert.strictEqual(second.status, "already_deleted");
  assert.strictEqual(s.db.tombstones.length, 1, "still one tombstone");
});

test("5 delete: the tombstone is written before the edition row is removed", async () => {
  const s = setup();
  await ops.deletePreviewEdition(EDITION, s.deps);
  assert.ok(s.events.indexOf("tombstone") < s.events.indexOf("row_deleted"));
});

test("5 delete retry: failed file cleanup keeps the tombstone; a retry by id removes the files and marks it done", async () => {
  const s = setup();
  s.source.failDelete = true;
  const r = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "storage_cleanup_incomplete");
  assert.strictEqual(s.db.tombstones[0].state, "pending");
  s.source.failDelete = false;
  const again = await ops.retryStorageCleanup(r.cleanupId, s.deps);
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.strictEqual(s.db.tombstones[0].state, "done");
  assert.strictEqual(s.source.store.size, 0);
});

test("5 delete plan: lists every version of the edition, and the live delete removes exactly those files", async () => {
  const s = setup();
  s.db.versions.set(EDITION, [VERSION, OLD_VERSION]);
  s.source.store.set("reading-pages/" + OLD_VERSION + "/p1.fit.webp", bytesFor("old"));
  const dry = await ops.planDelete(EDITION, s.deps);
  assert.strictEqual(dry.writes, 0);
  assert.strictEqual(dry.versionIds.length, 2);
  assert.strictEqual(dry.counts.cleanupFiles, PAGE_KEYS.length + 1 + 1);
  const live = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(live.ok, true, JSON.stringify(live));
  assert.strictEqual(s.source.store.size, 0);
});

test("5 rollback SQL: locks first, refuses on any lease row, pending tombstone or unfinished publish; one transaction", () => {
  const rb = fs.readFileSync(path.join(__dirname, "..", "STAGE148_READING_ADMIN_PUBLISH_DELETE_ROLLBACK.sql"), "utf8");
  assert.match(rb, /^BEGIN;/m);
  assert.match(rb, /^COMMIT;/m);
  assert.ok(rb.indexOf("LOCK TABLE") < rb.indexOf("state = 'pending'"), "lock before the checks");
  assert.match(rb, /SELECT 1 FROM public\.reading_edition_leases\)/);
  assert.match(rb, /state IN \('copying', 'verified', 'public', 'cleanup_pending'\)/);
});

// 6. One plan for dry run and live run; estimates are labelled.
test("6 plan: dry run and live run agree on the file list; the dry run writes nothing", async () => {
  const s = setup();
  const dry = await ops.planPublish(EDITION, s.deps);
  assert.strictEqual(dry.writes, 0);
  assert.strictEqual(s.db.writes, 0);
  assert.strictEqual(s.target.writes, 0);
  assert.strictEqual(s.source.writes, 0);
  assert.strictEqual(dry.counts.copyEstimate, PAGE_KEYS.length + 1);
  assert.match(dry.estimateNote, /size-based/);
  const live = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(live.ok, true);
  assert.strictEqual(live.files, dry.counts.copyEstimate + dry.counts.skipEstimate);
});

test("6 plan: already-public retry dry run reports the real cleanup count, and the live run removes exactly that many", async () => {
  const s = setup();
  await ops.publishEdition(EDITION, s.deps, VERSION);
  s.db.editions.get(EDITION).audience = "public";
  s.db.jobs[0].state = "cleanup_pending";
  s.source.store.set(PAGE_KEYS[0], bytesFor(PAGE_KEYS[0]));
  s.source.store.set(COVER, bytesFor(COVER));
  const dry = await ops.planPublish(EDITION, s.deps);
  assert.strictEqual(dry.alreadyPublicRetry, true);
  assert.strictEqual(dry.counts.cleanupFromPreview, 2, "the two preview files still there");
  assert.strictEqual(dry.copyKeys.length, 0);
  const before = s.source.store.size;
  const live = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(live.ok, true, JSON.stringify(live));
  assert.strictEqual(before - s.source.store.size, dry.counts.cleanupFromPreview);
});

test("6 plan: dry run reports a busy lease without writing", async () => {
  const s = setup();
  s.db.leases.set(EDITION, { token: "held", until: LEASE_TTL });
  const dry = await ops.planPublish(EDITION, s.deps);
  assert.strictEqual(dry.busy, true);
  assert.strictEqual(s.db.writes, 0);
});

// 7. Public route, basic flow, rollback, cleanup.
test("7 public route: a free audience change to public is refused", async () => {
  const s = setup();
  const r = await s.db.rpc("reading_admin_set_audience", { p_edition_id: EDITION, p_audience: "public" });
  assert.strictEqual(r.body.code, "42501");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
});

test("7 publish: copies every file, verifies by SHA-256, marks public, verifies the list, then removes preview copies", async () => {
  const s = setup();
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(s.db.editions.get(EDITION).audience, "public");
  assert.strictEqual(s.source.store.size, 0);
  const markAt = s.events.indexOf("rpc:reading_publish_mark_public");
  const delAt = s.events.indexOf("source:delete");
  assert.ok(markAt > -1 && delAt > markAt, "preview delete happens only after mark-public");
  assert.strictEqual(s.db.leases.size, 0);
});

test("7 publish: a partial copy keeps the edition preview and the preview copy, and records the job failed", async () => {
  const s = setup();
  s.target.failPutAt = 2;
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "copy_failed");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1);
  assert.strictEqual(s.db.jobs[0].state, "failed");
  assert.ok(!s.events.includes("rpc:reading_publish_mark_public"));
});

test("7 publish: a missing cover is refused; nothing is copied and the job is recorded failed", async () => {
  const s = setup({ source: files(PAGE_KEYS) });
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "source_incomplete");
  assert.strictEqual(s.target.writes, 0, "nothing copied");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.strictEqual(s.db.jobs[0].state, "failed", "job recorded as failed, not left copying");
});

test("7 rollback: public check fails, revert is confirmed by reading the state, and only then reported rolled back", async () => {
  const s = setup();
  s.db.publicListed = false;
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "public_verify_failed");
  assert.strictEqual(r.rolledBack, true);
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.strictEqual(s.source.store.size, PAGE_KEYS.length + 1);
});

test("7 rollback: the revert call fails -> reported not confirmed, never rolled back", async () => {
  const s = setup();
  s.db.publicListed = false;
  s.db.revertRpcFails = true;
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "revert_unconfirmed");
  assert.ok(!r.rolledBack);
});

test("7 rollback: the revert says ok but the edition is still public -> reported not confirmed", async () => {
  const s = setup();
  s.db.publicListed = false;
  s.db.revertNoop = true;
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "revert_unconfirmed");
  assert.ok(!r.rolledBack);
});

test("7 cleanup failure after a verified public edition is a warning; a later publish finishes it", async () => {
  const s = setup();
  s.source.failDelete = true;
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.warning, "preview_cleanup_incomplete");
  assert.strictEqual(s.db.jobs[0].state, "cleanup_pending");
  s.source.failDelete = false;
  const again = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(again.ok, true);
  assert.strictEqual(s.db.jobs[0].state, "done");
});

test("7 publish retry after a failed mark-public resumes the same verified job", async () => {
  const s = setup();
  s.db.failRpc.reading_publish_mark_public = true;
  const first = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(first.code, "mark_public_failed");
  assert.strictEqual(s.db.jobs[0].state, "verified");
  delete s.db.failRpc.reading_publish_mark_public;
  const second = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(second.ok, true, JSON.stringify(second));
  assert.strictEqual(s.db.jobs.length, 1);
});

test("7 delete refuses a public edition before any write", async () => {
  const s = setup({ audience: "public" });
  const w = s.db.writes;
  const r = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "public_edition_protected");
  assert.strictEqual(s.db.writes, w);
});

test("7 route: publish needs confirm; preview refuses; GET refused; cleanup retry needs confirm; kill switch still refuses", async () => {
  const env = { KUTADGU_HOST_MODE: "production", READING: bucket(), READING_SOURCE: bucket(files()), SUPABASE_SECRET_KEY: "k" };
  const mk = (body, method, url) => new Request(url || "https://www.example.test/api/reading/admin/publish/" + EDITION, {
    method: method || "POST", headers: { Authorization: "Bearer t0k", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => [] });
  assert.strictEqual((await api.handleReading(mk({}), env, { fetchImpl })).status, 400);
  assert.strictEqual((await api.handleReading(mk(undefined, "GET"), env, {})).status, 405);
  assert.strictEqual((await api.handleReading(mk({ confirm: true }), { ...env, KUTADGU_HOST_MODE: "preview" }, {})).status, 503);
  assert.strictEqual((await api.handleReading(mk({ confirm: true }), { ...env, SUPABASE_SECRET_KEY: undefined }, { fetchImpl })).status, 503);
  const cleanupUrl = "https://www.example.test/api/reading/admin/cleanup/" + EDITION;
  assert.strictEqual((await api.handleReading(mk({}, "POST", cleanupUrl), env, { fetchImpl })).status, 400);
  assert.strictEqual((await api.handleReading(mk({ confirm: true }, "POST", cleanupUrl), { ...env, READING_DISABLED: "1" }, { fetchImpl })).status, 503);
});

test("8 preview: delete passes the preview guard and reaches the admin check; publish stays refused; missing service key has its own reason", async () => {
  const previewEnv = { KUTADGU_HOST_MODE: "preview", READING: bucket(), SUPABASE_SECRET_KEY: "k" };
  const mk = (body, url) => new Request(url, { method: "POST", headers: { Authorization: "Bearer t0k", "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const delUrl = "https://www.example.test/api/reading/admin/delete/" + EDITION;
  const denied = async () => ({ ok: false, status: 403, json: async () => ({ code: "42501" }) });
  // Before the fix this returned 503 reading_admin_unconfigured for every preview admin action.
  const r = await api.handleReading(mk({ confirm: true }, delUrl), previewEnv, { fetchImpl: denied });
  assert.strictEqual(r.status, 403, "preview delete reaches the admin check instead of a 503");
  assert.strictEqual((await api.handleReading(mk({ confirm: true }, "https://www.example.test/api/reading/admin/publish/" + EDITION), previewEnv, { fetchImpl: denied })).status, 503, "publish stays off on preview");
  const noKey = await api.handleReading(mk({ confirm: true }, delUrl), { ...previewEnv, SUPABASE_SECRET_KEY: undefined }, { fetchImpl: denied });
  assert.strictEqual(noKey.status, 503);
  assert.strictEqual((await noKey.json()).error, "reading_admin_service_key_missing");
});

test("9 sign-covers: admin only; signs only asset cover paths; refused without the URL secret", async () => {
  const env = { KUTADGU_HOST_MODE: "production", READING: bucket(), READING_SOURCE: bucket(files()), SUPABASE_SECRET_KEY: "k", READING_URL_SECRET: "s".repeat(40) };
  const url = "https://www.example.test/api/reading/admin/sign-covers";
  const mk = (body) => new Request(url, { method: "POST", headers: { Authorization: "Bearer t0k", "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const ok = async () => ({ ok: true, status: 200, json: async () => [] });
  const denied = async () => ({ ok: false, status: 403, json: async () => ({ code: "42501" }) });
  assert.strictEqual((await api.handleReading(mk({ urls: [] }), env, { fetchImpl: denied })).status, 403, "a non-admin gets no signatures");
  const good = "/api/reading/asset/dg-e52331f985/v1/a1/fit.webp";
  const goodCover = "/api/reading/asset/dg-e52331f985/v1/cover/cover.webp";
  const badZoom = "/api/reading/asset/dg-e52331f985/v1/a1/zoom.webp";
  const badPng = "/api/reading/asset/dg-e52331f985/v1/a1/fit.png";
  const r = await api.handleReading(
    mk({ urls: [good, goodCover, badZoom, badPng, "https://evil.example/x.webp", good + "/../x"] }),
    env,
    { fetchImpl: ok }
  );
  assert.strictEqual(r.status, 200);
  const signed = (await r.json()).urls;
  assert.deepStrictEqual(Object.keys(signed), [good, goodCover], "only fit.webp and cover.webp asset paths are signed");
  assert.match(signed[good], /^\/api\/reading\/asset\/dg-e52331f985\/v1\/a1\/fit\.webp\?exp=\d+&sig=[0-9a-f]{64}$/);
  assert.match(signed[goodCover], /^\/api\/reading\/asset\/dg-e52331f985\/v1\/cover\/cover\.webp\?exp=\d+&sig=[0-9a-f]{64}$/);
  const noSecret = await api.handleReading(mk({ urls: [good] }), { ...env, READING_URL_SECRET: undefined }, { fetchImpl: ok });
  assert.strictEqual(noSecret.status, 503, "without the URL secret nothing is signed");
});

// SQL rules: the migration file contains each rule.
const sql = fs.readFileSync(path.join(__dirname, "..", "STAGE148_READING_ADMIN_PUBLISH_DELETE.sql"), "utf8");

test("SQL: one transaction, and no free audience RPC", () => {
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
  assert.ok(!/reading_admin_change_audience/.test(sql));
});

test("SQL: every job, delete and cleanup function is granted only to service_role", () => {
  assert.match(sql, /REVOKE ALL ON FUNCTION ' \|\| f \|\| ' FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION ' \|\| f \|\| ' TO service_role/);
  for (const n of SERVICE_ONLY) assert.ok(sql.includes("'public." + n + "("), n + " listed in grants");
});

test("SQL: the lease helpers are explicitly revoked from public, anon and authenticated", () => {
  assert.match(sql, /REVOKE EXECUTE ON FUNCTION public\._reading_lease_take\(uuid\) FROM PUBLIC, anon, authenticated;/);
  assert.match(sql, /REVOKE EXECUTE ON FUNCTION public\._reading_lease_check\(uuid, uuid\) FROM PUBLIC, anon, authenticated;/);
});

test("SQL: the protected trigger covers delete, status, published version and the other served fields", () => {
  assert.match(sql, /CREATE TRIGGER reading_editions_protect BEFORE UPDATE OR DELETE ON public\.reading_editions/);
  for (const f of ["NEW.status IS DISTINCT FROM OLD.status", "NEW.published_version_id IS DISTINCT FROM OLD.published_version_id", "NEW.cover_url IS DISTINCT FROM OLD.cover_url"]) {
    assert.ok(sql.includes(f), f);
  }
});

test("SQL: the public switch requires a verified job with an inventory, the lease, and the exact published version", () => {
  assert.match(sql, /IF j\.state NOT IN \('verified', 'public', 'cleanup_pending'\) OR j\.inventory IS NULL THEN/);
  assert.match(sql, /PERFORM public\._reading_lease_check\(j\.edition_id, p_lease\);/);
  assert.match(sql, /set_config\('kutadgu\.publish_job', j\.id::text, true\)/);
});

test("SQL: revert, record and heartbeat refuse a job whose version is no longer published", () => {
  const count = (sql.match(/The published version changed; this job is stale/g) || []).length;
  assert.ok(count >= 2, "record and revert stale-job checks: " + count);
  const hb = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.reading_publish_heartbeat"));
  assert.match(hb.slice(0, hb.indexOf("$$;", hb.indexOf("$$") + 2)), /or the published version changed/);
});

test("SQL: heartbeat renews the lease and is granted to service_role only", () => {
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.reading_publish_heartbeat/);
  assert.match(sql, /UPDATE public\.reading_edition_leases l SET until = now\(\) \+ interval '15 minutes'/);
  assert.ok(sql.includes("'public.reading_publish_heartbeat(uuid, uuid)'"));
});

test("SQL: the delete is idempotent by edition and writes the tombstone before the row delete", () => {
  const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.reading_admin_delete_preview_edition"));
  const body = fn.slice(0, fn.indexOf("$$;", fn.indexOf("$$") + 2));
  assert.ok(body.indexOf("INSERT INTO public.reading_storage_cleanup") < body.indexOf("DELETE FROM public.reading_editions"));
  assert.match(body, /repeat/);
  assert.match(sql, /edition_id uuid NOT NULL UNIQUE/);
});

// 8. Cover path (Stage 150) and one-bucket mode (the same-bucket guard).
const A1_PREFIX = PREFIX + "a1/";
const A1_COVER = A1_PREFIX + "cover.webp";
const A1_PAGES = [A1_PREFIX + "p1.fit.webp", A1_PREFIX + "p2.fit.webp"];
// The prepare run wrote the files under a1/. The manifest is set to the path under test.
function a1Setup(o) {
  const s = setup({ source: files(A1_PAGES.concat([A1_COVER])), target: o.target, distinct: o.distinct });
  s.db.addManifest(VERSION, A1_PAGES, o.coverKey || A1_COVER, "v1");
  return s;
}
// One bucket: the shared object is both the source and the output.
function oneBucket(s) {
  s.deps.target = s.source;
  s.deps.distinctBuckets = false;
  return s.source;
}

test("8 cover: the stored a1 cover is found, copied and published (two buckets); originals are removed after the public listing", async () => {
  const s = a1Setup({ target: {} });
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.storage, undefined, "two buckets: the normal path");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "public");
  assert.ok(s.target.store.has(A1_COVER), "cover copied to the output");
  assert.strictEqual(s.source.store.size, 0, "originals removed after the verified listing");
});

test("8 cover: the old root cover path is refused before any copy or delete; the edition stays preview", async () => {
  const s = a1Setup({ target: {}, coverKey: COVER });
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, "source_incomplete");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.strictEqual(s.target.puts, 0, "no copy");
  assert.strictEqual(s.source.deleteCalls, 0, "no delete");
  assert.strictEqual(s.source.store.size, A1_PAGES.length + 1, "originals untouched");
});

test("8 one bucket: publish copies nothing, deletes nothing, and marks public when the output already holds every file", async () => {
  const s = a1Setup({});
  const shared = oneBucket(s);
  const before = new Map(shared.store);
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.storage, "single_bucket");
  assert.strictEqual(shared.puts, 0, "no copy");
  assert.strictEqual(shared.deleteCalls, 0, "no delete");
  assert.ok(!s.events.some((e) => e.endsWith(":delete")), "no delete event");
  assert.deepStrictEqual(new Map(shared.store), before, "every file is still there, unchanged");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "public");
  assert.strictEqual(s.db.jobs[0].state, "done");
});

test("8 one bucket: a file missing from the output stops the publish; nothing is written or deleted", async () => {
  const s = a1Setup({});
  const shared = oneBucket(s);
  shared.store.delete(A1_PAGES[1]);
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, "source_incomplete");
  assert.strictEqual(shared.puts, 0);
  assert.strictEqual(shared.deleteCalls, 0);
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
});

test("8 guard: a missing flag or missing bucket names means one bucket, so source files are never deleted", async () => {
  const s = a1Setup({ target: files(A1_PAGES.concat([A1_COVER])) });  // a separate output that already holds the files
  delete s.deps.distinctBuckets;
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.storage, "single_bucket");
  assert.strictEqual(s.source.deleteCalls, 0, "source never deleted");
  assert.strictEqual(s.source.store.size, A1_PAGES.length + 1, "source untouched");
  assert.strictEqual(s.target.puts, 0, "no copy");
});

test("8 guard: the same object is one bucket even when the flag says two", async () => {
  const s = a1Setup({});
  const shared = oneBucket(s);
  s.deps.distinctBuckets = true;  // flag says two; the objects say one
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.storage, "single_bucket");
  assert.strictEqual(shared.deleteCalls, 0);
  assert.strictEqual(shared.puts, 0);
});

test("8 dry run: one bucket reports no copy and no cleanup, and writes nothing", async () => {
  const s = a1Setup({});
  const shared = oneBucket(s);
  const dry = await ops.planPublish(EDITION, s.deps);
  assert.strictEqual(dry.ok, true, JSON.stringify(dry));
  assert.strictEqual(dry.storage, "single_bucket");
  assert.strictEqual(dry.counts.copyEstimate, 0);
  assert.strictEqual(dry.counts.cleanupFromPreview, 0);
  assert.strictEqual(dry.writes, 0);
  assert.strictEqual(shared.puts + shared.deleteCalls, 0);
});

test("8 dry run: two buckets reports the copy and the cleanup, as before", async () => {
  const s = a1Setup({ target: {} });
  const dry = await ops.planPublish(EDITION, s.deps);
  assert.strictEqual(dry.storage, "two_buckets");
  assert.strictEqual(dry.counts.copyEstimate, A1_PAGES.length + 1);
  assert.strictEqual(dry.counts.cleanupFromPreview, A1_PAGES.length + 1);
});

test("8 bucketsDistinct: only two different, named buckets with two objects count as distinct", () => {
  const a = {}, b = {};
  assert.strictEqual(ops.bucketsDistinct({ READING_BUCKET_NAME: "x", READING_SOURCE_BUCKET_NAME: "y" }, a, b), true);
  assert.strictEqual(ops.bucketsDistinct({ READING_BUCKET_NAME: "x", READING_SOURCE_BUCKET_NAME: "y", READING_SAME_BUCKET: "true" }, a, b), false, "explicit flag");
  assert.strictEqual(ops.bucketsDistinct({ READING_BUCKET_NAME: "x", READING_SOURCE_BUCKET_NAME: "x" }, a, b), false, "same name");
  assert.strictEqual(ops.bucketsDistinct({ READING_BUCKET_NAME: "x" }, a, b), false, "source name missing");
  assert.strictEqual(ops.bucketsDistinct({}, a, b), false, "no names");
  assert.strictEqual(ops.bucketsDistinct({ READING_BUCKET_NAME: "x", READING_SOURCE_BUCKET_NAME: "y" }, a, a), false, "same object");
  assert.strictEqual(ops.bucketsDistinct({ READING_BUCKET_NAME: "x", READING_SOURCE_BUCKET_NAME: "y" }, a, null), false, "no output bucket");
});

test("8 SQL: Stage 150 changes only the publish manifest; the cover is the stored cover_key with the old path as fallback", () => {
  const m = fs.readFileSync(path.join(__dirname, "..", "STAGE150_READING_PUBLISH_COVER_KEY.sql"), "utf8");
  assert.match(m, /^BEGIN;/m);
  assert.match(m, /^COMMIT;/m);
  assert.strictEqual((m.match(/CREATE OR REPLACE FUNCTION/g) || []).length, 1, "one function");
  assert.match(m, /CREATE OR REPLACE FUNCTION public\.reading_admin_publish_manifest\(p_version_id uuid\)/);
  assert.doesNotMatch(m, /\b(ALTER|GRANT|REVOKE|DROP|INSERT|UPDATE|DELETE|TRIGGER|CREATE TABLE|CREATE INDEX)\b/);
  assert.match(m, /cover := v\.cover_key/);
  assert.match(m, /left\(v\.cover_key, length\(prefix\)\) = prefix/);
  assert.match(m, /'coverKey', cover/);
  assert.match(m, /IF NOT FOUND OR v\.status <> 'prepared'/, "same checks as before");
});

test("8 SQL rollback: restores the previous root cover path; one function; no cover_key", () => {
  const rb = fs.readFileSync(path.join(__dirname, "..", "STAGE150_READING_PUBLISH_COVER_KEY_ROLLBACK.sql"), "utf8");
  assert.strictEqual((rb.match(/CREATE OR REPLACE FUNCTION/g) || []).length, 1);
  assert.match(rb, /'coverKey', prefix \|\| 'cover\.webp'/);
  assert.doesNotMatch(rb, /cover_key/);
  assert.match(rb, /^COMMIT;/m);
});

test("8 wiring: production sets the one-bucket names and flag; the Worker passes the distinct check to the ops", () => {
  const w = fs.readFileSync(path.join(__dirname, "..", "wrangler.jsonc"), "utf8");
  const envProd = w.search(/"production"\s*:\s*\{/);
  assert.ok(envProd > 0, "production env block");
  assert.ok(w.indexOf('"READING_SAME_BUCKET": "true"') > envProd, "flag inside production");
  assert.ok(w.indexOf('"READING_BUCKET_NAME": "kutadgu-reading-production"') > envProd);
  assert.ok(w.indexOf('"READING_SOURCE_BUCKET_NAME": "kutadgu-reading-production"') > envProd);
  const api = fs.readFileSync(path.join(__dirname, "..", "cloudflare", "reading-api.js"), "utf8");
  assert.match(api, /distinctBuckets: readingAdminOps\.bucketsDistinct\(env, source, target\)/);
});

// 9. Preview delete never deletes a version another edition publishes.
const OTHER_EDITION = "55555555-5555-4555-8555-555555555555";
test("9 delete guard: a version another edition publishes is refused; nothing is deleted or tombstoned", async () => {
  const s = setup();
  s.db.addEdition({ id: OTHER_EDITION, editionKey: "dg-other-1", audience: "public", publishedVersionId: VERSION });
  const before = new Map(s.source.store);
  const r = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, "version_in_use");
  assert.ok(s.db.editions.has(EDITION), "edition row kept");
  assert.strictEqual(s.db.tombstones.length, 0, "no tombstone");
  assert.strictEqual(s.source.deleteCalls, 0, "no file deleted");
  assert.deepStrictEqual(new Map(s.source.store), before);
});

test("9 delete guard: the dry run reports the same refusal and writes nothing", async () => {
  const s = setup();
  s.db.addEdition({ id: OTHER_EDITION, editionKey: "dg-other-1", audience: "public", publishedVersionId: VERSION });
  const dry = await ops.planDelete(EDITION, s.deps);
  assert.strictEqual(dry.code, "version_in_use");
  assert.strictEqual(s.db.writes, 0);
  assert.strictEqual(s.source.deleteCalls, 0);
});

test("9 delete guard: if the check cannot answer, the delete is refused (fail closed)", async () => {
  const s = setup();
  s.deps.publishedRefs = async () => ({ ok: false, status: 503, body: null });
  const r = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "backend_error");
  assert.ok(s.db.editions.has(EDITION));
  assert.strictEqual(s.db.tombstones.length, 0);
  assert.strictEqual(s.source.deleteCalls, 0);
});

test("9 delete guard: the check is missing entirely, so the delete is refused", async () => {
  const s = setup();
  delete s.deps.publishedRefs;
  const r = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "backend_error");
  assert.strictEqual(s.source.deleteCalls, 0);
});

test("9 delete guard: the edition's own published version does not block its own preview delete", async () => {
  const s = setup();  // EDITION is the only edition that publishes VERSION
  const r = await ops.deletePreviewEdition(EDITION, s.deps);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(s.source.store.size, 0, "its own files removed");
});

test("9 SQL/route: the check excludes the edition itself, asks by published_version_id and is service_role only", () => {
  const stage = fs.readFileSync(path.join(__dirname, "..", "STAGE164_READING_PUBLISHED_REFS.sql"), "utf8");
  assert.match(stage, /SECURITY DEFINER SET search_path = pg_catalog, public/);
  assert.match(stage, /published_version_id = ANY \(p_version_ids\) AND e\.id <> p_edition_id/);
  assert.match(stage, /REVOKE ALL ON FUNCTION public\.reading_admin_published_refs\(uuid\[\], uuid\) FROM PUBLIC, anon, authenticated;/);
  assert.match(stage, /GRANT EXECUTE ON FUNCTION public\.reading_admin_published_refs\(uuid\[\], uuid\) TO service_role;/);
  assert.ok(!/GRANT[^;]*ON (TABLE )?public\.reading_editions/i.test(stage), "no table grant");
  const rollback = fs.readFileSync(path.join(__dirname, "..", "STAGE164_READING_PUBLISHED_REFS_ROLLBACK.sql"), "utf8");
  assert.match(rollback, /DROP FUNCTION IF EXISTS public\.reading_admin_published_refs\(uuid\[\], uuid\);/);
});

/* The whole admin delete route against a fake Supabase that, like the live one, lets the service key reach the reading tables only
   through functions: a direct table read answers 403. */
async function deleteThroughRoute(refs) {
  const s = setup();
  const calls = [];
  const env = { KUTADGU_HOST_MODE: "production", READING: s.target, READING_SOURCE: s.source, SUPABASE_SECRET_KEY: "test-service-value",
    READING_BUCKET_NAME: "out", READING_SOURCE_BUCKET_NAME: "src" };
  const answer = (status, body) => ({ ok: status >= 200 && status < 300, status: status, json: async () => body });
  const fetchImpl = async (url, init) => {
    const u = new URL(String(url));
    const name = u.pathname.replace("/rest/v1/rpc/", "");
    calls.push({ path: u.pathname, key: init.headers.apikey, args: init.body ? JSON.parse(init.body) : null });
    if (u.pathname.indexOf("/rest/v1/rpc/") !== 0) return answer(403, { code: "42501" });
    if (name === "reading_admin_books") return answer(200, []);
    if (name === "reading_admin_published_refs") return refs(calls[calls.length - 1].args);
    const r = await s.db.rpc(name, calls[calls.length - 1].args);
    return answer(r.status || (r.ok ? 200 : 500), r.body);
  };
  const req = new Request("https://www.example.test/api/reading/admin/delete/" + EDITION, {
    method: "POST", headers: { Authorization: "Bearer user-token", "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true })
  });
  const response = await api.handleReading(req, env, { fetchImpl: fetchImpl });
  return { s: s, calls: calls, status: response.status };
}
const refsAnswer = (status, body) => ({ ok: status === 200, status: status, json: async () => body });

test("9 route: delete asks reading_admin_published_refs and never reads reading_editions itself", async () => {
  const r = await deleteThroughRoute(async () => refsAnswer(200, []));
  assert.strictEqual(r.status, 200);
  assert.ok(!r.s.db.editions.has(EDITION), "edition deleted");
  const check = r.calls.filter((c) => c.path === "/rest/v1/rpc/reading_admin_published_refs");
  assert.strictEqual(check.length, 1);
  assert.strictEqual(check[0].key, "test-service-value");
  assert.deepStrictEqual(check[0].args, { p_version_ids: [VERSION], p_edition_id: EDITION });
  assert.deepStrictEqual(r.calls.filter((c) => /reading_editions/.test(c.path) && c.path.indexOf("/rpc/") === -1), [], "no direct table read");
  const source = fs.readFileSync(path.join(__dirname, "..", "cloudflare", "reading-api.js"), "utf8");
  assert.ok(!/rest\/v1\/reading_editions/.test(source), "the Worker must not read reading_editions directly");
});

test("9 route: a refused or failed check keeps the edition and its files", async () => {
  for (const refs of [async () => refsAnswer(403, { code: "42501" }), async () => refsAnswer(200, [{ edition_key: "dg-other-1", published_version_id: VERSION }])]) {
    const r = await deleteThroughRoute(refs);
    assert.ok(r.status >= 400, String(r.status));
    assert.ok(r.s.db.editions.has(EDITION));
    assert.strictEqual(r.s.db.tombstones.length, 0);
    assert.strictEqual(r.s.source.deleteCalls, 0);
  }
});

// 10. Limits, lease renewal and resume (one-bucket publish of a large edition).
function bigSetup() {
  const pages = [];
  for (let i = 1; i <= 289; i++) { pages.push(A1_PREFIX + "p" + i + ".fit.webp"); pages.push(A1_PREFIX + "p" + i + ".zoom.webp"); }
  const s = setup({ source: files(pages.concat([A1_COVER])) });
  s.db.addManifest(VERSION, pages, A1_COVER, "v1");
  return { s: s, pages: pages };
}
function countCalls(obj, names, counts) {
  for (const n of names) {
    const f = obj[n];
    obj[n] = async (...args) => { counts[n] += 1; return f.apply(obj, args); };
  }
}

test("10 limits: a 579-object one-bucket publish reads no object, writes nothing, and makes a few listings and database calls", async () => {
  const { s } = bigSetup();
  const shared = oneBucket(s);
  const counts = { get: 0, list: 0, put: 0, delete: 0, rpc: 0 };
  countCalls(shared, ["get", "list", "put", "delete"], counts);
  const rpc = s.deps.rpc;
  s.deps.rpc = async (n, a) => { counts.rpc += 1; return rpc(n, a); };
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.files, 579);
  assert.strictEqual(counts.get, 0, "no object is downloaded");
  assert.strictEqual(counts.put + counts.delete, 0, "nothing written or deleted");
  assert.ok(counts.list <= 4, "a few listings: " + counts.list);
  assert.ok(counts.rpc <= 12, "a few database calls: " + counts.rpc);
  assert.strictEqual(s.db.jobs[0].state, "done");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "public");
});

test("10 limits: already-public retry in one bucket checks presence and size only (no reads)", async () => {
  const { s } = bigSetup();
  const shared = oneBucket(s);
  const first = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(first.ok, true, JSON.stringify(first));
  s.db.jobs[0].state = "cleanup_pending";
  s.db.editions.get(EDITION).audience = "public";
  const counts = { get: 0, list: 0, put: 0, delete: 0, rpc: 0 };
  countCalls(shared, ["get", "list"], counts);
  const again = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.strictEqual(counts.get, 0);
});

test("10 lease: during a one-bucket publish the lease is renewed before the mark-public write (a slow listing does not lose it)", async () => {
  const { s } = bigSetup();
  const shared = oneBucket(s);
  const origList = shared.list;
  let n = 0;
  shared.list = async (o) => { n += 1; if (n === 3) s.db.clock += LEASE_TTL - 5; return origList(o); };  // the verify listing is slow
  const heartbeats = { n: 0 };
  const hb = s.deps.rpc;
  s.deps.rpc = async (name, a) => { if (name === "reading_publish_heartbeat") heartbeats.n += 1; return hb(name, a); };
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(heartbeats.n >= 1, "renewed");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "public");
});

test("10 lease: if the lease really lapses during the slow step, the publish stops before mark-public and the edition stays preview", async () => {
  const { s } = bigSetup();
  const shared = oneBucket(s);
  const origList = shared.list;
  let n = 0;
  shared.list = async (o) => { n += 1; if (n === 3) s.db.clock += LEASE_TTL + 5; return origList(o); };
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, false);
  assert.ok(["lease_lost", "stale_job"].includes(r.code), r.code);
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
  assert.ok(["copying", "failed"].includes(s.db.jobs[0].state), "not marked public, still resumable: " + s.db.jobs[0].state);
});

test("10 resume: a request that dies mid-verification (and cannot release) leaves a resumable job; the next press resumes it after the lease lapses", async () => {
  const { s } = bigSetup();
  const shared = oneBucket(s);
  const origList = shared.list;
  let n = 0;
  shared.list = async (o) => { n += 1; if (n === 3) throw new Error("request died"); return origList(o); };
  const origRpc = s.deps.rpc;
  s.deps.rpc = async (name, a) => { if (name === "reading_publish_release") throw new Error("release died too"); return origRpc(name, a); };
  const dead = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(dead.ok, false);
  assert.strictEqual(dead.code, "backend_error", "a structured error, not a silent death");
  assert.strictEqual(s.db.jobs.length, 1);
  assert.strictEqual(s.db.jobs[0].state, "copying", "job left in copying");
  assert.ok(s.db.leaseLive(EDITION), "lease still held until it lapses");
  // Before the lease lapses, a press is refused as busy, not as a new job.
  s.deps.rpc = origRpc; shared.list = origList;
  const busy = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(busy.code, "publish_busy");
  assert.strictEqual(s.db.jobs.length, 1, "no second job");
  // After it lapses, the same job resumes and finishes.
  s.db.clock += LEASE_TTL + 1;
  const resumed = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(resumed.ok, true, JSON.stringify(resumed));
  assert.strictEqual(s.db.jobs.length, 1, "same job, not a new one");
  assert.strictEqual(resumed.jobId, dead.jobId);
  assert.strictEqual(s.db.jobs[0].state, "done");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "public");
});

// Publish limits. n image files = n-1 page images and the cover.
function longBook(n, distinct) {
  const keys = Array.from({ length: n - 1 }, (x, i) => PREFIX + "p" + i + ".fit.webp");
  const present = files(keys.concat([COVER]));
  const s = setup({ distinct: distinct, source: present, target: distinct ? {} : present });
  s.db.addManifest(VERSION, keys, COVER, "v1");
  return s;
}
test("11 publish limit, one bucket: a book longer than 750 pages publishes (no file is read one by one)", async () => {
  const s = longBook(2001, false);
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.files, 2001);
  assert.strictEqual(s.db.editions.get(EDITION).audience, "public");
});
test("11 publish limit, one bucket: more files than the longest possible book is refused and stays hidden", async () => {
  const s = longBook(ops.MAX_FILES_ONE_BUCKET + 1, false);
  const r = await ops.publishEdition(EDITION, s.deps, VERSION);
  assert.strictEqual(r.code, "too_many_files");
  assert.strictEqual(s.db.editions.get(EDITION).audience, "preview");
});
test("11 publish limit, two buckets: exactly the limit is accepted by the plan, one more is refused and stays hidden", async () => {
  const at = longBook(ops.MAX_FILES, true);
  const plan = await ops.publishEdition(EDITION, at.deps, VERSION);
  assert.strictEqual(plan.ok, true, JSON.stringify(plan));
  const over = longBook(ops.MAX_FILES + 1, true);
  const r = await ops.publishEdition(EDITION, over.deps, VERSION);
  assert.strictEqual(r.code, "too_many_files");
  assert.strictEqual(over.db.editions.get(EDITION).audience, "preview");
  assert.strictEqual(over.target.puts, 0, "nothing was copied");
});

// 7. Replacement of a public book: every file of the new version is checked before the database switches to it.
function filesDeps(stored, editionId) {
  const target = bucket(stored);
  return { target: target, rpc: async (name) => {
    assert.strictEqual(name, "reading_admin_version_files");
    return { ok: true, status: 200, body: { editionId: editionId || EDITION, versionId: VERSION, keys: PAGE_KEYS.concat([COVER]) } };
  } };
}

test("7 replacement check: all files present passes, a missing cover or page is refused, nothing is written", async () => {
  const good = filesDeps(files());
  const r = await ops.checkVersionFiles(EDITION, good, VERSION);
  assert.deepStrictEqual([r.ok, r.files], [true, 4]);
  for (const gone of [COVER, PAGE_KEYS[0]]) {
    const stored = files();
    delete stored[gone];
    const deps = filesDeps(stored);
    assert.strictEqual((await ops.checkVersionFiles(EDITION, deps, VERSION)).code, "source_incomplete", gone);
    assert.strictEqual(deps.target.writes, 0);
  }
  assert.strictEqual((await ops.checkVersionFiles(EDITION, filesDeps(files(), PROTECTED_ID), VERSION)).code, "state_changed", "another edition's version");
  assert.strictEqual((await ops.checkVersionFiles(EDITION, filesDeps(files()), undefined)).code, "version_required");
});

test("7 replacement check route: an admin needs no confirmation for this read; the preview Worker refuses it", async () => {
  const env = { KUTADGU_HOST_MODE: "production", READING: bucket(files()), READING_SOURCE: bucket(), SUPABASE_SECRET_KEY: "test-service-value", READING_SAME_BUCKET: "true" };
  const fetchImpl = async (url) => ({ ok: true, status: 200, json: async () => (String(url).endsWith("reading_admin_version_files") ? { editionId: EDITION, versionId: VERSION, keys: PAGE_KEYS.concat([COVER]) } : []) });
  const ask = () => new Request("https://www.example.test/api/reading/admin/check/" + EDITION, {
    method: "POST", headers: { Authorization: "Bearer user-token", "Content-Type": "application/json" }, body: JSON.stringify({ versionId: VERSION })
  });
  let r = await api.handleReading(ask(), env, { fetchImpl: fetchImpl });
  assert.strictEqual(r.status, 200);
  r = await api.handleReading(ask(), Object.assign({}, env, { KUTADGU_HOST_MODE: "preview" }), { fetchImpl: fetchImpl });
  assert.strictEqual(r.status, 503, "a version uploaded to preview storage must not be published from the preview site");
});

/* ---- delete any book (Stage 171) ---- */
const PDF = "reading-source/" + EDITION + "/" + VERSION + ".pdf";
const OTHER_PAGE = "reading-pages/" + OLD_VERSION + "/p1.fit.webp";
const FILE_ID = "0123456789abcdef";
const cropKey = (page, fileId, rand) => "book-covers/reading-crop/p" + page + "s0-" + fileId + "-" + rand + ".jpg";
const cropUrl = (key) => "https://www.kutadgubilik.com/__r2/" + key;
function fullSetup(edition) {
  const s = setup();
  const mine = cropKey(1, FILE_ID, "aaaaaaaa"), older = cropKey(3, FILE_ID, "bbbbbbbb"), shared = cropKey(2, FILE_ID, "cccccccc"), foreign = cropKey(1, "f".repeat(16), "dddddddd");
  Object.assign(s.db.editions.get(EDITION), { audience: "public", status: "published", coverUrl: cropUrl(mine) }, edition || {});
  s.db.keptCovers = [cropUrl(shared)];
  s.source.store.set(PDF, Buffer.from("pdf"));
  s.source.store.set(OTHER_PAGE, Buffer.from("other"));
  s.deps.preview = bucket(files([PAGE_KEYS[0], PDF, OTHER_PAGE]));
  s.deps.covers = bucket(files([mine, older, shared, foreign]));
  return Object.assign(s, { mine: mine, older: older, shared: shared, foreign: foreign });
}
const left = (store) => [...store.store.keys()].sort();

test("12 delete any: a published public book goes, with its files in every bucket, its PDFs and its own crops only", async () => {
  const s = fullSetup();
  const r = await ops.deleteEdition(EDITION, s.deps);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.status, "deleted");
  assert.ok(!s.db.editions.has(EDITION));
  assert.deepStrictEqual(left(s.source), [OTHER_PAGE], "pages, cover and PDF removed; another book's page stays");
  assert.deepStrictEqual(left(s.target), []);
  assert.deepStrictEqual(left(s.deps.preview), [OTHER_PAGE]);
  assert.deepStrictEqual(left(s.deps.covers), [s.foreign, s.shared].sort(), "a crop in use and another PDF's crop stay");
  assert.strictEqual(s.db.tombstones[0].state, "done");
});

test("12 delete any: hidden and preview books too; a repeat is already deleted", async () => {
  for (const edition of [{ status: "hidden" }, { audience: "preview", status: "draft", publishedVersionId: VERSION }]) {
    const s = fullSetup(edition);
    assert.strictEqual((await ops.deleteEdition(EDITION, s.deps)).ok, true);
    const again = await ops.deleteEdition(EDITION, s.deps);
    assert.strictEqual(again.status, "already_deleted");
  }
});

test("12 delete any: files that will not go leave the cleanup open; the scheduled pass finishes it", async () => {
  const s = fullSetup();
  s.deps.preview.failDelete = true;
  const r = await ops.deleteEdition(EDITION, s.deps);
  assert.strictEqual(r.code, "storage_cleanup_incomplete");
  assert.strictEqual(s.db.tombstones[0].state, "pending");
  s.deps.preview.failDelete = false;
  assert.deepStrictEqual(await ops.sweepCleanups(s.deps), { ok: true, cleaned: 1 });
  assert.strictEqual(s.db.pendingMinutes, 120);
  assert.strictEqual(s.db.tombstones[0].state, "done");
  assert.deepStrictEqual(left(s.deps.preview), [OTHER_PAGE]);
});

test("12 delete any: a running preparation leaves the record open, so a late file is removed by the later pass", async () => {
  const s = fullSetup();
  s.db.busy = true;
  const r = await ops.deleteEdition(EDITION, s.deps);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.pending, true);
  assert.strictEqual(s.db.tombstones[0].state, "pending");
  s.source.store.set(PREFIX + "late.webp", Buffer.from("late"));
  await ops.sweepCleanups(s.deps);
  assert.deepStrictEqual(left(s.source), [OTHER_PAGE]);
  assert.strictEqual(s.db.tombstones[0].state, "done");
});

test("12 delete any: an open upload is aborted, a running publish refuses, a shared version is refused", async () => {
  let s = fullSetup();
  const aborted = [];
  s.db.openUploads = [{ key: PDF, uploadId: "u1" }, { key: "covers/other", uploadId: "u2" }];
  s.source.resumeMultipartUpload = (key, id) => ({ abort: async () => aborted.push(key + " " + id) });
  await ops.deleteEdition(EDITION, s.deps);
  assert.deepStrictEqual(aborted, [PDF + " u1"], "only source PDFs");
  s = fullSetup();
  s.db.leases.set(EDITION, { token: "x", until: s.db.clock + 100 });
  assert.strictEqual((await ops.deleteEdition(EDITION, s.deps)).code, "publish_busy");
  assert.ok(s.db.editions.has(EDITION));
  s = fullSetup();
  s.deps.publishedRefs = async () => ({ ok: true, body: [{ edition_key: "dg-other" }] });
  assert.strictEqual((await ops.deleteEdition(EDITION, s.deps)).code, "version_in_use");
  assert.ok(s.db.editions.has(EDITION));
  assert.strictEqual(s.source.deleteCalls, 0);
});

test("12 delete any route: production deletes a public book; the preview Worker and a cancelled upload keep the narrow path", async () => {
  const run = async (mode, body) => {
    const s = fullSetup();
    const names = [];
    const env = { KUTADGU_HOST_MODE: mode, READING: s.target, READING_SOURCE: s.source, READING_PREVIEW: s.deps.preview, COVERS: s.deps.covers, SUPABASE_SECRET_KEY: "k" };
    const fetchImpl = async (url, init) => {
      const name = String(url).replace(/^.*\/rest\/v1\/rpc\//, "");
      names.push(name);
      if (name === "reading_admin_books" || name === "reading_admin_published_refs") return { ok: true, status: 200, json: async () => [] };
      const r = await s.db.rpc(name, JSON.parse(init.body));
      return { ok: r.ok, status: r.status, json: async () => r.body };
    };
    const req = new Request("https://www.example.test/api/reading/admin/delete/" + EDITION, {
      method: "POST", headers: { Authorization: "Bearer user-token", "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const response = await api.handleReading(req, env, { fetchImpl: fetchImpl });
    return { s: s, names: names, status: response.status };
  };
  const full = await run("production", { confirm: true });
  assert.strictEqual(full.status, 200);
  assert.ok(full.names.indexOf("reading_admin_delete_edition") !== -1);
  assert.deepStrictEqual(left(full.s.deps.covers), [full.s.foreign, full.s.shared].sort());
  for (const narrow of [await run("preview", { confirm: true }), await run("production", { confirm: true, onlyEmpty: true })]) {
    assert.notStrictEqual(narrow.status, 200);
    assert.ok(narrow.s.db.editions.has(EDITION), "a public book stays");
    assert.strictEqual(narrow.names.indexOf("reading_admin_delete_edition"), -1);
  }
});

test("12 scheduled pass: does nothing without the service key or on the preview Worker", async () => {
  const s = fullSetup();
  const env = { KUTADGU_HOST_MODE: "production", READING: s.target, READING_SOURCE: s.source };
  assert.strictEqual((await api.sweepDeletedBooks(env, { fetchImpl: async () => { throw new Error("no call expected"); } })).ok, false);
  assert.strictEqual((await api.sweepDeletedBooks(Object.assign({ SUPABASE_SECRET_KEY: "k" }, env, { KUTADGU_HOST_MODE: "preview" }), {})).ok, false);
});

test("12 SQL: Stage 171 functions are for the server key only, and shop tables are never written", () => {
  const sql = fs.readFileSync(path.join(__dirname, "..", "STAGE171_READING_DELETE_ANY.sql"), "utf8");
  for (const f of ["reading_admin_delete_edition\\(uuid\\)", "reading_storage_cleanup_get\\(uuid\\)", "reading_storage_cleanup_pending\\(integer\\)"]) {
    assert.match(sql, new RegExp("REVOKE ALL ON FUNCTION public\\." + f + " FROM PUBLIC, anon, authenticated;"));
    assert.match(sql, new RegExp("GRANT EXECUTE ON FUNCTION public\\." + f + " TO service_role;"));
  }
  const code = sql.replace(/--.*$/gm, "");
  assert.ok(!/(UPDATE|DELETE FROM|INSERT INTO)\s+public\.(books|orders|order_items|profiles)\b/i.test(code), "no shop or member table is written");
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
