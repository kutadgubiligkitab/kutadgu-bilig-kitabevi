"use strict";
// Admin publish, delete and cleanup retry for free-reading editions. Publish and the delete of any book run only on the
// production Worker; the preview Worker may delete its own preview editions.
//
// Access: the Worker checks the caller is an admin with AAL2 (reading-api.js, using the caller's own token), then calls the database
// with the server-side service key. Every database function used here is service_role only (STAGE148), so a browser token cannot call them.
//
// Both the dry run and the live run use buildPlan(): the same expected file list, the same copy, skip and cleanup lists.
// The live run confirms every copy by SHA-256 (not by size). The verified inventory (key, size, sha256) is stored in the job.
//
// Publish (live), in order. Stop at the first failure. Preview files are deleted only after the public listing is verified.
//   1. read the edition state (service read) and take the edition lease (one publish or delete per edition at a time)
//   2. preview: copy every expected file that is missing or differs (checked by SHA-256 both ways); record the verified inventory
//      already public: check production against the stored inventory before anything else
//   3. mark public (needs the verified job, the lease, and the same published version)
//   4. the public list must include the edition; if not, revert to preview (confirmed by reading the state again) and stop
//   5. delete the preview files that remain (resumable: missing originals are fine), check none of the inventory is left, record done
//   6. release the lease
// Delete (live, Stage 171): any edition. The database writes a tombstone and deletes the row in one transaction; then every
// stored file is removed (cleanupDeleted). A repeat delete returns the same tombstone. Unfinished cleanups are retried by id
// and by the scheduled pass. deletePreviewEdition (preview editions only) stays for the preview Worker and a cancelled upload.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROTECTED_EDITION_KEYS = ["dg-e52331f985"];
// Two buckets: every file is read and written in one request, so the number is limited. One bucket: publish only lists the
// files (1000 per call), so the longest book preparation accepts (5000 pages, two images each, plus the cover) can be published.
const MAX_FILES = 1500;
const MAX_FILES_ONE_BUCKET = 10001;
const DELETE_BATCH = 500;

const CODE_STATUS = {
  version_required: 400,
  invalid_request: 400, forbidden: 403, not_found: 404, public_edition_protected: 403, unexpected_audience: 409, version_in_use: 409,
  not_published: 409, no_published_version: 409, no_source_pages: 409, source_incomplete: 409, too_many_files: 409,
  state_changed: 409, publish_busy: 409, lease_lost: 409, stale_job: 409, already_public_but_copy_incomplete: 409, inventory_missing: 409, inventory_mismatch: 409,
  confirmation_required: 400
};

function pagesPrefix(versionId) {
  return "reading-pages/" + versionId + "/";
}

function fail(code, stage, extra) {
  return Object.assign({ ok: false, code: code, stage: stage || "", status: CODE_STATUS[code] || 502 }, extra || {});
}

/**
 * True only when the source and the output are two different buckets that the Worker can prove are different.
 * Fail closed: an explicit READING_SAME_BUCKET "true", a missing bucket name, equal names, or the same binding object all mean
 * one bucket. In one bucket publish copies nothing and deletes nothing.
 */
function bucketsDistinct(env, source, target) {
  if (!source || !target || source === target) return false;
  if (!env || env.READING_SAME_BUCKET === "true") return false;
  const a = typeof env.READING_BUCKET_NAME === "string" ? env.READING_BUCKET_NAME : "";
  const b = typeof env.READING_SOURCE_BUCKET_NAME === "string" ? env.READING_SOURCE_BUCKET_NAME : "";
  return a !== "" && b !== "" && a !== b;
}

/** Copy and delete are allowed only with two distinct buckets (the hard guard, checked again where the delete happens). */
function isDistinct(deps) {
  return deps.distinctBuckets === true && deps.source !== deps.target;
}

function rpcFailureCode(r) {
  if (!r) return "backend_error";
  if (r.status === 401 || r.status === 403) return "forbidden";
  if (r.status === 404) return "not_found";
  const dbCode = r.body && typeof r.body.code === "string" ? r.body.code : "";
  if (dbCode === "42501") return "forbidden";
  if (dbCode === "55P03") return "publish_busy";
  if (dbCode === "55006") return "state_changed";
  if (dbCode === "P0002") return "not_found";
  return "backend_error";
}

async function listAll(bucket, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix: prefix, cursor: cursor, limit: 1000 });
    for (const o of page.objects || []) out.push({ key: o.key, size: Number(o.size) || 0 });
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

function sizeMap(list) {
  const m = new Map();
  for (const o of list) m.set(o.key, o.size);
  return m;
}

async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(d), function (b) { return b.toString(16).padStart(2, "0"); }).join("");
}

async function readBytes(bucket, key) {
  const obj = await bucket.get(key);
  if (!obj) return null;
  return obj.arrayBuffer();
}

async function deleteKeys(bucket, keys) {
  for (let i = 0; i < keys.length; i += DELETE_BATCH) {
    await bucket.delete(keys.slice(i, i + DELETE_BATCH));
  }
}

