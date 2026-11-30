#!/usr/bin/env bash
# Run after staging-local-up.sh. SQL fixtures, failed sends and all changes roll back.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
host=${PGHOST:-127.0.0.1}
case "$host" in 127.0.0.1|localhost|::1|/*) ;; *) echo 'A local test database is required.' >&2; exit 1;; esac
export PGPASSWORD=${PGPASSWORD:-postgres}
db=(psql -X -q -h "$host" -p "${PGPORT:-54322}" -U "${PGUSER:-postgres}" -d "${PGDATABASE:-postgres}" -v ON_ERROR_STOP=1)
if [[ $# == 0 ]]; then
  "${db[@]}" -f "$root/supabase/tests/delivery_operations_journey.sql"
elif [[ $# == 2 && $1 == --browser ]]; then
  "${db[@]}" -At -v browser_fixture=1 -f "$root/supabase/tests/delivery_operations_journey.sql" |
    node "$root/scripts/test-delivery-browser.cjs" "$2"
else
  echo 'Usage: test-delivery-operations.sh [--browser http://127.0.0.1:3002]' >&2
  exit 2
fi
