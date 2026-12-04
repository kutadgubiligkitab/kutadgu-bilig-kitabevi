# Free reading: admin and backend integration (Stage 141)

Status: **code and migrations prepared for review. Nothing here has been applied to production, deployed, or run against live
Supabase / Cloudflare / R2.** Section 10 lists exactly what remains.

## 1. Flow

```
admin (book editor "ھەقسىز ئوقۇش" panel, or the "ھەقسىز ئوقۇش" section)
  ├─ RPC reading_admin_*  (Supabase, admin + AAL2)         editions, versions, permission, publish, hide
  └─ /api/reading/upload/*  (Worker, forwards the admin JWT) 8 MiB multipart parts straight into the PRIVATE bucket
                                          │ complete -> job queued
GitHub Actions "reading-prepare" (tools/reading-prepare)
  claims a job (token-gated RPC) -> downloads the PDF -> poppler/Pillow -> page images -> uploads -> read-back verify -> reading_runner_complete
                                          │ version = prepared (+ verified_at)
admin previews (staff-only Worker route), confirms permission, publishes (one atomic pointer switch)
                                          │
app:  GET /api/reading/editions · /editions/<key> · /asset/<key>/<version>/<pageId>/<fit|zoom>.webp   (public, gated per request)
```

## 2. Files

| Area | Files |
|---|---|
| Database | `STAGE141_FREE_READING.sql`, `STAGE141_FREE_READING_ROLLBACK.sql`, `scripts/stage141-isolated-postgres.sh`, `scripts/stage141-isolated-assertions.sql` |
| Worker | `cloudflare/reading-api.js`, route in `cloudflare/preview-dispatch.js`, `scripts/reading-api-tests.js` |
| Runner | `tools/reading-prepare/{prepare,runner,local_runner}.py`, `test_prepare.py`, `test_runner.py`, `requirements.txt`, `.github/workflows/reading-prepare.yml` |
| Admin | `kutadgu-reading-admin-core.js`, `admin-reading.js`, edits to `admin.html`, `admin.js`, `admin.css`, `scripts/reading-admin-tests.js` |
| Local E2E | `scripts/reading-e2e.js`, `scripts/reading-e2e-stack.sh`, `scripts/reading-local-server.js`, `docs/reading-e2e/*` |
| Mobile (other repo) | `lib/reading/source.ts` (`createRemoteSource`), `annotations.ts` (`reconcile`), `useReadingRecord.ts` |

## 3. Database and access

New tables only (`public.books` is not altered): `reading_editions`, `reading_versions`, `reading_pages`, `reading_uploads`,
`reading_upload_parts`, `reading_permissions`, `reading_jobs`, `reading_runner_tokens`, `reading_events`.

* Every table has RLS enabled **and forced**, no policies, and all privileges revoked from `anon`, `authenticated`, `service_role`.
  They cannot be read or written through PostgREST at all (asserted for every table and both roles).
* Everything goes through `SECURITY DEFINER` functions with a pinned `search_path`:
  * `reading_admin_*` (20 functions): require `is_kutadgu_admin()` **and** `aal2` (same rule as `set_member_status`). Book staff are
    excluded (one line, `_reading_require_admin`, if you want to widen it). Granted to `authenticated` only.
  * `reading_runner_*` (claim, heartbeat, complete, fail): gated by a long random token whose **SHA-256** is stored in
    `reading_runner_tokens`. The runner holds no `service_role` key.
  * `reading_public_*` (`editions`, `edition`, `asset`): published editions and approved public fields only (title, author, cover URL,
    book id, page geometry). Source keys, filenames, permission evidence, job data, fingerprints and uploader ids are never selected.
* **Linked metadata** is read live from `books` and only while `submission_status = 'approved'`. A book edit that is pending review
  (including an unreviewed title) is never exposed through reading endpoints; the edition simply disappears until the book is approved
  again (tested: catalog, manifest and page images all withhold). `books.is_active` and `stock` are never read, so publication is
  independent of printed stock and sales visibility (tested with a book at stock 0 and `is_active = false`).
