# The NGINX edge (spec 0020): NGINX, ModSecurity v3 and the OWASP CRS from the
# official image, pinned to one build, plus our server block, snippets and start
# script. Build from the repo root: `docker build -f infra/edge/Dockerfile .`
FROM owasp/modsecurity-crs:4.29.0-nginx-alpine-202609241109

USER root
COPY infra/edge/templates/nginx.conf.template /etc/nginx/templates/nginx.conf.template
COPY infra/edge/templates/conf.d/default.conf.template /etc/nginx/templates/conf.d/default.conf.template
COPY infra/edge/templates/conf.d/logging.conf.template /etc/nginx/templates/conf.d/logging.conf.template
COPY infra/edge/templates/snippets/ /etc/nginx/templates/snippets/
COPY infra/edge/docker-entrypoint.d/89-gev-edge.sh /docker-entrypoint.d/89-gev-edge.sh
COPY infra/edge/forwarder.sh /usr/local/bin/gev-forwarder.sh
COPY infra/edge/modsecurity/gev-rules.conf /etc/modsecurity.d/gev-rules.conf
COPY infra/edge/modsecurity/REQUEST-900-EXCLUSION-RULES-BEFORE-CRS.conf infra/edge/modsecurity/RESPONSE-999-EXCLUSION-RULES-AFTER-CRS.conf /opt/owasp-crs/rules/
# The image's read only filesystem helper must not run. Its build deletes it, but
# Railway's runtime does not honor deleted files of lower layers (whiteouts), so it
# came back and the start died on its missing /usr/local/bootstrap (spec 0020 task 5).
# A file in this layer always wins: overwrite it with a no op instead of deleting it.
RUN printf '#!/bin/sh\n# Disabled: this edge runs on a writable filesystem.\nexit 0\n' \
        > /docker-entrypoint.d/0-move-writables.sh \
    && chmod +x /docker-entrypoint.d/0-move-writables.sh \
    && chmod +x /docker-entrypoint.d/89-gev-edge.sh /usr/local/bin/gev-forwarder.sh \
    && mkdir -p /etc/nginx/snippets /var/log/nginx /tmp/nginx-micro /tmp/nginx-gate \
    && chown -R nginx:nginx /etc/nginx /var/log/nginx /tmp/nginx-micro /tmp/nginx-gate \
       /etc/modsecurity.d/gev-rules.conf /opt/owasp-crs/rules /var/log/modsecurity \
    && nginx -V 2>&1 | grep -q -- '--with-http_auth_request_module'
USER nginx

ENV PORT=8080 \
    EDGE_MODE=observe \
    MODSEC_RULE_ENGINE=DetectionOnly \
    MODSEC_RESP_BODY_ACCESS=off \
    MODSEC_AUDIT_ENGINE=RelevantOnly \
    MODSEC_AUDIT_LOG=/var/log/modsecurity/audit/audit.log \
    MODSEC_AUDIT_LOG_FORMAT=JSON \
    MODSEC_AUDIT_LOG_TYPE=Serial \
    MODSEC_AUDIT_LOG_PARTS=AHZ \
    MODSEC_AUDIT_LOG_RELEVANT_STATUS=^$ \
    MODSEC_REQ_BODY_LIMIT=262144 \
    MODSEC_REQ_BODY_NOFILES_LIMIT=262144 \
    PARANOIA=1 \
    BLOCKING_PARANOIA=1 \
    ANOMALY_INBOUND=5 \
    ALLOWED_METHODS="GET HEAD POST OPTIONS DELETE PATCH" \
    CLIENT_BODY_TIMEOUT=15s \
    KEEPALIVE_TIMEOUT=65s \
    LOGLEVEL=warn
