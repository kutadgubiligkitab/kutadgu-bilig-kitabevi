#!/bin/bash
# Stage 193 (readers' notes) on a throwaway local database, on top of Stages 168 to 183 and the live wording:
# the migration is applied twice, rolled back to exactly the shape before it, applied again and then tried.
# Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage193_$$"
cleanup() { sudo -u postgres psql -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\" ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8';" >/dev/null
q() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$ROOT/scripts/stage127-isolated-fixture.sql" >/dev/null
for f in STAGE141_FREE_READING STAGE142_READING_AUDIENCE STAGE143_READING_CONFIRM_PUBLISH STAGE144_READING_SUBMIT_FLOW \
         STAGE145_READING_BOOKS_LIST STAGE146_READING_GENERATED_COVER STAGE147_READING_FIRST_PUBLISHED STAGE148_READING_ADMIN_PUBLISH_DELETE \
         STAGE149_READING_BATCH1 STAGE150_READING_PUBLISH_COVER_KEY STAGE154_READING_PAGE_SELECTION STAGE155_READING_PAGE_PROGRESS \
         STAGE156_READING_HIDDEN_UNTIL_PUBLISHED STAGE157_READING_UPLOAD_SAFETY STAGE159_READING_REVIEW_FIXES STAGE164_READING_PUBLISHED_REFS STAGE166_READING_QUEUE_PROGRESS_CANCEL STAGE167_READING_SPLIT_PAGES; do
  q -f "$ROOT/$f.sql" >/dev/null 2>&1
done
q -f "$ROOT/scripts/stage168-isolated-fixture.sql" >/dev/null
q -f "$ROOT/STAGE168_READING_COMMUNITY.sql" >/dev/null 2>&1
q -f "$ROOT/scripts/stage169-isolated-fixture.sql" >/dev/null
q -f "$ROOT/STAGE169_READING_SOCIAL.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE172_FORUM_UPGRADE.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE173_THREADS_AND_SHELF.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE174_READING_SETTINGS.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE175_REQUESTS_OFFLINE_REMINDER.sql" >/dev/null 2>&1
# everything the migration may touch: functions, tables, columns, constraints, indexes, triggers and storage rules
shape() { q -tA -c "SELECT string_agg(x, E'\n' ORDER BY x) FROM (
  SELECT 'f:' || n.nspname || '.' || proname || '(' || pg_get_function_identity_arguments(p.oid) || '):' || md5(prosrc) || ':' || coalesce(proacl::text,'-') AS x FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private')
  UNION ALL SELECT 't:' || n.nspname || '.' || relname || ':' || relkind::text || ':' || coalesce(relacl::text,'-') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public','private','storage')
  UNION ALL SELECT 'c:' || table_schema || '.' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default,'-') FROM information_schema.columns WHERE table_schema IN ('public','private')
  UNION ALL SELECT 'k:' || conrelid::regclass::text || ':' || conname || ':' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace::regnamespace::text IN ('public','private')
  UNION ALL SELECT 'g:' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'p:' || policyname || ':' || cmd FROM pg_policies) s"; }
# as on the live project before Stage 176
q -c "ALTER TABLE public.books ADD COLUMN source text, ADD COLUMN updated_at timestamptz NOT NULL DEFAULT '2026-01-01';
  CREATE FUNCTION public.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.updated_at = now(); RETURN NEW; END';
  CREATE TRIGGER books_touch_updated_at BEFORE UPDATE ON public.books FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();" >/dev/null
q -f "$ROOT/STAGE170_READING_LINK_SHOP_BOOK.sql" >/dev/null 2>&1; q -f "$ROOT/STAGE171_READING_DELETE_ANY.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE176_KIDS_READERS.sql" >/dev/null 2>&1

for f in STAGE178A_SAFETY STAGE178B_WRITING STAGE178C_COMMUNITY STAGE179_FIXES STAGE181_POST_STYLE STAGE183_BOOK_REQUESTS; do
  q -f "$ROOT/$f.sql" >/dev/null 2>&1 || { q -f "$ROOT/$f.sql"; exit 1; }
