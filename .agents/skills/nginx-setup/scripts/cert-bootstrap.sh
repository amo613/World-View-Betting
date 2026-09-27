#!/usr/bin/env bash
# cert-bootstrap.sh — obtain the FIRST Let's Encrypt certificate for a Dockerized
# nginx, solving the chicken-and-egg: nginx won't start with a config that
# references a cert that doesn't exist yet, but the ACME webroot challenge needs
# nginx already running to serve it.
#
# What it does:
#   1. writes a temporary self-signed cert at the expected live path,
#   2. starts nginx (HTTP works; HTTPS serves the dummy),
#   3. deletes the dummy and requests the real cert via certbot (webroot),
#   4. reloads nginx to pick up the real cert.
#
# Expects the docker-compose layout from assets/docker-compose.yml:
#   ./certbot/conf  -> /etc/letsencrypt   ./certbot/www -> /var/www/certbot
# and an nginx server block already serving /.well-known/acme-challenge/ on :80
# plus the tls-intermediate include pointing at /etc/letsencrypt/live/<domain>/.
#
# Usage:
#   ./cert-bootstrap.sh -d example.com -d www.example.com -e you@example.com
#   ./cert-bootstrap.sh -d example.com -e you@example.com --staging   # test first!
set -euo pipefail

DOMAINS=()
EMAIL=""
STAGING=""
COMPOSE="docker compose"
DATA="./certbot"

while [ $# -gt 0 ]; do
  case "$1" in
    -d) DOMAINS+=("$2"); shift 2 ;;
    -e) EMAIL="$2"; shift 2 ;;
    --staging) STAGING="--staging"; shift ;;
    --data) DATA="$2"; shift 2 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown arg: $1"; exit 2 ;;
  esac
done

[ "${#DOMAINS[@]}" -gt 0 ] || { echo "need at least one -d <domain>"; exit 2; }
[ -n "$EMAIL" ] || { echo "need -e <email>"; exit 2; }

PRIMARY="${DOMAINS[0]}"
LIVE="$DATA/conf/live/$PRIMARY"
CERT_ARGS=(); for d in "${DOMAINS[@]}"; do CERT_ARGS+=(-d "$d"); done

echo ">> [1/4] writing a temporary self-signed cert at $LIVE"
mkdir -p "$LIVE" "$DATA/www"
openssl req -x509 -nodes -newkey rsa:2048 -days 1 \
  -keyout "$LIVE/privkey.pem" -out "$LIVE/fullchain.pem" \
  -subj "/CN=$PRIMARY" >/dev/null 2>&1
cp "$LIVE/fullchain.pem" "$LIVE/chain.pem"   # so ssl_trusted_certificate resolves

echo ">> [2/4] starting nginx with the dummy cert"
$COMPOSE up -d nginx
sleep 3

echo ">> [3/4] deleting dummy and requesting the real certificate"
rm -rf "$DATA/conf/live/$PRIMARY" "$DATA/conf/archive/$PRIMARY" "$DATA/conf/renewal/$PRIMARY.conf" 2>/dev/null || true
$COMPOSE run --rm --entrypoint "\
  certbot certonly --webroot -w /var/www/certbot \
    ${CERT_ARGS[*]} \
    --email $EMAIL --agree-tos --no-eff-email --non-interactive \
    $STAGING" certbot

echo ">> [4/4] reloading nginx with the real certificate"
$COMPOSE exec nginx nginx -s reload

echo
echo "Done. Verify:  curl -I https://$PRIMARY"
echo "If you used --staging (untrusted test cert), re-run WITHOUT --staging for a real one."
echo "Renewal is handled by the certbot + nginx loops in docker-compose.yml."
echo "Test renewal any time:  $COMPOSE run --rm --entrypoint 'certbot renew --dry-run' certbot"
