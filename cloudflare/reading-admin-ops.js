"use strict";
// Admin publish and delete for free-reading editions. Runs only on the production Worker, which has the preview bucket bound as
// READING_SOURCE (read, copy from, delete) and the production bucket as READING (copy to). Every database step is an RPC that runs
// with the admin's own token, so the database enforces the Admin role, AAL2 and the protected-edition rules (see STAGE148).
//
// Publish, in order. Stop at the first failure. The preview copy is deleted only after the public copy is verified.
//   1. read the edition; it must be published, preview (or already public, for a retry)
//   2. read the expected file list from the database (every page, zoom image and the cover) for the published version
//   3. check every expected file exists in the preview bucket
//   4. reading_publish_begin: starts or resumes the persisted publish job (writes no storage)
//   5. preview only: copy the expected files that are missing or the wrong checksum; verify every one in production storage
//      (already public: verify production storage again, before anything else)
//   6. reading_publish_mark_public: the only route to public; needs a verified job for the same published version
//   7. verify the public edition list includes it; if not, reading_publish_revert, then confirm the edition is preview again
//   8. delete the expected preview files, verify none are left, record the job as done
// Delete (preview editions only): refuse a public or protected edition; the database writes a cleanup tombstone and deletes the row;
// then the preview files of its versions are removed. If file cleanup fails, the tombstone keeps the version ids for a retry.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Never changed or deleted by these operations, whatever its audience says.
const PROTECTED_EDITION_KEYS = ["dg-e52331f985"];
// One request handles up to this many files. A larger edition must be done in a separate, reviewed change.
const MAX_FILES = 1500;
const DELETE_BATCH = 500;

// HTTP-style status for each failure code. Anything not listed is a 502 (backend) error.
const CODE_STATUS = {
  invalid_request: 400, forbidden: 403, not_found: 404, public_edition_protected: 403, unexpected_audience: 409,
  not_published: 409, no_published_version: 409, no_source_pages: 409, source_incomplete: 409, too_many_files: 409,
  state_changed: 409, already_public_but_copy_incomplete: 409, confirmation_required: 400
};

function pagesPrefix(versionId) {
  return "reading-pages/" + versionId + "/";
}

async function listAll(bucket, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix: prefix, cursor: cursor, limit: 1000 });
    for (const o of page.objects || []) out.push({ key: o.key, checksum: String(o.etag || "").toLowerCase() });
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

function checksumMap(list) {
  const m = new Map();
  for (const o of list) m.set(o.key, o.checksum);
  return m;
}

function fail(code, stage, extra) {
  return Object.assign({ ok: false, code: code, stage: stage || "", status: CODE_STATUS[code] || 502 }, extra || {});
}

/** Keys that are missing from the target or have a different checksum. */
function missingFrom(expectedKeys, inventory, targetChecksums) {
  const bad = [];
  for (const k of expectedKeys) {
    if (!targetChecksums.has(k) || targetChecksums.get(k) !== inventory.get(k)) bad.push(k);
  }
  return bad;
}

