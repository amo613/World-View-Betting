# 0020 child. Verification and calibration

## Summary

Protection that blocks real users is worse than none, so this spec is proven four ways: unit tests for every rule, an integration suite that runs the real edge config with the engine's protection mode and a header echoing stand in for the web, a 10 minute heavy session in a real browser that must never trip anything, and a calibration run that pushes every class until it would act. Only then does each layer switch from observe to enforce, and a live script checks it on Railway.

## Unit tests (run with `npm test` and `cargo test -p engine`)

| Area | What is proven | AC |
|---|---|---|
| IP key | IPv4 kept, IPv6 cut to /64, mapped IPv4 in IPv6 (`::ffff:1.2.3.4`) treated as IPv4, junk rejected | AC-13 |
| Client IP | edge secret present and correct uses `X-Real-IP`; wrong or missing falls back; constant time compare; `REQUIRE_EDGE` refuses | AC-2, AC-20 |
| Sliding window | a fixed clock across window edges, exact counts at `W − 1` and `W + 1`, no double burst at the boundary, rejected requests do not extend the window | AC-13 |
| Lua parity | the TypeScript model and the Lua script (run in a real Redis in the integration suite, and through `redis::Script` in Rust) agree on the same table of cases | AC-13, AC-25 |
| Keys and exemptions | user key when signed in, IP backstop, visitor key, the admin wallet and the allowlist skip app limits but not bans | AC-13, AC-14 |
| Classes | every route and method (except `OPTIONS`) has exactly one class; unwrapped handlers fail the test | AC-14 |
| Private addresses | loopback, private, unique local and link local addresses are never limited, struck or banned | AC-2, AC-10 |
| Identity header | a request carrying only `x-gev-user-id` is anonymous for admin and chat (already in `features/admin/identity-header.test.ts`) | security model |
| Map budget | `mapBudget(count)` equals count × 30 × 2 for the web registry's count, and rises when a layer is added to a test registry | AC-14, AC-27 |
| Fallback | Redis errors and slow answers switch every class to memory; the breaker skips Redis for 5 s; one log line per minute | AC-16 |
| Modes | observe records `would_limit` and passes; enforce answers the 429 contract with every header | AC-13, AC-17 |
| Geocoding | cache hit skips the call; the global pace allows 1 per second; busy answers 503 | AC-19 |
| Client back off | background loads wait `Retry-After`; user actions show the notice once | AC-18 |
| Strikes and bans | only rule 949110 and scanner rules strike; 5 strikes in 10 minutes ban for 1 hour, a second ban within 30 days lasts 24 hours, honeypots ban at once, three abuse closes make one strike, the allowlist never bans, observe records `would_ban` only, a manual ban always writes | AC-10 |
| Gate | 204 without a ban, 403 with `X-Ban-Until` with one, IPv6 /64 match | AC-11 |
| Events | the contract 5 shape, one event per subject, rule and window, `sec:count` daily counts, stream trimming, top IP counting, the forwarder's mode stamping | AC-5, AC-10, AC-12 |
| Socket limits | 21st socket per IP closes (enforce) or records (observe), heartbeat and key expiry, 61st subscribe message in 10 s, a 64 channel resubscribe in one message passes, 65th subscription, 4 KB message, 16 KB `auth` | AC-20 |
| Socket sign in | a valid ticket grants its wallets' portfolio and its inbox; another wallet's portfolio is refused; expiry pauses owner channels only; a forged or expired ticket stays anonymous; `inbox:did:privy:...` parses | AC-21 |

## Integration suite (`npm run test:edge`)

`infra/edge/docker-compose.yml` starts the front stand in for Railway's edge (it appends to `X-Forwarded-For` and balances the edge instances), the edge, Redis, the engine in `ENGINE_MODE=protection`, and the stub web that echoes headers; the suite (`tests/edge/*.test.ts`, its own Vitest config) runs against it and takes it down after. It is started on demand only, and never runs a second full engine.

