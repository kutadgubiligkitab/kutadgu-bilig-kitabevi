#!/bin/bash
# LOCAL ONLY: throwaway Postgres + PostgREST 14.5 with the Stage 141 migration. `start` / `stop`.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_reading_e2e"; PORT="${READING_PGRST_PORT:-3041}"; BIN="${POSTGREST_BIN:-/tmp/postgrest}"
CONF="/tmp/${DB}.conf"; PIDF="/tmp/${DB}.pid"
stop() { [[ -f "$PIDF" ]] && kill "$(cat "$PIDF")" >/dev/null 2>&1 || true; rm -f "$PIDF"; sudo -u postgres psql -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\" WITH (FORCE);" >/dev/null 2>&1 || true; }
case "${1:-start}" in
  stop) stop; exit 0;;
esac
stop
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\";" >/dev/null
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN CREATE ROLE authenticator LOGIN PASSWORD 'postgrest-local' NOINHERIT; END IF;
END $$;
SQL
q() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$ROOT/scripts/stage127-isolated-fixture.sql" >/dev/null
q -f "$ROOT/STAGE141_FREE_READING.sql" >/dev/null
q -f "$ROOT/STAGE142_READING_AUDIENCE.sql" >/dev/null
q -f "$ROOT/STAGE143_READING_CONFIRM_PUBLISH.sql" >/dev/null
q -f "$ROOT/STAGE144_READING_SUBMIT_FLOW.sql" >/dev/null
q -f "$ROOT/STAGE145_READING_BOOKS_LIST.sql" >/dev/null
q <<SQL
GRANT anon, authenticated TO authenticator;
GRANT CONNECT ON DATABASE "${DB}" TO authenticator;
GRANT USAGE ON SCHEMA public TO authenticator, anon, authenticated;
-- the E2E book: store stock is zero and the book is hidden from sales on purpose (reading must be independent of both)
UPDATE public.books SET title='100 Questions', author='E2E Author', stock=0, is_active=false, image_url='/covers/e2e.webp' WHERE id=1;
INSERT INTO public.reading_runner_tokens (label, token_sha256) VALUES ('e2e', encode(sha256(convert_to('e2e-runner-token-0123456789abcdef0123456789','UTF8')),'hex'));
SQL
cat > "$CONF" <<EOF2
db-uri = "postgres://authenticator:postgrest-local@127.0.0.1:5432/${DB}"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "01234567890123456789012345678901"
server-port = ${PORT}
EOF2
"$BIN" "$CONF" >"/tmp/${DB}.log" 2>&1 &
echo $! > "$PIDF"
for _ in $(seq 1 40); do curl -sf -o /dev/null "http://127.0.0.1:${PORT}/" && { echo "stack ready on ${PORT}"; exit 0; }; sleep 0.25; done
echo "PostgREST did not start" >&2; cat "/tmp/${DB}.log" >&2; exit 1
