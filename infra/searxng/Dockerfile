# The Railway service for the evidence search (spec 0017 evidence child): the official
# image with our settings; reachable only over private networking. Set SEARXNG_SECRET,
# and PORT=8080 (the image listens on 8080; Railway's healthcheck uses PORT).
# Built from the repo root: `docker build -f infra/searxng/Dockerfile .`
FROM searxng/searxng:latest
COPY infra/searxng/settings.yml /etc/searxng/settings.yml
