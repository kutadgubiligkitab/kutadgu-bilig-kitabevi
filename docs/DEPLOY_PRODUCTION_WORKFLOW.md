# Manual production deployment workflow

`.github/workflows/deploy-production.yml` deploys one reviewed commit to the Cloudflare Worker
`kutadgu-cloudflare-production` from a GitHub-hosted runner. It is `workflow_dispatch` only, so nothing
deploys on push or merge.

What it does, in order:
1. Refuses to run unless it is started from `main` and the confirmation input matches the reviewed commit.
2. Checks out exactly `EXPECTED_SHA` (`a4d4b58e66a7d56c2258cb43e178d36e279f89d7`) and verifies the tree is clean.
3. Installs Wrangler 4.145.0 into a temporary directory.
4. Records the current production deployment and versions in the run summary (the rollback target).
5. Runs `wrangler deploy --env production --keep-vars`. `--keep-vars` only keeps the variables and secrets that
   are managed in the Cloudflare dashboard instead of deleting those not listed in `wrangler.jsonc`. It does not
   preserve every Worker setting: bindings (`ASSETS`, `COVERS`), routes and custom domains, compatibility date and
   flags, and the assets configuration are all set from `wrangler.jsonc` at the reviewed commit. Settings changed
   only in the dashboard and not in `wrangler.jsonc` can therefore be overwritten. The "Rollback target" in the run
   summary is how to undo that.
6. Records the new deployment, then compares the live `/privacy` and `/delete-account` pages (the pages this deployment changes) and, as a regression check, `admin.html`, `admin.js` and `admin-content-reports.js`
   with the reviewed commit byte for byte. The production Worker injects a fixed 152-byte snippet after `<head>` into the public HTML pages it serves; the comparison removes that exact snippet once before comparing, so any other difference still fails.

Concurrent runs queue behind each other (`concurrency: production-deploy`, no cancellation).

## Owner steps (only after this workflow has been reviewed and merged)

1. GitHub repository, Settings, Secrets and variables, Actions, New repository secret.
2. Name: `CLOUDFLARE_API_TOKEN`. Paste a Cloudflare API token that can edit Workers scripts and the
   two custom-domain routes for the account and zone. Enter it only there, never in chat or in a file.
3. Actions, "Deploy production (manual)", Run workflow, branch `main`, confirmation `a4d4b58`.
4. Open the run summary. It lists the rollback target and the new deployment. The last step must be green.
5. Owner decision 2026-11-28: the secret stays in GitHub because the site is updated regularly. Keep the token limited to Workers scripts and the two routes, rotate it from time to time, and revoke it at once if it may have been exposed.

To deploy a different commit, change `EXPECTED_SHA` (both occurrences) in a reviewed PR first.

## Rollback

Use the version id shown under "Rollback target" in the run summary:
`wrangler rollback <version-id> --env production`. Do not drop database tables; the report and restriction
data must be kept.


## This pin (PR #353)
The pin was the reviewed content commit `ccf24d56d19c7b20606d4275e5f4290232577672` (the head of PR #353 before this workflow edit). **Merge PR #353 with a merge commit, not a squash**, so that commit stays in `main`'s history; the workflow checks it out by SHA. If the policy text changes again, repin `EXPECTED_SHA` (both occurrences) and the confirmation text in a new reviewed commit.

## Current pin
The pin is `71a16e2ad0805883f12142ca553e2c33ff8757b3`, the merge commit of PR #382 (free reading batch 1: per-edition lock, reading notice, reader counts), pinned by PR #383 (merge `413aff0a`).

## Production record (2026-12-14)
- Production Worker version: `c84837e5-ca5d-4a97-abc8-3086a30b9481`, from deploy run `49396951127` (confirm `71a16e2`).
- Rollback target (version before that run): `38af634a-33df-4ece-b48c-fab7a3e1c8f1`.
- Stage 149 (`STAGE149_READING_BATCH1.sql`) is applied to the production database. Its rollback file is `STAGE149_READING_BATCH1_ROLLBACK.sql`; it has not been run.
- That run's post-deploy comparison failed once on `admin.html` while edge propagation was still in progress. The live file matched the reviewed commit when checked directly, and the smoke tests passed. The comparison step now retries up to five times, 30 seconds apart, before it fails.
