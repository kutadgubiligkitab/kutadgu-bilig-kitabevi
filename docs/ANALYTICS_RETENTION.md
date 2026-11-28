# 12-month retention for website search and visit analytics (Stages 139 and 140)

**Status (2026-11-28 UTC): APPLIED to production; the first real scheduled run succeeded** (details in "Production deployment and verification record" at the end). Owner decision 2026-11-28: the website's search and visit analytics records are kept for **12 calendar months**, then deleted. The PRs (#357 Stage 139, #358 Stage 140) are unmerged drafts; the SQL was applied from their reviewed heads.

Files: `STAGE139_ANALYTICS_RETENTION.sql` (functions + run log), `STAGE139_ANALYTICS_RETENTION_SCHEDULE.sql` (pg_cron job), `STAGE139_ANALYTICS_RETENTION_ROLLBACK.sql`, `scripts/analytics-retention-postgres-tests.mjs` (`npm run test:analytics-retention`).

## Tables and dependencies (read-only inspection of production, 2026-11-28)

| Table | Holds | Expiry column | Rows then / oldest |
|---|---|---|---|
| `public.analytics_events` | search text, `visitor_id`, `session_id`, `country`, page/cart events | `created_at` | 35,261 / 2026-08-27 |
| `private.analytics_visit_receipts` | `visitor_id`, `country` (visit dedupe) | `counted_at`; if NULL, deleted with its `analytics_events` row (`event_id`) | 2,646 / 2026-10-06 |
| `private.analytics_visit_gate` | `visitor_id` (3-hour dedupe) | `last_counted_at` | 1,647 |
| `private.analytics_verified_receipts` | `visitor_id`, `country` (verified visits) | `counted_at` (Stage 139); `created_at` / `retention_expires_at` (Stage 140) | 2,256 / 2026-10-16 |
| `private.analytics_verified_gate` | `visitor_id` | `last_counted_at` | 210 |
| `private.analytics_action_attestations` | `visitor_id`, `event_id` | `attested_at` | 3,023 / 2026-10-17 |

Dependencies found: no foreign keys touch these tables; no view or materialized view reads them; `analytics_events` has only INSERT triggers (book engagement, page-visit counting, country sanitising) and no DELETE trigger; the storefront reads none of them; the admin functions that read them (`get_kutadgu_analytics`, `get_kutadgu_searches`, `get_kutadgu_zero_searches`, visit/country history and report functions) already cap windows at 365 days. **Consequence:** admin history older than 12 months disappears by design.

**Deliberately NOT touched** (asserted by the tests): orders, members and `auth` accounts, books and catalog, moderation reports and restrictions, `public.member_last_visit` (account-linked, a different purpose), the private counters/signals/proofs (no personal data), the history-snapshot tables (event ids only), every other table.

## Behaviour
* Cutoff = run time minus **12 calendar months in UTC** (`2028-02-29` becomes `2027-02-28`; independent of the session time zone). A record **at** the cutoff is deleted; one microsecond newer is kept.
* `public.purge_expired_analytics(p_now, p_limit = 5000)` deletes at most `p_limit` expired rows **per table**, oldest first, in one transaction; a failure rolls the whole call back and the next hourly call repeats it. Arguments are validated (limit 1 to 20000). Not callable by `anon`, `authenticated` or `service_role`.
* Events and their undated visit receipts are deleted in the same batch, so no receipt is orphaned.
* Failure visibility: `cron.job_run_details` (failed runs); `private.analytics_retention_runs` (one row per successful run: cutoff, deleted, remaining, undatable; kept 90 days); `public.admin_analytics_retention_status()` for administrators with AAL2 (`overdue` = no successful run in 3 hours, or any event more than 3 hours past expiry).
* Schedule: hourly at minute 41 UTC (`analytics-retention`). Capacity 5000 events per hour against about 400 events per day.