function logOutcome(deps, action, editionId, outcome, detail) {
  const log = (deps && deps.log) || function () {};
  log({ action: action, editionId: editionId, outcome: outcome, detail: detail || "", at: new Date().toISOString() });
}

// The public list shows editionId and the version label. (edition_id, version) is unique in the database, so the label
// identifies the exact version that was copied. A different version on the list fails the check.
async function verifyPublicListing(deps, editionKey, versionLabel) {
  const r = await deps.publicRpc("reading_public_editions", {});
  if (!r.ok || !Array.isArray(r.body)) return false;
  return r.body.some(function (i) { return i && i.editionId === editionKey && i.version === versionLabel; });
}

async function loadState(deps, editionId) {
  const r = await deps.rpc("reading_publish_state", { p_edition_id: editionId });
  if (!r.ok || !r.body || !r.body.edition) return { error: fail(rpcFailureCode(r), "read") };
  return { state: r.body };
}

/**
 * The one plan used by both the dry run and the live run. Read-only.
 * Returns { prefix, keys, sourceSizes, inventory|null, copyKeys, skipKeys, cleanupKeys, verifyKeys } or { error }.
 */
async function buildPlan(deps, edition, job) {
  const m = await deps.rpc("reading_admin_publish_manifest", { p_version_id: edition.publishedVersionId });
  if (!m.ok || !m.body) return { error: fail(rpcFailureCode(m), "manifest") };
  const prefix = pagesPrefix(edition.publishedVersionId);
  const versionLabel = typeof m.body.version === "string" ? m.body.version : "";
  if (!versionLabel) return { error: fail("source_incomplete", "manifest") };
  const pageKeys = Array.isArray(m.body.pageKeys) ? m.body.pageKeys : [];
  const unique = new Set();
  for (const k of pageKeys.concat([m.body.coverKey])) {
    if (typeof k !== "string" || k.indexOf(prefix) !== 0) return { error: fail("source_incomplete", "manifest") };
    unique.add(k);
  }
  const keys = Array.from(unique);
  const distinct = isDistinct(deps);
  if (keys.length > (distinct ? MAX_FILES : MAX_FILES_ONE_BUCKET)) return { error: fail("too_many_files", "manifest", { files: keys.length }) };
  const sourceSizes = sizeMap(await listAll(deps.source, prefix));
  const inventoryReady = !!job && Array.isArray(job.inventory) && ["verified", "public", "cleanup_pending"].indexOf(job.state) !== -1;
  let inventory = null;
  if (inventoryReady) {
    const invKeys = job.inventory.map(function (i) { return i.key; }).sort();
    if (JSON.stringify(invKeys) !== JSON.stringify(keys.slice().sort())) return { error: fail("inventory_mismatch", "plan") };
    inventory = job.inventory;
  }
  const preview = edition.audience === "preview";
  // Two buckets: the originals are in the source, so the source is checked. One bucket: the output is the only copy, so it is checked.
  const targetSizes = preview ? sizeMap(await listAll(deps.target, prefix)) : null;
  const presentSizes = distinct ? sourceSizes : targetSizes;
  if (preview && !inventoryReady) {
    const absent = keys.filter(function (k) { return !presentSizes.has(k); });
    if (absent.length) return { error: fail("source_incomplete", "source", { missing: absent.length }) };
  }
  if (edition.audience === "public" && !inventory) return { error: fail("inventory_missing", "plan") };
  if (keys.length === 0 && edition.audience === "preview") return { error: fail("no_source_pages", "copy") };

  // Two buckets: the copy list is an estimate by size; the live run confirms each file by SHA-256 before it skips it.
  // One bucket: nothing is copied.
  const copyKeys = preview && distinct ? keys.filter(function (k) { return !targetSizes.has(k) || targetSizes.get(k) !== sourceSizes.get(k); }) : [];
  const skipKeys = preview ? keys.filter(function (k) { return copyKeys.indexOf(k) === -1; }) : [];
  // Public retry: every inventory file must exist in production with its stored size (live run: and its SHA-256).
  const verifyKeys = preview ? [] : keys;
  // Cleanup removes source originals only in two-bucket mode. One bucket: never.
  const cleanupKeys = distinct ? keys.filter(function (k) { return sourceSizes.has(k); }) : [];
  return { prefix: prefix, versionLabel: versionLabel, keys: keys, sourceSizes: sourceSizes, inventory: inventory, preview: preview, distinct: distinct,
    copyKeys: copyKeys, skipKeys: skipKeys, verifyKeys: verifyKeys, cleanupKeys: cleanupKeys };
}

/**
 * Lease fence: renews the lease (SQL refuses if it expired or the token changed, or if the job is stale). Called before every
 * R2 write or delete, so a run that loses its lease stops at its next storage operation.
 */
