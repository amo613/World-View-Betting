# 0019. Information and engagement wave

**Date**: 2026-09-26
**Status**: In Progress

## Summary

The research of 2026-09-26 (five strands: the three map repos, the three market repos, prediction markets 2026, OSINT feeds and UX, differentiation) found that no other product opens its own markets from a clicked map event and resolves them from the feed the map shows. This wave makes that loop visible and richer: what resolves a market is shown before the trade, the map carries more resolvable signals, markets gain social proof and a return loop (watchlist, alerts, leaderboard, follows), and larger pieces add playback, analysis, auto suggestions from breaking events, a public API and conditional exits on chain. The engineer asked for every recommendation except the two pre-mainnet items (replacing the TeleGeography cable source, and guardrails for war markets), which stay open.

## Requirements

**User stories**:
- As a bettor I see, before I trade, exactly which source and value will decide the market, and what happens in edge cases.
- As a visitor I find what moves: busy and moving markets, markets near me, markets on the map sized by their pool.
- As a returning user I get alerts for markets I watch, traders I follow and areas I watch.
- As an analyst I read the map over time: playback, anomalies, GPS interference, outages, space weather, storms, disasters.

**Acceptance criteria** (the contract). Phase A, quick wins:
- **AC-1** Viewers: the engine counts the WebSocket connections subscribed to any channel of a market and publishes `market:{id}:viewers` (state, `{count}`) on change; the market popup and the cards show "N watching" from 2 upward.
- **AC-2** Edge cases: every market carries `edge_cases` (jsonb) with the fixed keys `death`, `postponement`, `source_outage`, `revision`, `ambiguity`, each an enum action (`resolve_no`, `void`, `next_value`, `wait`, `admin`, `not_applicable`) plus a short text. Data kinds get code defaults per kind; the agent fills them for free form rules and code rejects a missing key or an unknown action. The popup shows them as "What happens if".
- **AC-3** Sorts: the list sorts by Busy (default), Movers (largest chance change over 1 h and 24 h from trades) and Hot (6 hour volume and trade count), all from the rows, with a minimum pool so thin pools do not rank.
- **AC-4** Space weather (NOAA SWPC Kp), tropical storms (NHC current storms) and disasters (GDACS events with green, orange, red) are map layers; GDACS no longer arrives only as news.
- **AC-5** Live feel: the time left turns amber under 1 hour and red under 10 minutes; a chance that changes live flashes; the chart marks the viewer's own buys and sells.
- **AC-6** Share state: the URL carries `market`, `country`, `nav`, `layers` and `view` (lon, lat, zoom) and restores them.
- **AC-7** A legend for the active layers, layer presets (Conflict, Hazards, Traffic, Markets, Economy) and the day/night terminator.
- **AC-8** The instability layer credits its real sources (UCDP, GDELT, Jev ratings, USGS, FIRMS).

Phase B, market information:
- **AC-9** Resolution readout: before the trade the popup shows the source, the feed parameters (query, threshold, comparator), the live value against the line (engine `/oracle/readout/{market}`, cached 60 s), the grace and revision window and the fallback source; after resolution it shows the deciding value and time.
- **AC-10** Pins scale with the pool and are colored by chance; the "On the map" filter can narrow to markets closing within 1 hour in the current view.
- **AC-11** Duplicates: creating a market from a map event whose template and binding match an open market (within its radius and horizon) opens that market instead; every creatable event offers 2 to 3 templates.
- **AC-12** Chart markers: map events within the market's radius during the chart window (quakes, conflict, news, disasters) mark the chart.
- **AC-13** External odds: a market drafted from a Polymarket or Kalshi seed shows that venue's current price, labelled as an outside reference.
- **AC-14** AI track record: a draft stores the agent's prior (bps) with model and prompt version; resolved markets feed a Brier score per kind; the popup shows the prior and the model and prompt versions of the rules and any AI decision.
- **AC-15** Creator profiles `/creator/{wallet}`: markets created, volume, fees earned, dispute rate; opt in per user (`users.public_profile`).
- **AC-16** Leaderboard: weekly (resets Monday 00:00 UTC) and all time, realized P&L from final paid markets only, win streaks, the viewer's rank and P&L in the status bar; faucet only after a verified login.
- **AC-17** Share card: a winning position has a share page with a 1200 by 630 image and a post to X link.

