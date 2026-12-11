# Free reading: guided preview setup and live one-book test

Scope: preview only. No production website deploy, no merge to `main`, no destructive retention. Passwords, MFA codes and secret values are
typed by the owner directly into the pages named below; they never go into chat, commands or logs.

Already done (see FREE_READING_BACKEND.md section 11): Stage 141 schema, private bucket `kutadgu-reading-preview`, `READING` binding in the
preview block of `wrangler.jsonc`.

## Where each piece runs
| Piece | Runs on | Credential and where it lives |
|---|---|---|
| Isolated preview Worker `kutadgu-reading-preview` (own address `https://kutadgu-reading-preview.kutadgu-preview.workers.dev`; the shared preview `kutadgu-cloudflare-preview` and production are never touched) | Cloudflare, deployed by the GitHub-hosted workflow `reading-preview-deploy` | `CLOUDFLARE_API_TOKEN` (GitHub Environment secret) |
| Preparation (poppler + Pillow, 3-5 minutes for 330 pages) | GitHub-hosted Ubuntu runner, workflow `reading-prepare-preview` | `READING_RUNNER_TOKEN`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (GitHub Environment secrets) |
| Retention dry run | GitHub-hosted runner, workflow `reading-retention-preview` (no apply path) | same three secrets |
| Admin actions (upload, permission, publish, hide) | The owner's browser on the isolated Worker's `/admin.html` | The owner's Supabase session (password + authenticator code = AAL2) |

Why these workflows run without a merge: GitHub only allows a manual "Run workflow" for files that exist on `main`. These three files instead run
on a **push to the feature branch that changes one trigger file** under `.github/reading-preview/`. They have no schedule, check the ref, and
read their secrets from the Environment `reading-preview`. Production credentials are not used.

## Owner steps (about 15 minutes)

### 1. GitHub Environment `reading-preview` (secrets live here)
Repository -> Settings -> Environments -> New environment -> name `reading-preview`.
* Deployment branches and tags -> Selected branches and tags -> add `claude/free-reading-backend`.
* Add environment secret `CLOUDFLARE_API_TOKEN` (see step 2). If the repository already has the production deploy secret of the same name, the
  Environment value overrides it for these jobs only; the production workflow keeps using the repository value.

### 2. Cloudflare API token for the preview Worker deploy
Cloudflare dashboard -> My Profile -> API Tokens -> Create Token -> template **Edit Cloudflare Workers** (or Custom: Account / Workers Scripts /
Edit) -> Account Resources: this account only -> Create. Paste the value straight into the GitHub field from step 1 (it is shown once).
A token cannot be limited to one Worker name; the workflow code fixes the name to `kutadgu-reading-preview`.

### 3. R2 credential scoped to the bucket
Cloudflare dashboard -> R2 object storage -> **Manage API tokens** -> Create API token -> Permissions: **Object Read & Write** -> Specify bucket:
`kutadgu-reading-preview` only -> Create. Paste "Access Key ID" into environment secret `R2_ACCESS_KEY_ID` and "Secret Access Key" into
`R2_SECRET_ACCESS_KEY`. Ignore the "Token value" and the endpoint URL (the runner builds the endpoint from the account id).

### 4. Runner token (only its hash reaches the database)
On your own computer, in a terminal:
```
T="$(openssl rand -hex 32)"
printf '%s' "$T" | sha256sum | cut -d' ' -f1      # shows the 64-hex HASH; send me only this hash
printf '%s' "$T" | pbcopy                          # macOS: copy the token itself; paste it into the GitHub field; do not print it
```
Paste the token into environment secret `READING_RUNNER_TOKEN`. Send the 64-character hash (not the token) to the chat; the hash is not a
credential. It is inserted into `reading_runner_tokens` (label `github-preview`). Rotate later by inserting a new hash and deactivating the old row.

### 5. Admin sign-in on the isolated Worker
After the deploy workflow has run (I trigger it), open `https://kutadgu-reading-preview.kutadgu-preview.workers.dev/admin.html`. Sign in with
the existing owner admin account; the page asks for the authenticator code (AAL2). Typing happens only in that page.

## Complete configuration table (validated against the workflow files)