async function fence(deps, jobId, lease) {
  const r = await deps.rpc("reading_publish_heartbeat", { p_job_id: jobId, p_lease: lease });
  if (r.ok) return null;
  return fail(r.body && r.body.code === "55006" ? "stale_job" : "lease_lost", "fence", { jobId: jobId });
}

/**
 * Copies the files that are missing or wrong, checking SHA-256 on both sides. An earlier run's inventory is the reference when
 * there is one; otherwise the source file is. Returns the verified inventory.
 */
async function copyAndVerify(deps, plan, job, lease) {
  const inventory = [];
  for (let n = 0; n < plan.keys.length; n++) {
    const k = plan.keys[n];
    // Long loop: renew the lease every 50 files, so a slow copy cannot outlive it (writes are fenced separately below).
    if (n > 0 && n % 50 === 0) {
      const renewed = await fence(deps, job.jobId, lease);
      if (renewed) return { error: renewed };
    }
    const srcBytes = await readBytes(deps.source, k);
    if (!srcBytes) return { error: fail("source_incomplete", "copy", { missing: 1 }) };
    const srcSha = await sha256Hex(srcBytes);
    const expected = job && Array.isArray(job.inventory) ? job.inventory.find(function (i) { return i.key === k; }) : null;
    if (expected && expected.sha256 !== srcSha) return { error: fail("inventory_mismatch", "copy") };
    const want = expected ? expected.sha256 : srcSha;
    const cur = await readBytes(deps.target, k);
    if (!cur || (await sha256Hex(cur)) !== want) {
      const fenced = await fence(deps, job.jobId, lease);
      if (fenced) return { error: fenced };
      try {
        await deps.target.put(k, srcBytes, { httpMetadata: { contentType: "image/webp" } });
      } catch (err) {
        return { error: fail("copy_failed", "copy") };
      }
      const after = await readBytes(deps.target, k);
      if (!after || (await sha256Hex(after)) !== want) return { error: fail("copy_verify_failed", "verify_copy") };
    }
    inventory.push({ key: k, size: srcBytes.byteLength, sha256: want });
  }
  return { inventory: inventory };
}

/**
 * One bucket: the output already holds the files, so nothing is copied or deleted, and nothing is downloaded.
 * Limits: reading and hashing each file is one subrequest per object (579 for bk-457) and tens of MB of work in one request, which
 * died mid-verification. One listing gives every key and its size in a single subrequest. The bytes were written and verified by
 * prepare; a file is present when it is listed with the size the inventory expects (or, on the first run, the size is recorded).
 * The lease is renewed after the listing, before the mark-public write.
 */
async function verifyInPlace(deps, plan, job, lease) {
  const sizes = sizeMap(await listAll(deps.target, plan.prefix));
  const expectedByKey = new Map();
  if (job && Array.isArray(job.inventory)) for (const i of job.inventory) expectedByKey.set(i.key, i);
  const inventory = [];
  for (const k of plan.keys) {
    if (!sizes.has(k)) return { error: fail("source_incomplete", "copy", { missing: 1 }) };
    const size = sizes.get(k);
    const expected = expectedByKey.get(k);
    if (expected && Number(expected.size) !== size) return { error: fail("inventory_mismatch", "copy") };
    inventory.push({ key: k, size: size, sha256: expected && expected.sha256 ? expected.sha256 : null });
  }
  const fenced = await fence(deps, job.jobId, lease);
  if (fenced) return { error: fenced };
  return { inventory: inventory };
}

/**
 * Checks production against a stored inventory. Two buckets: by SHA-256 (one read per file). One bucket: one listing, presence and
 * size only, so a large publish cannot exceed the request limits. Returns the keys that are missing or different.
 */
async function verifyTarget(deps, inventory, prefix) {
  if (!isDistinct(deps)) {
    const sizes = sizeMap(await listAll(deps.target, prefix));
    return inventory.filter(function (item) { return !sizes.has(item.key) || sizes.get(item.key) !== Number(item.size); }).map(function (i) { return i.key; });
  }
  const bad = [];
  for (const item of inventory) {
    const cur = await readBytes(deps.target, item.key);
    if (!cur || (await sha256Hex(cur)) !== item.sha256) bad.push(item.key);
  }
  return bad;
}

async function revertAndReport(deps, editionId, jobId, lease) {
  const rv = await deps.rpc("reading_publish_revert", { p_job_id: jobId, p_lease: lease });
  if (!rv.ok) {
    logOutcome(deps, "publish", editionId, "revert_failed", "rpc");
    return fail("revert_unconfirmed", "verify_public", { jobId: jobId });
  }
  const again = await loadState(deps, editionId);
  if (again.error || again.state.edition.audience !== "preview") {
    logOutcome(deps, "publish", editionId, "revert_unconfirmed", "audience");
    return fail("revert_unconfirmed", "verify_public", { jobId: jobId });
  }
  logOutcome(deps, "publish", editionId, "rolled_back", "public_verify");
  return fail("public_verify_failed", "verify_public", { jobId: jobId, rolledBack: true });
}