async function copyObject(source, target, key, checksum) {
  const obj = await source.get(key);
  if (!obj) throw new Error("source_missing");
  const bytes = await obj.arrayBuffer();
  await target.put(key, bytes, { md5: checksum, httpMetadata: { contentType: "image/webp" } });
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

function rpcFailureCode(r) {
  if (r.status === 401 || r.status === 403) return "forbidden";
  if (r.status === 404) return "not_found";
  const dbCode = r.body && typeof r.body.code === "string" ? r.body.code : "";
  if (dbCode === "42501") return "forbidden";
  if (dbCode === "55006") return "state_changed";
  if (dbCode === "P0002") return "not_found";
  return "backend_error";
}

async function readEdition(deps, editionId) {
  const r = await deps.rpc("reading_admin_get", { p_edition_id: editionId });
  if (!r.ok) return { error: fail(rpcFailureCode(r), "read") };
  const e = r.body && r.body.edition;
  if (!e) return { error: fail("not_found", "read") };
  return { edition: e };
}

async function verifyPublicListing(deps, editionKey, version) {
  const r = await deps.publicRpc("reading_public_editions", {});
  if (!r.ok || !Array.isArray(r.body)) return false;
  return r.body.some(function (i) { return i && i.editionId === editionKey && i.version === version; });
}

/**
 * Reads the expected file list for the published version and checks the preview bucket has every file.
 * Read-only: no writes to storage or the database.
 */
async function expectedFiles(deps, edition) {
  const r = await deps.rpc("reading_admin_publish_manifest", { p_version_id: edition.publishedVersionId });
  if (!r.ok || !r.body) return { error: fail(rpcFailureCode(r), "manifest") };
  const prefix = pagesPrefix(edition.publishedVersionId);
  const pageKeys = Array.isArray(r.body.pageKeys) ? r.body.pageKeys : [];
  const keys = [];
  for (const k of pageKeys.concat([r.body.coverKey])) {
    if (typeof k !== "string" || k.indexOf(prefix) !== 0) return { error: fail("source_incomplete", "manifest") };
    if (keys.indexOf(k) === -1) keys.push(k);
  }
  if (keys.length > MAX_FILES) return { error: fail("too_many_files", "manifest", { files: keys.length }) };
  if (pageKeys.length < r.body.pageCount || !pageKeys.length) return { error: fail("source_incomplete", "manifest") };
  const saved = await deps.rpc("reading_publish_inventory", {
    p_edition_id: edition.id, p_version_id: edition.publishedVersionId
  });
  if (!saved.ok) return { error: fail(rpcFailureCode(saved), "inventory") };
  const source = checksumMap(await listAll(deps.source, prefix));
  const inventory = saved.body?.inventory ? new Map(Object.entries(saved.body.inventory)) : source;
  // The page preparation uploads single-part objects. A multipart ETag cannot prove MD5 equality.
  if (keys.some((key) => !/^[a-f0-9]{32}$/.test(inventory.get(key) || ""))) {
    return { error: fail("source_incomplete", "source") };
  }
  const target = checksumMap(await listAll(deps.target, prefix));
  const missing = missingFrom(keys, inventory, target);
  const cleanupKeys = saved.body?.state === "done" ? [] : keys.filter((key) => source.get(key) === inventory.get(key));
  return {
    prefix, keys, version: r.body.version, inventory: new Map(keys.map((key) => [key, inventory.get(key)])),
    missing, cleanupKeys, saved: saved.body, source
  };
}

async function revertAndReport(deps, editionId, jobId, editionKey) {
  const rv = await deps.rpc("reading_publish_revert", { p_job_id: jobId });
  if (!rv.ok) {
    logOutcome(deps, "publish", editionId, "revert_failed", "rpc");
    return fail("revert_unconfirmed", "verify_public", { jobId: jobId });
  }
  const again = await readEdition(deps, editionId);
  if (again.error || again.edition.audience !== "preview") {
    logOutcome(deps, "publish", editionId, "revert_unconfirmed", "audience");
    return fail("revert_unconfirmed", "verify_public", { jobId: jobId });
  }
  logOutcome(deps, "publish", editionId, "rolled_back", "public_verify");
  return fail("public_verify_failed", "verify_public", { jobId: jobId, rolledBack: true });
}

/** Deletes the expected preview files and records the job done. Only called after the public listing was verified. */
async function cleanupPreview(deps, editionId, jobId, plan) {
  let left = plan.keys.length;
  try {
    await deleteKeys(deps.source, plan.cleanupKeys);
    const after = checksumMap(await listAll(deps.source, plan.prefix));
    left = plan.cleanupKeys.filter(function (k) { return after.has(k); }).length;
  } catch (err) {
    left = plan.keys.length;
  }
  if (left) {
    await deps.rpc("reading_publish_record", { p_job_id: jobId, p_state: "cleanup_pending", p_detail: "preview_files_left", p_files: null });
    logOutcome(deps, "publish", editionId, "cleanup_pending", "files_left " + left);
    return { ok: true, status: "published", editionId: editionId, files: plan.keys.length, warning: "preview_cleanup_incomplete", jobId: jobId };
  }
  const done = await deps.rpc("reading_publish_record", { p_job_id: jobId, p_state: "done", p_detail: "", p_files: plan.keys.length });
  if (!done.ok) {
    logOutcome(deps, "publish", editionId, "ok", "done_not_recorded");
    return { ok: true, status: "published", editionId: editionId, files: plan.keys.length, warning: "job_not_recorded", jobId: jobId };
  }
  logOutcome(deps, "publish", editionId, "ok", "files " + plan.keys.length);
  return { ok: true, status: "published", editionId: editionId, files: plan.keys.length, jobId: jobId };
}

/**
 * Publish one edition. Idempotent: a retry resumes the same job, copies only what is missing, and re-verifies before any cleanup.
 * deps: { rpc(name,args) as the admin, publicRpc(name,args) anonymous, source, target, log? }
 */
async function publishEdition(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const read = await readEdition(deps, editionId);
  if (read.error) return read.error;
  const e = read.edition;
  if (PROTECTED_EDITION_KEYS.includes(e.editionKey)) return fail("public_edition_protected", "read");
  if (e.audience !== "preview" && e.audience !== "public") return fail("unexpected_audience", "read");
  if (e.status !== "published") return fail("not_published", "read");
  if (!e.publishedVersionId) return fail("no_published_version", "read");

  const plan = await expectedFiles(deps, e);
  if (plan.error) return plan.error;
  if (e.audience === "preview" && plan.keys.length === 0) return fail("no_source_pages", "copy");

  const begin = await deps.rpc("reading_publish_begin", { p_edition_id: editionId, p_expected_version_id: e.publishedVersionId });
  if (!begin.ok) return fail(rpcFailureCode(begin), "begin");
  const job = begin.body || {};
  const jobId = job.jobId;

  if (job.state === "done") {
    if (plan.missing.length) return fail("already_public_but_copy_incomplete", "verify_copy", { missing: plan.missing.length, jobId });
    if (!(await verifyPublicListing(deps, e.editionKey, plan.version))) return fail("public_verify_failed", "verify_public", { jobId });
    return { ok: true, status: "published", editionId, jobId, files: plan.keys.length };
  }

  const proof = Object.fromEntries(plan.inventory);
  if (job.audience === "preview") {
    try {
      for (const key of plan.missing) {
        if (plan.source.get(key) !== plan.inventory.get(key)) throw new Error("source_checksum_changed");
        await copyObject(deps.source, deps.target, key, plan.inventory.get(key));
      }
    } catch (err) {
      await deps.rpc("reading_publish_record", { p_job_id: jobId, p_state: "failed", p_detail: "copy", p_files: null });
      return fail("copy_failed", "copy", { jobId });
    }
    const after = checksumMap(await listAll(deps.target, plan.prefix));
    if (missingFrom(plan.keys, plan.inventory, after).length) {
      await deps.rpc("reading_publish_record", { p_job_id: jobId, p_state: "failed", p_detail: "copy_verify", p_files: null });
      return fail("copy_verify_failed", "verify_copy", { jobId });
    }
    if (job.state !== "verified") {
      const verified = await deps.rpc("reading_publish_record", { p_job_id: jobId, p_state: "verified", p_detail: "", p_files: plan.keys.length, p_inventory: proof });
      if (!verified.ok) return fail(rpcFailureCode(verified), "record", { jobId });
    }
    const marked = await deps.rpc("reading_publish_mark_public", { p_job_id: jobId });
    if (!marked.ok) return fail("mark_public_failed", "mark_public", { jobId });
  } else {
    if (plan.missing.length) return fail("already_public_but_copy_incomplete", "verify_copy", { missing: plan.missing.length, jobId });
    if (!plan.saved?.inventory) {
      const recorded = await deps.rpc("reading_publish_record", { p_job_id: jobId, p_state: "public", p_detail: "", p_files: plan.keys.length, p_inventory: proof });
      if (!recorded.ok) return fail(rpcFailureCode(recorded), "record", { jobId });
    }
  }

  if (!(await verifyPublicListing(deps, e.editionKey, plan.version))) {
    // Cleanup may already have removed source files. Once authorized, never revert.
    if (job.state === "cleanup_pending" || (job.audience === "public" && !job.promoted)) {
      return fail("public_verify_failed", "verify_public", { jobId });
    }
    return revertAndReport(deps, editionId, jobId, e.editionKey);
  }
  const authorized = await deps.rpc("reading_publish_record", { p_job_id: jobId, p_state: "cleanup_pending", p_detail: "", p_files: null });
  if (!authorized.ok) return fail(rpcFailureCode(authorized), "authorize_cleanup", { jobId });

  return cleanupPreview(deps, editionId, jobId, plan);
}

/** Dry run of publish: writes nothing. Lists exactly what a real publish would do, for the edition as it is now. */
async function planPublish(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const read = await readEdition(deps, editionId);
  if (read.error) return read.error;
  const e = read.edition;
  if (PROTECTED_EDITION_KEYS.includes(e.editionKey)) return fail("public_edition_protected", "read");
  if (e.audience !== "preview" && e.audience !== "public") return fail("unexpected_audience", "read");
  if (e.status !== "published") return fail("not_published", "read");
  if (!e.publishedVersionId) return fail("no_published_version", "read");
  const plan = await expectedFiles(deps, e);
  if (plan.error) return plan.error;
  if (e.audience === "preview" && plan.keys.length === 0) return fail("no_source_pages", "copy");
  if (plan.keys.length > MAX_FILES) return fail("too_many_files", "copy", { files: plan.keys.length });

  const isPreview = e.audience === "preview";
  const copy = isPreview ? plan.missing : [];
  const skip = plan.keys.filter(function (k) { return copy.indexOf(k) === -1; });
  const publicCopyBad = isPreview ? [] : plan.missing;
  const listed = await verifyPublicListing(deps, e.editionKey, plan.version);
  const cleanup = isPreview || (listed && !publicCopyBad.length) ? plan.cleanupKeys : [];
  return {
    ok: true, dryRun: true, status: "would_publish", editionId: editionId, editionKey: e.editionKey,
    audience: e.audience, alreadyPublicRetry: !isPreview,
    markPublic: isPreview,
    publicListedNow: listed,
    counts: {
      expected: plan.keys.length,
      copy: copy.length,
      skip: skip.length,
      productionMissingOrWrong: publicCopyBad.length,
      cleanupFromPreview: cleanup.length
    },
    copyKeys: copy,
    skipKeys: skip,
    cleanupKeys: cleanup,
    files: plan.keys.length,
    writes: 0
  };
}

/** Dry run of delete uses the same SQL plan as the locked delete. */
async function planDelete(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const result = await deps.rpc("reading_delete_plan", { p_edition_id: editionId });
  if (!result.ok || !result.body) {
    const code = rpcFailureCode(result);
    return fail(code === "forbidden" ? "public_edition_protected" : code, "read");
  }
  const plan = result.body;
  const keys = [];
  if (plan.state !== "done") {
    for (const id of plan.versionIds) {
      keys.push(...(await listAll(deps.source, pagesPrefix(id))).map((file) => file.key));
    }
  }
  return {
    ok: true, dryRun: true, status: "would_delete", editionId, editionKey: plan.editionKey,
    versionIds: plan.versionIds, cleanupId: plan.cleanupId, cleanupKeys: keys,
    counts: { cleanupFiles: keys.length }, files: keys.length, writes: 0
  };
}

/** Deletes the preview files of the given versions, then records the cleanup as done. Safe to repeat. */
async function cleanupTombstone(deps, cleanupId, versionIds, editionId) {
  let files = 0;
  let incomplete = false;
  for (const vid of versionIds) {
    const prefix = pagesPrefix(vid);
    try {
      const list = await listAll(deps.source, prefix);
      files += list.length;
      await deleteKeys(deps.source, list.map(function (o) { return o.key; }));
      const left = await listAll(deps.source, prefix);
      if (left.length) incomplete = true;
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

/** Delete one PREVIEW edition. A public or protected edition is always refused, before any write. */
async function deletePreviewEdition(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const read = await readEdition(deps, editionId);
  if (read.error && read.error.code !== "not_found") return read.error;
  if (read.edition && (read.edition.audience === "public" || PROTECTED_EDITION_KEYS.includes(read.edition.editionKey))) {
    return fail("public_edition_protected", "read");
  }
  const r = await deps.rpc("reading_admin_delete_preview_edition", { p_edition_id: editionId });
  if (!r.ok) {
    logOutcome(deps, "delete", editionId, "failed", "db");
    return fail(rpcFailureCode(r), "db");
  }
  const body = r.body || {};
  if (body.state === "done") return { ok: true, status: "already_cleaned", editionId, cleanupId: body.cleanupId, files: 0 };
  const versionIds = Array.isArray(body.versionIds) ? body.versionIds : [];
  return cleanupTombstone(deps, body.cleanupId, versionIds, editionId);
}

/** Retries the file cleanup of a deleted preview edition. Uses the tombstone; the edition row is already gone. */
async function retryStorageCleanup(cleanupId, deps) {
  if (!UUID_RE.test(String(cleanupId || ""))) return fail("invalid_request", "input");
  const g = await deps.rpc("reading_storage_cleanup_get", { p_cleanup_id: cleanupId });
  if (!g.ok || !g.body) return fail(rpcFailureCode(g), "cleanup");
  const c = g.body;
  if (PROTECTED_EDITION_KEYS.indexOf(c.editionKey) !== -1) return fail("public_edition_protected", "cleanup");
  if (c.state === "done") return { ok: true, status: "already_cleaned", cleanupId: cleanupId, files: 0 };
  return cleanupTombstone(deps, cleanupId, Array.isArray(c.versionIds) ? c.versionIds : [], null);
}

module.exports = {
  publishEdition: publishEdition,
  deletePreviewEdition: deletePreviewEdition,
  planPublish: planPublish,
  planDelete: planDelete,
  retryStorageCleanup: retryStorageCleanup,
  pagesPrefix: pagesPrefix,
  missingFrom: missingFrom,
  PROTECTED_EDITION_KEYS: PROTECTED_EDITION_KEYS,
  MAX_FILES: MAX_FILES
};
