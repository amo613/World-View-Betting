#!/bin/sh
# `npm run test:edge` (spec 0020 AC-3, AC-7, AC-8, AC-26): start the Compose stack,
# run the edge suite in observe mode and in enforce mode with the CRS blocking, check
# the rendered config with `nginx -t` and Gixy, run the suite again with two edge
# instances behind the front's round robin (both must serve), and always take the
# stack down again.
set -u
cd "$(dirname "$0")/../.."
DC="docker compose -f infra/edge/docker-compose.yml"
status=0

# run <mode> <edge instances> <CRS rule engine>
run() {
  echo "== edge suite, EDGE_MODE=$1, $2 edge instance(s), CRS $3"
  export EDGE_MODE="$1" MODSEC_RULE_ENGINE="$3"
  $DC up -d --build --wait --scale edge="$2" >/dev/null || return 1
  # The front resolves the edges at start: restart it to see every instance.
  $DC restart front >/dev/null || return 1
  npx vitest run --config tests/edge/vitest.config.ts
}

check_config() {
  echo "== nginx -t and Gixy on the rendered config"
  $DC exec -T edge nginx -t || return 1
  tmp=$(mktemp -d)
  $DC cp edge:/etc/nginx "$tmp/nginx" >/dev/null || return 1
  docker run --rm -v "$tmp/nginx:/etc/nginx:ro" python:3.12-alpine \
    sh -c "pip install -q --root-user-action=ignore gixy-ng >/dev/null && gixy /etc/nginx/nginx.conf"
  rc=$?
  rm -rf "$tmp"
  return $rc
}

run observe 1 DetectionOnly || status=1
check_config || status=1
run enforce 1 On || status=1
run observe 2 DetectionOnly || status=1
for id in $($DC ps -q edge); do
  served=$(docker logs "$id" 2>/dev/null | grep '"request_id"' | grep -vc '"path":"/healthz"')
  echo "edge $(echo "$id" | cut -c1-12) served $served requests"
  [ "$served" -gt 0 ] || status=1
done

$DC down -v >/dev/null 2>&1
exit $status