/**
 * Removes the preview files of the inventory that remain. Records cleanup_pending (version-checked) BEFORE the first source delete.
 * Each object is deleted under a fresh lease renewal, so a lost lease stops cleanup at once; a retry resumes from what remains.
 */
async function cleanupPreview(deps, editionId, jobId, lease, plan) {
  const inv = plan.inventory.map(function (i) { return i.key; });
  // Hard guard: nothing is deleted unless the buckets are proven distinct. One bucket: the public files are the output; record done.
  if (!isDistinct(deps)) {
    const recorded = await deps.rpc("reading_publish_record", { p_job_id: jobId, p_lease: lease, p_state: "done", p_detail: "", p_files: inv.length, p_inventory: null });
    if (!recorded.ok) {
      logOutcome(deps, "publish", editionId, "ok", "done_not_recorded");
      return { ok: true, status: "published", editionId: editionId, files: inv.length, warning: "job_not_recorded", jobId: jobId };
    }
    logOutcome(deps, "publish", editionId, "ok", "single_bucket " + inv.length);
    return { ok: true, status: "published", editionId: editionId, files: inv.length, jobId: jobId, storage: "single_bucket" };
  }
  const pending = await deps.rpc("reading_publish_record", { p_job_id: jobId, p_lease: lease, p_state: "cleanup_pending", p_detail: "", p_files: null, p_inventory: null });
  if (!pending.ok) return fail(rpcFailureCode(pending) === "state_changed" ? "stale_job" : "lease_lost", "cleanup", { jobId: jobId });
  const present = inv.filter(function (k) { return plan.sourceSizes.has(k); });
  for (const k of present) {
    const fenced = await fence(deps, jobId, lease);
    if (fenced) return fenced;
    try {
      await deps.source.delete([k]);
    } catch (err) {
      break;
    }
  }
  const after = sizeMap(await listAll(deps.source, plan.prefix));
  const left = inv.filter(function (k) { return after.has(k); }).length;
  if (left) {
    logOutcome(deps, "publish", editionId, "cleanup_pending", "files_left " + left);
    return { ok: true, status: "published", editionId: editionId, files: inv.length, warning: "preview_cleanup_incomplete", jobId: jobId };
  }
  const done = await deps.rpc("reading_publish_record", { p_job_id: jobId, p_lease: lease, p_state: "done", p_detail: "", p_files: inv.length, p_inventory: null });
  if (!done.ok) {
    logOutcome(deps, "publish", editionId, "ok", "done_not_recorded");
    return { ok: true, status: "published", editionId: editionId, files: inv.length, warning: "job_not_recorded", jobId: jobId };
  }
  logOutcome(deps, "publish", editionId, "ok", "files " + inv.length);
  return { ok: true, status: "published", editionId: editionId, files: inv.length, jobId: jobId };
}

async function runPublish(deps, editionId, edition, job, lease) {
  const jobId = job.jobId;
  const plan = await buildPlan(deps, edition, job);
  if (plan.error) {
    if (job.state === "copying") await deps.rpc("reading_publish_record", { p_job_id: jobId, p_lease: lease, p_state: "failed", p_detail: plan.error.code, p_files: null, p_inventory: null });
    return plan.error;
  }
  if (plan.preview) {
    const copied = isDistinct(deps) ? await copyAndVerify(deps, plan, job, lease) : await verifyInPlace(deps, plan, job, lease);
    if (copied.error) {
      if (job.state === "copying" || job.state === "failed") {
        await deps.rpc("reading_publish_record", { p_job_id: jobId, p_lease: lease, p_state: "failed", p_detail: copied.error.code, p_files: null, p_inventory: null });
      }
      logOutcome(deps, "publish", editionId, "failed", copied.error.code);
      return Object.assign(copied.error, { jobId: jobId });
    }
    if (job.state === "copying") {
      const rec = await deps.rpc("reading_publish_record", { p_job_id: jobId, p_lease: lease, p_state: "verified", p_detail: "", p_files: plan.keys.length, p_inventory: copied.inventory });
      if (!rec.ok) return fail(rpcFailureCode(rec), "record", { jobId: jobId });
    }
    const marked = await deps.rpc("reading_publish_mark_public", { p_job_id: jobId, p_lease: lease });
    if (!marked.ok) {
      logOutcome(deps, "publish", editionId, "failed", "mark_public");
      return fail("mark_public_failed", "mark_public", { jobId: jobId });
    }
    plan.inventory = copied.inventory;
  } else {
    const bad = await verifyTarget(deps, plan.inventory, plan.prefix);
    if (bad.length) return fail("already_public_but_copy_incomplete", "verify_copy", { missing: bad.length, jobId: jobId });
    if (job.state === "verified") {
      const marked = await deps.rpc("reading_publish_mark_public", { p_job_id: jobId, p_lease: lease });
      if (!marked.ok) return fail("mark_public_failed", "mark_public", { jobId: jobId });
    }
  }

  const listed = await verifyPublicListing(deps, edition.editionKey, plan.versionLabel);
  if (!listed) {
    if (!plan.preview) return fail("public_listing_missing", "verify_public", { jobId: jobId, rolledBack: false });
    return revertAndReport(deps, editionId, jobId, lease);
  }
  return cleanupPreview(deps, editionId, jobId, lease, plan);
}

