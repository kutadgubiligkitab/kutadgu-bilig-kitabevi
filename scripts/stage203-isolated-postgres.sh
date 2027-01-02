#!/bin/bash
# Stage 203 (a linked reading book shows the shop's title and author) on a throwaway local database: only linked books
# that are not shop-book editions change, everything else answers as before, and the rollback restores the old functions.
# Does not use production. Set PGHOST / PGPORT for a cluster that is not on the default port.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage203_$$"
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
# the functions as they are live: Stage 201's list, and the three others that the rollback file holds
q -f - < "$ROOT/STAGE201_READING_COVER_SOURCES.sql" >/dev/null
for fn in 'public._reading_meta(' 'public.search_reading_books(' 'private.reading_edition_authors('; do
  awk -v start="CREATE OR REPLACE FUNCTION $fn" 'index($0, start) == 1 { on = 1 } on { print } on && /^\$function\$;/ { exit }' \
    "$ROOT/STAGE203_READING_LINKED_FOLLOWS_SHOP_ROLLBACK.sql" | q -f - >/dev/null
done
q >/dev/null <<'SQL'
-- a linked reading book whose own title and author differ from the shop's, one linked to a book that is not approved,
-- and one that is not linked
INSERT INTO public.books (id, title, author, price, created_at, source, is_active, is_new, is_recommended, is_bestseller, sales_count, is_featured, isbn, updated_at, stock, submission_status)
VALUES (9001, 'Shop title zzqx', 'Shop Writer', 1, now(), 'x', true, false, false, false, 0, false, '', now(), 1, 'approved'),
       (9002, 'Waiting title', 'Waiting Writer', 1, now(), 'x', true, false, false, false, 0, false, '', now(), 1, 'pending');
INSERT INTO public.catalog_identities VALUES
  ('cccccccc-0000-0000-0000-000000000001', 'Shop Writer', public.catalog_identity_key('Shop Writer'), now(), 'shop-writer'),
  ('cccccccc-0000-0000-0000-000000000002', 'Own Writer', public.catalog_identity_key('Own Writer'), now(), 'own-writer');
INSERT INTO public.book_credits VALUES (9001, 'cccccccc-0000-0000-0000-000000000001', 'author', 1);
INSERT INTO public.reading_editions (id, edition_key, kind, book_id, title, author, status, audience, published_version_id, published_at)
SELECT ('aaaaaaaa-0000-0000-0000-00000000000' || n)::uuid, k, 'digital', b, 'Own title ' || n, 'Own Writer', 'published', 'public',
       ('bbbbbbbb-0000-0000-0000-00000000000' || n)::uuid, now()
