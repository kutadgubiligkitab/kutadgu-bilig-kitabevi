#!/bin/bash
# Apply STAGE141 on a throwaway local database, run assertions, rollback, re-apply. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage141_$$"
cleanup() { sudo -u postgres psql -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\";" >/dev/null
q() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$ROOT/scripts/stage127-isolated-fixture.sql" >/dev/null
q -f "$ROOT/STAGE141_FREE_READING.sql" >/dev/null
# applying twice must fail loudly, not silently
if q -f "$ROOT/STAGE141_FREE_READING.sql" >/dev/null 2>&1; then echo "re-apply should be refused" >&2; exit 1; fi
q -f "$ROOT/scripts/stage141-isolated-assertions.sql" 2>&1 | grep -E "PASS|result|ERROR|STAGE141" 
# Stage 142 (preview/public separation) on top of the state the Stage 141 assertions left behind.
q -f "$ROOT/STAGE142_READING_AUDIENCE.sql" >/dev/null
if q -f "$ROOT/STAGE142_READING_AUDIENCE.sql" >/dev/null 2>&1; then echo "stage 142 re-apply should be refused" >&2; exit 1; fi
q -f "$ROOT/scripts/stage142-isolated-assertions.sql" 2>&1 | grep -E "PASS|result|ERROR|STAGE142"
# Stage 143 (one-checkbox confirm + publish).
q -f "$ROOT/STAGE143_READING_CONFIRM_PUBLISH.sql" >/dev/null
if q -f "$ROOT/STAGE143_READING_CONFIRM_PUBLISH.sql" >/dev/null 2>&1; then echo "stage 143 re-apply should be refused" >&2; exit 1; fi
q -f "$ROOT/scripts/stage143-isolated-assertions.sql" 2>&1 | grep -E "PASS|result|ERROR|STAGE143"
# Stage 144 (one-submit flow: intent, idempotent submit, auto-publish after verified preparation).
q -f "$ROOT/STAGE144_READING_SUBMIT_FLOW.sql" >/dev/null
if q -f "$ROOT/STAGE144_READING_SUBMIT_FLOW.sql" >/dev/null 2>&1; then echo "stage 144 re-apply should be refused" >&2; exit 1; fi
q -f "$ROOT/scripts/stage144-isolated-assertions.sql" 2>&1 | grep -E "PASS|result|ERROR|STAGE144"
# Stage 145 (compact list + single show action).
q -f "$ROOT/STAGE145_READING_BOOKS_LIST.sql" >/dev/null
if q -f "$ROOT/STAGE145_READING_BOOKS_LIST.sql" >/dev/null 2>&1; then echo "stage 145 re-apply should be refused" >&2; exit 1; fi
q -f "$ROOT/scripts/stage145-isolated-assertions.sql" 2>&1 | grep -E "PASS|result|ERROR|STAGE145"
# Stage 155 (page progress): applied, checked, rolled back, applied again, then removed before the older rollbacks.
q -f "$ROOT/STAGE155_READING_PAGE_PROGRESS.sql" >/dev/null
q -f "$ROOT/scripts/stage155-isolated-assertions.sql" 2>&1 | grep -E "PASS|result|ERROR|STAGE155"
q -f "$ROOT/STAGE155_READING_PAGE_PROGRESS_ROLLBACK.sql" >/dev/null
q -f "$ROOT/STAGE155_READING_PAGE_PROGRESS.sql" >/dev/null
q -f "$ROOT/STAGE155_READING_PAGE_PROGRESS_ROLLBACK.sql" >/dev/null
# Stage 154 (page selection): applied, checked, rolled back, applied again, then removed before the older rollbacks.
q -f "$ROOT/STAGE154_READING_PAGE_SELECTION.sql" >/dev/null
q -f "$ROOT/scripts/stage154-isolated-assertions.sql" 2>&1 | grep -E "PASS|result|ERROR|STAGE154"
q -f "$ROOT/STAGE154_READING_PAGE_SELECTION_ROLLBACK.sql" >/dev/null
q -f "$ROOT/STAGE154_READING_PAGE_SELECTION.sql" >/dev/null
q -f "$ROOT/STAGE154_READING_PAGE_SELECTION_ROLLBACK.sql" >/dev/null
# Concurrency: several runners claim at the same instant (released together by an advisory-lock barrier).
TK="runner-token-0123456789abcdef0123456789abcdef"
q -c "
DO \$\$ DECLARE ed uuid; vid uuid; i int; BEGIN
  INSERT INTO public.reading_editions (edition_key, kind, title) VALUES ('conc-test', 'digital', 'Concurrency') RETURNING id INTO ed;
  FOR i IN 1..3 LOOP
    vid := gen_random_uuid();
    INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_bytes) VALUES (vid, ed, i, 'v'||i, 'queued', 'reading-source/c/'||vid||'.pdf', 100);
    INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (vid, 1, 'queued');
  END LOOP;