/**
 * Publish one edition. Idempotent and resumable: a retry resumes the same job and copies only what is missing.
 * deps: { rpc(name,args) service-role, publicRpc(name,args) anonymous, source, target, log? }
 */
async function publishEdition(editionId, deps, versionId) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  // Staff publish the version they looked at. It is named in the request and never picked here.
  if (!UUID_RE.test(String(versionId || ""))) return fail("version_required", "input");
  const st = await loadState(deps, editionId);
  if (st.error) return st.error;
  const e = st.state.edition;
  if (e.audience !== "preview" && e.audience !== "public") return fail("unexpected_audience", "read");
  if (e.audience === "public") {
    // Already public: this only finishes the job of the version customers see. A new version is published in the database.
    if (e.status !== "published") return fail("not_published", "read");
    if (e.publishedVersionId !== versionId) return fail("state_changed", "read");
  }

  // For a preview edition the database moves to exactly this version before the job starts (customers cannot see it yet).
  const begin = await deps.rpc("reading_publish_begin", { p_edition_id: editionId, p_expected_version_id: versionId });
  if (!begin.ok) return fail(rpcFailureCode(begin), "begin");
  const job = begin.body || {};
  const lease = job.leaseToken;
  try {
    return await runPublish(deps, editionId, { editionKey: e.editionKey, audience: job.audience, publishedVersionId: versionId }, job, lease);
  } catch (err) {
    // The request did not finish. The job stays in its state (copying or verified) and the lease expires on its own, so the next
    // press resumes the same job. Return a structured error instead of letting the request die silently.
    logOutcome(deps, "publish", editionId, "interrupted", String(err && err.message || err).slice(0, 200));
    return fail("backend_error", "publish", { jobId: job.jobId });
  } finally {
    await deps.rpc("reading_publish_release", { p_job_id: job.jobId, p_lease: lease }).catch(function () {});
  }
}

/**
 * Read-only check before a new version of a public book is published in the database: every page image and the cover must be
 * in the output bucket. The same completeness rule a first publish has.
 */
async function checkVersionFiles(editionId, deps, versionId) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  if (!UUID_RE.test(String(versionId || ""))) return fail("version_required", "input");
  const r = await deps.rpc("reading_admin_version_files", { p_version_id: versionId });
  if (!r.ok || !r.body) return fail(rpcFailureCode(r), "read");
  if (r.body.editionId !== editionId) return fail("state_changed", "read");
  const prefix = pagesPrefix(versionId);
  const keys = Array.isArray(r.body.keys) ? r.body.keys : [];
  if (!keys.length || keys.some(function (k) { return typeof k !== "string" || k.indexOf(prefix) !== 0; })) return fail("source_incomplete", "read");
  const present = sizeMap(await listAll(deps.target, prefix));
  const absent = keys.filter(function (k) { return !present.get(k); });
  if (absent.length) return fail("source_incomplete", "output", { missing: absent.length });
  return { ok: true, status: "complete", files: keys.length };
}

/** Dry run: the same plan as the live run, with no writes of any kind. */
async function planPublish(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const st = await loadState(deps, editionId);
  if (st.error) return st.error;
  const e = st.state.edition;
  if (e.audience !== "preview" && e.audience !== "public") return fail("unexpected_audience", "read");
  if (e.status !== "published") return fail("not_published", "read");
  if (!e.publishedVersionId) return fail("no_published_version", "read");
  const job = st.state.job || null;
  const plan = await buildPlan(deps, { editionKey: e.editionKey, audience: e.audience, publishedVersionId: e.publishedVersionId }, job);
  if (plan.error) return plan.error;
  const listed = await verifyPublicListing(deps, e.editionKey, plan.versionLabel);
  return {
    ok: true, dryRun: true, status: "would_publish", editionId: editionId, editionKey: e.editionKey,
    audience: e.audience, alreadyPublicRetry: !plan.preview, markPublic: plan.preview,
    storage: plan.distinct ? "two_buckets" : "single_bucket",
    jobState: job ? job.state : "none", publicListedNow: listed, busy: !!st.state.leaseActive,
    counts: {
      expected: plan.keys.length,
      copyEstimate: plan.copyKeys.length,
      skipEstimate: plan.skipKeys.length,
      verifyProduction: plan.verifyKeys.length,
      cleanupFromPreview: plan.cleanupKeys.length
    },
    estimateNote: "copyEstimate and skipEstimate are size-based. Each file is confirmed by SHA-256 during the live run.",
    copyKeys: plan.copyKeys,
    skipKeys: plan.skipKeys,
    cleanupKeys: plan.cleanupKeys,
    files: plan.keys.length,
    writes: 0
  };
}

