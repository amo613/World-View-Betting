# TLS / HTTPS with Let's Encrypt

Two separate problems: (1) the TLS *config* nginx serves, and (2) *getting and
renewing* the certificate. Tutorials cover (1) and the first half of (2), then
forget renewal — which is where it actually breaks.

## 1. The TLS config nginx serves

Don't hand-pick ciphers. Use the **Mozilla SSL Configuration Generator**
(ssl-config.mozilla.org) — pick **Intermediate** (TLS 1.2 + 1.3, works for
essentially all real clients) unless you *know* every client supports TLS 1.3
(then **Modern**). Template: `assets/snippets/tls-intermediate.conf`. The shape:

```nginx
ssl_certificate     /etc/letsencrypt/live/example.com/fullchain.pem;
ssl_certificate_key /etc/letsencrypt/live/example.com/privkey.pem;

ssl_protocols TLSv1.2 TLSv1.3;
ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:...;  # from Mozilla
ssl_prefer_server_ciphers off;      # Mozilla intermediate: all ciphers are strong

ssl_session_timeout 1d;
ssl_session_cache shared:MozSSL:10m;   # ~40,000 sessions; shared across workers
ssl_session_tickets off;

# OCSP stapling (faster handshakes; needs the chain)
ssl_stapling on;
ssl_stapling_verify on;
ssl_trusted_certificate /etc/letsencrypt/live/example.com/chain.pem;

# HSTS — see caution below
add_header Strict-Transport-Security "max-age=63072000" always;
```

Enable HTTP/2 on the listener: `listen 443 ssl;` then `http2 on;` (nginx ≥ 1.25;
older: `listen 443 ssl http2;`). Redirect HTTP → HTTPS with a tiny server block:

```nginx
server {
    listen 80;
    server_name example.com www.example.com;
    location / { return 301 https://$host$request_uri; }
}
```

**HSTS caution.** Browsers cache HSTS for the whole `max-age` and will refuse
plain HTTP for that period. Start with a **short** `max-age` (e.g. `300`) while
testing. Add `includeSubDomains` only if *every* subdomain is HTTPS. Add `preload`
only if you're certain — removal from the preload list takes months.

## 2. Getting the certificate

Three challenge types; pick by constraints:

- **HTTP-01, webroot method (default with nginx).** certbot writes a file under
  `/.well-known/acme-challenge/`, Let's Encrypt fetches it over port 80. Needs
  port 80 reachable. **No downtime**, and it's the renewal-friendly method. Add
  this location to the port-80 server (before the HTTPS redirect):

  ```nginx
  location /.well-known/acme-challenge/ { root /var/www/certbot; }
  location / { return 301 https://$host$request_uri; }
  ```
  Issue: `certbot certonly --webroot -w /var/www/certbot -d example.com -d www.example.com`

- **DNS-01.** certbot proves control via a DNS TXT record (needs a supported DNS
  provider plugin / API token). **Required for wildcard** certs
  (`*.example.com`), and doesn't need port 80 — good behind restrictive
  firewalls. Example: `certbot certonly --dns-cloudflare -d '*.example.com'`.

- **certbot's nginx plugin** (`certbot --nginx`) edits your config for you on a
  host install. Convenient for a single VPS; less suited to Dockerized nginx
  (it can't reach into another container).

**Behind Cloudflare / a managed LB:** TLS may terminate *there*. If Cloudflare is
in front, use a Cloudflare **Origin Certificate** on nginx (long-lived, only
trusted by Cloudflare) or DNS-01, and set SSL mode to Full (strict). Don't
double-manage certs.

## The chicken-and-egg (first issue in Docker)

nginx won't start if its config references a cert file that doesn't exist yet —
but the webroot challenge needs nginx already running to serve it. Break the
deadlock with `scripts/cert-bootstrap.sh`: it drops a temporary self-signed cert
at the expected path, starts nginx, runs certbot to get the real cert, deletes
the dummy, and reloads. (Alternatively, start nginx with an HTTP-only config
first, obtain the cert, then swap in the HTTPS config.)

## Renewal — the part that silently fails

Certificates last 90 days. Renewal must be automatic *and actually reload nginx*.

**On a host install:** modern certbot installs a systemd timer or cron job
automatically. Add a reload hook so nginx picks up the new cert:
`certbot renew --deploy-hook "systemctl reload nginx"`. The `--deploy-hook` runs
**only when a cert was actually renewed**. Test the whole path without spending a
real issuance: `certbot renew --dry-run`.

**The silent-failure trap:** `certbot renew` returns success for certs that
aren't due yet, so people think renewal works. If your renewal uses the
**standalone** method, it needs port 80 — which nginx is holding — so at the real
renewal it fails to bind and errors out. **Use the webroot method**, which
renews while nginx keeps running, and you avoid this entirely.

**In Docker (nginx and certbot in separate containers):** `--deploy-hook 'nginx
-s reload'` can't reach the other container. Two clean patterns:

1. **Two loops** (classic docker-compose): a certbot container runs
   `certbot renew` every ~12h; the nginx container separately reloads every ~6h
   to pick up any renewed cert. See `assets/docker-compose.yml`.
   ```yaml
   certbot:
     image: certbot/certbot
     volumes: [ ./certbot/conf:/etc/letsencrypt, ./certbot/www:/var/www/certbot ]
     entrypoint: "/bin/sh -c 'trap exit TERM; while :; do certbot renew --webroot -w /var/www/certbot; sleep 12h & wait $${!}; done'"
   nginx:
     # ...
     command: "/bin/sh -c 'while :; do sleep 6h & wait $${!}; nginx -s reload; done & nginx -g \"daemon off;\"'"
   ```
2. **A purpose-built image** that bundles both and handles renewal + reload:
   `jonasal/nginx-certbot` (actively maintained). Least moving parts if you're
   happy to adopt its conventions.

Whichever you choose: point the user at `certbot renew --dry-run` to verify, and
confirm the cert files land on a **volume** so they survive container recreation.