Phase C, data:
- **AC-18** New resolvable feeds, each as layer plus template plus readout: Kp (`hazard` `kp:`), NHC category (`hazard` `storm:`), Energy-Charts negative day ahead prices (`energy_price`), Launch Library 2 launches (`launch`), WHO disease outbreak news (`outbreak`), OFAC and UN sanctions list additions (`sanctions`), FAA ground stops (`ground_stop`).
- **AC-19** Multi source median: weather temperature markets read Open-Meteo, MET Norway and (in the US) NWS and take the median of the available readings (at least 2); conflict count markets require GDELT and UCDP to agree within the market's tolerance or escalate.
- **AC-20** CII v4: travel advisory floors (US level 4 floors at 60, level 3 at 40), a security part from military flights over the country against its own week, an information part from internet outages (IODA), named bands (Low, Guarded, Elevated, High, Severe) and a 24 hour change that alerts watchers.
- **AC-21** GPS interference: hourly per grid cell the share of aircraft reporting `nac_p` 7 or below (from our flight readings), shown as a layer and resolvable (`gps_jam`).
- **AC-22** OSINT channels: public Telegram channel previews of a curated list, tagged by bloc, shown as a layer and offered to the optimistic resolver as evidence that never decides alone.

Phase D, return loop:
- **AC-23** Watchlist and alerts: a user stars markets and sets alerts (chance crosses X, closes within 1 hour, a proposal opens on a market they hold, resolved); delivery in app (inbox with unread count, live over the socket), by web push (VAPID) and by Telegram when `TELEGRAM_BOT_TOKEN` is set and the user linked the bot.
- **AC-24** Follow traders who opted in; an alert when they trade.
- **AC-25** Watch areas: a user draws a rectangle or circle; new events of chosen layers and new markets inside it alert. "Near me" filters markets by distance from the browser's location (opt in, never stored).

Phase E, larger pieces:
- **AC-26** Auto suggestions: breaking events (quake from M6, GDACS orange or red, a country wide internet outage, a strong Kp) draft markets into the AI approval; they share the 10 a day factory quota with priority.
- **AC-27** Playback: a time bar over the last 24 hours replays event layers and the selected market's chance at 1 to 300 times speed.
- **AC-28** Analysis: headline keyword spikes against their own week, per country z-score anomalies per layer, convergence cells (several signals at once) and "the market moved before the news" on market pages.
- **AC-29** Judge by three models: free form and politics decisions ask `AGENT_MODEL` plus two more (`AGENT_JUDGE_MODELS`); two of three must agree, else escalation.
- **AC-30** Public read API `/api/public/v1` (markets, a market, layers, country brief) with a per IP rate limit, an MCP endpoint `/api/mcp` with the same reads as tools, and an embeddable market widget `/embed/market/{id}`.
- **AC-31** A command palette (Cmd K) over markets, countries, layers and actions; a time filter (1 h, 24 h, 7 d) for event layers; the interface in German and English.
- **AC-32** Conditional exits on chain: `place_exit_order` (owner, market, outcome, shares, trigger chance and direction, minimum payout), `cancel_exit_order`, and a permissionless `execute_exit_order` that sells only when the pool's chance meets the trigger, paid to the owner; the keeper cranks due orders; the ticket offers "sell when the chance reaches X".

Out of scope (kept open by the engineer): the cable data licence and the war market guardrails, both before mainnet.

## Decision

- Every new feed arrives as a triad: a layer, a template and a readout, so resolvability ranks before looks. Unofficial or non commercial feeds stay display and evidence only.
- Alerts run in the engine (it sees trades, lifecycle and timers); delivery channels are pluggable; the in app inbox is the baseline and never needs a key.
- Conditional exits are enforced by the program, not by a delegated key: the crank cannot sell outside the owner's trigger and minimum.
- Auto suggestions stay inside the engineer's 10 a day quota.

## Build plan

Phases A to E in order, each pushed after its tests and a live check on Railway. The program change (AC-32) ships with LiteSVM tests and a devnet upgrade.

## Rationale

The research report `reports/Neue Features und Wettbewerbsvergleich.md` (local) and its notes; the recommendations Q1 to Q8, M1 to M7 and M9 to M15, and L1 to L10 map to AC-1 to AC-32.