FROM (VALUES (1, 'dg-s203linked', 9001), (2, 'dg-s203waiting', 9002), (3, 'dg-s203alone', NULL::int)) t(n, k, b);
INSERT INTO public.reading_versions (id, edition_id, version, status, page_count, verified_at)
SELECT ('bbbbbbbb-0000-0000-0000-00000000000' || n)::uuid, ('aaaaaaaa-0000-0000-0000-00000000000' || n)::uuid, 'v1', 'prepared', 1, now()
FROM generate_series(1, 3) n;
CREATE FUNCTION public.t_row(k text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws('|', i->>'title', i->>'author',
    (SELECT public._reading_meta(e)->>'title' FROM public.reading_editions e WHERE e.edition_key = k),
    (SELECT public._reading_meta(e)->>'author' FROM public.reading_editions e WHERE e.edition_key = k),
    (SELECT string_agg(c.display_name, ',') FROM public.reading_editions e, LATERAL private.reading_edition_authors(e) a(id)
       JOIN public.catalog_identities c ON c.id = a.id WHERE e.edition_key = k))
  FROM jsonb_array_elements(public.reading_public_editions()) i WHERE i->>'editionId' = k $$;
SQL

keys="'dg-s203linked','dg-s203waiting','dg-s203alone'"
# every listed book that is not a linked reading book, and the editions of the linked ones
linked="SELECT e.edition_key FROM public.reading_editions e JOIN public.books b ON b.id = e.book_id
  WHERE e.kind <> 'book' AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL"
list() { q -tA -c "SELECT jsonb_agg(i ORDER BY i->>'editionId') FROM jsonb_array_elements(public.reading_public_editions()) i WHERE i->>'editionId' NOT IN ($linked)"; }
rest() { q -tA -c "SELECT jsonb_agg((i - 'title' - 'author') ORDER BY i->>'editionId') FROM jsonb_array_elements(public.reading_public_editions()) i"; }
row() { q -tA -c "SELECT public.t_row('$1')"; }
found() { q -tA -c "SELECT public.search_reading_books('$1')->'editions' ? 'dg-s203linked'"; }
shape() { q -tA -c "SELECT string_agg(p.oid::regprocedure::text || ':' || md5(prosrc) || ':' || coalesce(proacl::text,'-') || ':' || coalesce(proconfig::text,'-') || ':' || prosecdef, E'\n' ORDER BY p.oid::regprocedure::text) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private')"; }
before_shape="$(shape)"; before_list="$(list)"; before_rest="$(rest)"; waiting="$(row dg-s203waiting)"; alone="$(row dg-s203alone)"
[[ "$(row dg-s203linked)" == "Own title 1|Own Writer|Own title 1|Own Writer|Own Writer" ]] || { echo "FAIL: before: $(row dg-s203linked)" >&2; exit 1; }

q -f - < "$ROOT/STAGE203_READING_LINKED_FOLLOWS_SHOP.sql" >/dev/null
q -f - < "$ROOT/STAGE203_READING_LINKED_FOLLOWS_SHOP.sql" >/dev/null   # a second apply is harmless
want="Shop title zzqx|Shop Writer|Shop title zzqx|Shop Writer|Shop Writer"
[[ "$(row dg-s203linked)" == "$want" ]] || { echo "FAIL: linked: $(row dg-s203linked)" >&2; exit 1; }
[[ "$(found zzqx)" == "t" ]] || { echo "FAIL: search does not find the shop title" >&2; exit 1; }
[[ "$(row dg-s203waiting)" == "$waiting" && "$(row dg-s203alone)" == "$alone" && "$(list)" == "$before_list" && "$(rest)" == "$before_rest" ]] || { echo "FAIL: something else changed" >&2; exit 1; }
wrong="$(q -tA -c "SELECT count(*) FROM jsonb_array_elements(public.reading_public_editions()) i
  JOIN public.reading_editions e ON e.edition_key = i->>'editionId' JOIN public.books b ON b.id = e.book_id
  WHERE e.edition_key IN ($linked) AND (i->>'title' <> btrim(b.title) OR i->>'author' <> btrim(coalesce(b.author, ''))
     OR public._reading_meta(e)->>'title' <> i->>'title' OR public._reading_meta(e)->>'author' <> i->>'author')")"
[[ "$wrong" == "0" ]] || { echo "FAIL: $wrong linked books do not follow the shop" >&2; exit 1; }

q -f - < "$ROOT/STAGE203_READING_LINKED_FOLLOWS_SHOP_ROLLBACK.sql" >/dev/null
[[ "$(shape)" == "$before_shape" ]] || { echo "FAIL: rollback does not restore the old functions" >&2; exit 1; }
q -c "CREATE OR REPLACE FUNCTION public.search_reading_books(p_q text) RETURNS jsonb LANGUAGE sql STABLE AS 'select null::jsonb'" >/dev/null
if q -f - < "$ROOT/STAGE203_READING_LINKED_FOLLOWS_SHOP.sql" >/dev/null 2>&1; then echo "FAIL: overwrote a changed function" >&2; exit 1; fi
echo "STAGE203 isolated checks passed"