## Tests (`npm run test:analytics-retention`; real PostgreSQL 16, isolated local cluster; `pg_cron` replaced by a stub with the same `schedule`/`unschedule` surface)
Nine Stage 139 groups, all passing: exact boundary on six tables; calendar arithmetic in three time zones including leap day; bounded batches (10/10/5), repeated runs, newer rows preserved; undated receipts; invalid arguments change nothing; an injected mid-run failure rolls back everything and the next run succeeds; API roles cannot run the purge or read the run log, status is admin+AAL2; the function references only the approved tables; scheduling is idempotent, rollback unschedules/drops and is repeat-safe. Mutation checks (`<=` to `<`, 12 months to 365 days) make the suite fail. Stage 140 adds its own nine groups (below).

## Limitations (not hidden)
1. Stage 139 alone never deletes `private.analytics_verified_receipts` rows with `counted_at` NULL (1,770 of 2,256 at the time); Stage 140 (below) gives them an explicit deadline.
2. Nothing is older than 12 months before 2027-08-27, so a production run cannot delete before then; an early scheduled run proves the job runs, not deletion on production data (that is proven by the isolated tests only).
3. Tests use stubs for pg_cron/auth/RLS; CI does not run the PostgreSQL suites (they need PostgreSQL binaries).
4. Admin history older than 12 months disappears by design. Deletion is permanent.

## Rollback
`STAGE139_ANALYTICS_RETENTION_ROLLBACK.sql` unschedules the job and drops the functions and run log; it does not restore deleted rows. Roll back Stage 140 first. Stop only the job: `select cron.unschedule('analytics-retention');`.

## Policy wording
The public policy text lives in PR #353 (`privacy.html`, section 7). It currently says the records are kept 12 months and then deleted automatically, and that some technical records are deleted 12 months after the last visit. That statement is only accurate after the first scheduled run; this document records that run below. Native-speaker read of the Uyghur text is still advisable.



## Stage 140 — expiry for the undated verified-visit receipts (APPLIED 2026-11-28 22:01:11 UTC; depends on Stage 139)

Files: `STAGE140_VERIFIED_RECEIPT_EXPIRY.sql`, `STAGE140_VERIFIED_RECEIPT_EXPIRY_ROLLBACK.sql`, `scripts/verified-receipt-expiry-postgres-tests.mjs` (run by `npm run test:analytics-retention` together with the Stage 139 suite).

**How the rows arise** (`STAGE125_VERIFIED_VISITS.sql`, `kutadgu_accept_verified_visit`): insert-only, one row per `event_id`; a visit inside the 3-hour gate is stored as `counted = false` with `counted_at` and `country` forced to NULL by the table's own CHECK. They are never updated or deleted by existing code. No counter, country total or history window reads an uncounted row (all filter `counted AND counted_at ...`); they only make a replayed event id idempotent.

**What Stage 140 does**
* Adds nullable `created_at` and `retention_expires_at`; nothing is rewritten and no default is applied to existing rows.
* **New rows:** `created_at` defaults to the insert time (default added after the backfill), tested through the real accept function.
* **Existing rows:** `created_at` stays **NULL: their real creation time is unknown and the migration date is never recorded as a creation date.** Only rows with no `counted_at` get `retention_expires_at` = application time + 12 calendar months (UTC), stored explicitly. Counted legacy rows keep ageing by their real `counted_at`.
* **No silent extension:** a trigger refuses any UPDATE that changes either column; repeat visits create separate rows and never touch an old one; re-applying the file moves no deadline; a CHECK forbids a row with no way to expire.
* The purge deletes a verified receipt when `created_at <= cutoff`, or `counted_at <= cutoff`, or `retention_expires_at <= run time` (all "at or before"). The run report now shows `undatable_remaining` (should be 0).

