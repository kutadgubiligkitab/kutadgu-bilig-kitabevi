#!/bin/bash
# Stage 201 (counting what the security policy blocked) on a throwaway local database: only the website server can
# write, the table stays private, the size stays bounded, it is safe to run twice and the undo removes it.
# Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage201_$$"
cleanup() { sudo -u postgres psql -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\";" >/dev/null
q() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
# The roles and default rights as on the live project: new functions are open to everyone unless revoked.
q >/dev/null <<'SQL'
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
  END LOOP;
END $$;
CREATE SCHEMA private;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
SQL
is() { [[ "$2" == "$3" ]] || { echo "FAILED: $1: $2 (expected $3)" >&2; exit 1; }; }
add() { q -tA -c "SET ROLE $1" -c "SELECT public.csp_report_add('$2', '$3', '$4')" >/dev/null 2>&1 && echo ok || echo refused; }
lines() { q -tA -c "SELECT count(*) || ',' || coalesce(sum(hits), 0) FROM private.csp_reports"; }

q -f "$ROOT/STAGE201_CSP_REPORTS.sql"; q -f "$ROOT/STAGE201_CSP_REPORTS.sql"
is "the public key is refused" "$(add anon img-src https://a.example /)" refused
is "a signed-in reader is refused" "$(add authenticated img-src https://a.example /)" refused
is "the public roles cannot read the table" "$(q -tA -c "SET ROLE anon" -c "SELECT 1 FROM private.csp_reports" >/dev/null 2>&1 && echo read || echo refused)" refused
is "the server writes" "$(add service_role img-src https://a.example /)" ok
add service_role img-src https://a.example / >/dev/null
is "the same line is counted, not repeated" "$(lines)" "1,2"
add service_role img-src "" / >/dev/null
add service_role img-src "https://$(printf 'a%.0s' {1..120})" / >/dev/null
is "empty or too long values are ignored" "$(lines)" "1,2"
q -c "INSERT INTO private.csp_reports (day, directive, blocked, page) SELECT (now() AT TIME ZONE 'utc')::date, 'img-src', 'https://n' || g || '.example', '/' FROM generate_series(1, 300) g LIMIT 199" >/dev/null
add service_role img-src https://one-too-many.example / >/dev/null
is "no more than 200 lines a day" "$(q -tA -c "SELECT count(*) FROM private.csp_reports")" 200
add service_role img-src https://a.example / >/dev/null
is "a known line still counts when the day is full" "$(q -tA -c "SELECT hits FROM private.csp_reports WHERE blocked = 'https://a.example'")" 3
q -c "DELETE FROM private.csp_reports" >/dev/null
q -c "INSERT INTO private.csp_reports (day, directive, blocked, page) VALUES ((now() AT TIME ZONE 'utc')::date - 31, 'img-src', 'data', '/'), ((now() AT TIME ZONE 'utc')::date - 30, 'img-src', 'data', '/')" >/dev/null
add service_role font-src data / >/dev/null
is "lines older than 30 days are removed" "$(q -tA -c "SELECT count(*) FROM private.csp_reports")" 2
q -f "$ROOT/STAGE201_CSP_REPORTS_ROLLBACK.sql" >/dev/null 2>&1; q -f "$ROOT/STAGE201_CSP_REPORTS_ROLLBACK.sql" >/dev/null 2>&1
is "the undo removes both" "$(q -tA -c "SELECT count(*) FROM (SELECT to_regclass('private.csp_reports')::text AS x UNION ALL SELECT to_regprocedure('public.csp_report_add(text,text,text)')::text) t WHERE x IS NOT NULL")" 0
q -f "$ROOT/STAGE201_CSP_REPORTS.sql"
is "it applies again after the undo" "$(add service_role img-src https://a.example /)" ok
echo "stage201 checks: PASS"