* `books` is referenced `ON DELETE RESTRICT`, so a book that has a reading edition cannot be deleted by accident.
* Publishing requires: version `prepared` **and** `verified_at` set (only the runner can set it, after reading every object back), a
  complete page list, a confirmed permission record, and a resolvable public title. Replacement, rollback and un-hide are the same
  single transaction (`reading_admin_publish`): the edition's `published_version_id` moves and the old one becomes
  `previous_version_id` (kept, still `prepared`, for rollback). Only one unfinished version per edition at a time.
* Rollback of the migration: `STAGE141_FREE_READING_ROLLBACK.sql` (drops only `reading_*` objects; tested: 0 reading objects remain and
  `books` is intact; re-apply works). It is destructive for reading data: export first and delete the R2 prefixes separately.

Apply only by hand, after review, in this order: (1) `STAGE141_FREE_READING.sql` in the Supabase SQL editor (it aborts with a clear
message if prerequisites are missing or if it was already applied), (2) create the runner token (section 8).

## 4. Storage and upload

* The **private** bucket is a new R2 bucket bound as `READING`. It is never routed by `/__r2/` (the existing `COVERS` bucket is publicly
  readable and is not used). Keys: `reading-source/<editionId>/<versionId>.pdf`, `reading-pages/<versionId>/<pageId>.<fit|zoom>.webp`;
  keys are chosen by the database, never by the client.
* Upload is resumable multipart. The R2 binding cannot list parts, so every accepted part (number, etag, size) is recorded in the
  database. The Worker streams `request.body` into `uploadPart` and never buffers a part; it requires `Content-Length` to equal the
  expected part size, and the database re-validates part number and size. `complete` checks the assembled size against the declared
  size and the `%PDF-` signature; a mismatch deletes the object and discards the version. The admin page resumes after a reload when the
  same file is picked again (tested: only the missing part is sent).
* Not provisioned (constraint): the bucket, the `READING` binding and R2 credentials. Without the binding the Worker answers
  `503 reading_storage_unconfigured` for upload, preview and page requests; the catalog endpoints still work.
  The binding is **intentionally not committed** to `wrangler.jsonc` (a deploy with a missing bucket fails). Add after the bucket exists,
  in the top level and in `env.production`:

  ```jsonc
  { "binding": "READING", "bucket_name": "<private bucket name>" }
  ```
  `/api/*` is already in `run_worker_first`, so no other routing change is needed.

## 5. Preparation runner

**Choice: GitHub Actions** (`.github/workflows/reading-prepare.yml`, every 10 minutes plus manual dispatch, exits in seconds when the
queue is empty). A Cloudflare Worker cannot do this job (CPU/memory limits, no poppler); the repository already uses GitHub Actions; no
new server to run. Trade-off: a queued job starts within about 10 minutes (best-effort schedule). A `workflow_dispatch` call from the
Worker after upload would remove that wait but needs a GitHub token secret in the Worker; not added.

What `prepare.py` does and guarantees (all covered by `test_prepare.py`, 13 tests):

* Pages are rendered with `pdftoppm -cropbox` (the default is the MediaBox, which is wrong for scans such as the sample PDF whose MediaBox
  is 891.6 x 595.2 pt while its CropBox is 414.2 x 587.0 pt). `/Rotate` is honoured; the 1 px partial row poppler adds is trimmed.
* Order is source order regardless of thread completion order; any failed page fails the whole job (no holes).
* **Stable page identity** is content-based: each page gets a 64-bit dHash (4% border ignored). A new version is aligned to the previous
  prepared version with an order-preserving LCS on Hamming distance <= 6; matched pages keep their id, new pages get `p<ord>` (suffix
  if that id was ever used in the edition). Recompression or resizing keeps every id; inserting/removing a page changes only that page;
  swapped pages are not blindly matched.
* Images: `fit` 1170 px wide, `zoom` up to 1945 px but never above the scan's own pixel width (from `pdfimages -list`); no zoom image
  when it would not be meaningfully sharper (< 1.15x fit). Greyscale pages: lossy WebP q75 vs lossless, whichever is smaller **among
  those that pass the readability check**; colour pages: lossy q82.
