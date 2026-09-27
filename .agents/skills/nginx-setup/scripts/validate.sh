#!/usr/bin/env bash
# validate.sh — verify an nginx config before/after it goes live.
# Runs three checks that together catch most real problems:
#   1. nginx -t         syntax + basic sanity
#   2. gixy             SECURITY lint (add_header trap, weak SSL, SSRF patterns) — if installed
#   3. curl -I          reads the LIVE response, catching dropped headers / broken redirects
#
# Usage:
#   ./validate.sh                                  # host nginx, no URL checks
#   ./validate.sh -c nginx_container               # nginx running in a container
#   ./validate.sh -u https://example.com -u http://example.com   # also check live responses
#   ./validate.sh -c web_nginx -u https://example.com            # combine
set -uo pipefail

CONTAINER=""
URLS=()
CONF="/etc/nginx/nginx.conf"

while getopts "c:u:f:h" opt; do
  case "$opt" in
    c) CONTAINER="$OPTARG" ;;
    u) URLS+=("$OPTARG") ;;
    f) CONF="$OPTARG" ;;
    h) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option"; exit 2 ;;
  esac
done

fail=0
run_nginx() { if [ -n "$CONTAINER" ]; then docker exec "$CONTAINER" "$@"; else "$@"; fi; }

echo "== 1. nginx -t (syntax) =="
if run_nginx nginx -t; then
  echo "   OK"
else
  echo "   FAILED — fix syntax before reloading (a bad config takes the site down on reload)."
  fail=1
fi
echo

echo "== 2. gixy (security lint) =="
if command -v gixy >/dev/null 2>&1; then
  gixy "$CONF" || { echo "   gixy reported issues (review above)."; fail=1; }
elif [ -n "$CONTAINER" ] && docker exec "$CONTAINER" sh -c 'command -v gixy' >/dev/null 2>&1; then
  docker exec "$CONTAINER" gixy "$CONF" || { echo "   gixy reported issues."; fail=1; }
else
  echo "   gixy not installed — skipping. Install with: pip install gixy   (or gixy-ng)"
  echo "   It catches the add_header inheritance trap and weak SSL that nginx -t cannot."
fi
echo

if [ "${#URLS[@]}" -gt 0 ]; then
  echo "== 3. Live response headers (curl -I) =="
  for u in "${URLS[@]}"; do
    echo "-- $u"
    curl -sSIk --max-time 10 "$u" | sed 's/^/   /' || { echo "   request failed"; fail=1; }
    echo
  done
  echo "   Check: is the security-header set present on EVERY route (add_header trap)?"
  echo "   Check: does http:// return 301 -> https://?  Is the status what you expect?"
  echo
fi

echo "== reload (only after checks pass) =="
echo "   host:   sudo nginx -s reload   (or: systemctl reload nginx)"
echo "   docker: docker exec ${CONTAINER:-<container>} nginx -s reload"
echo "   Reload, NOT restart — reload keeps existing connections alive."
echo

if [ "$fail" -eq 0 ]; then echo "RESULT: checks passed."; else echo "RESULT: issues found (see above)."; fi
exit "$fail"
