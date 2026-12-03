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


## Production deployment and verification record (2026-11-28 UTC)
* Applied from the PR heads (not merged): Stage 139 `20261128220010` (PR #357 head `808abf0`), Stage 140 `20261128220111` at **22:01:11 UTC** (PR #358 head `4437c8f`), schedule `20261128220128` (job `analytics-retention`, jobid 2, `41 * * * *`, active).
* **First real scheduled run: `cron.job_run_details` runid 12, `succeeded`, 22:41:00.294 to 22:41:00.550 UTC, "1 row".** `private.analytics_retention_runs` id 1: cutoff 2025-11-28 22:41:00 UTC, batch limit 5000, deleted 0 in every table, remaining expired 0 in every table, `undatable_remaining` 0 (every verified receipt now has a way to expire). Nothing was backdated or deleted to demonstrate expiry; nothing is old enough to delete (oldest event 2026-08-27).
* Deadlines: all 1,770 uncounted verified receipts carry `retention_expires_at` = 2027-11-28 22:01:11.136021 UTC; none has a `created_at`; no counted row has a deadline.
* Permissions: `anon`, `authenticated`, `service_role` cannot run the purge; a non-admin cannot read the status function; the run log is unreadable by API roles (tested in a rolled-back transaction).
* Preservation: orders, books, accounts, reports, `member_last_visit` and visit counters are byte-identical to the pre-apply baseline (digests compared); event, receipt, gate and attestation counts unchanged apart from 2 new live events.
* Not demonstrated on production data: actual deletion of an expired row (proven only by the isolated tests); the administrator `overdue` flag was not read as an administrator (derived: last run within 3 hours, no expired event).