done
# The live project says «ئوقۇرمەن» where these files say «ئەزا» (stage189_reading_reader_wording, kept with the app).
q <<'SQL' >/dev/null
DO $$
DECLARE r record; def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('private.reading_name(uuid)', '''ئەزا''', '''ئوقۇرمەن'''), ('private.reading_person(uuid)', '''ئەزا''', '''ئوقۇرمەن'''),
      ('private.reading_auto_hide(text,uuid)', 'ئەزا خەۋەر', 'ئوقۇرمەن خەۋەر'), ('public.reading_admin_reports(boolean)', 'ئەزا بېتى', 'ئوقۇرمەن بېتى'),
      ('public.reading_admin_report_cards(boolean)', 'ئەزا بېتى', 'ئوقۇرمەن بېتى')) v(fn, a, b) LOOP
    def := pg_get_functiondef(r.fn::regprocedure);
    IF position(r.a IN def) = 0 THEN RAISE EXCEPTION 'wording: % is not as expected', r.fn; END IF;
    EXECUTE replace(def, r.a, r.b);
  END LOOP;
END $$;
SQL
# Every function the stage changes must read here exactly as it did on the live project when the stage was written.
while read -r fn want; do
  got="$(q -tA -c "SELECT md5(prosrc) FROM pg_proc WHERE oid = '$fn'::regprocedure")"
  [[ "$got" == "$want" ]] || { echo "$fn differs from the live project" >&2; exit 1; }
done <<'LIVE'
public.reading_report(text,uuid,text,text) 959f7e0d6d983dddd3e3f873fca74cbb
private.reading_auto_hide(text,uuid) f7b89e4cc7f8f412a136a2dbb34fc42b
public.reading_admin_report_cards(boolean) 5310152aeca321955d0664ab37cc9466
public.reading_admin_reports(boolean) 1f6454b40e77f93c30918ae82047198f
public.reading_admin_moderate(text,uuid,text) f6433b524678bb975864186d0aefbc40
public.reading_admin_ban(text,uuid,integer) 490c4778b44f20f0286c21113e660895
public.reading_admin_text(text,uuid) f08076f59a008c77a8e4b6ea5efc1cd5
public.reading_admin_resolve_report(uuid,text) 6ebd4db8c06d1786af2c71c338507db9
private.reading_notify(uuid,uuid,text,text,text,jsonb,text) ed4be183244d32b6ec9fab8bb614352d
public.reading_sender_claim() a57f799309013d78b09b9a4793a1d5b5
public.reading_bell_list(text,boolean,timestamptz,integer) d7715e47545946d228b47e46dc4dda5e
public.reading_notices_list(timestamptz,integer) f76c3e842f718c8689fbfa8ab3a27ed3
public.reading_notify_settings_get() 1c52fe3dc8d43faeaa42f6c54963c7cf
public.reading_notify_settings_set(jsonb) e04045aa4f4cb58bc887cdf7e285f2ef
LIVE
# A new table on Supabase can start out open to the app, so the stage has to close it itself.
q -c "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated;
  GRANT USAGE ON SCHEMA public, auth TO anon, authenticated;" >/dev/null

before="$(shape)"
q -f "$ROOT/STAGE193_READER_NOTES.sql" >/dev/null 2>&1 || { q -f "$ROOT/STAGE193_READER_NOTES.sql"; exit 1; }
full="$(shape)"
q -f "$ROOT/STAGE193_READER_NOTES.sql" >/dev/null 2>&1   # safe to run again
[[ "$(shape)" == "$full" ]] || { echo "second run differs" >&2; diff <(echo "$full") <(shape) >&2; exit 1; }
rollback() { q -f "$ROOT/STAGE193_READER_NOTES_ROLLBACK.sql" >/dev/null 2>&1 || { q -f "$ROOT/STAGE193_READER_NOTES_ROLLBACK.sql"; exit 1; }; }
rollback; rollback   # safe to run again
[[ "$(shape)" == "$before" ]] || { echo "rollback did not restore the previous shape" >&2; diff <(echo "$before") <(shape) >&2; exit 1; }
q -f "$ROOT/STAGE193_READER_NOTES.sql" >/dev/null 2>&1
[[ "$(shape)" == "$full" ]] || { echo "re-apply differs" >&2; diff <(echo "$full") <(shape) >&2; exit 1; }
q -tA -f "$ROOT/scripts/stage193-assertions.sql" 2>&1 | grep -E "assertions: PASS" || { q -tA -f "$ROOT/scripts/stage193-assertions.sql" 2>&1 | grep -E "ERROR|FAILED|DETAIL|CONTEXT|LINE" >&2; exit 1; }
# rolled back again after use
rollback
[[ "$(shape)" == "$before" ]] || { echo "rollback after use did not restore the previous shape" >&2; diff <(echo "$before") <(shape) >&2; exit 1; }
echo "STAGE193 isolated postgres: PASS"