/**
 * Refuses a preview delete when another edition's published version is one of these versions. Fails closed: if the check cannot
 * run or answer clearly, the delete is refused. Returns null when the delete may continue.
 */
async function refusedByPublished(deps, editionId, versionIds) {
  if (!versionIds.length) return null;
  if (typeof deps.publishedRefs !== "function") return fail("backend_error", "refs");
  const r = await deps.publishedRefs(versionIds, editionId);
  if (!r || !r.ok || !Array.isArray(r.body)) return fail("backend_error", "refs");
  return r.body.length ? fail("version_in_use", "refs") : null;
}

/** Dry run of delete: no writes. Lists the preview files of the published version and whether delete would be refused. */
async function planDelete(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const st = await loadState(deps, editionId);
  if (st.error) return st.error;
  const e = st.state.edition;
  if (e.audience === "public" || PROTECTED_EDITION_KEYS.indexOf(e.editionKey) !== -1) return fail("public_edition_protected", "read");
  if (e.audience !== "preview") return fail("unexpected_audience", "read");
  const versionIds = Array.isArray(st.state.versionIds) ? st.state.versionIds : [];
  const blocked = await refusedByPublished(deps, editionId, versionIds);
  if (blocked) return blocked;
  const keys = [];
  for (const vid of versionIds) {
    for (const o of await listAll(deps.source, pagesPrefix(vid))) keys.push(o.key);
  }
  return {
    ok: true, dryRun: true, status: "would_delete", editionId: editionId, editionKey: e.editionKey, audience: e.audience,
    busy: !!st.state.leaseActive,
    versionIds: versionIds,
    cleanupKeys: keys,
    counts: { cleanupFiles: keys.length, versionsListed: versionIds.length },
    writes: 0
  };
}

/** Removes the preview files of the given versions and records the tombstone done. Deletes whatever remains; safe to repeat. */
async function cleanupTombstone(deps, cleanupId, versionIds, editionId) {
  let files = 0;
  let incomplete = false;
  for (const vid of versionIds) {
    const prefix = pagesPrefix(vid);
    try {
      const list = await listAll(deps.source, prefix);
      files += list.length;
      await deleteKeys(deps.source, list.map(function (o) { return o.key; }));
      if ((await listAll(deps.source, prefix)).length) incomplete = true;
    } catch (err) {
      incomplete = true;
    }
  }
  if (incomplete) {
    await deps.rpc("reading_storage_cleanup_failed", { p_cleanup_id: cleanupId, p_error: "files_left" });
    logOutcome(deps, "delete", editionId, "partial", "files_left");
    return fail("storage_cleanup_incomplete", "storage", { cleanupId: cleanupId });
  }
  const done = await deps.rpc("reading_storage_cleanup_done", { p_cleanup_id: cleanupId });
  if (!done.ok) {
    logOutcome(deps, "delete", editionId, "partial", "not_recorded");
    return fail("storage_cleanup_incomplete", "record", { cleanupId: cleanupId });
  }
  logOutcome(deps, "delete", editionId, "ok", "files " + files);
  return { ok: true, status: "deleted", editionId: editionId, files: files, cleanupId: cleanupId };
}

/** Delete one PREVIEW edition. Idempotent: a repeat returns the existing tombstone. Public and protected editions are refused. */
async function deletePreviewEdition(editionId, deps, options) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const st = await loadState(deps, editionId);
  // The clean-up after a cancelled upload removes only a book that is still a draft with nothing published.
  if (options && options.onlyDraft) {
    if (st.error) return fail("unexpected_audience", "read");
    if (st.state.edition.status !== "draft" || st.state.edition.publishedVersionId) {
      logOutcome(deps, "delete", editionId, "refused", "not_draft");
      return fail("unexpected_audience", "read");
    }
  }
  if (!st.error) {
    const e = st.state.edition;
    if (e.audience === "public" || PROTECTED_EDITION_KEYS.indexOf(e.editionKey) !== -1) {
      logOutcome(deps, "delete", editionId, "refused", "public");
      return fail("public_edition_protected", "read");
    }
    if (e.audience !== "preview") return fail("unexpected_audience", "read");
    // A version that another edition publishes must never be deleted. Checked before the row and its versions are removed.
    const blocked = await refusedByPublished(deps, editionId, Array.isArray(st.state.versionIds) ? st.state.versionIds : []);
    if (blocked) {
      logOutcome(deps, "delete", editionId, "refused", blocked.code);
      return blocked;
    }
  }
  const r = await deps.rpc("reading_admin_delete_preview_edition", { p_edition_id: editionId });
  if (!r.ok) {
    if (rpcFailureCode(r) === "not_found") return fail("not_found", "db");
    logOutcome(deps, "delete", editionId, "failed", "db");
    return fail(rpcFailureCode(r) === "publish_busy" ? "publish_busy" : (rpcFailureCode(r) === "forbidden" ? "forbidden" : "delete_failed"), "db");
  }
  const body = r.body || {};
  const versionIds = Array.isArray(body.versionIds) ? body.versionIds : [];
  if (PROTECTED_EDITION_KEYS.indexOf(body.editionKey) !== -1) return fail("public_edition_protected", "db");
  if (body.repeat) {
    const g = await deps.rpc("reading_storage_cleanup_get", { p_cleanup_id: body.cleanupId });
    if (g.ok && g.body && g.body.state === "done") return { ok: true, status: "already_deleted", editionId: editionId, cleanupId: body.cleanupId, files: 0 };
  }
  return cleanupTombstone(deps, body.cleanupId, versionIds, editionId);
}

