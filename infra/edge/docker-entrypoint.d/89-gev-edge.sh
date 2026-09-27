#!/bin/sh
# The edge's start script (spec 0020), run by the image's entrypoint before NGINX:
# checks the required settings, switches the limits to dry run in observe mode, and
# writes the mode dependent parts (the limits' dry run, our own rules), and starts the
# forwarder, restarted whenever it dies. Busybox compatible.
set -eu

: "${EDGE_SECRET:?EDGE_SECRET is required}"
: "${WEB_UPSTREAM:?WEB_UPSTREAM is required}"
: "${ENGINE_UPSTREAM:?ENGINE_UPSTREAM is required}"
EDGE_MODE="${EDGE_MODE:-observe}"
case "$EDGE_MODE" in
  observe | enforce) ;;
  *) echo "EDGE_MODE must be observe or enforce, got $EDGE_MODE" >&2; exit 1 ;;
esac

# Observe mode: the limits only log what they would reject (NGINX 1.17.1 and 1.17.6).
if [ "$EDGE_MODE" = "observe" ]; then
  printf 'limit_req_dry_run on;\nlimit_conn_dry_run on;\n' > /etc/nginx/conf.d/00-edge-mode.conf
else
  : > /etc/nginx/conf.d/00-edge-mode.conf
fi

# Our own rules: log only in observe, deny in enforce (shield child).
if [ "$EDGE_MODE" = "enforce" ]; then action='ctl:ruleEngine=On,deny,status:403'; else action='pass'; fi
sed "s/@GEV_ACTION@/$action/" /etc/modsecurity.d/gev-rules.conf \
  > /etc/modsecurity.d/owasp-crs/rules/REQUEST-899-GEV-OWN-RULES.conf

mkdir -p /var/log/nginx /var/log/modsecurity/audit
: > /var/log/nginx/rejected.log

(while :; do
  /usr/local/bin/gev-forwarder.sh
  echo "edge: forwarder exited, restarting" >&2
  sleep 1
done) &
echo "edge: mode $EDGE_MODE, web $WEB_UPSTREAM, engine $ENGINE_UPSTREAM"
