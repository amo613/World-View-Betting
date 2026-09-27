#!/bin/sh
# The edge forwarder (spec 0020, shield child): every second it posts the new lines
# of the ModSecurity audit log and of the rejected limit log to the engine's
# /internal/shield-hit, and empties a file once all of it was sent. Losing lines (a
# restart, a failed post) costs strikes, never a block. Busybox compatible.
set -u

URL="http://${ENGINE_UPSTREAM}/internal/shield-hit"
AUDIT=/var/log/modsecurity/audit/audit.log
LIMIT=/var/log/nginx/rejected.log
TMP=$(mktemp -d)
MAX_BYTES=4194304 # one post; a larger backlog (a flood) is skipped with a warning
KEEP_BYTES=1048576 # empty a fully sent file above this size

# The size of a file, 0 while it does not exist yet.
size_of() { if [ -f "$1" ]; then echo $(($(wc -c < "$1"))); else echo 0; fi; }

# forward <file> <source> <offset>: prints the new offset.
forward() {
  size=$(size_of "$1")
  off=$3
  [ "$size" -lt "$off" ] && off=0 # emptied or recreated
  if [ "$size" -gt "$off" ]; then
    n=$((size - off))
    if [ "$n" -le "$MAX_BYTES" ]; then
      tail -c +$((off + 1)) "$1" | head -c "$n" > "$TMP/$2"
      curl -fsS -m 5 -o /dev/null -X POST \
        -H "X-Edge-Auth: ${EDGE_SECRET}" -H "X-Edge-Mode: ${EDGE_MODE}" -H "X-Edge-Source: $2" \
        -H "Content-Type: application/x-ndjson" --data-binary "@$TMP/$2" "$URL" \
        || echo "forwarder: $2 post failed" >&2
    else
      echo "forwarder: $2 backlog of $n bytes skipped" >&2
    fi
    off=$size
  elif [ "$off" -gt "$KEEP_BYTES" ]; then
    : > "$1"
    off=0
  fi
  echo "$off"
}

audit_off=$(size_of "$AUDIT")
limit_off=$(size_of "$LIMIT")
while :; do
  audit_off=$(forward "$AUDIT" audit "$audit_off")
  limit_off=$(forward "$LIMIT" limit "$limit_off")
  sleep 1
done