**Deployment order (as performed on 2026-11-28; the PRs are still unmerged):** (1) review/merge PR #357 (Stage 139); (2) apply `STAGE139_ANALYTICS_RETENTION.sql`; (3) review this PR; (4) apply `STAGE140_VERIFIED_RECEIPT_EXPIRY.sql` (refuses to run without Stage 139, changes nothing if it refuses); (5) only then apply `STAGE139_ANALYTICS_RETENTION_SCHEDULE.sql`; (6) verify a real scheduled run. Applying 140 before 139, or scheduling before 140, is not supported. **Record the application date: the legacy deadline is that date + 12 months, and the policy wording needs it.**

**Rollback limits:** `STAGE140_VERIFIED_RECEIPT_EXPIRY_ROLLBACK.sql` restores the Stage 139 purge byte-for-byte (a test checks the embedded copy), then drops the trigger, the constraint and both columns. **The stored deadlines and created_at values are lost with the columns** (the rows return to "never deleted"); re-applying later sets fresh deadlines from the new application date; rows already deleted are not restored. Roll back Stage 140 before Stage 139.

**Effects on counters (checked):** no counted visit, country total, history window or snapshot changes: tests compare counted rows inside the retention window before and after the deadline run (identical). **One unavoidable change:** once an uncounted receipt is deleted, replaying that exact old event id would be accepted as a new event (demonstrated in the tests). Event ids are random UUIDs and only fresh events are ingested, so this is theoretical.

**Other behaviour to know:** the visit gates (`analytics_visit_gate`, `analytics_verified_gate`) are updated on each counted visit (`last_counted_at`), so a gate row of an active visitor lives until 12 months after that visitor's last counted visit, not 12 months after first sight. That is a rolling rule, not a fixed creation date; the wording below says so. `private.analytics_visit_receipts` already ages with its event and needs no change.

**Tests (all passing, real PostgreSQL 16 isolated cluster):** (1) migration leaves creation time unknown and sets the explicit deadline, counted rows untouched; (2) re-applying moves nothing; (3) new rows are timestamped by the real accept function, repeats/updates cannot change the retention fields, an unexpirable row is refused; (4) exact boundaries: deadline (1 µs before kept, at deleted), `created_at` cutoff, `counted_at` cutoff; (5) bounded repeated runs, newer rows kept, unrelated tables identical; (6) counters unchanged and the replay change demonstrated; (7) refuses without Stage 139; (8) rollback restores the Stage 139 purge exactly; (9) applying deletes nothing and schedules nothing. Mutation checks (deadline `<=`→`<`, trigger on the wrong event, no default) each make the suite fail.

**Limitations of Stage 140:** pg_cron/auth/RLS are stubs in the tests; the real production run cannot delete anything before the first expiry (about 2027-08-27 for events; the legacy deadline falls 12 months after the application date); `analytics_verified_receipts` privileges were not changed.

### Updated proposed wording B (transitional rule). Replaces wording B above. Publish only after Stage 139 + 140 are applied and a real scheduled run is verified. `[DATE]` = the Stage 140 application date; `[DEADLINE]` = that date + 12 months. Native-speaker read required.

Türkçe: *Bu kayıtlar, oluşturulmalarından itibaren 12 takvim ayı sonra otomatik olarak silinir (temizlik saatte bir çalışır). Bazı ziyaret sayım kayıtlarının (tekrarlanan ziyaretlerin tutulduğu teknik kayıtlar) ilk oluşturulma zamanı [DATE] tarihinden önce tutulmadığı için bilinmemektedir; bu eski kayıtlar gerçek oluşturulma tarihlerine göre değil, [DEADLINE] tarihinde silinecek şekilde ayarlanmıştır. Bu tarihten sonra oluşan kayıtların zamanı tutulur ve 12 ay sonra silinir. Bir ziyaretçi kimliği, ziyaretin tekrarlanmasıyla yeni kayıt doğurur; mevcut kaydın süresi uzamaz. Ziyaret sınırlama kaydı ise ziyaretçinin son sayılan ziyaretinden 12 ay sonra silinir. Ziyaretçi kimliğiniz bizde yalnızca rastgele bir koddur; kayıtlarınızı bulabilmemiz için talebinizle birlikte bu kodu bildirmeniz gerekir. Tarayıcı verilerinizi temizlediğinizde yeni bir kimlik oluşur.*

