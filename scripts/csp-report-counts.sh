#!/bin/bash
# Daily counts of what the website's security policy blocked, or would block (Workers Analytics Engine).
# Needs CLOUDFLARE_ACCOUNT_ID and a token that may only read analytics (Account > Account Analytics > Read).
# The token is taken from CLOUDFLARE_API_TOKEN, or added by the cloud session for api.cloudflare.com.
# Anyone can send a report, so read the values as untrusted text.
#
#   bash scripts/csp-report-counts.sh          last 7 days
#   bash scripts/csp-report-counts.sh 30       last 30 days
set -euo pipefail
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
DAYS="${1:-7}"
[[ "$DAYS" =~ ^[0-9]{1,2}$ ]] || { echo "days must be a number up to 99" >&2; exit 1; }
QUERY="SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, blob1 AS rule, blob2 AS blocked, blob3 AS page,
  SUM(_sample_interval) AS reports
FROM kutadgu_csp_reports
WHERE timestamp > NOW() - INTERVAL '${DAYS}' DAY
GROUP BY day, rule, blocked, page
ORDER BY day DESC, reports DESC
LIMIT 200
FORMAT JSON"
auth=()
if [[ -n "${CLOUDFLARE_API_TOKEN:-}" ]]; then auth=(-H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}"); fi
curl -sS --fail-with-body "${auth[@]}" --data-binary "$QUERY" \
  "https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/analytics_engine/sql"
echo