* **Readability is checked, not assumed**: every lossy image is decoded again and compared with the pixels it came from (PSNR >= 34 dB
  and loss of dark "ink" pixels <= 6%); a page that fails is re-encoded losslessly instead.
* Blank detection: grayscale page with < 0.04% dark pixels (a 1.2 pt rule is **not** blank; tested).
* Verification: every written file is re-read (size, decode, dimensions); the runner then re-reads sizes from the bucket after upload.
  `verified` is only true if both pass; unverified results cannot be published.
* Refused up front: not a PDF, encrypted, > 1 GiB, > 5000 pages, absurd page sizes, and PDFs whose cross-reference table had to be rebuilt
  (they can silently lose pages; tested with a truncated file).

Measured on the real 330-page sample (28.5 MB, scanned 1-bit CCITT), 4 worker threads, this container (other jobs were running):

| | |
|---|---|
| time | 165 s |
| peak memory | 1048 MB (Python process; poppler children add little) |
| output | 77.7 MB total: fit 50.6 MB (153 KB/page), zoom 27.0 MB (82 KB/page), 659 images |
| encode modes | fit: lossy; zoom: 328 lossless, 1 fallback; 1 blank page |
| readability | min lossy PSNR 36.1 dB; max ink loss 2.0% (floor 6%); 1 image fell back to lossless |

Limits and dependencies: poppler-utils (`pdftoppm`, `pdfinfo`, `pdfimages`), Python 3.12+, Pillow, numpy, boto3 (job mode only). Workflow
`timeout-minutes: 90`; per-poppler-call timeout 180 s; a runner that dies leaves an expired 15-minute lease and the job is re-queued
(max 3 attempts). Free disk is checked (needs 1 GiB + 10x source). GitHub-hosted runner CPU/RAM/disk depend on the plan; the measured
1 GB peak is well inside any standard runner. **Not validated here: a real GitHub-hosted run** (no access).

## 6. Delivery, unpublishing, caches

Random paths are not the access control. Every page image is authorised on **each request** by `reading_public_asset`, which returns a
storage key only if the edition is `published`, the version is the published one (or the single previous one, for at most 1 hour after it
was superseded, so a reader mid-page is not cut off) and the underlying book is still approved. Hidden editions serve nothing, for
any version. Unknown ids / unprepared versions return 404 identically (no existence oracle).

What a hide does and does not do:

| Layer | After hide |
|---|---|
| Catalog and manifest endpoints | 404 / empty on the next request. They send `Cache-Control: public, max-age=60`, so a browser or proxy may show a stale copy for up to 60 s |
| Page images at the Worker | refused after the per-isolate decision memo expires: **at most 10 s** (a deliberate, tested bound to avoid one RPC per image) |
| Page images already on a device | cannot be revoked. Images are `private, max-age=300` (no shared/CDN caching), so a device may re-show a page it already loaded for up to 5 minutes, and anything the app or OS has stored or a user captured stays. This is stated in the app docs too |
| Staff | can still preview any prepared version (separate authenticated route) |
| Data | nothing is deleted; un-hide = publish the same version again |

Replacing: `v2` is invisible to the public until the switch; the switch is one transaction; `v1` keeps serving for the 1-hour grace and
stays prepared for rollback (rollback to `v1` and forward again are tested). The app opens an edition under its manifest `version`; the
app-side `reconcile()` keeps annotations on unchanged page ids and archives the rest (restored on rollback).

## 7. Admin

* Book editor: new section "ھەقسىز ئوقۇش" (existing approved books only; hidden for new and pending books). "Add free reading" creates the
  edition; title/author/cover are taken from the book, nothing is typed again.
* Section "ھەقسىز ئوقۇش": list of editions (status, published version, latest preparation status, permission), open any, and a
  separate "digital-only" form (own title/author/cover URL).
* Panel: upload with progress and stop, resume hint after an interruption, preparation status (auto-refresh every 5 s), failure
  message in Uyghur with the technical text folded, retry/discard, preview (authenticated blob fetch, page navigation), permission
  record (rights holder, basis, note, confirmation), publish / replace / roll back / hide, version list with "live" and "rollback"
  tags, event history. A prepared version's publish button is disabled with the reasons until all blockers are cleared.

