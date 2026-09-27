# 0020 child. Railway infrastructure

## Summary

Railway gets a new `edge` service as the public entry, the engine becomes private and the web's old domain only redirects, the Telegram variables move to the services that use them, and the project file `.railway/railway.ts` is brought in line with what actually runs: restart policies, the real Redis volume, and every secret declared as `preserve()`. Two orphan volumes that cost storage and serve nothing are deleted. The cut over keeps the old domains alive until the edge is proven.

## Live state found on 2026-09-26

| Item | Live | In `.railway/railway.ts` today |
|---|---|---|
| Restart policy engine, web | `ON_FAILURE`, 10 retries on the service | declared the same; the plan still reports a change (null to `ON_FAILURE`) on the deploy config |
| Redis volume | `redis-volume-at1m`, 5 GB, 172 MB used, mounted at `/data` on Redis | declared as `redis-volume` (so the plan wants to create a new one) |
| `redis-volume` | exists, 98 KB, attached to nothing | (the name the file uses) |
| `gev-db-volume` | exists, 54 MB, attached to nothing (from the deleted TimescaleDB container) | declared |
| `TELEGRAM_BOT_TOKEN` | on web | not declared |
| `TELEGRAM_BOT_USERNAME` | on engine | not declared |
| Engine private address | `[::]:8080`, web calls `http://engine.railway.internal:8080` | declared |
| Web listen address | `0.0.0.0` (IPv4 only) | the web's `startCommand` in `.railway/railway.ts` (`next start -H 0.0.0.0`) overrides the Dockerfile's `CMD` |
| Public domains | web and engine each have one generated domain | not expressible in the file; managed with the CLI |
| PgBouncer | 3 replicas, a public TCP proxy on 5432, unused by the apps | declared; left unchanged at the engineer's request |

## Design

**The `edge` service** in `.railway/railway.ts`: source GitHub `amo613/World-View-Betting` branch `main`, Dockerfile `infra/edge/Dockerfile`, build context the repo root, watch paths `infra/edge/**`, region `europe-west4` next to web, engine, Postgres and Redis, `numReplicas: 1` (scaling is changing this number), restart `ON_FAILURE` with 10 retries, health check `/healthz`, one generated public domain (created with the CLI), and the environment:

| Variable | Value |
|---|---|
| `PORT` | `8080` |
| `EDGE_SECRET` | `preserve()` |
| `EDGE_MODE` | `observe` (later `enforce`) |
| `ALLOWED_METHODS` | `GET HEAD POST OPTIONS DELETE` |
| `MODSEC_RULE_ENGINE` | `DetectionOnly` (later `On`) |
| `PARANOIA`, `BLOCKING_PARANOIA` | `1` |
| `ANOMALY_INBOUND` | `5` |
| `WEB_UPSTREAM` | `web.railway.internal:3000` |
| `ENGINE_UPSTREAM` | `engine.railway.internal:8080` |

**Web**: `PORT=3000` pinned so the edge knows the private port (checked first against the port the old domain targets, so the old domain keeps working); both the Dockerfile and the `startCommand` in `.railway/railway.ts` start `next start -H ::` (IPv4 and IPv6); `EDGE_SECRET`, `SOCKET_TICKET_SECRET` and `TELEGRAM_BOT_USERNAME` `preserve()`; `EDGE_INTERNAL_URL` `http://edge.railway.internal:8080`; `REQUIRE_EDGE=1` from the cut over on, which turns the old domain into a redirect to the edge; `NEXT_PUBLIC_REALTIME_WS_URL` kept until the cut over, then removed (the client uses the same origin).

**Engine**: `EDGE_SECRET`, `SOCKET_TICKET_SECRET` and `TELEGRAM_BOT_TOKEN` `preserve()`; `REQUIRE_EDGE=1` from the cut over on; `ENGINE_MODE` unset (full); its public domain removed with the CLI at the cut over.

**Redis**: the start command adds `--maxmemory 768mb --maxmemory-policy volatile-lru` (rate limiting child).

**What `preserve()` means.** The file declares that the variable must exist on the service, but its value lives only on Railway and the file never sets or overwrites it; secrets stay out of the repository while the file still documents every variable a service needs. Values are set with `railway variable set <NAME> --stdin --service <svc> --skip-deploys` and never printed.

**Volumes.** The file names the live `redis-volume-at1m` as the Redis volume and drops `redis-volume` and `gev-db-volume`. The two orphans are deleted after a final check that neither is attached (the engineer approved this on 2026-09-26).

**Restart policy.** Declared `ON_FAILURE` with 10 retries on engine, web and edge; applying it only makes the deploy config match the service setting that is already live.

**Telegram.** Today the web holds the bot token and the engine the bot name, so the web's `/api/me/telegram` reports "not set up" and the engine never polls the bot. The values move: the token to the engine, the name to the web (read with names only, values never shown), both declared `preserve()`.

**When the file changes.** Because any resource left out of the file is deleted on `apply`, the `edge` service and the renamed Redis volume enter `.railway/railway.ts` in the same change that first deploys the edge (task 5), never later. The restart policies and the orphan deletes come in task 23.

**Apply.** Every change goes through `railway config plan`, reviewed, then `railway config apply`; the plan after the last step must show no change. Domains change only through the Railway CLI (`railway domain`), since the file cannot express them. Deleting the orphan volumes and removing the engine's domain are destructive steps done only at their task in the build plan.

## Cut over

1. Deploy `edge` with its new domain while web and engine keep their public domains; the engineer adds the edge domain to Privy's allowed origins right away, so signing in works on both. The old URL keeps working.
2. Verify through the edge domain: the live header chain check, the WebSocket, a signed in trade, the load profile and the acceptance scripts (slice 6).
3. Set `REQUIRE_EDGE=1` on web and engine, remove the engine's public domain with the CLI, remove `NEXT_PUBLIC_REALTIME_WS_URL` and rebuild the web. From here the edge serves everything, and the web's old domain answers pages with a redirect to the edge and API calls with 403.
4. Share the new URL; old links keep working through the redirect.

**Rollback**: unset `REQUIRE_EDGE` (the old web domain serves pages again at once) and add the engine's public domain back with `NEXT_PUBLIC_REALTIME_WS_URL` pointing at it; Privy still lists the old domain. The edge can stay or be removed.

## Short rationale

Taking the backends off the public path is what makes the edge a real gate: the engine loses its domain, and the web's old domain only redirects, so nothing can be walked around, while old links keep working and the rollback is one variable. Moving the site to a new domain is the price, since Railway ties a generated domain to its service; a custom domain later is a single change on `edge`. Declaring the real volume and deleting the orphans makes the project file a true description of the project again, so `plan` becomes a trustworthy check.