- Header chain: a request with `X-Forwarded-For: 203.0.113.9` through the front stand in reaches the stub web with the test client's real address as `X-Real-IP` (the stand in appended it last); `X-Edge-Auth` from the client is replaced; the web's `REQUIRE_EDGE` behavior is covered by its unit tests. (AC-2)
- Routing: `/ws` upgrades and delivers a public channel; `/internal/gate`, `/templates/validate`, `/oracle/1`, `/viewers` and `/health` of the engine answer 404 through the edge; `/healthz` answers 200 with every backend stopped; static assets pass a burst far past the page zone without a 429. (AC-1, AC-4)
- Edge limits: a burst past each zone gets 429 with `Retry-After` and the JSON body in enforce, and is logged with `REJECTED_DRY_RUN` and forwarded as an edge `limit` event in observe; `limit_conn` holds. (AC-5)
- Shield: every line of `tests/edge/corpus/attacks.txt` (SQL injection, XSS, path traversal, command injection, the OWASP top probes, honeypot paths, scanner agents) is blocked in enforce mode and recorded in observe mode; every item of `tests/edge/corpus/benign.json` passes in enforce mode. (AC-8, AC-9)
- Strikes and the gate: five attack requests from one address lead to a ban and a 403 with `banned` and `until` from the gate, while a single rule block answers `blocked`; `scripts/protection-unban.ts` against the Compose Redis lets it through within 30 s; with the engine stopped the edge still serves pages (fail open). (AC-10, AC-11)
- Micro cache: the second identical public API request within 15 s is a `HIT`, a request with a cookie is a `BYPASS`. (AC-6)
- Scaling: the whole suite runs a second time with two edge instances behind a small round robin. (AC-3)
- Config quality: `nginx -t` and Gixy pass on the rendered config. (AC-7)

**The corpora.** `attacks.txt` is built from the CRS project's regression payloads and the OWASP testing guide examples, one request per line. `benign.json` is sampled by `scripts/protection-corpus.ts` from real Railway data (market questions and rules, chat messages, hint texts, geocoding queries, news headlines used as search text) plus hand written hard cases ("Will the SELECT committee vote before Friday?", "Drop in Bitcoin below $100k?", "O'Brien wins", "<3 this market", a base64 signed transaction, a JSON RPC `getMultipleAccounts` body, `DELETE /api/areas/<id>`, `DELETE /api/push`, the Privy sign in return `/?privy_oauth_code=...&privy_oauth_state=...`). Every CRS exclusion added later brings its own benign line.

## Load profile (AC-27)

`scripts/protection-load.ts` drives a real headless browser (Playwright) against the edge domain for 10 minutes: a cold load (empty cache) in two tabs at once, every map layer on, a map move or zoom every 2 to 4 seconds, playback of 24 hours once, the market list open, a market popup with ticks and trades, and the markets and analysis panels in turn. It reads the security events afterwards and passes only with zero `would_limit` and zero `would_block` events for its address, and it reports the highest request rate per class it produced (the evidence for `MAP_MOVES_PER_MINUTE` and the class numbers).

## Calibration (the engineer's manual run)

`scripts/protection-calibrate.ts` runs only while every layer is in observe mode. For each app class and each edge zone it raises the request rate from one address step by step (for example 50, 100, 200, 400, 800 per minute) and prints, per step, which layer recorded `would_limit`, `would_block` or an edge `REJECTED_DRY_RUN`, read from the security events (the edge rejections arrive there through the forwarder). The engineer and the agent run it hard against every route class, compare the first acting rate with the load profile's peak, and set each class's final number to at least three times that peak before the switch. Its report is saved under `docs/.agent-cache/research/protection-calibration.md` for the record.

## Live acceptance (AC-28)

`scripts/e2e-protection.ts`, against the edge domain on Railway:
1. The existing `scripts/e2e.ts`, `e2e-optimistic.ts`, `e2e-events.ts`, `e2e-free-form.ts` and `e2e-exits.ts` still pass after the cut over. They talk to the chain, Postgres and Redis directly and call web modules in process, so they prove the platform still works with the backends private; `e2e-optimistic.ts` reaches the engine's admin actions through the new one shot `engine admin <market> <action>` (no loops, like `engine void`) instead of HTTP. `chat-ws-probe.ts` and `verify-reads.ts` run against the edge domain.
2. Per class, a burst past the limit gives `would_limit` events (observe) or 429 with the contract headers (enforce).
3. An attack probe gives a `would_block` event (observe) or 403, a strike count, a ban after five, and a 403 from the gate (enforce); `scripts/protection-unban.ts` lifts the ban and the next request passes within 30 s.
4. After the cut over, the web's old domain redirects pages to the edge and answers its API with 403, and the engine's old domain no longer answers.
5. The Railway plan is clean.

## Short rationale

The only failure the engineer ruled out entirely is a real user being blocked, and only a real browser session measures what real use costs, so the load profile is a gate, not a report. Calibrating in observe mode before enforce turns the numbers from guesses into measurements, and running the existing acceptance scripts through the edge proves the new front door changes nothing that already works.
