#!/bin/bash
# Stage 204 (a hidden or unapproved shop book gives a linked reading book nothing) on a throwaway local database: the
# list, the book read, search and the author links, for a linked reading book and a shop-book edition; a shown shop book
# still answers as before; bk-455 gets its own details and stays readable and on its author's page; the rollback restores
# Stage 203. Does not use production. Set PGHOST / PGPORT if needed.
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
q >/dev/null <<'SQL'
-- bk-455 as it is on the live site: a published, public shop-book edition of a hidden, approved book
INSERT INTO public.books (id, title, author, price, created_at, source, is_active, is_new, is_recommended, is_bestseller, sales_count, is_featured, isbn, updated_at, stock, submission_status, image_url)
VALUES (455, 'Mother Land 3', 'Zordun Writer', 1, now(), 'x', false, false, false, false, 0, false, '', now(), 1, 'approved', 'https://covers.example/455.webp');
INSERT INTO public.catalog_identities VALUES
  ('cccccccc-0000-0000-0000-000000000455', 'Zordun Writer', public.catalog_identity_key('Zordun Writer'), now(), 'zordun-writer');
INSERT INTO public.book_credits VALUES (455, 'cccccccc-0000-0000-0000-000000000455', 'author', 1);
INSERT INTO public.reading_editions (id, edition_key, kind, book_id, status, audience, published_version_id, published_at)
VALUES ('aaaaaaaa-0000-0000-0000-000000000455', 'bk-455', 'book', 455, 'published', 'public', 'bbbbbbbb-0000-0000-0000-000000000455', now());
INSERT INTO public.reading_versions (id, edition_id, version, status, page_count, verified_at)
VALUES ('bbbbbbbb-0000-0000-0000-000000000455', 'aaaaaaaa-0000-0000-0000-000000000455', 'v1', 'prepared', 1, now());
INSERT INTO public.reading_pages (version_id, page_id, ord, fit_key) VALUES ('bbbbbbbb-0000-0000-0000-000000000455', 'p1', 1, 'fit/p1');
SQL
q >/dev/null <<'SQL'
-- shop books: 9101 hidden, 9102 not approved, 9103 shown. Each has a linked reading book; 9104 (hidden) and 9105 (shown)
-- have a shop-book edition, which by the table's rule has no title or author of its own.
INSERT INTO public.books (id, title, author, price, created_at, source, is_active, is_new, is_recommended, is_bestseller, sales_count, is_featured, isbn, updated_at, stock, submission_status, image_url)
SELECT n, 'Secret' || n || ' qqzv', 'Shop Writer', 1, now(), 'x', a, false, false, false, 0, false, '', now(), 1, s, 'https://shop.example/' || n || '.jpg'
FROM (VALUES (9101, false, 'approved'), (9102, true, 'pending'), (9103, true, 'approved'), (9104, false, 'approved'), (9105, true, 'approved')) t(n, a, s);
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
[[ "$(listed)" == "Mother Land 3|Zordun Writer|https://covers.example/455.webp|455" && "$(on_author_page)" == "t" ]] || { echo "FAIL: bk-455 before: $(listed)" >&2; exit 1; }

