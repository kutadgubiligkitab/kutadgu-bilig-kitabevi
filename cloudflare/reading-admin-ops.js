"use strict";
// Admin publish and delete for free-reading editions. Runs only on the production Worker, which has the preview bucket bound as
// READING_SOURCE (copy from there) and the production bucket as READING (copy to there). Every database step is an RPC that
// runs with the admin's own token, so the database enforces the Admin role and AAL2 (see _reading_require_admin).
//
// Publish, in order. Stop at the first failure; the preview copy is never deleted unless the public copy is verified:
//   1. read the edition; it must be a preview edition (or already public, for a retry)
//   2. copy every page and cover object of its published version from the preview bucket to the production bucket
//      (an object already there with the same size is skipped, so a retry is safe)
//   3. verify: every source object exists in production with the same size
//   4. mark the edition public (reading_admin_change_audience)
//   5. verify: the public edition list now includes it; if not, put it back to preview and stop
//   6. delete the preview copy of that version (only now)
// Delete (preview editions only): refuse a public edition, remove the database row first, then the preview files of its versions.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Never touched by these operations, whatever its audience says.
const PROTECTED_EDITION_KEYS = ["dg-e52331f985"];
// One request handles up to this many files. A larger edition must be done in a separate, reviewed change.
const MAX_FILES = 1500;
const DELETE_BATCH = 500;

