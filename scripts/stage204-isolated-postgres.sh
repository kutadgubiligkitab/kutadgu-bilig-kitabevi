#!/bin/bash
# Stage 204 (a hidden or unapproved shop book gives a linked reading book nothing) on a throwaway local database: the
# list, the book read, search, the author links, the shelves and other readers' notes; a shown shop book still answers as
# before; bk-455 gets its own details only from exactly the state it was read in, stays readable and on its author's page,
# and can get no second reading copy; the rollback restores Stage 203, or stops whole if anything differs. Does not use
# production. Set PGHOST / PGPORT if needed.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage204_$$"
CONN=(${PGHOST:+-h "$PGHOST"} ${PGPORT:+-p "$PGPORT"})
pg() { sudo -u postgres psql "${CONN[@]}" "$@"; }
cleanup() { pg -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
pg -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\" ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8';" >/dev/null
q() { pg -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f - < "$ROOT/scripts/stage195-isolated-fixture.sql" >/dev/null
q -f - < "$ROOT/STAGE195_DB_IO.sql" >/dev/null
q >/dev/null <<'SQL'
ALTER TABLE public.reading_pages ADD COLUMN IF NOT EXISTS number integer, ADD COLUMN IF NOT EXISTS blank boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS fit_width integer, ADD COLUMN IF NOT EXISTS fit_height integer, ADD COLUMN IF NOT EXISTS zoom_key text,
  ADD COLUMN IF NOT EXISTS zoom_width integer, ADD COLUMN IF NOT EXISTS zoom_height integer;
CREATE OR REPLACE FUNCTION private.reading_author_root(p uuid) RETURNS uuid LANGUAGE sql STABLE AS
  $$ select coalesce((select into_id from public.reading_author_merges where identity_id = p), p) $$;
SQL
sed -n '/FUNCTION public.reading_public_edition(p_edition_key/,/^\$function\$;/p' "$ROOT/STAGE201_READING_COVER_SOURCES_ROLLBACK.sql" | q -f - >/dev/null
q -f - < "$ROOT/STAGE201_READING_COVER_SOURCES.sql" >/dev/null
for fn in 'public._reading_meta(' 'public.search_reading_books(' 'private.reading_edition_authors('; do
  awk -v start="CREATE OR REPLACE FUNCTION $fn" 'index($0, start) == 1 { on = 1 } on { print } on && /^\$function\$;/ { exit }' \
    "$ROOT/STAGE203_READING_LINKED_FOLLOWS_SHOP_ROLLBACK.sql" | q -f - >/dev/null
done
q -f - < "$ROOT/STAGE203_READING_LINKED_FOLLOWS_SHOP.sql" >/dev/null
# The fixture's reading tables are stand-ins: add the live rules, the history table and the real helpers used here.
q >/dev/null <<'SQL'
ALTER TABLE public.reading_editions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_by uuid, ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ALTER COLUMN status SET DEFAULT 'draft', ALTER COLUMN audience SET DEFAULT 'preview',
  ADD CONSTRAINT t_book_id_key UNIQUE (book_id),
  ADD CONSTRAINT t_kind_chk CHECK ((kind = 'book' AND book_id IS NOT NULL AND title IS NULL AND author IS NULL AND cover_url IS NULL)
    OR (kind = 'digital' AND nullif(btrim(title), '') IS NOT NULL AND char_length(title) <= 300)) NOT VALID;
CREATE TABLE IF NOT EXISTS public.reading_events (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, edition_id uuid, version_id uuid,
  actor uuid, action text NOT NULL, detail jsonb, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS public.reading_author_profiles (identity_id uuid PRIMARY KEY, bio text, photo_path text);
CREATE TABLE IF NOT EXISTS public.reading_author_follows (user_id uuid, author_id uuid);
ALTER TABLE public.reading_editions ADD COLUMN IF NOT EXISTS previous_version_id uuid;
ALTER TABLE public.reading_versions ADD COLUMN IF NOT EXISTS superseded_at timestamptz;
ALTER TABLE public.reading_pages ADD COLUMN IF NOT EXISTS fit_key text;
CREATE OR REPLACE FUNCTION private.reading_member() RETURNS uuid LANGUAGE sql STABLE AS $$ select auth.uid() $$;
-- the shelves and the readers' notes: the tables they read, and stand-ins for the member helpers
ALTER TABLE public.reading_editions ADD COLUMN IF NOT EXISTS is_kids boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS kids_recommended_at timestamptz;
CREATE TABLE public.reading_recommended (edition_id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE public.reading_likes (user_id uuid NOT NULL DEFAULT gen_random_uuid(), edition_key text NOT NULL);
CREATE TABLE public.reading_follows (follower_id uuid, followed_id uuid);
CREATE TABLE public.reading_notes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, edition_key text NOT NULL,
  edition_id uuid NOT NULL, book_title text, visibility text NOT NULL, status text NOT NULL DEFAULT 'visible',
  updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE private.reading_daily_pick (day date PRIMARY KEY, edition_key text NOT NULL);
CREATE TABLE private.reading_shelf_cache (id boolean PRIMARY KEY DEFAULT true CHECK (id), popular text[] NOT NULL DEFAULT '{}',
  read_order text[] NOT NULL DEFAULT '{}', like_order text[] NOT NULL DEFAULT '{}', computed_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE private.reading_view_sessions (edition_id uuid NOT NULL, day date NOT NULL);
CREATE FUNCTION private.reading_feature(p text, u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ select true $$;
CREATE FUNCTION private.reading_blocked(a uuid, b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ select false $$;
CREATE FUNCTION private.reading_member_of(k uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ select k $$;
CREATE FUNCTION private.reading_person(u uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ select '{}'::jsonb $$;
SQL
# one function, as the named stage file has it
def() {
  awk -v a="CREATE OR REPLACE FUNCTION $1" -v b="CREATE FUNCTION $1" 'index($0, a) == 1 || index($0, b) == 1 { on = 1 }
    on { print; if ($0 ~ /\$[a-z]*\$;/) exit }' "$ROOT/$2"
}
def 'public._reading_event(' STAGE141_FREE_READING.sql | q -f - >/dev/null
def 'public.reading_download_status(' STAGE175_REQUESTS_OFFLINE_REMINDER.sql | q -f - >/dev/null
def 'public.reading_public_asset(' STAGE149_READING_BATCH1.sql | q -f - >/dev/null
def 'public.reading_admin_ensure_edition_for_book(' STAGE141_FREE_READING.sql | q -f - >/dev/null
for fn in 'private.reading_author_placeholder(' 'private.reading_author_ids(' 'private.reading_book_card(' 'public.reading_author_page('; do
  def "$fn" STAGE169_READING_SOCIAL.sql | q -f - >/dev/null
done
def 'private.reading_note_visible(' STAGE194_READER_NOTES_FIXES.sql | q -f - >/dev/null
def 'public.reading_notes_books(' STAGE194_READER_NOTES_FIXES.sql | q -f - >/dev/null
def 'private.reading_shelf_refresh(' STAGE173_THREADS_AND_SHELF.sql | q -f - >/dev/null
def 'public.reading_shelf_marks(' STAGE173_THREADS_AND_SHELF.sql | q -f - >/dev/null
def 'public.reading_kids_shelf(' STAGE176_KIDS_READERS.sql | q -f - >/dev/null
q >/dev/null <<'SQL'
-- bk-455 as it is on the live site: a published, public shop-book edition of a hidden, approved book
INSERT INTO public.books (id, title, author, price, created_at, source, is_active, is_new, is_recommended, is_bestseller, sales_count, is_featured, isbn, updated_at, stock, submission_status, image_url)
VALUES (455, 'ئانا يۇرت 3 قىسىم', 'زوردۇن سابىر', 1, now(), 'x', false, false, false, false, 0, false, '', now(), 1, 'approved',
  'https://www.kutadgubilik.com/__r2/book-covers/book-muqroccc/muqrvj3a-vx0lypib.webp');
-- the author record of that name: the fixture may have one already
INSERT INTO public.catalog_identities
SELECT 'cccccccc-0000-0000-0000-000000000455', 'زوردۇن سابىر', public.catalog_identity_key('زوردۇن سابىر'), now(), 'zordun-writer'
WHERE NOT EXISTS (SELECT 1 FROM public.catalog_identities WHERE name_key = public.catalog_identity_key('زوردۇن سابىر'));
INSERT INTO public.book_credits SELECT 455, id, 'author', 1 FROM public.catalog_identities WHERE name_key = public.catalog_identity_key('زوردۇن سابىر');
INSERT INTO public.reading_editions (id, edition_key, kind, book_id, status, audience, published_version_id, published_at)
VALUES ('899eaa3d-d9a0-445e-91cc-771959cdb7ca', 'bk-455', 'book', 455, 'published', 'public', '93ea8ad5-664d-450f-9607-e2d6aaa7db1a', now());
INSERT INTO public.reading_versions (id, edition_id, version, status, page_count, verified_at)
VALUES ('93ea8ad5-664d-450f-9607-e2d6aaa7db1a', '899eaa3d-d9a0-445e-91cc-771959cdb7ca', 'v1', 'prepared', 1, now());
INSERT INTO public.reading_pages (version_id, page_id, ord, fit_key) VALUES ('93ea8ad5-664d-450f-9607-e2d6aaa7db1a', 'p1', 1, 'fit/p1');
SQL
q >/dev/null <<'SQL'
-- shop books: 9101 hidden, 9102 not approved, 9103 shown. Each has a linked reading book; 9104 (hidden) and 9105 (shown)
-- have a shop-book edition, which by the table's rule has no title or author of its own.
INSERT INTO public.books (id, title, author, price, created_at, source, is_active, is_new, is_recommended, is_bestseller, sales_count, is_featured, isbn, updated_at, stock, submission_status, image_url)
SELECT n, 'Secret' || n || ' qqzv', 'Shop Writer', 1, now(), 'x', a, false, false, false, 0, false, '', now(), 1, s, 'https://shop.example/' || n || '.jpg'
FROM (VALUES (9101, false, 'approved'), (9102, true, 'pending'), (9103, true, 'approved'), (9104, false, 'approved'), (9105, true, 'approved'), (9106, false, 'approved')) t(n, a, s);
INSERT INTO public.catalog_identities VALUES
  ('cccccccc-0000-0000-0000-000000000001', 'Shop Writer', public.catalog_identity_key('Shop Writer'), now(), 'shop-writer'),
  ('cccccccc-0000-0000-0000-000000000002', 'Own Writer', public.catalog_identity_key('Own Writer'), now(), 'own-writer');
INSERT INTO public.book_credits SELECT n, 'cccccccc-0000-0000-0000-000000000001', 'author', 1 FROM generate_series(9101, 9105) n;
INSERT INTO public.reading_editions (id, edition_key, kind, book_id, title, author, status, audience, published_version_id, published_at)
SELECT ('aaaaaaaa-0000-0000-0000-00000000000' || n)::uuid, k, kind, b, t, a, 'published', 'public', ('bbbbbbbb-0000-0000-0000-00000000000' || n)::uuid, now()
FROM (VALUES (1, 'dg-s204hidden', 'digital', 9101, 'Own title 1', 'Own Writer'), (2, 'dg-s204waiting', 'digital', 9102, 'Own title 2', 'Own Writer'),
             (3, 'dg-s204shown', 'digital', 9103, 'Own title 3', 'Own Writer'), (4, 'bk-9104', 'book', 9104, NULL, NULL),
             (5, 'bk-9105', 'book', 9105, NULL, NULL)) x(n, k, kind, b, t, a);
INSERT INTO public.reading_versions (id, edition_id, version, status, page_count, verified_at)
SELECT ('bbbbbbbb-0000-0000-0000-00000000000' || n)::uuid, ('aaaaaaaa-0000-0000-0000-00000000000' || n)::uuid, 'v1', 'prepared', 1, now()
FROM generate_series(1, 5) n;
-- the hidden shop-book edition (bk-9104) and the shown one (bk-9105) are recommended, liked, much read and children's books
INSERT INTO public.reading_recommended (edition_id) SELECT id FROM public.reading_editions WHERE edition_key IN ('bk-9104', 'bk-9105');
INSERT INTO public.reading_likes (edition_key) VALUES ('bk-9104'), ('bk-9105');
INSERT INTO private.reading_view_sessions SELECT e.id, (now() AT TIME ZONE 'utc')::date FROM public.reading_editions e, generate_series(1, 12)
WHERE e.edition_key IN ('bk-9104', 'bk-9105');
UPDATE public.reading_editions SET is_kids = true, kids_recommended_at = now() WHERE edition_key = 'bk-9105';
-- children's shelf: the hidden one too, set apart from the notes (a children's book shows nobody else's notes)
INSERT INTO public.reading_editions (id, edition_key, kind, book_id, status, audience, published_version_id, published_at, is_kids, kids_recommended_at)
SELECT 'aaaaaaaa-0000-0000-0000-000000000006', 'bk-9106', 'book', 9106, 'published', 'public', NULL, now(), true, now();
-- notes on a hidden book and on a shown one, by another reader (…002) and by the one signed in (…001)
INSERT INTO public.reading_notes (user_id, edition_key, edition_id, book_title, visibility)
SELECT u::uuid, e.edition_key, e.id, 'Saved ' || e.edition_key, 'all' FROM public.reading_editions e,
  (VALUES ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002')) t(u)
WHERE e.edition_key IN ('bk-9104', 'dg-s204shown');
-- listed | title | author | shop link | has the shop picture | found by the shop title | author links
CREATE FUNCTION public.t_row(k text, shop int) RETURNS text LANGUAGE sql STABLE AS $$
  WITH i AS (SELECT x FROM jsonb_array_elements(public.reading_public_editions()) x WHERE x->>'editionId' = k),
  e AS (SELECT * FROM public.reading_editions WHERE edition_key = k)
  SELECT concat_ws('|', (SELECT count(*) FROM i)::text,
    coalesce((SELECT x->>'title' FROM i), '-'), coalesce((SELECT x->>'author' FROM i), '-'),
    coalesce((SELECT x->>'bookId' FROM i), '-'),
    (coalesce((SELECT x->>'cover' FROM i), '') || coalesce((SELECT public._reading_meta(e)::text FROM e), '') ~ 'shop\.example')::text,
    (public.search_reading_books('Secret' || shop)->'editions' ? k)::text,
    coalesce((SELECT string_agg(c.display_name, ',' ORDER BY c.display_name) FROM e, LATERAL private.reading_edition_authors(e.*::public.reading_editions) a(id)
       JOIN public.catalog_identities c ON c.id = a.id), '-'),
    coalesce((SELECT public._reading_meta(e.*::public.reading_editions)->>'title' FROM e), '-')) $$;
SQL

row() { q -tA -c "SELECT public.t_row('$1', $2)"; }
want() { local got; got="$(row "$1" "$2")"; [[ "$got" == "$3" ]] || { echo "FAIL: $4: $1 is $got, wanted $3" >&2; exit 1; }; }
shape() { q -tA -c "SELECT string_agg(p.oid::regprocedure::text || ':' || md5(prosrc) || ':' || coalesce(proacl::text,'-') || ':' || coalesce(proconfig::text,'-') || ':' || prosecdef, E'\n' ORDER BY p.oid::regprocedure::text) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private') AND p.proname <> 't_row'"; }

# the leak this stage closes: a hidden shop book shows through before it
[[ "$(row dg-s204hidden 9101)" == "1|Secret9101 qqzv|Shop Writer|9101|false|true|Shop Writer|Secret9101 qqzv" ]] || { echo "FAIL: before: $(row dg-s204hidden 9101)" >&2; exit 1; }
[[ "$(row bk-9104 9104)" == "1|Secret9104 qqzv|Shop Writer|9104|true|true|Shop Writer|Secret9104 qqzv" ]] || { echo "FAIL: before: $(row bk-9104 9104)" >&2; exit 1; }
before="$(shape)"; shown="$(row dg-s204shown 9103)"; shown_book="$(row bk-9105 9105)"
# the ids the shelf lists and the children's shelf name, and what another reader's and one's own notes list shows
on_shelf() { q -tA -c "SELECT position('\"$1\"' in public.reading_shelf_marks()::text) > 0"; }
on_kids() { q -tA -c "SELECT position('\"$1\"' in public.reading_kids_shelf()::text) > 0"; }
notes_of() { q -tA -c "SELECT coalesce((SELECT string_agg((b->>'editionId') || '=' || coalesce(b->>'title', '-'), ', ' ORDER BY b->>'editionId') FROM jsonb_array_elements(public.reading_notes_books($1)->'books') b), 'none')"; }
others_notes() { notes_of "'00000000-0000-0000-0000-000000000002'"; }
q -c "SELECT private.reading_shelf_refresh()" >/dev/null
[[ "$(on_shelf bk-9104)$(on_kids bk-9106)" == "tt" ]] || { echo "FAIL: the shelves before do not name the hidden books" >&2; exit 1; }
[[ "$(others_notes)" == *"bk-9104="* ]] || { echo "FAIL: notes before: $(others_notes)" >&2; exit 1; }
# every listed book whose shop book is shown, or that has none, must answer as before
affected="SELECT e.edition_key FROM public.reading_editions e JOIN public.books b ON b.id = e.book_id WHERE NOT b.is_active OR b.submission_status <> 'approved'"
others() { q -tA -c "SELECT jsonb_agg(x ORDER BY x->>'editionId') FROM jsonb_array_elements(public.reading_public_editions()) x WHERE x->>'editionId' NOT IN ($affected) AND x->>'editionId' <> 'bk-455'"; }
other_before="$(others)"
# bk-455 as it is before: its row in the list, its page, its search, its author's page, and the shop's own row
own_state() { q -tA -c "SELECT concat_ws('|', kind, coalesce(book_id::text,'-'), coalesce(title,'-'), coalesce(author,'-'), coalesce(cover_url,'-')) FROM public.reading_editions WHERE edition_key = 'bk-455'"; }
listed() { q -tA -c "SELECT coalesce((SELECT concat_ws('|', x->>'title', x->>'author', x->>'cover', coalesce(x->>'bookId','-')) FROM jsonb_array_elements(public.reading_public_editions()) x WHERE x->>'editionId' = 'bk-455'), 'not listed')"; }
book_page() { q -tA -c "SELECT coalesce((SELECT concat_ws('|', j->>'title', j->>'author', coalesce(j->>'bookId','-')) FROM (SELECT public.reading_public_edition('bk-455') j) s WHERE j IS NOT NULL), 'no page')"; }
found() { q -tA -c "SELECT public.search_reading_books('$1')->'editions' ? 'bk-455'"; }
on_author_page() { q -tA -c "SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(public.reading_author_page('cccccccc-0000-0000-0000-000000000455')->'free') x WHERE x->>'editionId' = 'bk-455')"; }
download() { q -tA -c "SELECT concat_ws('|', public.reading_download_status(ARRAY['bk-455'])->'items'->0->>'state', coalesce(public.reading_public_asset('bk-455', 'v1', 'p1', 'fit'), 'no page'))"; }
shop_row() { q -tA -c "SELECT md5(b::text) FROM public.books b WHERE id = 455"; }
shop_before="$(shop_row)"
[[ "$(listed)" == "ئانا يۇرت 3 قىسىم|زوردۇن سابىر|https://www.kutadgubilik.com/__r2/book-covers/book-muqroccc/muqrvj3a-vx0lypib.webp|455" && "$(on_author_page)" == "t" ]] || { echo "FAIL: bk-455 before: $(listed)" >&2; exit 1; }

APPLY="$ROOT/STAGE204_READING_HIDDEN_SHOP_BOOKS.sql"
UNDO="$ROOT/STAGE204_READING_HIDDEN_SHOP_BOOKS_ROLLBACK.sql"
triggers() { q -tA -c "SELECT count(*) FROM pg_trigger WHERE tgname = 'reading_editions_one_copy'"; }
# refused <file> <why> <setup> <undo>: the file stops, and no function, trigger or row of bk-455 is different afterwards
refused() {
  q -c "$3" >/dev/null
  local was shape_was trg; was="$(own_state)"; shape_was="$(shape)"; trg="$(triggers)"
  if q -f - < "$1" >/dev/null 2>&1; then echo "FAIL: $2: not refused" >&2; exit 1; fi
  [[ "$(own_state)" == "$was" && "$(shape)" == "$shape_was" && "$(triggers)" == "$trg" ]] || { echo "FAIL: $2: something changed" >&2; exit 1; }
  q -c "$4" >/dev/null
}
B="UPDATE public.books SET"; E="UPDATE public.reading_editions SET"; AT="WHERE edition_key = 'bk-455'"
TITLE='ئانا يۇرت 3 قىسىم'; AUTHOR='زوردۇن سابىر'; COVER='https://www.kutadgubilik.com/__r2/book-covers/book-muqroccc/muqrvj3a-vx0lypib.webp'
LINKED="book|455|-|-|-"; OWN="digital|-|$TITLE|$AUTHOR|$COVER"
[[ "$(own_state)" == "$LINKED" ]] || { echo "FAIL: fixture: $(own_state)" >&2; exit 1; }
refused "$APPLY" "pending shop book" "$B submission_status = 'pending' WHERE id = 455" "$B submission_status = 'approved' WHERE id = 455"
refused "$APPLY" "rejected shop book" "$B submission_status = 'rejected' WHERE id = 455" "$B submission_status = 'approved' WHERE id = 455"
refused "$APPLY" "shown shop book" "$B is_active = true WHERE id = 455" "$B is_active = false WHERE id = 455"
refused "$APPLY" "active, unapproved shop book" "$B is_active = true, submission_status = 'pending' WHERE id = 455" "$B is_active = false, submission_status = 'approved' WHERE id = 455"
refused "$APPLY" "another title" "$B title = 'x' WHERE id = 455" "$B title = '$TITLE' WHERE id = 455"
refused "$APPLY" "another author" "$B author = 'x' WHERE id = 455" "$B author = '$AUTHOR' WHERE id = 455"
refused "$APPLY" "another cover" "$B image_url = 'https://covers.example/x.webp' WHERE id = 455" "$B image_url = '$COVER' WHERE id = 455"
refused "$APPLY" "hidden reading book" "$E status = 'hidden' $AT" "$E status = 'published' $AT"
refused "$APPLY" "preview reading book" "$E audience = 'preview' $AT" "$E audience = 'public' $AT"
refused "$APPLY" "another published version" "$E published_version_id = NULL $AT" "$E published_version_id = '93ea8ad5-664d-450f-9607-e2d6aaa7db1a' $AT"
refused "$APPLY" "unlinked by hand, without the record" "$E kind = 'digital', book_id = NULL, title = '$TITLE', author = '$AUTHOR', cover_url = '$COVER' $AT" "$E kind = 'book', book_id = 455, title = NULL, author = NULL, cover_url = NULL $AT"

q -f - < "$APPLY" >/dev/null
q -f - < "$APPLY" >/dev/null   # a second apply is harmless
after="$(shape)"
[[ "$(own_state)" == "$OWN" ]] || { echo "FAIL: bk-455 own details: $(own_state)" >&2; exit 1; }
[[ "$(listed)" == "$TITLE|$AUTHOR|$COVER|-" ]] || { echo "FAIL: bk-455 in the list: $(listed)" >&2; exit 1; }
[[ "$(book_page)" == "$TITLE|$AUTHOR|-" ]] || { echo "FAIL: bk-455 page: $(book_page)" >&2; exit 1; }
[[ "$(found 'ئانا يۇرت')" == "t" && "$(on_author_page)" == "t" ]] || { echo "FAIL: bk-455 search or author page" >&2; exit 1; }
[[ "$(download)" == "ok|fit/p1" ]] || { echo "FAIL: bk-455 download or pages: $(download)" >&2; exit 1; }
[[ "$(shop_row)" == "$shop_before" ]] || { echo "FAIL: the shop book was changed" >&2; exit 1; }
[[ "$(q -tA -c "SELECT count(*) FROM public.reading_events WHERE action = 'unlinked_from_shop' AND detail->>'bookId' = '455'")" == "1" ]] || { echo "FAIL: one history record" >&2; exit 1; }
# no second reading copy of book 455, by the shop page, a new row or a link; bk-455 itself can take the link back
copy_refused() {
  local said
  if said="$(q -c "$1" 2>&1)"; then echo "FAIL: a second reading copy: $1" >&2; exit 1; fi
  [[ "$said" == *"reading_copy_exists"* ]] || { echo "FAIL: refused for another reason: $said" >&2; exit 1; }
}
copy_refused "SELECT public.reading_admin_ensure_edition_for_book(455)"
copy_refused "INSERT INTO public.reading_editions (edition_key, kind, book_id) VALUES ('bk-455', 'book', 455) ON CONFLICT (book_id) DO NOTHING"
copy_refused "INSERT INTO public.reading_editions (edition_key, kind, book_id, title) VALUES ('dg-s204copy', 'digital', 455, 'x')"
copy_refused "UPDATE public.reading_editions SET book_id = 455 WHERE edition_key = 'dg-s204shown'"
q -c "BEGIN" -c "UPDATE public.reading_editions SET book_id = 455 WHERE edition_key = 'bk-455'" -c "ROLLBACK" >/dev/null
# a shop book whose reading copy is linked still finds it
q -c "INSERT INTO public.reading_editions (edition_key, kind, book_id) VALUES ('bk-9105', 'book', 9105) ON CONFLICT (book_id) DO NOTHING" >/dev/null
[[ "$(q -tA -c "SELECT count(*) FROM public.reading_editions WHERE book_id = 455 OR edition_key = 'bk-455'")" == "1" ]] || { echo "FAIL: duplicate reading book" >&2; exit 1; }
# the shelves name no hidden book, and another reader's notes show neither it nor the title saved with the note
[[ "$(on_shelf bk-9104)$(on_kids bk-9106)" == "ff" ]] || { echo "FAIL: a hidden book is on a shelf" >&2; exit 1; }
[[ "$(on_shelf bk-9105)$(on_kids bk-9105)" == "tt" ]] || { echo "FAIL: a shown book left the shelves" >&2; exit 1; }
[[ "$(others_notes)" != *bk-9104* && "$(others_notes)" == "dg-s204shown=Secret9103 qqzv" ]] || { echo "FAIL: another reader's notes: $(others_notes)" >&2; exit 1; }
[[ "$(notes_of NULL)" == *"bk-9104=Saved bk-9104"* ]] || { echo "FAIL: one's own notes: $(notes_of NULL)" >&2; exit 1; }
[[ "$(q -tA -c "SELECT bool_or(private.reading_note_visible('00000000-0000-0000-0000-000000000001', n.user_id, n.visibility, n.status, n.edition_id)) FROM public.reading_notes n WHERE n.edition_key = 'bk-9104' AND n.user_id = '00000000-0000-0000-0000-000000000002'")" == "f" ]] || { echo "FAIL: another reader's note on a hidden book is readable" >&2; exit 1; }
# a book hidden after the lists were kept is left out at once
q -c "UPDATE public.books SET is_active = false WHERE id = 9105" >/dev/null
[[ "$(on_shelf bk-9105)$(on_kids bk-9105)" == "ff" ]] || { echo "FAIL: the kept lists still name a hidden book" >&2; exit 1; }
q -c "UPDATE public.books SET is_active = true WHERE id = 9105" >/dev/null
want dg-s204hidden 9101 "1|Own title 1|Own Writer|-|false|false|Own Writer|Own title 1" "hidden shop book, linked reading book"
want dg-s204waiting 9102 "1|Own title 2|Own Writer|-|false|false|Own Writer|Own title 2" "unapproved shop book, linked reading book"
want bk-9104 9104 "0|-|-|-|false|false|-|-" "hidden shop book, shop-book edition"
[[ "$(row dg-s204shown 9103)" == "$shown" && "$(row bk-9105 9105)" == "$shown_book" ]] || { echo "FAIL: a shown shop book changed" >&2; exit 1; }
[[ "$(others)" == "$other_before" ]] || { echo "FAIL: another book changed" >&2; exit 1; }
# and no book anywhere, listed or not, takes anything from a hidden or unapproved shop book
leaks="$(q -tA -c "SELECT count(*) FROM public.reading_editions e JOIN public.books b ON b.id = e.book_id
  WHERE (NOT b.is_active OR b.submission_status <> 'approved') AND (
    (e.kind = 'book' AND public._reading_meta(e) IS NOT NULL)
    OR (e.kind = 'digital' AND (public._reading_meta(e)->>'title' <> btrim(e.title) OR public._reading_meta(e)->>'bookId' IS NOT NULL))
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(public.reading_public_editions()) x WHERE x->>'editionId' = e.edition_key
               AND (e.kind = 'book' OR x->>'title' <> btrim(e.title) OR x->>'bookId' IS NOT NULL)))")"
[[ "$leaks" == "0" ]] || { echo "FAIL: $leaks books still take something from a hidden shop book" >&2; exit 1; }
[[ "$(q -tA -c "SELECT public.search_reading_books('Own title 1')->'editions' ? 'dg-s204hidden'")" == "t" ]] || { echo "FAIL: not found by its own title" >&2; exit 1; }
[[ "$(q -tA -c "SELECT public.reading_public_edition('bk-9104') IS NULL")" == "t" ]] || { echo "FAIL: the hidden book still has a page" >&2; exit 1; }

# the admin pages are told every shop book that has or had a reading copy, and only admins with AAL2 may ask
reserved() { q -tA -c "SELECT coalesce((SELECT string_agg((x->>'editionKey') || '=' || coalesce(x->>'bookId', '-'), ' ' ORDER BY x->>'editionKey') FROM jsonb_array_elements(public.reading_admin_reserved_books()) x), 'none')"; }
want_reserved="$(q -tA -c "SELECT string_agg(edition_key || '=' || coalesce(book_id::text, '-'), ' ' ORDER BY edition_key) FROM public.reading_editions WHERE book_id IS NOT NULL OR edition_key ~ '^bk-[1-9][0-9]*$'")"
[[ "$(reserved)" == "$want_reserved" && " $(reserved) " == *" bk-455=- "* && " $(reserved) " == *" bk-9105=9105 "* ]] || { echo "FAIL: reserved shop books: $(reserved)" >&2; exit 1; }
[[ "$(q -tA -c "SELECT concat_ws('|', has_function_privilege('anon', f, 'EXECUTE'), has_function_privilege('authenticated', f, 'EXECUTE')) FROM (SELECT 'public.reading_admin_reserved_books()'::regprocedure::oid AS f) s")" == "f|t" ]] || { echo "FAIL: who may ask for the reserved books" >&2; exit 1; }
q -c "CREATE TABLE public.t_keep AS SELECT pg_get_functiondef(f::regprocedure) AS def FROM unnest(ARRAY['public.is_kutadgu_admin()', 'auth.jwt()']) f" >/dev/null
restore_defs() { q -c "DO \$\$ DECLARE d text; BEGIN FOR d IN SELECT def FROM public.t_keep LOOP EXECUTE d; END LOOP; END \$\$; DROP TABLE public.t_keep" >/dev/null; }
q -c "CREATE OR REPLACE FUNCTION public.is_kutadgu_admin() RETURNS boolean LANGUAGE sql STABLE AS 'select false'" >/dev/null
if reserved >/dev/null 2>&1; then echo "FAIL: a non-admin was told the reserved books" >&2; exit 1; fi
q -c "CREATE OR REPLACE FUNCTION public.is_kutadgu_admin() RETURNS boolean LANGUAGE sql STABLE AS 'select true'" \
  -c "CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS \$\$ select '{\"aal\":\"aal1\"}'::jsonb \$\$" >/dev/null
if reserved >/dev/null 2>&1; then echo "FAIL: told without two-step sign-in" >&2; exit 1; fi
restore_defs

# the rollback stops whole unless what it removes is what Stage 204 added
keep() { q -c "CREATE TABLE public.t_keep AS SELECT pg_get_functiondef('$1'::regprocedure) AS def" >/dev/null; }
for fn in 'private.reading_one_copy_per_book()' 'public.reading_admin_reserved_books()'; do
  keep "$fn"
  back="$(q -tA -c "SELECT def FROM public.t_keep")"
  q -c "${back/BEGIN/BEGIN
  -- changed since}" >/dev/null
  if q -f - < "$UNDO" >/dev/null 2>&1; then echo "FAIL: 204 rollback dropped a changed $fn" >&2; exit 1; fi
  [[ "$(triggers)" == "1" && "$(own_state)" == "$OWN" ]] || { echo "FAIL: a refused rollback changed something ($fn)" >&2; exit 1; }
  restore_defs
done
q -c "DROP TRIGGER reading_editions_one_copy ON public.reading_editions; CREATE TRIGGER reading_editions_one_copy BEFORE UPDATE OF book_id ON public.reading_editions FOR EACH ROW EXECUTE FUNCTION private.reading_one_copy_per_book()" >/dev/null
if q -f - < "$UNDO" >/dev/null 2>&1; then echo "FAIL: 204 rollback dropped a changed trigger" >&2; exit 1; fi
[[ "$(triggers)" == "1" && "$(own_state)" == "$OWN" ]] || { echo "FAIL: a refused rollback changed something (trigger)" >&2; exit 1; }
q -f - < "$APPLY" >/dev/null
[[ "$(shape)" == "$after" ]] || { echo "FAIL: shape after re-apply" >&2; exit 1; }

# the rollback stops whole unless bk-455 and shop book 455 are exactly as Stage 204 left them
refused "$UNDO" "bk-455 edited" "$E title = 'Corrected title' $AT" "$E title = '$TITLE' $AT"
refused "$UNDO" "bk-455 hidden" "$E status = 'hidden' $AT" "$E status = 'published' $AT"
refused "$UNDO" "shop title changed" "$B title = 'x' WHERE id = 455" "$B title = '$TITLE' WHERE id = 455"
refused "$UNDO" "shop cover changed" "$B image_url = NULL WHERE id = 455" "$B image_url = '$COVER' WHERE id = 455"
refused "$UNDO" "shop book shown again" "$B is_active = true WHERE id = 455" "$B is_active = false WHERE id = 455"
refused "$UNDO" "shop book gone" "CREATE TABLE public.t_455 AS SELECT * FROM public.books WHERE id = 455; DELETE FROM public.books WHERE id = 455" "INSERT INTO public.books SELECT * FROM public.t_455; DROP TABLE public.t_455"
refused "$UNDO" "no Stage 204 record" "UPDATE public.reading_events SET action = 'x_unlinked' WHERE action = 'unlinked_from_shop'" "UPDATE public.reading_events SET action = 'unlinked_from_shop' WHERE action = 'x_unlinked'"
[[ "$(shape)" == "$after" && "$(own_state)" == "$OWN" ]] || { echo "FAIL: a refused rollback left a change" >&2; exit 1; }
q -f - < "$UNDO" >/dev/null
q -f - < "$UNDO" >/dev/null   # a second rollback is harmless
[[ "$(shape)" == "$before" && "$(triggers)" == "0" ]] || { echo "FAIL: rollback does not restore Stage 203" >&2; exit 1; }
[[ "$(own_state)" == "$LINKED" && "$(listed)" == "$TITLE|$AUTHOR|$COVER|455" ]] || { echo "FAIL: rollback does not link bk-455 again: $(own_state)" >&2; exit 1; }
# after a rollback it applies again
q -f - < "$APPLY" >/dev/null
[[ "$(own_state)" == "$OWN" ]] || { echo "FAIL: second forward apply: $(own_state)" >&2; exit 1; }
q -f - < "$UNDO" >/dev/null
q -c "CREATE OR REPLACE FUNCTION public.search_reading_books(p_q text) RETURNS jsonb LANGUAGE sql STABLE AS 'select null::jsonb'" >/dev/null
if q -f - < "$APPLY" >/dev/null 2>&1; then echo "FAIL: overwrote a changed function" >&2; exit 1; fi
echo "STAGE204 isolated checks passed"
