# Manual production deployment workflow

`.github/workflows/deploy-production.yml` deploys one reviewed commit to the Cloudflare Worker
`kutadgu-cloudflare-production` from a GitHub-hosted runner. It is `workflow_dispatch` only, so nothing
deploys on push or merge.

What it does, in order:
1. Refuses to run unless it is started from `main` and the confirmation input matches the reviewed commit.
2. Checks out exactly `EXPECTED_SHA` (`945802f899d863129cce437403c91164e8c32538`) and verifies the tree is clean.
3. Installs Wrangler 4.145.0 into a temporary directory.
4. Records the current production deployment and versions in the run summary (the rollback target).
5. Runs `wrangler deploy --env production --keep-vars` (existing variables, bindings, custom domains and assets
   settings come from `wrangler.jsonc` and the Worker, as in earlier releases).
6. Records the new deployment, then compares the live `admin.html`, `admin.js` and `admin-content-reports.js`
   with the reviewed commit byte for byte.

Concurrent runs queue behind each other (`concurrency: production-deploy`, no cancellation).

## Owner steps (only after this workflow has been reviewed and merged)

1. GitHub repository, Settings, Secrets and variables, Actions, New repository secret.
2. Name: `CLOUDFLARE_API_TOKEN`. Paste a Cloudflare API token that can edit Workers scripts and the
   two custom-domain routes for the account and zone. Enter it only there, never in chat or in a file.
3. Actions, "Deploy production (manual)", Run workflow, branch `main`, confirmation `945802f`.
4. Open the run summary. It lists the rollback target and the new deployment. The last step must be green.
5. After the deploy and checks are finished, delete the secret or rotate the token.

To deploy a different commit, change `EXPECTED_SHA` (both occurrences) in a reviewed PR first.

## Rollback

Use the version id shown under "Rollback target" in the run summary:
`wrangler rollback <version-id> --env production`. Do not drop database tables; the report and restriction
data must be kept.
