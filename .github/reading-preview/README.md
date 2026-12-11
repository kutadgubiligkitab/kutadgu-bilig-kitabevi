Trigger files for the PREVIEW-ONLY reading workflows (branch `claude/free-reading-backend`). A push that changes one of these files runs the
matching workflow; nothing here runs on a schedule and nothing here touches production. See docs/FREE_READING_PREVIEW_SETUP.md.

* `deploy.trigger`   -> reading-preview-deploy.yml    (deploys the isolated Worker `kutadgu-reading-preview`)
* `prepare.trigger`  -> reading-prepare-preview.yml   (prepares queued reading jobs once)
* `retention-dryrun.trigger` -> reading-retention-preview.yml (retention DRY RUN only, aggregates only)