q -f - < "$ROOT/STAGE204_READING_HIDDEN_SHOP_BOOKS.sql" >/dev/null
q -f - < "$ROOT/STAGE204_READING_HIDDEN_SHOP_BOOKS.sql" >/dev/null   # a second apply is harmless
[[ "$(own_state)" == "digital|-|Mother Land 3|Zordun Writer|https://covers.example/455.webp" ]] || { echo "FAIL: bk-455 own details: $(own_state)" >&2; exit 1; }
[[ "$(listed)" == "Mother Land 3|Zordun Writer|https://covers.example/455.webp|-" ]] || { echo "FAIL: bk-455 in the list: $(listed)" >&2; exit 1; }
[[ "$(book_page)" == "Mother Land 3|Zordun Writer|-" ]] || { echo "FAIL: bk-455 page: $(book_page)" >&2; exit 1; }
[[ "$(found 'Mother Land')" == "t" && "$(on_author_page)" == "t" ]] || { echo "FAIL: bk-455 search or author page" >&2; exit 1; }
[[ "$(download)" == "ok|fit/p1" ]] || { echo "FAIL: bk-455 download or pages: $(download)" >&2; exit 1; }
[[ "$(shop_row)" == "$shop_before" ]] || { echo "FAIL: the shop book was changed" >&2; exit 1; }
[[ "$(q -tA -c "SELECT count(*) FROM public.reading_events WHERE action = 'unlinked_from_shop' AND detail->>'bookId' = '455'")" == "1" ]] || { echo "FAIL: one history record" >&2; exit 1; }
# the shop page of book 455 cannot make a second reading book of it
if refused="$(q -c "SELECT public.reading_admin_ensure_edition_for_book(455)" 2>&1)"; then echo "FAIL: a second reading book for 455" >&2; exit 1; fi
[[ "$refused" == *"duplicate key"* ]] || { echo "FAIL: refused for another reason: $refused" >&2; exit 1; }
[[ "$(q -tA -c "SELECT count(*) FROM public.reading_editions WHERE book_id = 455 OR edition_key = 'bk-455'")" == "1" ]] || { echo "FAIL: duplicate reading book" >&2; exit 1; }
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

q -f - < "$ROOT/STAGE204_READING_HIDDEN_SHOP_BOOKS_ROLLBACK.sql" >/dev/null
[[ "$(shape)" == "$before" ]] || { echo "FAIL: rollback does not restore Stage 203" >&2; exit 1; }
[[ "$(own_state)" == "book|455|-|-|-" && "$(listed)" == "Mother Land 3|Zordun Writer|https://covers.example/455.webp|455" ]] || { echo "FAIL: rollback does not link bk-455 again: $(own_state)" >&2; exit 1; }
# applied again, then edited: the rollback keeps the edit instead of linking over it
q -f - < "$ROOT/STAGE204_READING_HIDDEN_SHOP_BOOKS.sql" >/dev/null
q -c "UPDATE public.reading_editions SET title = 'Corrected title' WHERE edition_key = 'bk-455'" >/dev/null
q -f - < "$ROOT/STAGE204_READING_HIDDEN_SHOP_BOOKS_ROLLBACK.sql" >/dev/null 2>&1
[[ "$(own_state)" == "digital|-|Corrected title|Zordun Writer|https://covers.example/455.webp" && "$(shape)" == "$before" ]] || { echo "FAIL: rollback over an edit: $(own_state)" >&2; exit 1; }
# shown in the shop again before applying: it stops and changes nothing at all
q >/dev/null <<'SQL'
UPDATE public.reading_editions SET kind = 'book', book_id = 455, title = NULL, author = NULL, cover_url = NULL WHERE edition_key = 'bk-455';
UPDATE public.books SET is_active = true WHERE id = 455;
SQL
if q -f - < "$ROOT/STAGE204_READING_HIDDEN_SHOP_BOOKS.sql" >/dev/null 2>&1; then echo "FAIL: applied although book 455 is shown" >&2; exit 1; fi
[[ "$(own_state)" == "book|455|-|-|-" && "$(shape)" == "$before" ]] || { echo "FAIL: a refused apply changed something" >&2; exit 1; }
q -c "UPDATE public.books SET is_active = false WHERE id = 455" >/dev/null
q -c "CREATE OR REPLACE FUNCTION public.search_reading_books(p_q text) RETURNS jsonb LANGUAGE sql STABLE AS 'select null::jsonb'" >/dev/null
if q -f - < "$ROOT/STAGE204_READING_HIDDEN_SHOP_BOOKS.sql" >/dev/null 2>&1; then echo "FAIL: overwrote a changed function" >&2; exit 1; fi
echo "STAGE204 isolated checks passed"