// ---- delete any reading book (Stage 171) -----------------------------------------------------------------------------------

// A cover cut by the admin's crop tool, stored in the covers bucket. The 16 characters name the PDF it came from.
const CROP_KEY_RE = /\/__r2\/(book-covers\/reading-crop\/p\d+s[01]-([0-9a-f]{16})-[0-9a-f]{8}\.jpg)$/;
const CROP_PREFIX = "book-covers/reading-crop/";

/** Removes everything under the prefix and checks that nothing is left. Returns how many files it found. */
async function emptyPrefix(store, prefix) {
  const list = await listAll(store, prefix);
  if (!list.length) return 0;
  await deleteKeys(store, list.map(function (o) { return o.key; }));
  if ((await listAll(store, prefix)).length) throw new Error("files left");
  return list.length;
}

/**
 * The deleted book's edit-window covers, saved or still waiting. The database is asked which of them a book or shop page
 * still names (Stage 205); those stay. If it cannot be asked, nothing is removed and the cleanup is tried again later.
 */
async function removeEditCovers(deps, editionId) {
  const own = "book-covers/reading-edit/" + editionId + "/";
  const waiting = "reading-pending/" + editionId + "/";
  // every file of this book, named as the database knows it
  const files = async function () {
    return (await listAll(deps.covers, own)).map(function (o) { return { key: o.key, name: o.key }; })
      .concat((await listAll(deps.covers, waiting)).map(function (o) { return { key: o.key, name: own + o.key.slice(waiting.length) }; }));
  };
  const found = await files();
  if (!found.length) return 0;
  const used = await deps.rpc("reading_cover_files_in_use", { p_keys: found.map(function (f) { return f.name; }) });
  if (!used.ok || !Array.isArray(used.body)) throw new Error("use unknown");
  const unused = function (f) { return used.body.indexOf(f.name) === -1; };
  const gone = found.filter(unused).map(function (f) { return f.key; });
  if (gone.length) await deleteKeys(deps.covers, gone);
  if ((await files()).filter(unused).length) throw new Error("files left");
  return gone.length;
}

/** Every crop of the deleted book's PDF that no other reading book and no shop book shows. */
async function removeCropCovers(covers, coverUrl, kept) {
  const m = CROP_KEY_RE.exec(String(coverUrl || ""));
  if (!m || !covers) return 0;
  const used = (Array.isArray(kept) ? kept : []).map(String);
  const gone = (await listAll(covers, CROP_PREFIX)).map(function (o) { return o.key; }).filter(function (key) {
    return key.indexOf("-" + m[2] + "-") !== -1 && !used.some(function (url) { return url.slice(-key.length) === key; });
  });
  if (gone.length) await deleteKeys(covers, gone);
  return gone.length;
}

/**
 * Removes every stored file of a deleted edition: page images and covers of all its versions, its PDFs, from every bucket the
 * Worker has, its cropped cover and the covers chosen for it. Safe to repeat. keepOpen leaves the record unfinished for a later pass (a preparation was
 * still running and may write once more).
 */
async function cleanupDeleted(deps, cleanupId, c, options) {
  const versionIds = Array.isArray(c.versionIds) ? c.versionIds.filter(function (v) { return UUID_RE.test(String(v)); }) : [];
  const prefixes = versionIds.map(pagesPrefix);
  if (UUID_RE.test(String(c.editionId || ""))) prefixes.push("reading-source/" + c.editionId + "/");
  const stores = [deps.source, deps.target, deps.preview].filter(function (s, i, all) { return s && typeof s.list === "function" && all.indexOf(s) === i; });
  let files = 0;
  let incomplete = false;
  for (const store of stores) {
    for (const prefix of prefixes) {
      try { files += await emptyPrefix(store, prefix); } catch (err) { incomplete = true; }
    }
  }
  try { files += await removeCropCovers(deps.covers, c.coverUrl, c.keptCovers); } catch (err) { incomplete = true; }
  // covers an admin chose for this book, except any that something else still shows
  if (deps.covers && typeof deps.covers.list === "function" && UUID_RE.test(String(c.editionId || ""))) {
    try { files += await removeEditCovers(deps, String(c.editionId).toLowerCase()); } catch (err) { incomplete = true; }
  }
  const editionId = c.editionId || null;
  if (incomplete) {
    await deps.rpc("reading_storage_cleanup_failed", { p_cleanup_id: cleanupId, p_error: "files_left" });
    logOutcome(deps, "delete", editionId, "partial", "files_left");
    return fail("storage_cleanup_incomplete", "storage", { cleanupId: cleanupId });
  }
  if (options && options.keepOpen) {
    logOutcome(deps, "delete", editionId, "ok", "later_pass files " + files);
    return { ok: true, status: "deleted", editionId: editionId, files: files, cleanupId: cleanupId, pending: true };
  }
  const done = await deps.rpc("reading_storage_cleanup_done", { p_cleanup_id: cleanupId });
  if (!done.ok) {
    logOutcome(deps, "delete", editionId, "partial", "not_recorded");
    return fail("storage_cleanup_incomplete", "record", { cleanupId: cleanupId });
  }
  logOutcome(deps, "delete", editionId, "ok", "files " + files);
  return { ok: true, status: "deleted", editionId: editionId, files: files, cleanupId: cleanupId };
}