Environment `reading-preview` (GitHub, restricted to branch `claude/free-reading-backend`). The three preview workflows read exactly these four secrets and no Environment variables (`vars.*`).

| Name | Kind | Used by | Status |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Environment secret | preview-deploy | **Owner input** (Workers Scripts: Edit) |
| `READING_RUNNER_TOKEN` | Environment secret | prepare, retention dry run | **Owner input** (owner generates it; only its SHA-256 goes to the DB) |
| `R2_ACCESS_KEY_ID` | Environment secret | prepare, retention dry run | **Owner input** (R2 token scoped to `kutadgu-reading-preview`) |
| `R2_SECRET_ACCESS_KEY` | Environment secret | prepare, retention dry run | **Owner input** (same token) |
| `SUPABASE_URL`, publishable key | hard-coded in workflow `env:` | prepare, retention | Configured (no action) |
| `R2_ACCOUNT_ID`, `CLOUDFLARE_ACCOUNT_ID` | hard-coded in workflow `env:` | all | Configured (no action) |
| `READING_BUCKET` = `kutadgu-reading-preview` | hard-coded in workflow `env:` | prepare, retention | Configured; bucket exists and is private |
| Worker `READING` binding | `wrangler.jsonc` (preview block) | Worker | Configured |
| Worker secret `READING_PREVIEW_KEY` | Worker secret on `kutadgu-reading-preview` | Worker (preview path) | Set by Claude via the Cloudflare API after the Worker exists; hash row in `reading_preview_keys`; never printed |
| Worker secret `READING_DISPATCH_TOKEN` | Worker secret on `kutadgu-reading-preview` only | Worker (`POST /api/reading/prepare`) | **Owner creates and types it** in the Cloudflare UI. A fine-grained GitHub token limited to the single repository `kutadgu-bilig-kitabevi`, permission *Contents: Read and write*, short expiry. The Worker uses it only to commit `.github/reading-preview/prepare.trigger` on the feature branch, which starts the preparation workflow. Without it, uploads still work but preparation does not start by itself. Never put it in chat, a repo or a log. |
| GitHub Environment `reading-preview` itself | GitHub setting | all | **Owner input** (create it and restrict deployment branches) |

The older `reading-prepare.yml` / `reading-retention.yml` secrets (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `READING_BUCKET`, ...) are not used for preview.

## Guided live test (one book)
Test book: the 330-page scan used for the local measurements (28.5 MB). Create it as a **digital-only edition** titled `[Preview test]` so that no
store book, book page, search result or cart line can reference it.
1. Admin -> Reading -> New digital edition -> upload the PDF (interrupt once by reloading mid-upload to prove resumption).
2. I trigger `reading-prepare-preview`; the version becomes "prepared" (3-5 minutes).
3. Preview the pages in admin. Record permission (basis + rights holder + note). Publish.
4. I read the public catalog, manifest and pages anonymously through the isolated Worker; production stays 404.
5. Upload a second version, prepare it, publish it (replace); then roll back; then hide. I check each state (including the 1-hour grace for the
   replaced version and refusal for the hidden edition).
6. I run the retention dry run.

## Isolation from the public catalog (checked before publishing)
* Production Worker has no `/api/reading` route and no `READING` binding (404 before and after); production HTML does not call it.
* The test edition is digital-only (no `books` row), and the preview Worker has its own address that nothing links to.
* Residual exposure, stated plainly: the Supabase function `reading_public_editions()` is project-wide, so anyone who calls it with the public
  key could see the test edition's title/cover while it is published. Page images are served only by the isolated Worker. The edition is hidden at
  the end of the test and has a neutral title.


## Owner workflow (Stage 144)

Admin -> free reading: choose the PDF, type the title and author (the store catalog is searched as you type; choose a match explicitly or leave it for a
digital-only edition), tick the rights box, press **يوللاش**. The server stores the intent to publish, so closing the browser is safe: preparation starts
automatically (needs `READING_DISPATCH_TOKEN`) and the edition is published to the **preview** audience as soon as verification succeeds. Failure or
cancellation leaves it unpublished; **قايتا سىناش** retries the same version. Nothing here makes an edition public (audience is unchanged).