## 8. Provisioning checklist (all external; none done)

1. R2: create the private bucket (no public access, no custom domain); optional lifecycle rule to abort incomplete multipart uploads.
2. R2 API token with object read/write on that bucket only (for the runner).
3. `wrangler.jsonc`: add the `READING` binding (section 4), deploy to **preview first**.
4. Supabase: apply `STAGE141_FREE_READING.sql` (manual), then create the runner token:
   `openssl rand -hex 32` and
   `insert into public.reading_runner_tokens (label, token_sha256) values ('github-actions', encode(sha256(convert_to('<token>','UTF8')),'hex'));`
5. GitHub repository secrets: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `READING_RUNNER_TOKEN`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
   `R2_SECRET_ACCESS_KEY`, `READING_BUCKET`. Without the token/bucket secrets the workflow stops immediately.
6. Rights: decide the wording/policy for the permission record before real titles are published.

## 9. Local verification (what was actually run)

Real components: PostgreSQL 16 with the migration, PostgREST 14.5, the production Worker code, the admin reading UI in Chromium, the
preparation runner, and a real 330-page scanned PDF (72-page excerpt for the end-to-end run; the full book for the measurements).
Stand-ins: the private bucket is a directory; no live service was contacted.

| Check | Evidence |
|---|---|
| Migration applies; re-apply refused; rollback leaves 0 reading objects and `books` intact; re-apply works | `scripts/stage141-isolated-postgres.sh` |
| No direct table access for anon/authenticated (9 tables); anon / non-admin / admin-without-AAL2 refused; bad runner tokens refused | same, + `reading-e2e.js` |
| Interrupted upload, resume, abort; size/part validation | assertions + e2e (only the missing part is re-sent) |
| Partial/failed preparation leaves no page rows; unverified/unpermitted/incomplete never publishable | assertions + e2e |
| Attach PDF -> prepare -> preview -> publish -> catalog -> manifest -> pages -> replace -> rollback -> hide | `scripts/reading-e2e.js` (14 checks) |
| Linked metadata updates; unapproved edit not exposed; stock/visibility independence; digital-only | e2e |
| Private-field exposure (public bodies scanned) | e2e + `reading-api-tests.js` |
| Hidden edition access (catalog, manifest, both versions' pages) | e2e (after the 10 s memo) |
| Stable page ids across versions; annotations kept/archived/restored | e2e (ids) + mobile `reading-tests.mjs` (contract test on the Worker-produced manifests) |
| Worker, admin logic, runner, runner job loop unit tests | `reading-api-tests.js`, `reading-admin-tests.js`, `python -m unittest` (20 tests) |

Screenshots: `docs/reading-e2e/01..12`. Pre-existing failures in this repo (verified identical on the base commit before these changes):
`cloudflare-preview-tests.js` (needs `node_modules/wrangler`), `admin-navigation-tests.js` (stale cache-pin assertions),
`admin-book-staff-tests.js`, `admin-submissions-tests.js`, `admin-save-guard-tests.js`.

## 10. Not verified / remaining dependencies

* Not applied to production: the migration. Not provisioned: R2 bucket, `READING` binding, R2 credentials, runner token, GitHub secrets.
* Not run live: a real Supabase project (Supabase Auth AAL2 tokens, real RLS defaults on `books`), the real R2 binding (multipart API
  semantics, `Content-Length` handling on large parts, 100 MB request-body limits per plan), a real GitHub-hosted runner, the deployed
  Worker with the actual route table.
* Not verified on a device: the native app reading real editions over the network (iOS/Android), background flush on a real OS
  lifecycle (verified in the react-native-web harness via visibility events), image cache behaviour on device. No EAS/native build was started.
* Product decisions left open: whether book staff (not only admins) may manage reading; purge policy for objects of discarded or old
  versions (nothing deletes them automatically); wording of the permission/rights record; per-title page/zoom size budget (77.7 MB for
  the sample is the measured baseline).