function pagesPrefix(versionId) {
  return "reading-pages/" + versionId + "/";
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

function fail(code, stage, extra) {
  return Object.assign({ ok: false, code: code, stage: stage || "" }, extra || {});
}

function sizeMap(list) {
  const m = new Map();
  for (const o of list) m.set(o.key, o.size);
  return m;
}

/** Compares source and target listings. Returns the missing or wrong-size keys (empty when everything matches). */
function missingFrom(sourceList, targetList) {
  const target = sizeMap(targetList);
  const bad = [];
  for (const o of sourceList) {
    if (!target.has(o.key) || target.get(o.key) !== o.size) bad.push(o.key);
  }
  return bad;
}

async function copyObject(source, target, key) {
  const obj = await source.get(key);
  if (!obj) throw new Error("source_missing");
  const bytes = await obj.arrayBuffer();
  await target.put(key, bytes, { httpMetadata: { contentType: "image/webp" } });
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

async function readEdition(deps, editionId) {
  const r = await deps.rpc("reading_admin_get", { p_edition_id: editionId });
  if (!r.ok) {
    const code = r.status === 401 || r.status === 403 ? "forbidden" : r.status === 404 ? "not_found" : "backend_error";
    return { error: fail(code, "read") };
  }
  const e = r.body && r.body.edition;
  if (!e) return { error: fail("not_found", "read") };
  return { edition: e };
}

async function verifyPublicListing(deps, editionKey) {
  const r = await deps.publicRpc("reading_public_editions", {});
  if (!r.ok || !Array.isArray(r.body)) return false;
  return r.body.some(function (i) { return i && i.editionId === editionKey; });
}

/**
 * Publish one preview edition. Idempotent: a retry after any stage finishes the remaining steps.
 * deps: { rpc(name,args) as the admin, publicRpc(name,args) anonymous, source, target, log? }
 */
async function publishEdition(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const read = await readEdition(deps, editionId);
  if (read.error) return read.error;
  const e = read.edition;
  if (e.audience !== "preview" && e.audience !== "public") return fail("unexpected_audience", "read");
  const versionId = e.publishedVersionId;
  if (!versionId) return fail("no_published_version", "read");
  if (e.status !== "published") return fail("not_published", "read");

  const prefix = pagesPrefix(versionId);
  const source = await listAll(deps.source, prefix);
  if (source.length === 0 && e.audience === "preview") return fail("no_source_pages", "copy");
  if (source.length > MAX_FILES) return fail("too_many_files", "copy", { files: source.length });

  if (e.audience === "preview") {
    const have = await listAll(deps.target, prefix);
    const haveSizes = sizeMap(have);
    for (const o of source) {
      if (haveSizes.get(o.key) === o.size) continue;
      try {
        await copyObject(deps.source, deps.target, o.key);
      } catch (err) {
        logOutcome(deps, "publish", editionId, "failed", "copy");
        return fail("copy_failed", "copy");
      }
    }
    const after = await listAll(deps.target, prefix);
    const bad = missingFrom(source, after);
    if (bad.length) {
      logOutcome(deps, "publish", editionId, "failed", "copy_verify");
      return fail("copy_verify_failed", "verify_copy", { missing: bad.length });
    }

    const changed = await deps.rpc("reading_admin_change_audience", { p_edition_id: editionId, p_audience: "public" });
    if (!changed.ok) {
      logOutcome(deps, "publish", editionId, "failed", "mark_public");
      return fail("mark_public_failed", "mark_public");
    }

    const listed = await verifyPublicListing(deps, e.editionKey);
    if (!listed) {
      await deps.rpc("reading_admin_change_audience", { p_edition_id: editionId, p_audience: "preview" });
      logOutcome(deps, "publish", editionId, "rolled_back", "public_verify");
      return fail("public_verify_failed", "verify_public");
    }
  } else {
    const have = await listAll(deps.target, prefix);
    const bad = missingFrom(source, have);
    if (bad.length) return fail("already_public_but_copy_incomplete", "verify_copy", { missing: bad.length });
  }

  // The edition is public and verified at this point; a cleanup problem is reported as a warning, not as a failed publish.
  let left = source;
  try {
    await deleteKeys(deps.source, source.map(function (o) { return o.key; }));
    left = await listAll(deps.source, prefix);
  } catch (err) {
    logOutcome(deps, "publish", editionId, "ok", "preview_cleanup_error");
    return { ok: true, status: "published", editionId: editionId, files: source.length, warning: "preview_cleanup_incomplete" };
  }
  logOutcome(deps, "publish", editionId, "ok", "files " + source.length);
  if (left.length) return { ok: true, status: "published", editionId: editionId, files: source.length, warning: "preview_cleanup_incomplete" };
  return { ok: true, status: "published", editionId: editionId, files: source.length };
}

/** Delete one PREVIEW edition: database row first, then its preview files. A public edition is always refused. */
async function deletePreviewEdition(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const read = await readEdition(deps, editionId);
  if (read.error) return read.error;
  const e = read.edition;
  if (e.audience === "public" || PROTECTED_EDITION_KEYS.indexOf(e.editionKey) !== -1) {
    logOutcome(deps, "delete", editionId, "refused", "public");
    return fail("public_edition_protected", "read", { status: 403 });
  }
  if (e.audience !== "preview") return fail("unexpected_audience", "read");

  const r = await deps.rpc("reading_admin_delete_preview_edition", { p_edition_id: editionId });
  if (!r.ok) {
    logOutcome(deps, "delete", editionId, "failed", "db");
    return fail("delete_failed", "db");
  }
  const versionIds = (r.body && Array.isArray(r.body.versionIds)) ? r.body.versionIds : [];
  let files = 0;
  for (const vid of versionIds) {
    const prefix = pagesPrefix(vid);
    let left = [];
    try {
      const list = await listAll(deps.source, prefix);
      files += list.length;
      await deleteKeys(deps.source, list.map(function (o) { return o.key; }));
      left = await listAll(deps.source, prefix);
    } catch (err) {
      left = [{ key: prefix }];
    }
    if (left.length) {
      logOutcome(deps, "delete", editionId, "partial", "files_left");
      return fail("storage_cleanup_incomplete", "storage", { versionIds: versionIds });
    }
  }
  logOutcome(deps, "delete", editionId, "ok", "files " + files);
  return { ok: true, status: "deleted", editionId: editionId, files: files };
}

/**
 * Dry run of publish: reads the edition and lists what publish would copy and delete. Writes nothing: no copy, no delete,
 * no audience change, no row change. The only call is the read-only reading_admin_get.
 */
async function planPublish(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const read = await readEdition(deps, editionId);
  if (read.error) return read.error;
  const e = read.edition;
  if (e.audience !== "preview" && e.audience !== "public") return fail("unexpected_audience", "read");
  if (!e.publishedVersionId) return fail("no_published_version", "read");
  if (e.status !== "published") return fail("not_published", "read");
  const prefix = pagesPrefix(e.publishedVersionId);
  const source = await listAll(deps.source, prefix);
  const target = await listAll(deps.target, prefix);
  const targetSizes = sizeMap(target);
  const toCopy = source.filter(function (o) { return targetSizes.get(o.key) !== o.size; }).map(function (o) { return o.key; });
  const pending = e.audience === "preview";
  if (pending && source.length === 0) return fail("no_source_pages", "copy");
  if (source.length > MAX_FILES) return fail("too_many_files", "copy", { files: source.length });
  return {
    ok: true, dryRun: true, status: "would_publish", editionId: editionId,
    audience: e.audience, markPublic: pending,
    wouldCopy: toCopy.length, wouldSkip: source.length - toCopy.length,
    wouldDeleteFromPreview: pending ? source.length : 0,
    files: source.length
  };
}

/**
 * Dry run of delete: refuses what delete would refuse and lists the preview files of the published version. The database
 * row and any other version's files are not listed here, because finding them needs the delete call itself.
 */
async function planDelete(editionId, deps) {
  if (!UUID_RE.test(String(editionId || ""))) return fail("invalid_request", "input");
  const read = await readEdition(deps, editionId);
  if (read.error) return read.error;
  const e = read.edition;
  if (e.audience === "public" || PROTECTED_EDITION_KEYS.indexOf(e.editionKey) !== -1) {
    return fail("public_edition_protected", "read", { status: 403 });
  }
  if (e.audience !== "preview") return fail("unexpected_audience", "read");
  const files = e.publishedVersionId ? (await listAll(deps.source, pagesPrefix(e.publishedVersionId))).length : 0;
  return { ok: true, dryRun: true, status: "would_delete", editionId: editionId, audience: e.audience, filesOfPublishedVersion: files };
}

module.exports = {
  publishEdition: publishEdition,
  deletePreviewEdition: deletePreviewEdition,
  planPublish: planPublish,
  planDelete: planDelete,
  pagesPrefix: pagesPrefix,
  missingFrom: missingFrom,
  PROTECTED_EDITION_KEYS: PROTECTED_EDITION_KEYS,
  MAX_FILES: MAX_FILES
};
