#!/usr/bin/env bash
set -eu

stack_dir="${RUNNER_TEMP:?}/notification-stack"
start_log="$RUNNER_TEMP/notification-stack-start.log"
private_text='authorization|password|secret|token|api[_ -]?key|bearer|postgres(ql)?://|eyJ[a-zA-Z0-9_-]{12}|sb_(publishable|secret)_'
problem='error|fail|timed? out|timeout|unhealthy|not ready|denied|refused|reset by peer|bad gateway|service unavailable|too many requests|no space left'
transient='timed? out|timeout|context deadline exceeded|connection (reset|refused)|unexpected EOF|temporarily unavailable|too many requests|toomanyrequests|bad gateway|service unavailable|health check.*fail|unhealthy|TLS handshake timeout|(HTTP|status code|response status)[: ]+(429|502|503|504)'

for attempt in 1 2; do
  if supabase start --workdir "$stack_dir" --exclude studio,imgproxy,edge-runtime,logflare,vector,supavisor,inbucket > "$start_log" 2>&1; then
    exit 0
  fi
  echo "Native notification fixture stack startup failed on attempt $attempt" >&2
  # The CLI sometimes prints local credentials. Show only diagnostic lines and
  # Docker service status. Keep private CLI output off shared artifacts.
  grep -Ei "$problem" "$start_log" | grep -Eiv "$private_text" | tail -12 | cut -c1-480 >&2 || true
  docker ps -a --filter name=supabase_ --format '{{.Names}}: {{.Status}}' >&2 || true
  if [[ "$attempt" == 2 ]] || ! grep -Eiq "$transient" "$start_log"; then
    exit 1
  fi
  sleep 4
done