/** Deletes one edition, whatever its audience or status. Idempotent: a repeat finishes the file cleanup of the first call. */
async function deleteEdition(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  // A version that another edition publishes must never lose its files. A book already deleted has no state left to check.
  const st = await loadState(deps, editionId);
  if (!st.error) {
    const blocked = await refusedByPublished(deps, editionId, Array.isArray(st.state.versionIds) ? st.state.versionIds : []);
    if (blocked) {
      logOutcome(deps, "delete", editionId, "refused", blocked.code);
      return blocked;
    }
  }
  const r = await deps.rpc("reading_admin_delete_edition", { p_edition_id: editionId });
  if (!r.ok) {
    const code = rpcFailureCode(r);
    if (code === "not_found" || code === "publish_busy" || code === "forbidden") return fail(code, "db");
    logOutcome(deps, "delete", editionId, "failed", "db");
    return fail("delete_failed", "db");
  }
  const body = r.body || {};
  // an upload that was still open: drop its unfinished parts (the bucket also expires them by itself)
  for (const u of Array.isArray(body.uploads) ? body.uploads : []) {
    if (!u || String(u.key || "").indexOf("reading-source/") !== 0 || !deps.source.resumeMultipartUpload) continue;
    try { await deps.source.resumeMultipartUpload(u.key, u.uploadId).abort(); } catch (err) { /* already finished or expired */ }
  }
  const g = await deps.rpc("reading_storage_cleanup_get", { p_cleanup_id: body.cleanupId });
  if (!g.ok || !g.body) return fail("storage_cleanup_incomplete", "read", { cleanupId: body.cleanupId });
  if (g.body.state === "done") return { ok: true, status: "already_deleted", editionId: editionId, cleanupId: body.cleanupId, files: 0 };
  return cleanupDeleted(deps, body.cleanupId, g.body, { keepOpen: body.busy === true });
}

/** The scheduled pass: finishes cleanups that are at least two hours old (longer than a preparation may run). */
async function sweepCleanups(deps) {
  const r = await deps.rpc("reading_storage_cleanup_pending", { p_minutes: 120 });
  if (!r.ok || !Array.isArray(r.body)) return { ok: false, cleaned: 0 };
  let cleaned = 0;
  for (const id of r.body) {
    if ((await retryStorageCleanup(id, deps)).ok) cleaned += 1;
  }
  return { ok: true, cleaned: cleaned };
}

/** Retries the file cleanup of a deleted edition, by tombstone id. */
async function retryStorageCleanup(cleanupId, deps) {
  if (!UUID_RE.test(String(cleanupId || ""))) return fail("invalid_request", "input");
  const g = await deps.rpc("reading_storage_cleanup_get", { p_cleanup_id: cleanupId });
  if (!g.ok || !g.body) return fail(rpcFailureCode(g), "cleanup");
  const c = g.body;
  if (PROTECTED_EDITION_KEYS.indexOf(c.editionKey) !== -1) return fail("public_edition_protected", "cleanup");
  if (c.state === "done") return { ok: true, status: "already_cleaned", cleanupId: cleanupId, files: 0 };
  return cleanupDeleted(deps, cleanupId, c, null);
}

module.exports = {
  publishEdition: publishEdition,
  deletePreviewEdition: deletePreviewEdition,
  planPublish: planPublish,
  checkVersionFiles: checkVersionFiles,
  planDelete: planDelete,
  retryStorageCleanup: retryStorageCleanup,
  deleteEdition: deleteEdition,
  sweepCleanups: sweepCleanups,
  buildPlan: buildPlan,
  pagesPrefix: pagesPrefix,
  sha256Hex: sha256Hex,
  bucketsDistinct: bucketsDistinct,
  isDistinct: isDistinct,
  PROTECTED_EDITION_KEYS: PROTECTED_EDITION_KEYS,
  MAX_FILES: MAX_FILES,
  MAX_FILES_ONE_BUCKET: MAX_FILES_ONE_BUCKET
};