END \$\$;" >/dev/null
race() {   # race N -> prints one line per worker (claimed job id or empty)
  local n="$1" out; out="$(mktemp -d)"
  sudo -u postgres psql -d "$DB" -q -c "SELECT pg_advisory_lock(4242); SELECT pg_sleep(2);" >/dev/null &
  local ctl=$!
  sleep 0.5
  for i in $(seq 1 "$n"); do
    sudo -u postgres psql -d "$DB" -tA -q -c "SELECT pg_advisory_lock_shared(4242); SET ROLE anon; SELECT public.reading_runner_claim('$TK', 'w$i')->>'jobId';" > "$out/$i" 2>"$out/$i.err" &
  done
  wait
  cat "$out"/[0-9]* | grep -E '^[0-9a-f-]{36}$' || true
  cat "$out"/*.err | grep -i error >&2 || true
  rm -rf "$out"
}
round1="$(race 8)"
[[ "$(echo "$round1" | grep -c .)" == 3 && "$(echo "$round1" | sort -u | grep -c .)" == 3 ]] || { echo "concurrent claim round 1 wrong: [$round1]" >&2; exit 1; }
[[ "$(q -tA -c "SELECT count(*) FROM public.reading_jobs j JOIN public.reading_versions v ON v.id=j.version_id JOIN public.reading_editions e ON e.id=v.edition_id WHERE e.edition_key='conc-test' AND j.status='running' AND j.attempt=1")" == 3 ]] || { echo "round 1 state wrong" >&2; exit 1; }
q -c "UPDATE public.reading_jobs SET lease_until = now() - interval '1 minute' WHERE status = 'running'" >/dev/null   # all three runners died
round2="$(race 8)"
[[ "$(echo "$round2" | grep -c .)" == 3 && "$(echo "$round2" | sort -u | grep -c .)" == 3 ]] || { echo "concurrent claim round 2 wrong: [$round2]" >&2; exit 1; }
dups="$(q -tA -c "SELECT count(*) FROM (SELECT version_id FROM public.reading_jobs WHERE status IN ('running','queued') GROUP BY 1 HAVING count(*) > 1) d")"
att="$(q -tA -c "SELECT string_agg(DISTINCT attempt::text, ',') FROM public.reading_jobs WHERE status='running'")"
[[ "$dups" == 0 && "$att" == 2 ]] || { echo "after dead-runner recovery: duplicate active jobs=$dups attempts=$att" >&2; exit 1; }
echo "PASS concurrent claims: 8 racing runners -> 3 distinct jobs, none twice; after 3 dead runners -> 3 attempt-2 jobs, none duplicated"
q -f "$ROOT/STAGE145_READING_BOOKS_LIST_ROLLBACK.sql" >/dev/null
[[ "$(q -tA -c "SELECT count(*) FROM pg_proc WHERE proname IN ('reading_admin_books','reading_admin_show')")" == 0 ]] || { echo "stage 145 functions left behind" >&2; exit 1; }
q -f "$ROOT/STAGE145_READING_BOOKS_LIST.sql" >/dev/null   # re-applies
q -f "$ROOT/STAGE145_READING_BOOKS_LIST_ROLLBACK.sql" >/dev/null
q -f "$ROOT/STAGE144_READING_SUBMIT_FLOW_ROLLBACK.sql" >/dev/null
[[ "$(q -tA -c "SELECT count(*) FROM pg_proc WHERE proname IN ('reading_admin_submit','_reading_publish_core','reading_admin_queue')")" == 0 ]] || { echo "stage 144 functions left behind" >&2; exit 1; }
[[ "$(q -tA -c "SELECT count(*) FROM information_schema.columns WHERE table_name='reading_editions' AND column_name IN ('publish_intent_at','client_key')")" == 0 ]] || { echo "stage 144 columns left behind" >&2; exit 1; }
q -f "$ROOT/STAGE144_READING_SUBMIT_FLOW.sql" >/dev/null   # re-applies
q -f "$ROOT/STAGE144_READING_SUBMIT_FLOW_ROLLBACK.sql" >/dev/null
q -f "$ROOT/STAGE143_READING_CONFIRM_PUBLISH_ROLLBACK.sql" >/dev/null
[[ "$(q -tA -c "SELECT count(*) FROM pg_proc WHERE proname='reading_admin_publish_confirmed'")" == 0 ]] || { echo "stage 143 function left behind" >&2; exit 1; }
[[ "$(q -tA -c "SELECT count(*) FROM public.reading_permissions WHERE confirmed_at IS NOT NULL AND (basis IS NULL OR rights_holder IS NULL)")" == 0 ]] || { echo "stage 143 rollback left an invalid confirmation" >&2; exit 1; }
q -f "$ROOT/STAGE143_READING_CONFIRM_PUBLISH.sql" >/dev/null   # re-applies
q -f "$ROOT/STAGE143_READING_CONFIRM_PUBLISH_ROLLBACK.sql" >/dev/null
q -f "$ROOT/STAGE142_READING_AUDIENCE_ROLLBACK.sql" >/dev/null
# Stage 142 rolled back: the Stage 141 public functions are back and serve a published edition again; no audience objects remain.
[[ "$(q -tA -c "SELECT count(*) FROM information_schema.columns WHERE table_name='reading_editions' AND column_name='audience'")" == 0 ]] || { echo "audience column left behind" >&2; exit 1; }
[[ "$(q -tA -c "SELECT count(*) FROM pg_proc WHERE proname LIKE 'reading\_preview%' OR proname='reading_admin_set_audience'")" == 0 ]] || { echo "preview functions left behind" >&2; exit 1; }
q -f "$ROOT/STAGE142_READING_AUDIENCE.sql" >/dev/null   # and it re-applies
q -f "$ROOT/STAGE142_READING_AUDIENCE_ROLLBACK.sql" >/dev/null
q -f "$ROOT/STAGE141_FREE_READING_ROLLBACK.sql" >/dev/null
left="$(q -tA -c "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE '%reading%'")"
tabs="$(q -tA -c "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'reading\\_%'")"
books="$(q -tA -c "SELECT count(*) FROM public.books")"
[[ "$left" == 0 && "$tabs" == 0 && "$books" -ge 50 ]] || { echo "rollback incomplete: funcs=$left tables=$tabs books=$books" >&2; exit 1; }
q -f "$ROOT/STAGE141_FREE_READING.sql" >/dev/null
echo "STAGE141 isolated postgres: PASS (apply, assertions, rollback leaves 0 reading objects and $books books, re-apply)"
