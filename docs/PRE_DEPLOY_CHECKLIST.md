# Pre-deploy checklist

Print or tick in the PR.

## Before SQL (production SQL Editor)

- [ ] Backup exists: Dashboard daily/PITR **or** `scripts/backup-supabase.sh` from today
- [ ] Read the file for `DELETE` / `DROP` / `TRUNCATE` / wide `UPDATE`
- [ ] Tables named in the PR (`books`, `profiles`, …)
- [ ] Repeat-safe **or** one-shot with a restore note
- [ ] Agent/CI will **not** Run this SQL

## Before merge

- [ ] Branch off `main`; Draft PR; one topic
- [ ] Preview URL or production-safe Playwright (`npx playwright test`)
- [ ] Cart/favorites/member untouched unless that is the change
- [ ] No secrets, dumps, or `.env` in the diff

## Before the free reading go-live (production)

- [ ] Create a **separate production R2 bucket** for reading pages and covers (not `kutadgu-reading-preview`), then add a `READING` R2 binding to `env.production` in `wrangler.jsonc` pointing at it. Until then production returns 503 `reading_storage_unconfigured`.
- [ ] Do not point the production binding at the preview bucket. Do not create buckets from a PR or an agent; a person does it in the Cloudflare dashboard.
- [ ] `READING_PREVIEW_KEY` stays unset in production. The reader harness (`/reading-preview-harness/*`) then returns 404.
- [ ] Apply STAGE141–147 in order by hand, with the rollback files ready, after a backup.

## After merge

- [ ] Vercel Production **Ready**
- [ ] Ctrl+F5: home, search, one book, cart
- [ ] If SQL ran: Admin count + known `book.html?id=`
- [ ] If sitemap/API changed: `/sitemap.xml` 200

Remember: **Vercel rollback ≠ database rollback.**
