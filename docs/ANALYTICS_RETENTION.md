

## Production deployment and verification record (2026-11-28 UTC)
* Applied from the PR heads (not merged): Stage 139 `20261128220010` (PR #357 head `808abf0`), Stage 140 `20261128220111` at **22:01:11 UTC** (PR #358 head `4437c8f`), schedule `20261128220128` (job `analytics-retention`, jobid 2, `41 * * * *`, active).
* **First real scheduled run: `cron.job_run_details` runid 12, `succeeded`, 22:41:00.294 to 22:41:00.550 UTC, "1 row".** `private.analytics_retention_runs` id 1: cutoff 2025-11-28 22:41:00 UTC, batch limit 5000, deleted 0 in every table, remaining expired 0 in every table, `undatable_remaining` 0 (every verified receipt now has a way to expire). Nothing was backdated or deleted to demonstrate expiry; nothing is old enough to delete (oldest event 2026-08-27).
* Deadlines: all 1,770 uncounted verified receipts carry `retention_expires_at` = 2027-11-28 22:01:11.136021 UTC; none has a `created_at`; no counted row has a deadline.
* Permissions: `anon`, `authenticated`, `service_role` cannot run the purge; a non-admin cannot read the status function; the run log is unreadable by API roles (tested in a rolled-back transaction).
* Preservation: orders, books, accounts, reports, `member_last_visit` and visit counters are byte-identical to the pre-apply baseline (digests compared); event, receipt, gate and attestation counts unchanged apart from 2 new live events.
* Not demonstrated on production data: actual deletion of an expired row (proven only by the isolated tests); the administrator `overdue` flag was not read as an administrator (derived: last run within 3 hours, no expired event).