Uyghur: *بۇ خاتىرىلەر قۇرۇلغان ۋاقتىدىن باشلاپ 12 كالېندار ئېيى ئۆتكەندە ئاپتوماتىك ئۆچۈرۈلىدۇ (تازىلاش ھەر سائەتتە بىر قېتىم ئىشلەيدۇ). زىيارەت ساناشقا ئائىت بەزى خاتىرىلەرنىڭ (تەكرارلانغان زىيارەتلەر ساقلانغان تېخنىكىلىق خاتىرىلەر) دەسلەپكى قۇرۇلغان ۋاقتى [DATE] دىن بۇرۇن خاتىرىلەنمىگەچكە نامەلۇم؛ بۇ كونا خاتىرىلەر ھەقىقىي قۇرۇلغان ۋاقتىغا ئەمەس، [DEADLINE] دە ئۆچۈرۈلىدىغان قىلىپ بېكىتىلگەن. بۇ كۈندىن كېيىنكى خاتىرىلەرنىڭ ۋاقتى خاتىرىلىنىدۇ ھەمدە 12 ئايدىن كېيىن ئۆچۈرۈلىدۇ. زىيارەتنىڭ تەكرارلىنىشى يېڭى خاتىرە پەيدا قىلىدۇ؛ بار خاتىرىنىڭ مۇددىتى ئۇزارمايدۇ. زىيارەت چەكلەش خاتىرىسى بولسا زىيارەتچىنىڭ ئەڭ ئاخىرقى ساناقتىكى زىيارىتىدىن 12 ئاي كېيىن ئۆچۈرۈلىدۇ. زىيارەتچى نومۇرىڭىز بىزدە پەقەت ئىختىيارى كود بولغاچقا، خاتىرىلىرىڭىزنى تېپىش ئۈچۈن تەلىپىڭىز بىلەن بىللە بۇ كودنى بىلدۈرۈشىڭىز كېرەك. توركۆرگۈ سانلىق مەلۇماتىنى تازىلىسىڭىز يېڭى نومۇر ھاسىل بولىدۇ.*

(This version no longer says that some records are outside the cleanup; with Stage 140 they are covered by the stated transitional deadline. If Stage 140 is NOT applied, keep wording B's earlier last sentence about uncovered records.)

## Production deployment and verification record (2026-11-28 UTC)
* Applied from the PR heads (not merged): Stage 139 `20261128220010` (PR #357 head `808abf0`), Stage 140 `20261128220111` at **22:01:11 UTC** (PR #358 head `4437c8f`), schedule `20261128220128` (job `analytics-retention`, jobid 2, `41 * * * *`, active).
* **First real scheduled run: `cron.job_run_details` runid 12, `succeeded`, 22:41:00.294 to 22:41:00.550 UTC, "1 row".** `private.analytics_retention_runs` id 1: cutoff 2025-11-28 22:41:00 UTC, batch limit 5000, deleted 0 in every table, remaining expired 0 in every table, `undatable_remaining` 0 (every verified receipt now has a way to expire). Nothing was backdated or deleted to demonstrate expiry; nothing is old enough to delete (oldest event 2026-08-27).
* Deadlines: all 1,770 uncounted verified receipts carry `retention_expires_at` = 2027-11-28 22:01:11.136021 UTC; none has a `created_at`; no counted row has a deadline.
* Permissions: `anon`, `authenticated`, `service_role` cannot run the purge; a non-admin cannot read the status function; the run log is unreadable by API roles (tested in a rolled-back transaction).
* Preservation: orders, books, accounts, reports, `member_last_visit` and visit counters are byte-identical to the pre-apply baseline (digests compared); event, receipt, gate and attestation counts unchanged apart from 2 new live events.
* Not demonstrated on production data: actual deletion of an expired row (proven only by the isolated tests); the administrator `overdue` flag was not read as an administrator (derived: last run within 3 hours, no expired event).
