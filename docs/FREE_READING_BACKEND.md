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
  readable and is not used). Keys: `reading-source/<editionId>/<versionId>.pdf`, `reading-pages/<versionId>/a<attempt>/<pageId>.<fit|zoom>.webp` (the attempt namespace keeps a late runner from touching a newer attempt's objects);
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
  when it would not be meaningfully sharper (< 1.15x fit). **Each size is rendered by poppler at its own width** (the `fit` image is not
  resampled from the `zoom` image; see 5.1). Greyscale pages with few tones (<= 32 distinct levels: anything made from a 1-bit scan) are
  stored **lossless**; lossy WebP q75 is only tried for many-tone pages and is used only if it passes the readability check and is
  smaller; colour pages: lossy WebP q82.
* **Readability is checked, not assumed**: every lossy image is decoded again and compared with the pixels it came from (PSNR >= 34 dB
  and loss of dark "ink" pixels <= 6%); a page that fails is re-encoded losslessly instead.
* Blank detection: grayscale page with < 0.04% dark pixels (a 1.2 pt rule is **not** blank; tested).
* Verification: every written file is re-read (size, decode, dimensions); the runner then re-reads sizes from the bucket after upload.
  `verified` is only true if both pass; unverified results cannot be published.
* Refused up front: not a PDF, encrypted, > 1 GiB, > 5000 pages, absurd page sizes, and PDFs whose cross-reference table had to be rebuilt
  (they can silently lose pages; tested with a truncated file).

Measured on the real 330-page sample (28.5 MB, scanned 1-bit CCITT), 4 worker threads, this container (other jobs ran at times):

| | before (Stage 141 first cut) | after (this change) |
|---|---|---|
| time | 163 s | 107 s |
| output | 77.7 MB: fit 50.6 MB (153 KB/page), zoom 27.0 MB (82 KB/page) | **49.1 MB: fit 22.1 MB (67 KB/page), zoom 27.0 MB (82 KB/page)** |
| encode modes (659 images) | 330 lossy, 328 lossless, 1 fallback | 655 lossless, 2 lossy (the colour cover), 2 lossless-fallback (pages 3 and 330, which carry a continuous-tone element) |
| blank pages | 1 | 1 |
| readability of the lossy images | min PSNR 36.1 dB, max ink loss 2.0% | only the cover is lossy: PSNR 38.6 / 42.4 dB, ink loss 0.04% / 0.01%; every other image is bit-exact |

### 5.1 Size regression investigation (77.7 MB vs the earlier 49.2 MB)

Same source PDF in every run: SHA-256 `f32377ce76b7df49b2af99ccd62cf6587aefbf0d90d31ac0b4b3f8ef733128b0`, 28,531,382 bytes, 330 pages
(A5, 420.9 x 595.3 pt; the cover has a 414.2 x 587.0 pt CropBox inside a 891.6 x 595.2 pt MediaBox). 329 pages are 1-bit CCITT G4 scans
at 354 ppi (325 at 1945 x 2811 px; four at 1858-1890 px wide); page 1 is an RGB JPEG cover (3715 x 2480 px with a soft mask).

* **Cause**: the first cut rendered each page once at zoom width and produced the fit image with a Lanczos downscale. Poppler's own
  reduction of a 1-bit scan yields 5-7 grey levels; the Lanczos result has all 256 (ringing around every stroke), which WebP lossless
  compresses about 3.8x worse (10 sample pages: 2,965 KB vs 775 KB). The old lossy q75 pass made the Lanczos images smaller than their
  lossless form, but still more than twice the size of the exact render, and it softened strokes.
* **It is not caused by greyscale**: the zoom images are greyscale too (identical bytes before and after: 27,047,924) and are the smaller
  set per page. Fit images were larger than zoom images only because of the resampling; after the fix fit (67 KB/page) is smaller than
  zoom (82 KB/page), as expected.
* **Is 1-bit better?** Thresholding the fit render to 1 bit is 58% smaller still (329 KB vs 775 KB on the 10 pages) but turns every
  antialiased edge into a staircase and thickens specks (see `docs/reading-size/page100_crop_comparison.png`, 4x zoom); rejected: it does
  not preserve the Uyghur dots and fine strokes.
* **Encoder settings, same 10 pages** (`docs/reading-size/results.json`): lossless is the smallest *and* exact at both widths (1170: 775 KB;
  1945: 1,077 KB); lossy q60/75/85/92 are 1,635 / 1,787 / 2,191 / 2,597 KB (1170) and keep only 61-66% of the small marks (dots, diacritics,
  scan specks) at 1170 px; lossless method 6 saves nothing and is 15x slower. AVIF q60 (earlier experiment) saved < 3% on a lossless-WebP
  baseline and is not supported by every client, so it is not used.
* **Result**: 49.14 MB for the whole book (fit 22.10 + zoom 27.05), within 0.1% of the earlier 49.2 MB set (22.1 + 27.07), and 36.7% below the
  first cut. No size budget is imposed on the combined image set.
* Guard: `test_prepare.test_bilevel_scan_fit_is_rendered_directly_and_stays_small` fails with the old behaviour (220 tones) and passes now.

Representative page-100 comparison at 4x zoom (old / new / rejected 1-bit): `docs/reading-size/page100_crop_comparison.png`.

Limits and dependencies: poppler-utils (`pdftoppm`, `pdfinfo`, `pdfimages`), Python 3.12+, Pillow, numpy, boto3 (job mode only). Workflow
`timeout-minutes: 90`; per-poppler-call timeout 180 s; a runner that dies leaves an expired 15-minute lease and the job is re-queued
(max 3 attempts). Free disk is checked (needs 1 GiB + 10x source). Peak memory and runner limits: see 5.3. **Not validated here: a real
GitHub-hosted run** (no access).

### 5.2 Retention (conservative; dry run first)

Nothing is deleted automatically. `tools/reading-prepare/retention.py` (workflow `reading-retention.yml`, **manual only**) first prints a
plan, then deletes exactly that plan only when given its hash:

    python3 retention.py                                   # dry run: counts and a plan hash, deletes nothing
    python3 retention.py --report plan.json --verbose      # locally: every candidate and orphan (never in CI: the repository is public)
    python3 retention.py --apply --plan-sha <hash>         # recomputes the plan; refuses if it differs from the reviewed one

**Never deleted**: the published version and the rollback (previous) version of any edition (hidden ones too); any version with an upload or
preparation in progress (status or queued/running job); anything touched within the **24 h delivery grace** (a floor the caller cannot lower:
the database enforces it); any object still referenced by a retained version (the database returns only keys no other version references);
objects younger than the orphan age; keys outside `reading-pages/` and `reading-source/`; the newest prepared-but-unpublished candidate.
A plan that classifies more than 25% of the bucket (and > 20 objects) as orphaned, or finds an empty database for a non-empty bucket,
is **blocked**, not executed. `--max-objects` (default 5000) caps a run.

**Proposed retention periods** (arguments override them; adjust before the first real run):

| What | Kept for |
|---|---|
| published version, rollback version, in-progress work | indefinitely |
| delivery grace after any replacement or change | at least 24 h (hard floor; real caches: page images `max-age=300`, manifests 60 s, an open reader session) |
| page images of a replaced / abandoned version | **30 days** after it was superseded, then purged (the version row stays; status `purged`; cannot be published) |
| original PDF of a replaced version | **180 days** (it is the master for re-preparing; a purged version with its PDF can be prepared again) |
| original PDF of a failed / discarded upload | 30 days |
| unreferenced objects (interrupted preparations, old attempts) | 7 days |

Mechanics: the database functions `reading_runner_retention_snapshot` (read-only) and `reading_runner_retention_purge` (per version; re-checks
every protection in one transaction, refuses with 55006 otherwise, idempotent, returns the keys that may go). Page images of a purged version
are removed from the bucket by the tool after the database has accepted the purge; objects that could not be deleted are picked up as orphans
after 7 days. Tests: `test_retention.py` (18), assertions section 14, and `reading-e2e.js` check K (real PostgREST + filesystem bucket: dry run
deletes nothing, a wrong hash is refused, a reviewed apply removes only the 45-day-old superseded version's objects and a 30-day orphan).
The R2 lifecycle rule "abort incomplete multipart uploads after 7 days" (checklist) covers upload parts that never reach the database.

### 5.3 Runner readiness

Verified locally against a real PostgreSQL (assertions 11, 13, 14 and the concurrency step of `stage141-isolated-postgres.sh`):

* **Claiming**: `FOR UPDATE SKIP LOCKED`; 8 psql sessions released together by an advisory-lock barrier claimed 3 queued jobs: 3 distinct
  jobs, none twice. Mutation check: removing the row lock makes the same test fail (the same job claimed three times).
* **Dead runner**: an expired 15-minute lease fails the job and queues the next attempt (max 3), after which the version becomes `failed`
  for an admin to retry; after 3 dead runners racing again, 3 attempt-2 jobs and no duplicates.
* **Late ("zombie") runner**: `complete` and `fail` for a job that was already re-assigned are refused ("Job is not running"); the runner
  logs that and exits normally. Objects are now written under `reading-pages/<version>/a<attempt>/`, so a zombie can only delete its own
  attempt's objects. If the completion call's reply is lost the runner **does not delete** what it uploaded (the commit may have happened).
* **Retries**: retryable failures (upload error, size mismatch, verification) are re-queued up to 3 attempts; a bad/corrupt PDF is permanent.
* **Token**: stored as SHA-256 only; >= 32 characters; deactivating the row refuses `claim`, `pending`, snapshot and purge at once; not printed
  by the runner (tests assert no secret in logs/errors); the workflow passes secrets only through `env:` and sends the token on stdin; the
  runner holds no `service_role` key. Rotate: generate a new token locally, insert **its SHA-256** (`printf %s "$T" | sha256sum`, so the token
  never enters a SQL console), update the GitHub secret, then set the old row `active=false`.
* **Idle cost**: `reading_runner_pending(token)` lets the workflow stop before checkout/apt/pip when nothing is claimable.
* **Concurrency in CI**: `reading-prepare` (production) runs three slots, `reading-prepare-slot-1..3`, so up to three books are
  prepared at once on GitHub-hosted runners. A waiting book goes to one job only (`FOR UPDATE SKIP LOCKED`) and each attempt
  writes under its own version and attempt folder. Retention is manual, keeps versions in progress and recent objects, and keeps
  the group `reading-bucket`.
* **Double pages**: with the admin choice «قوش بەتلەرنى ئايرىش» (`prep_params.splitPages`, STAGE167) every landscape page
  is cut in the middle and its left half becomes the book page, padded with white to A5 where it has another shape
  (`split.py`; `admin-reading-split.js` holds the same rule for the preview). Nothing is compared or trimmed. Stage 176:
  «landscape» means wider than 1.1 times the height, so a square children's page (also one scanned a little wide) is one
  page and is never cut; a wide picture book that is one page per sheet is uploaded with the choice unticked. The old
  `prep_report.split.review` list is no longer written or shown.
* **Cover crop** (digital editions only; `admin-reading-crop.js`): the admin page renders the framed part of the cover page
  from the PDF (longest side 1600px), uploads it as `book-covers/reading-crop/p<page>s<split>-<file>-<id>.jpg` and saves its
  address as the edition's `cover_url`, which wins over the generated cover. The preparer and the pages are unchanged. A
  public edition's cover is never changed by an upload, shop books keep their shop picture, and share pages treat a cropped
  cover like a generated one (not shown).
* **Shop-book link** (Stage 170; `admin-reading-link.js`): a reading book of kind `digital` may carry one shop book in
  `reading_editions.book_id`, set or removed only by `reading_admin_link_book` (admin with the second factor; it changes
  nothing else). The public list then gives that `bookId` while the shop book is approved, so the print-copy line follows
  the usual stock rule. The app shows the shop book's title, author, cover and description for a linked reading book. The
  admin offers the link after a new shop book or set is saved (same title after spelling variants are folded; never
  without a press) and on the reading book's row. A linked shop book cannot be deleted until it is unlinked. Editions of
  kind `book` were made from a shop book and keep it. Rollback: `STAGE170_READING_LINK_SHOP_BOOK_ROLLBACK.sql`.

Repository and GitHub Actions facts (checked through the GitHub API where possible):

* `kutadgubiligkitab/kutadgu-bilig-kitabevi` is **public**, owned by a **user account** (not an organisation), default branch `main`; Actions is
  enabled (three workflows listed; `Deploy production (manual)` ran successfully on 2026-12-03 and already uses `actions/checkout@v4` and
  `actions/setup-python@v5`).
* Public repository: GitHub-hosted standard runners are free with no minute quota (4 vCPU / 16 GB RAM / 14 GB SSD per GitHub's documentation;
  not verified for this account). **If the repository ever became private** the 10-minute schedule would use >= 144 billed minutes a day
  (>= 4,300 a month) against a 2,000-minute free allowance, so the schedule would have to become hourly or be replaced by a dispatch from the Worker.
* **Public logs**: anyone can read the run logs. The runner logs only counts, job/version UUIDs and exception class names; retention logs
  aggregates only and the workflow uploads no artifact. Never add titles, file names or keys to these logs.
* Scheduled workflows run **only from the default branch** (`main`): nothing runs until the workflow file is merged. GitHub drops or delays
  schedule runs under load, the minimum interval is 5 minutes, and a schedule in a public repository is **disabled after 60 days without
  repository activity** (re-enable by hand; this repository is active). Expect a job to start within roughly 10-25 minutes.
* Memory: peak about **1.0 GB above idle** for the full 330-page book (system-wide sampling, 4 threads, poppler included), far below the
  16 GB runner. Time 109 s.
* Expected usage: idle tick ~15-25 s (config check + the one RPC); a 330-page book ~107 s of preparation measured on 4 cores plus ~60 s of
  setup, so about 3-4 minutes per book; at most 3 jobs per run, 90-minute timeout.
* **Not verifiable from here**: the account-level Actions policy (the "Actions permissions" endpoint is not reachable through this
  session's proxy), whether schedule events are enabled, the secrets that exist, the runner's actual resources, and the first real scheduled start.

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

Access is **admin-only with AAL2** for this first release: every `reading_admin_*` function starts with `_reading_require_admin()`
(`is_kutadgu_admin()` + `aal2`). Book-staff members are *not* admins and are refused (assertion 12 uses an active book-staff user).
Letting book staff manage reading later is a one-function change; it is not done.

* Book editor: new section "ھەقسىز ئوقۇش" (existing approved books only; hidden for new and pending books). "Add free reading" creates the
  edition; title/author/cover are taken from the book, nothing is typed again.
* Section "ھەقسىز ئوقۇش": list of editions (status, published version, latest preparation status, permission), open any, and a
  separate "digital-only" form (own title/author/cover URL).
* Panel: upload with progress and stop, resume hint after an interruption, preparation status (auto-refresh every 5 s), failure
  message in Uyghur with the technical text folded, retry/discard, preview (authenticated blob fetch, page navigation), permission
  record (rights holder, basis, note, confirmation; bases: own right, licensed, written letter, **oral permission, supplied by the author,
  supplied by the publisher**, public domain; the note documents it and **no signed document or upload is required**), publish / replace / roll back / hide, version list with "live" and "rollback"
  tags, event history. A prepared version's publish button is disabled with the reasons until all blockers are cleared.

## 8. Preview setup checklist (all external; nothing below has been done)

**Decision needed first: the Worker's `SUPABASE_ORIGIN` is a constant (`cloudflare/security-headers.js:3`), so preview and production use the
same Supabase project.** Applying Stage 141 for preview is therefore a change to the production database. It is additive (9 new `reading_*`
tables with RLS and no policies, 36 functions, no change to `books`) and has `STAGE141_FREE_READING_ROLLBACK.sql`. Choose: (A) apply it to the
shared project with explicit approval, or (B) create a Supabase branch and point a preview-only origin override at it (needs a code change).

1. **R2 bucket**: `kutadgu-reading-preview`, private (no public access, no custom domain, not routed by `/__r2/`). Lifecycle rule: abort
   incomplete multipart uploads after 7 days. Do not add other lifecycle rules (retention is done by the guarded tool).
2. **R2 API token**: Object Read & Write, scoped to that bucket only. Save Access Key ID / Secret / Account ID directly into the GitHub secrets.
3. **Worker binding** in `wrangler.jsonc` (top level for preview; `env.production` later): `r2_buckets: [{ "binding": "READING", "bucket_name": "kutadgu-reading-preview" }]`.
   Deploy to preview only.
4. **Migration** (after the decision above): apply `STAGE141_FREE_READING.sql` once. Check: 9 tables `reading_*` with `relrowsecurity`,
   no grants to `anon`/`authenticated` on tables, `reading_public_editions()` returns `[]`.
5. **Runner token**: `T=$(openssl rand -hex 32)`; keep it in a shell variable only; insert `printf %s "$T" | sha256sum` into
   `public.reading_runner_tokens (label, token_sha256)`; put `$T` into the `READING_RUNNER_TOKEN` secret; never paste it in chat/SQL consoles.
6. **GitHub secrets** (names only): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `READING_RUNNER_TOKEN`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
   `R2_SECRET_ACCESS_KEY`, `READING_SOURCE_BUCKET` (uploaded PDFs), `READING_OUTPUT_BUCKET` (page images, the bucket production serves).
   Without the token or a bucket the workflow stops at once. `READING_BUCKET` still works for the preview workflow only.
7. **Workflows on `main`**: `reading-prepare.yml` runs on `workflow_dispatch` (the production Worker calls it right after an upload is queued)
   and on a 10-minute schedule as a backup. Each run drains the queue (at most 25 jobs or one hour). `reading-retention.yml` (manual only).
   **Worker secret** `READING_WORKFLOW_TOKEN` (production Worker only): a fine-grained GitHub token for this repository only, with
   `Actions: write`. Without it the production Worker does not dispatch and the schedule is the only trigger.
8. **Rights**: no signed document is required; admins record the basis (own right, licensed, written letter, oral permission, supplied by author,
   supplied by publisher, public domain) with a note.

Verification, in order: (a) admin with AAL2 opens a book, attaches the PDF (resume works after interrupting); (b) dispatch `reading-prepare`;
the version becomes "prepared"; (c) admin preview shows pages, the public manifest still 404s; (d) record permission, publish; (e) anon
catalog lists the edition, an anon page request returns the image with `private` caching; (f) a non-admin and an admin without AAL2 are
refused; (g) hide: catalog, manifest and page URLs stop within the 10 s memo; (h) dispatch `reading-retention` with `apply=false`; read the
aggregate plan; apply only with its `plan_sha` after review.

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
| Attach PDF -> prepare -> preview -> publish -> catalog -> manifest -> pages -> replace -> rollback -> hide | `scripts/reading-e2e.js` (15 checks) |
| Linked metadata updates; unapproved edit not exposed; stock/visibility independence; digital-only | e2e |
| Private-field exposure (public bodies scanned) | e2e + `reading-api-tests.js` |
| Hidden edition access (catalog, manifest, both versions' pages) | e2e (after the 10 s memo) |
| Stable page ids across versions; annotations kept/archived/restored | e2e (ids) + mobile `reading-tests.mjs` (contract test on the Worker-produced manifests) |
| Worker, admin logic, runner, runner job loop unit tests | `reading-api-tests.js`, `reading-admin-tests.js`, `python -m unittest` (46 tests: prepare, runner, retention) |

Screenshots: `docs/reading-e2e/01..13`.

### 9.1 Existing test failures: baseline versus feature

Reproduce: `NODE_MODULES=<dir with npm ci --ignore-scripts> scripts/reading-baseline-compare.sh 128ef75` (runs each `test:unit` command on a
detached worktree of the base commit and on the working tree, then lists differences).

Result for the whole chain: 78 commands pass on both, **66 fail identically on both** (about 3 for a missing browser executable, 48
assertion failures from stale expectations, 15 crashes without a FAIL line), 3 are new and pass, **0 differ**. The five reported failures:

| Test | Cause | Base | Feature |
|---|---|---|---|
| `cloudflare-preview-tests.js` | `node_modules/wrangler` not installed; after `npm ci --ignore-scripts` it passes 19/19 | fails | fails (passes 19/19 with deps, both trees) |
| `admin-navigation-tests.js` | stale cache-pin version assertions | fails | fails identically |
| `admin-book-staff-tests.js` | stale `ADMIN_SECTIONS` regex | fails | fails identically (feature adds only the allowlist for the new SQL files) |
| `admin-submissions-tests.js` | stale section assertions | fails | fails identically |
| `admin-save-guard-tests.js` | regex expects `if(saveInFlight)return` | fails | fails identically |

Failures **introduced** by the feature were found and fixed: 14 guard tests plus the cover-image guard failed only because the feature adds
SQL files and screenshots; those scripts now allowlist them (`Stage 141` files, `docs/reading-(e2e|size)/`). The unrelated baseline failures
above were deliberately **not** repaired.

## 10. Not verified / remaining dependencies

* Not applied to production: the migration. Not provisioned: R2 bucket, `READING` binding, R2 credentials, runner token, GitHub secrets.
* Not run live: a real Supabase project (Supabase Auth AAL2 tokens, real RLS defaults on `books`), the real R2 binding (multipart API
  semantics, `Content-Length` handling on large parts, 100 MB request-body limits per plan), a real GitHub-hosted runner, the deployed
  Worker with the actual route table.
* Not verified on a device: the native app reading real editions over the network (iOS/Android), background flush on a real OS
  lifecycle (verified in the react-native-web harness via visibility events), image cache behaviour on device. No EAS/native build was started.
* Product decisions left open: whether book staff (not only admins) may manage reading; the retention periods in 5.2 (proposed, not yet approved); wording of the permission/rights record; no combined size budget is imposed (the 49.1 MB full-book set is the measured baseline).

## 11. Preview provisioning log (2026-12-04)

Applied (target: Supabase project `fxlojnqwyojqjskfggmh`, Cloudflare account `2659a7f4…`):

* Migration `stage141_free_reading` applied (9 tables, 36 functions). The applied text equals `STAGE141_FREE_READING.sql` except for SQL comments;
  the 36 function bodies were compared with a local application of the file (comments and whitespace ignored): identical. File SHA-256 at review:
  `4ba78d13…304e4a`; rollback `34359d93…bb27be`.
* Existing-object fingerprint before and after (policies 106, triggers 20, public non-reading functions 177, table/function grants, columns 323,
  tables 45): all hashes identical. Row counts unchanged (books 709, orders 9).
* Private R2 bucket `kutadgu-reading-preview` (r2.dev disabled, no custom domain), lifecycle rule `abort-incomplete-multipart-7d`.
* `READING` binding added to the top-level (preview) block of `wrangler.jsonc` only. Worker version `866897f8-9483-4185-b7b4-db0ae459dfe7` of
  `kutadgu-cloudflare-preview` was uploaded **without being deployed**: the shared preview's active deployment `28a872c7` is unchanged. Static
  assets of that version are the ones already deployed (`keep_assets`): the new admin UI files are not part of it.
* Isolation: published editions are returned by `reading_public_editions()` of the shared database, but nothing links to them. The production
  Worker has no `/api/reading` route (404 before and after) and no `READING` binding, so neither the website nor production serves a page image;
  the preview test edition is a digital-only edition (no `books` row, so no storefront book page, search result or cart line can reference it) and
  is hidden again at the end of each test.

## 12. Stage 142: preview/public audience separation (applied 2026-12-04)

Problem: all Workers share one Supabase project, so a published edition was visible to anonymous production reads regardless of Worker or title.

Design (`STAGE142_READING_AUDIENCE.sql`, rollback `STAGE142_READING_AUDIENCE_ROLLBACK.sql`):
- `reading_editions.audience text NOT NULL DEFAULT 'preview' CHECK (audience IN ('preview','public'))`. Fail-safe default; the Stage 141 tables held no rows, so no existing data changed.
- `reading_public_editions/_edition/_asset` return only `audience = 'public'`.
- `reading_preview_editions/_edition/_asset(p_key, ...)` return only `audience = 'preview'` and only when `_reading_preview_ok(p_key)` matches a SHA-256 in `reading_preview_keys` (RLS forced, no API grants). The Worker holding `READING_PREVIEW_KEY` uses this path; the production Worker has no key and cannot reach it.
- `reading_admin_set_audience` (AAL2 admin) refuses changes while an edition is published; promotion is unpublish, set audience, publish.

Live apply: migration `stage142_reading_audience`. Non-reading objects unchanged (policy/trigger/function/grant hashes equal to baseline; books 709, orders 9). Live anonymous probe in a rolled-back transaction: public list/manifest/asset for a published preview edition returned `[]`/null; a wrong preview key returned `[]`/null; the correct key returned the edition and asset.

## 13. Isolated preview Worker provisioning (2026-12-04)

- Runner token hash stored in `reading_runner_tokens` (label `github-preview`, active). Raw token never seen by Claude.
- Workflow `reading-preview-deploy` (run 47334958815, commit `7d501a9`) deployed Worker `kutadgu-reading-preview`; all steps succeeded.
- `READING_PREVIEW_KEY` generated locally, set as a Worker secret via the Cloudflare API (HTTP 201), SHA-256 stored in `reading_preview_keys` (label `preview-worker`). The key value was never printed or committed.
- Worker checks: `/api/reading/editions` returns `[]` (no editions exist), unknown edition 404, admin assets served including the audience control.

## 14. First live preparation (2026-12-04)

- Edition `dg-e3714900e5` (digital, audience `preview`, unpublished). Source 28,531,382 bytes, 330 pages.
- Run 1 failed: the `R2_ACCESS_KEY_ID` secret carried a trailing newline, so the signed header was invalid. Runner now trims credentials and scrubs SigV4 headers from stored errors (`8d05522`); the stored error text (versions, jobs, events) was redacted.
- Run 47336754869 succeeded: version v1 `prepared`, verified, 330 pages (1 blank), no problems; fit 22,096,186 B + zoom 27,047,924 B = 49,144,110 B (1.72x the source); lossy PSNR min 38.59.
- Isolation before publishing (anon key): `reading_public_editions` `[]`, `reading_public_edition` null, wrong preview key `[]`, admin RPC 401, `reading_preview_keys` and `reading_editions` tables 401; preview Worker list `[]`, manifest/edition 404.
- AAL simulation (SQL claims, rolled back): admin AAL1 refused (AAL2 required); non-admin AAL2 refused (Admin permission required); admin AAL2 allowed.

## 15. Stage 143 and 144 (2026-12-04)

- Stage 143 (applied): `reading_admin_publish_confirmed` - confirm the rights and publish in one transaction; only the confirming admin and time are recorded.
- Stage 144 (`STAGE144_READING_SUBMIT_FLOW.sql`, rollback `..._ROLLBACK.sql`; applied live as migration `stage144_reading_submit_flow`): `publish_intent_at/_by`
  and an idempotent `client_key` on `reading_editions`; `reading_admin_submit` (AAL2 admin: finds or creates the edition, links an existing book by id or creates a
  digital-only one, records the confirmation, stores the intent; `p_publish_ready` completes an already prepared version without re-upload);
  `reading_runner_complete` publishes the newest version after a *verified* preparation when the intent is set (any refusal is logged and leaves it unpublished);
  `reading_admin_progress/queue/pending_jobs/cancel_publish`; a digital-only edition without a cover uses page 1 of its published version. Non-reading objects
  unchanged (function hash equal before/after); `anon` has no execute on any new function; audience untouched (all editions `preview`).
- Worker `POST /api/reading/prepare` (AAL2 admin only, throttled, no-op when no job is queued) commits the trigger file using `READING_DISPATCH_TOKEN`.
- Admin: `admin-reading-flow.js` (form, explicit matching, one submit, status, queue with a secondary menu). The old per-edition panel remains as maintenance.
- Tests: `scripts/reading-e2e-submit.js` (11 checks), `scripts/reading-e2e.js` (16), `scripts/stage144-isolated-assertions.sql`, `scripts/reading-api-tests.js`.

## 16. Stage 145 and the two-section admin (2026-12-05)

- The reading admin page now renders exactly two things from one module (`admin-reading-flow.js`): the compact upload form and the compact list of existing
  books (cover, title, author, one status chip, and «يوشۇرۇش» / «كۆرسىتىش», or «قايتا سىناش» only after a failure). The old panels (all-editions table, edition
  editor, version cards, permission-detail form, audience/advanced controls, history, maintenance menu) and their code and CSS were removed; backend functions remain.
- `STAGE145_READING_BOOKS_LIST.sql` (applied live as `stage145_reading_books_list`): `reading_admin_books()` (every edition, one-line progress shape) and
  `reading_admin_show(edition, confirm)` (confirms when still missing - admin + time only - and publishes via `_reading_publish_core`; no upload, version or job).
- A digital-only edition is identified by title + author, so a corrected PDF becomes a new version of the same edition instead of a duplicate.
- Replace/rollback/audience/retention remain backend operations, covered by `scripts/reading-e2e.js` (15 checks); the form/list flows by `scripts/reading-e2e-submit.js` (12).

## Adding a book (owner steps)
* In the admin page: کىتابلار → «ھەقسىز ئوقۇش». Four steps: choose the PDF, choose the pages, check title and author, send.
* **Pages** (`admin-reading-pages.js`, pdf.js 4.10.38 in `vendor/pdfjs/`): thumbnails in the browser; the PDF is not changed. Left-out page numbers and the chosen cover page are stored with `reading_admin_set_prep_params` (Stage 154) while the version is still `uploading`; `prepare.py` skips them and numbers the book's pages 1..n.
* **Hidden until published**: a new book is prepared for the `preview` audience; «ئېلان قىلىش» publishes it. For a book that is already public the publish intent is withdrawn before the upload, so the old version stays visible until the owner publishes the new one.
* **Progress** (Stage 155): the runner reports pages done with `reading_runner_progress`; the admin reads them with `reading_admin_job_progress`.
* **Buckets**: production currently binds both `READING` and `READING_SOURCE` to `kutadgu-reading-production` (`READING_SAME_BUCKET` = "true"). The two-bucket description in other sections is the design, not the current production setup.
* **Starting preparation at once** needs the Worker secret `READING_WORKFLOW_TOKEN` (fine-grained GitHub token, this repository, Actions: read and write). Without it the scheduled workflow picks the job up, which can take hours.

## Signed page URLs (no watermark)
* **Storage is Cloudflare R2, not Supabase Storage.** The `READING` bucket is private and only the Worker reads it; there is no Supabase bucket or bucket policy, so no Supabase migration is involved. The "signed URL" requirement is met in the Worker.
* `cloudflare/reading-api.js`: manifests carry `?exp=<unix>&sig=<hex>` on every page URL (one HMAC-SHA256 over `editionId/version/exp`, 600 s, secret `READING_URL_SECRET`, at least 32 characters). `/asset/...` requires a valid, unexpired signature for that edition + version (403 `url_expired` otherwise) and still checks publication on every request. Signed manifests are `private, no-store`. **Without the secret the Worker serves unsigned URLs exactly as before**; set it with `wrangler secret put READING_URL_SECRET` (or the Cloudflare dashboard) on the preview Worker first, then production. Staff upload / preparation paths are unchanged (they write to R2 through the binding and the runner's S3 credentials).
* `tools/reading-prepare/prepare.py`: page images (fit and zoom) and the generated cover carry no watermark; what readers see is the page itself. Editions prepared before this change still carry the old watermark in their stored images until they are prepared again from the admin reading section; nothing is rewritten automatically.

* **Generated cover (Stage 146, `STAGE146_READING_GENERATED_COVER.sql`).** `prepare.py` makes `cover.webp` (480 px wide, lossy WebP, no watermark) from page 1, or from the first non-blank page when page 1 is blank. The runner uploads it with the page images and verifies it; `reading_runner_complete` stores it in `reading_versions.cover_key` under the version prefix. An edition's cover is, in order: its explicit cover (book `image_url`, digital `cover_url`), the generated cover, and for digital editions the first page as before. The list and manifest return `/api/reading/asset/<edition>/<version>/cover/cover.webp`, signed like the page images when `READING_URL_SECRET` is set (covers from the first-page fallback are signed too now). Existing versions have no `cover_key` until they are prepared again. The Stage 146 SQL has not been applied to any database; only a parser check ran here (no Postgres locally).

## 17. Batch 1: lock, notice, reader counts (2026-12-14)

- Production Worker `ea8e6cd7-d4e5-433e-8f46-2046676ea020` (deploy run `49644464434`, pin `a564842`), replacing `c84837e5-ca5d-4a97-abc8-3086a30b9481` (deploy run `49396951127`, pin `71a16e2`). Rollback target: `c84837e5-ca5d-4a97-abc8-3086a30b9481`.
- `STAGE149_READING_BATCH1.sql` applied to the production database. Verified read-only: 4 `locked*` columns on `reading_editions`, 5 new functions, `dg-e52331f985` listed with `locked: false`. Rollback file `STAGE149_READING_BATCH1_ROLLBACK.sql` not run.
- A locked edition is listed with `locked: true`. Its manifest and page windows return 423 `edition_locked`, its page images are refused by the asset functions, and its cover stays served.
- Reader counts are stored as one hash per edition, hashed session and UTC day in `private.reading_view_sessions`; `public.reading_view_stats` keeps the total. `readerCount` appears in the public list only above 50.
- `GET /api/reading/notice` serves the admin notice from its own endpoint and never adds fields to the editions list.

## Stage 175: book requests, offline reading, reading time of a page

* **Book requests**: members send a title (and optionally an author) from the app (`reading_request_add`, five a day). The admin's
  «كىتاب تەلەپلىرى» block (`admin-reading-requests.js`) lists them grouped by spelling, most asked first. Closing one as added
  notifies everyone who asked.
* **Offline reading**: `GET /api/reading/download/:edition` (sizes) and `POST …/pages` (signed links, 20 pages a call) take the
  member's own token. At most three different books a day (Istanbul day); a book downloaded before never counts again. Both rules
  live in the database (`reading_download_pages`).
* **Reading position**: `reading_progress_sync` takes the time the page was read, so the newest place wins.
* Undo: `STAGE175_REQUESTS_OFFLINE_REMINDER_ROLLBACK.sql`.
