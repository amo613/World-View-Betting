#![allow(dead_code)] // some feature modules (news, radio, social, ...) land their HTTP/WS surface later
use std::sync::Arc;
use std::time::Duration;

use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use ed25519_dalek::SigningKey;
use futures_util::StreamExt;
use serde_json::{json, Value};

mod adsb_gate;
mod agent;
mod alerts;
mod analysis;
mod briefs;
mod chain;
mod cii;
mod config;
mod db;
mod factory;
mod feeds;
mod geo;
mod indexer;
mod ingest;
mod jev;
mod keeper;
mod layers;
mod news;
mod oracle;
mod osint;
mod probe;
mod protection;
mod publish;
mod quotes;
mod radio;
mod realtime;
mod redact;
mod research;
mod scheduler;
mod social;
mod sources;
mod templates;

use chain::accounts::MarketState;
use chain::gateway::{RpcGateway, SolanaGateway};
use chain::program::{program_id, suspend_market_ix, unsuspend_market_ix, void_market_ix};
use config::EngineConfig;
use db::Db;
use feeds::{
    BinanceAdapter, CelestrakAdapter, CoinGeckoAdapter, DiaAdapter, EiaAdapter, EntsoeAdapter,
    FeedRegistry, FlightsMedian, FredAdapter, GdeltAdapter, MockAdapter, NasaFirmsAdapter,
    OpenMeteoAdapter, UsgsAdapter,
};
use keeper::rules::HOLD_ADMIN;
use keeper::{process_market, KeeperOutcome, KeeperParams};
use realtime::bus::Bus;
use realtime::{Channel, Update};

/// The feed adapters the resolution oracle can bind markets to (spec 0006).
fn build_registry() -> FeedRegistry {
    let mut registry = FeedRegistry::new();
    // Conflict, quakes, and the three price sources.
    registry.register(Arc::new(GdeltAdapter::new()));
    registry.register(Arc::new(UsgsAdapter::new()));
    registry.register(Arc::new(CoinGeckoAdapter::new()));
    registry.register(Arc::new(BinanceAdapter::new()));
    registry.register(Arc::new(DiaAdapter::new()));
    // Fires, flights, weather, satellites (spec 0006).
    registry.register(Arc::new(NasaFirmsAdapter::new()));
    // Flight markets: the median of adsb.lol, adsb.fi and OpenSky (spec 0017).
    registry.register(Arc::new(FlightsMedian::new()));
    registry.register(Arc::new(OpenMeteoAdapter::new()));
    registry.register(Arc::new(CelestrakAdapter::new()));
    // Energy and macro (spec 0006), keyed.
    registry.register(Arc::new(EntsoeAdapter::new()));
    registry.register(Arc::new(EiaAdapter::new()));
    registry.register(Arc::new(FredAdapter::new()));
    // The event sources (spec 0017 source adapters): each answers its query with the
    // integer its market's rule decides on.
    registry.register(Arc::new(sources::truth_social::TruthSocialAdapter::new()));
    registry.register(Arc::new(sources::politics::ExecutiveOrders::new()));
    registry.register(Arc::new(sources::politics::Abgeordnetenwatch::new()));
    registry.register(Arc::new(sources::politics::Dawum::new()));
    registry.register(Arc::new(sources::sports::Sports::new()));
    registry.register(Arc::new(sources::signals::Bls::new()));
    registry.register(Arc::new(sources::signals::Hazards::new()));
    registry.register(Arc::new(sources::signals::Attention::new()));
    // Spec 0019 AC-18: power prices, launches, outbreaks and sanctions.
    registry.register(Arc::new(sources::energy::EnergyPrices::new()));
    registry.register(Arc::new(sources::launches::Launches::new()));
    registry.register(Arc::new(sources::outbreaks::Outbreaks::new()));
    registry.register(Arc::new(sources::sanctions::Sanctions::new()));
    // Spec 0019 AC-19: the temperature median of three sources.
    registry.register(Arc::new(feeds::weather::WeatherMedian::new()));
    // The deterministic local source for the end-to-end loop with no network.
    registry.register(Arc::new(MockAdapter::new("mock")));
    registry
}

/// The two more judges of a free form result (spec 0019 AC-29).
fn judges(cfg: &EngineConfig) -> Vec<agent::model::Model> {
    cfg.agent_judge_models
        .iter()
        .map(|m| {
            agent::model::Model::new(
                cfg.openrouter_api_key.clone(),
                m.clone(),
                cfg.agent_budget_daily_usd,
            )
        })
        .collect()
}

/// The alert delivery channels this configuration has (spec 0019 AC-23). Mismatched
/// VAPID keys fail the startup: a half configured push is a mistake, not an option.
fn alert_delivery(cfg: &EngineConfig, bus: Bus) -> alerts::deliver::Delivery {
    let vapid = match (&cfg.vapid_public_key, &cfg.vapid_private_key) {
        (Some(public), Some(private)) => {
            match alerts::push::Vapid::new(private, public, &cfg.vapid_subject) {
                Ok(v) => Some(v),
                Err(e) => {
                    eprintln!("engine startup: VAPID keys: {e}");
                    std::process::exit(1);
                }
            }
        }
        (None, None) => None,
        _ => {
            eprintln!(
                "engine startup: set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, or neither"
            );
            std::process::exit(1);
        }
    };
    alerts::deliver::Delivery {
        bus,
        vapid,
        telegram: cfg
            .telegram_bot_token
            .clone()
            .map(alerts::telegram::Telegram::new),
        http: layers::http(),
    }
}

/// The oracle's signing key (ORACLE_SIGNING_KEY), a key of its own: a resolution or
/// a proposal needs both the keeper and this signature (spec 0017 AC-13).
fn oracle_key(cfg: &EngineConfig) -> SigningKey {
    let seed: [u8; 32] = cfg.oracle_secret_key[..32]
        .try_into()
        .expect("32-byte seed");
    SigningKey::from_bytes(&seed)
}

/// Spec 0017 AC-19 startup check: the permissionless force void must open only after
/// the longest hold, the keeper's grace, the challenge window and the dispute
/// timeout, so it can never strike a market the keeper or a dispute still owns.
fn force_void_timeout_ok(config: &chain::accounts::ConfigState, grace_secs: i64) -> bool {
    config.force_void_timeout_secs
        > agent::rules::LONGEST_HOLD_SECS
            + grace_secs
            + config.challenge_window_secs
            + config.dispute_timeout_secs
}

fn now_ts() -> i64 {
    chrono::Utc::now().timestamp()
}

/// A market lifecycle update for the realtime bus (spec 0012).
fn lifecycle(market_id: u64, seq: i64, payload: &str) -> Update {
    Update {
        channel: Channel::Lifecycle(market_id),
        seq: seq.max(0) as u64,
        payload: payload.to_string(),
    }
}

#[tokio::main]
async fn main() {
    // Dev convenience: load .env.local if present (production passes real env).
    let _ = dotenvy::from_filename(".env.local");
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    // The Compose test stack runs the engine as protection only (spec 0020): the
    // socket gateway and the edge's internal routes, no Postgres, no loops.
    if std::env::var("ENGINE_MODE").as_deref() == Ok("protection") {
        serve_protection_mode().await;
        return;
    }

    // Fail fast if any required env var is missing or invalid (AGENTS.md rule).
    let cfg = match EngineConfig::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("engine startup: {e}");
            std::process::exit(1);
        }
    };

    // One-shot ops for live verification.
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("void") => {
            one_shot_void(&cfg, &args).await;
            return;
        }
        Some("admin") => {
            one_shot_admin(&cfg, &args).await;
            return;
        }
        Some("factory") => {
            one_shot_factory(&cfg).await;
            return;
        }
        Some("factory-events") => {
            one_shot_factory_events(&cfg).await;
            return;
        }
        // A dry run of the OSINT analyst (spec 0021): real channels, the real model, no writes.
        Some("osint-probe") => {
            std::process::exit(osint::probe::run(&cfg, &args[2..]).await);
        }
        Some("probe") => {
            let research = research::Research {
                search: research::search::Search::new(
                    &cfg.searxng_url,
                    cfg.parallel_api_key.clone(),
                    cfg.redis_url.as_deref(),
                )
                .await,
                captions: sources::youtube::Captions::new(
                    cfg.youtube_ios_version.clone(),
                    cfg.youtube_android_version.clone(),
                ),
                model: agent::model::Model::new(
                    cfg.openrouter_api_key.clone(),
                    cfg.agent_model.clone(),
                    cfg.agent_budget_daily_usd,
                ),
                judges: judges(&cfg),
            };
            let mut registry = build_registry();
            registry.register(Arc::new(sources::politics::Congress::new(
                cfg.congress_gov_api_key.clone(),
            )));
            let rows = probe::run(&cfg, &registry, &research).await;
            std::process::exit(probe::print(&rows));
        }
        _ => {}
    }

    run(cfg).await;
}

/// Collect the topic seeds and run one event factory pass now (spec 0017 AC-5); the
/// running engine's draft agent reviews the drafts and its publish loop opens them.
async fn one_shot_factory_events(cfg: &EngineConfig) {
    let db = match Db::connect(&cfg.database_url).await {
        Ok(d) => d,
        Err(e) => {
            eprintln!("factory-events: cannot reach postgres: {e}");
            std::process::exit(1);
        }
    };
    let research = research::Research {
        search: research::search::Search::new(
            &cfg.searxng_url,
            cfg.parallel_api_key.clone(),
            cfg.redis_url.as_deref(),
        )
        .await,
        captions: sources::youtube::Captions::new(
            cfg.youtube_ios_version.clone(),
            cfg.youtube_android_version.clone(),
        ),
        model: agent::model::Model::new(
            cfg.openrouter_api_key.clone(),
            cfg.agent_model.clone(),
            cfg.agent_budget_daily_usd,
        ),
        judges: judges(cfg),
    };
    let now = now_ts();
    match factory::events::collect(&db, &layers::http(), now).await {
        Ok(n) => println!("seeds collected: {n}"),
        Err(e) => eprintln!("collection failed: {e}"),
    }
    match factory::events::run_once(&db, &research, cfg.factory_ai_max_per_day, now, false).await {
        Ok(n) => println!("drafts written: {n}"),
        Err(e) => eprintln!("pass failed: {e}"),
    }
}

/// Run the market factory once, now, and print the summary (the scheduled job runs
/// the same `run_once` every hour inside `engine`). Its drafts are opened on chain by
/// the running engine's publish loop.
async fn one_shot_factory(cfg: &EngineConfig) {
    let api_key = cfg.openrouter_api_key.clone();
    let db = match Db::connect(&cfg.database_url).await {
        Ok(d) => d,
        Err(e) => {
            eprintln!("factory: cannot reach postgres: {e}");
            std::process::exit(1);
        }
    };
    // The `quotes` source reads the instrument list the quote jobs keep.
    let instruments: quotes::Instruments = match quotes::store::load_instruments(&db).await {
        Ok(list) => Arc::new(std::sync::RwLock::new(list)),
        Err(e) => {
            eprintln!("factory: cannot load instruments: {e}");
            std::process::exit(1);
        }
    };
    let mut registry = build_registry();
    registry.register(Arc::new(quotes::adapter::QuotesAdapter::new(
        instruments,
        Arc::new(quotes::sources::Yahoo::new()),
    )));
    match factory::job::run_once(
        &db,
        &registry,
        &layers::http(),
        &api_key,
        &factory::FactoryConfig::default(),
        &factory_job(cfg),
        now_ts(),
    )
    .await
    {
        Ok(summary) => println!("factory run: {summary:?}"),
        Err(e) => {
            eprintln!("factory run failed: {e}");
            std::process::exit(1);
        }
    }
}

fn factory_job(cfg: &EngineConfig) -> factory::job::JobConfig {
    factory::job::JobConfig {
        model: cfg.openrouter_model.clone(),
        deny: vec!["slur".into(), "banned".into()],
        per_day: cfg.factory_ai_max_per_day,
    }
}

/// Submit a single keeper void for the given market and print the signature. Proves
/// the RpcGateway (message compile, local signing, submit) against the live cluster.
async fn one_shot_void(cfg: &EngineConfig, args: &[String]) {
    let market_id: u64 = args
        .get(2)
        .and_then(|s| s.parse().ok())
        .expect("usage: engine void <market_id> [reason]");
    let reason: u8 = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(1); // 1 = void_non_resolvable
    let gw = RpcGateway::new(
        cfg.rpc_read_url.clone(),
        cfg.rpc_write_url.clone(),
        &cfg.keeper_secret_key,
    )
    .expect("gateway");
    let ix = void_market_ix(&gw.keeper_pubkey(), market_id, reason);
    match gw.submit(vec![ix]).await {
        Ok(sig) => println!("voided market {market_id} (reason {reason}) sig {sig}"),
        Err(e) => {
            eprintln!("void failed: {e}");
            std::process::exit(1);
        }
    }
}

/// Run the keeper: the HTTP health service plus a loop that resolves or voids due
/// markets from their bound feeds (spec 0004/0007). The pure decision is in
/// `keeper::process_market`; here we load due markets from Postgres, act via the
/// RpcGateway, and mirror the attempt/resolution back.
async fn run(cfg: EngineConfig) {
    // The curated instruments and the one Yahoo session are shared by the quote
    // jobs and the `quotes` oracle source (spec 0016 market sources).
    let instruments: quotes::Instruments = Arc::new(std::sync::RwLock::new(Vec::new()));
    let yahoo = Arc::new(quotes::sources::Yahoo::new());
    let mut registry = build_registry();
    registry.register(Arc::new(quotes::adapter::QuotesAdapter::new(
        instruments.clone(),
        yahoo.clone(),
    )));
    registry.register(Arc::new(sources::politics::Congress::new(
        cfg.congress_gov_api_key.clone(),
    )));

    // Realtime bus: Redis-bridged when REDIS_URL is set, else in-process (spec 0012).
    let bus = match &cfg.redis_url {
        Some(url) => match Bus::with_redis(1024, url, cfg.snapshot_ttl_secs).await {
            Ok(b) => {
                tracing::info!("realtime bus bridged to redis");
                b
            }
            Err(e) => {
                tracing::warn!(error = %e, "redis unavailable; using in-process bus");
                Bus::in_process(1024)
            }
        },
        None => Bus::in_process(1024),
    };
    if let Some(conn) = bus.redis() {
        layers::track::init(conn);
    }

    let gateway = Arc::new(
        RpcGateway::new(
            cfg.rpc_read_url.clone(),
            cfg.rpc_write_url.clone(),
            &cfg.keeper_secret_key,
        )
        .expect("rpc gateway"),
    );
    // The admin signs admin holds, reopenings and dispute decisions (spec 0018 AC-6,
    // spec 0017 AC-17) through its own gateway: the keeper key can only halt.
    let admin_gateway = Arc::new(
        RpcGateway::new(
            cfg.rpc_read_url.clone(),
            cfg.rpc_write_url.clone(),
            &cfg.admin_secret_key,
        )
        .expect("admin rpc gateway"),
    );
    tracing::info!(keeper = %gateway.keeper_pubkey(), admin = %admin_gateway.keeper_pubkey(), "keeper and admin keys ready");

    // The program's Config must match the keys and the timeout rule, or the engine does not start.
    let chain_config = loop {
        match gateway.get_config().await {
            Ok(c) => break c,
            Err(e) => {
                tracing::warn!(error = %e, "cannot read the program config yet; retrying in 10 s");
                tokio::time::sleep(Duration::from_secs(10)).await;
            }
        }
    };
    let oracle_pub =
        anchor_lang::prelude::Pubkey::new_from_array(oracle_key(&cfg).verifying_key().to_bytes());
    if chain_config.keeper_authority != gateway.keeper_pubkey()
        || chain_config.admin != admin_gateway.keeper_pubkey()
        || chain_config.oracle_pubkey != oracle_pub
    {
        eprintln!("engine startup: KEEPER_SECRET_KEY, SOLANA_ADMIN_SECRET_KEY and ORACLE_SIGNING_KEY must be the program Config's keeper, admin and oracle keys");
        std::process::exit(1);
    }
    if !force_void_timeout_ok(&chain_config, cfg.grace_secs) {
        eprintln!(
            "engine startup: Config.force_void_timeout_secs {} is not above the longest hold, the grace, the challenge window and the dispute timeout (spec 0017 AC-19)",
            chain_config.force_void_timeout_secs
        );
        std::process::exit(1);
    }

    // Chain odds sync (spec 0012): independent of Postgres, so the web's
    // MarketOdds realtime channel keeps getting live data even if the DB
    // mirror is briefly down. Dedup: publishes only on a changed odds set.
    tokio::spawn(chain::sync::run(
        gateway.clone(),
        bus.clone(),
        Duration::from_secs(5),
    ));

    // One shared Postgres handle for the keeper mirror and feed ingestion.
    // Without Postgres nothing can resolve, publish or ingest: keep trying rather than
    // come up half alive behind a green health check.
    let db = loop {
        match Db::connect(&cfg.database_url).await {
            Ok(db) => break db,
            Err(e) => {
                tracing::error!(error = %e, "postgres unavailable; retrying in 10 s");
                tokio::time::sleep(Duration::from_secs(10)).await;
            }
        }
    };
    let db = Arc::new(db);
    // The ground stop source reads the engine's own FAA poll log (spec 0019 AC-18).
    registry.register(Arc::new(sources::ground_stops::GroundStops::new(
        db.clone(),
    )));
    // Conflict days read the GDELT and UCDP day log (spec 0019 AC-19).
    registry.register(Arc::new(feeds::conflict_days::ConflictDays::new(
        db.clone(),
    )));
    // GPS interference reads the cell log of our flight readings (spec 0019 AC-21).
    registry.register(Arc::new(layers::gps_jam::GpsJam::new(db.clone())));
    let registry = Arc::new(registry);
    tracing::info!(sources = ?registry.source_ids(), "feed adapters ready");
    // Every transaction the engine sends is queued for the mirror too (a missed logs
    // notification once left a void without its resolution row).
    gateway.mirror_into(&db);
    admin_gateway.mirror_into(&db);
    if let Err(e) = sources::catalog::register(&db, &cfg).await {
        tracing::warn!(error = %e, "the event sources catalog could not be written");
    }
    // The agent's search and transcript readers (spec 0017 evidence child).
    let research = Arc::new(research::Research {
        search: research::search::Search::new(
            &cfg.searxng_url,
            cfg.parallel_api_key.clone(),
            cfg.redis_url.as_deref(),
        )
        .await,
        captions: sources::youtube::Captions::new(
            cfg.youtube_ios_version.clone(),
            cfg.youtube_android_version.clone(),
        ),
        model: agent::model::Model::new(
            cfg.openrouter_api_key.clone(),
            cfg.agent_model.clone(),
            cfg.agent_budget_daily_usd,
        ),
        judges: judges(&cfg),
    });
    let agent_params = Arc::new(agent::AgentParams {
        program_id: program_id().to_bytes(),
        grace_secs: cfg.grace_secs,
        samples: cfg.samples,
        usdc_mint: chain_config.usdc_mint,
    });
    {
        {
            tracing::info!("postgres connected");
            tokio::spawn(keeper_loop(
                cfg.clone(),
                db.clone(),
                gateway.clone(),
                registry.clone(),
                bus.clone(),
            ));
            // An event count that reached its threshold stops trading at once (spec 0008 AC-5).
            tokio::spawn(keeper::early::run(
                db.clone(),
                gateway.clone(),
                registry.clone(),
                Duration::from_secs(60),
            ));
            // Optimistic markets (spec 0017): proposals with evidence and the oracle's co
            // signature, the finalize and expiry cranks, the grace void, alarms and the
            // escalation queue; plus the Truth Social poller of the `truth_posts` kind.
            tokio::spawn(agent::run(
                db.clone(),
                gateway.clone(),
                registry.clone(),
                oracle_key(&cfg),
                agent_params.clone(),
                research.clone(),
                Duration::from_secs(30),
            ));
            // Exit orders (spec 0019 AC-32): sell the due ones, clear those of final markets.
            tokio::spawn(keeper::exits::run(gateway.clone(), Duration::from_secs(15)));
            // Data kinds whose outcome can settle early: halt, then propose (AC-15, AC-28).
            tokio::spawn(agent::watch::run(
                db.clone(),
                gateway.clone(),
                registry.clone(),
                oracle_key(&cfg),
                agent_params.clone(),
                Duration::from_secs(60),
            ));
            // Fixtures and release dates into scheduled events, with their live status (AC-3).
            tokio::spawn(sources::calendars::run(
                db.clone(),
                cfg.fred_api_key.clone(),
                Duration::from_secs(600),
            ));
            // Scheduled events: an earlier start halts, a cancellation ends the market by its rule (AC-3).
            tokio::spawn(agent::events::run(
                db.clone(),
                gateway.clone(),
                oracle_key(&cfg),
                agent_params.clone(),
                Duration::from_secs(60),
            ));
            // The AI factory's event markets from topic seeds, hourly, sharing the daily quota.
            tokio::spawn(factory::events::run(
                db.clone(),
                research.clone(),
                cfg.factory_ai_max_per_day,
            ));
            // Analysis snapshots (spec 0019 AC-28): keyword spikes, anomalies, convergence.
            tokio::spawn(analysis::run(db.clone()));
            // OSINT channel intelligence (spec 0021): fetch, analyze, confirm, publish.
            osint::spawn(
                db.clone(),
                cfg.database_url.clone(),
                bus.redis(),
                agent::model::Model::new(
                    cfg.openrouter_api_key.clone(),
                    cfg.osint_model.clone(),
                    cfg.osint_budget_daily_usd,
                ),
                cfg.osint_budget_daily_usd,
            );
            // Suggested markets from breaking events (spec 0019 AC-26), in the same quota.
            tokio::spawn(factory::breaking::run(
                db.clone(),
                research.clone(),
                cfg.factory_ai_max_per_day,
            ));
            // User markets: free form rules, then the AI approval of every user market (AC-4, AC-29).
            tokio::spawn(agent::drafts::run(
                agent::drafts::Drafts {
                    db: db.clone(),
                    registry: registry.clone(),
                    research: research.clone(),
                },
                Duration::from_secs(10),
            ));
            // User hints checked within HINT_CHECK_SECS, and the daily evidence retention (AC-21, AC-10).
            tokio::spawn(agent::hints::run(
                db.clone(),
                Duration::from_secs(cfg.hint_check_secs),
            ));
            tokio::spawn(agent::hints::run_retention(
                db.clone(),
                cfg.evidence_retention_days,
            ));
            tokio::spawn(agent::truth::run(
                db.clone(),
                gateway.clone(),
                oracle_key(&cfg),
                agent_params.clone(),
                cfg.truth_poll_secs,
            ));
            // Publish approved drafts (community and AI) as markets on chain (spec 0008/0009).
            // Markets opened before edge cases existed get their kind's defaults (spec 0019 AC-2).
            match publish::backfill_edge_cases(&db).await {
                Ok(n) if n > 0 => tracing::info!(markets = n, "edge cases backfilled"),
                Ok(_) => {}
                Err(e) => tracing::warn!(error = %e, "edge cases backfill failed"),
            }
            tokio::spawn(publish::run(
                db.clone(),
                gateway.clone(),
                registry.clone(),
                Duration::from_secs(3),
            ));
            // The AI market factory (spec 0008): drafts from live prices within the shared
            // daily quota, which the publish loop above opens on chain.
            tokio::spawn(factory::job::run(
                db.clone(),
                registry.clone(),
                cfg.openrouter_api_key.clone(),
                factory_job(&cfg),
            ));
            // Feed ingestion (spec 0006): poll loop into feed_samples + WS pushes (AC-2/AC-3).
            // (AISStream now feeds the ships layer job below; one connection per key.)
            tokio::spawn(ingest::ws::binance(db.clone()));
            tokio::spawn(ingest::run(db.clone(), registry.clone(), 8));
            // Alerts (spec 0019 AC-23 to AC-25): the inbox always, push and Telegram when set.
            tokio::spawn(alerts::run(db.clone(), alert_delivery(&cfg, bus.clone())));
            if let Some(token) = cfg.telegram_bot_token.clone() {
                tokio::spawn(alerts::telegram::Telegram::new(token).run_links(db.clone()));
            }
            // Map layer ingest (spec 0016 slice 5): quakes, conflict, news into the
            // layer tables with per job freshness, the per country instability index
            // from those rows (spec 0006 AC-10, display only), and history retention.
            layers::spawn_all(
                db.clone(),
                cfg.database_url.clone(),
                cfg.ucdp_api_key.clone(),
                &cfg.openrouter_api_key,
            );
            // Country briefs (spec 0016 AC-14): one row per bundled country every 15
            // minutes, plus the `markets.country` tag for rows with coordinates (AC-14b).
            tokio::spawn(briefs::run(db.clone(), Duration::from_secs(900)));
            // Stock and crypto quotes on their tiered cadences (spec 0016 AC-16).
            quotes::spawn_all(db.clone(), instruments.clone(), yahoo.clone()).await;
            // Chain mirror (spec 0016): program logs at finalized commitment, the
            // 5 minute account sweep, and the mirror_backlog drain every 60 seconds.
            tokio::spawn(indexer::run_logs(
                cfg.rpc_ws_url.clone(),
                db.clone(),
                gateway.clone(),
                bus.clone(),
            ));
            tokio::spawn(indexer::run_sweep(
                db.clone(),
                gateway.clone(),
                Duration::from_secs(300),
            ));
            tokio::spawn(indexer::run_backlog(
                db.clone(),
                gateway.clone(),
                Duration::from_secs(60),
                bus.clone(),
            ));
            // Map layer snapshots into Redis (spec 0016 slice 12): the web's map routes
            // read the whole layer blob first and fall back to Postgres.
            if bus.has_redis() {
                tokio::spawn(realtime::mapcache::run(
                    db.clone(),
                    bus.clone(),
                    Duration::from_secs(15),
                ));
            }
        }
    }

    let admin_state = AdminState {
        gateway: admin_gateway.clone(),
        admin_secret: cfg.admin_engine_secret.clone(),
        db: db.clone(),
        oracle_key: Arc::new(oracle_key(&cfg)),
        params: agent_params.clone(),
    };
    let readouts = oracle::readout::Readouts::new(db.clone(), registry.clone(), cfg.grace_secs);
    let protection =
        protection::Protection::from_env(cfg.redis_url.as_deref(), &cfg.socket_ticket_secret).await;
    let app = Router::new()
        .route("/health", get(health))
        .merge(
            Router::new()
                .route("/oracle/readout/:id", get(readout))
                .with_state(readouts),
        )
        .merge(
            Router::new()
                .route("/ws", get(realtime::ws::ws_handler))
                .with_state(realtime::ws::WsState {
                    bus: bus.clone(),
                    protection: protection.clone(),
                }),
        )
        .merge(
            Router::new()
                .route("/viewers", get(viewers))
                .with_state(bus),
        )
        .merge(
            Router::new()
                .route("/admin/market/:id/suspend", post(admin_suspend))
                .route("/admin/market/:id/unsuspend", post(admin_unsuspend))
                .route("/admin/market/:id/decide", post(admin_decide))
                .route("/admin/market/:id/propose", post(admin_propose))
                .route("/admin/market/:id/void", post(admin_void))
                .with_state(admin_state),
        )
        .route("/templates/validate", post(templates_validate))
        .merge(protection::internal_routes(protection));
    let addr = cfg.http_addr.clone();
    tracing::info!("engine listening on {addr}");
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .expect("bind engine port");
    // The peer address is the socket's last fallback for its client IP (contract 1).
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await
    .expect("serve engine");
}

/// `ENGINE_MODE=protection` (spec 0020, the Compose test stack): only `/health`,
/// `/ws` and `/internal/*`, on Redis alone.
async fn serve_protection_mode() {
    let redis_url = std::env::var("REDIS_URL").ok();
    // Required like in the full engine (spec 0020 AC-21, fail fast).
    let Some(ticket_secret) = std::env::var("SOCKET_TICKET_SECRET")
        .ok()
        .filter(|s| !s.trim().is_empty())
    else {
        eprintln!("engine startup: missing required environment variables: SOCKET_TICKET_SECRET");
        std::process::exit(1);
    };
    let protection = protection::Protection::from_env(redis_url.as_deref(), &ticket_secret).await;
    let bus = match redis_url.as_deref() {
        Some(url) => Bus::with_redis(1024, url, 3_600)
            .await
            .unwrap_or_else(|_| Bus::in_process(1024)),
        None => Bus::in_process(1024),
    };
    let app = Router::new()
        .route("/health", get(health))
        .merge(
            Router::new()
                .route("/ws", get(realtime::ws::ws_handler))
                .with_state(realtime::ws::WsState {
                    bus,
                    protection: protection.clone(),
                }),
        )
        .merge(protection::internal_routes(protection));
    let addr = std::env::var("ENGINE_HTTP_ADDR").unwrap_or_else(|_| "[::]:8080".into());
    tracing::info!("engine (protection mode) listening on {addr}");
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .expect("bind engine port");
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await
    .expect("serve engine");
}

async fn keeper_loop(
    cfg: EngineConfig,
    db: Arc<Db>,
    gateway: Arc<RpcGateway>,
    registry: Arc<FeedRegistry>,
    bus: Bus,
) {
    let key = oracle_key(&cfg);
    // The program's own limits bound what the keeper may still submit.
    let config = loop {
        match gateway.get_config().await {
            Ok(c) => break c,
            Err(e) => {
                tracing::warn!(error = %e, "keeper: cannot read the program config yet; retrying");
                tokio::time::sleep(Duration::from_secs(10)).await;
            }
        }
    };
    let params = KeeperParams {
        max_attempts: cfg.max_attempts,
        samples: cfg.samples,
        program_id: program_id().to_bytes(),
        grace_secs: cfg.grace_secs,
        max_staleness_secs: config.max_staleness_secs,
    };
    let interval = Duration::from_secs(cfg.poll_interval_secs);
    tracing::info!(
        poll_secs = cfg.poll_interval_secs,
        max_staleness_secs = config.max_staleness_secs,
        "keeper loop started"
    );
    loop {
        if let Err(e) = tick(&db, &gateway, &registry, &key, &params, &bus).await {
            tracing::error!(error = %e, "keeper tick failed");
        }
        tokio::time::sleep(interval).await;
    }
}

/// Due markets the keeper works on at the same time.
const KEEPER_CONCURRENCY: usize = 8;

/// One pass over the due markets; one market's failure never stops the others.
async fn tick(
    db: &Db,
    gateway: &RpcGateway,
    registry: &FeedRegistry,
    key: &SigningKey,
    params: &KeeperParams,
    bus: &Bus,
) -> anyhow::Result<()> {
    let due = db.due_markets().await?;
    if due.is_empty() {
        return Ok(());
    }
    tracing::info!(count = due.len(), "keeper: due markets");
    // Side by side: a market waiting on a throttled source (the adsb.lol gate) must not
    // hold back a price market due at the same moment.
    futures_util::stream::iter(due)
        .for_each_concurrent(KEEPER_CONCURRENCY, |d| async move {
            if let Err(e) = keep_one(db, gateway, registry, key, params, bus, &d).await {
                tracing::error!(market_id = d.market_id, error = %e, "keeper: market pass failed");
            }
        })
        .await;
    Ok(())
}

/// One due market: mirror it if the chain already shows it final, else resolve or
/// void it, confirm that on chain, and mirror the confirmed state. Anything that
/// does not end final is recorded as an attempt, so the ladder and its void always
/// advance (spec 0007 AC-3, no stuck market).
async fn keep_one(
    db: &Db,
    gateway: &RpcGateway,
    registry: &FeedRegistry,
    key: &SigningKey,
    params: &KeeperParams,
    bus: &Bus,
    d: &db::DueMarket,
) -> anyhow::Result<()> {
    let market = match gateway.get_market(d.market_id).await {
        Ok(m) => m,
        Err(e) => {
            tracing::warn!(market_id = d.market_id, error = %e, "skip: cannot read market");
            return Ok(());
        }
    };
    if is_final(market.status) {
        return mirror_final(db, bus, d, &market, None).await;
    }
    let now = now_ts();
    let outcome = match &d.binding {
        Some(binding) => {
            process_market(
                gateway,
                registry,
                key,
                &market,
                binding,
                now,
                d.attempt_no,
                params,
            )
            .await
        }
        None => keeper::void_unbound(gateway, &market, now, d.attempt_no, params).await,
    };
    let retry = match outcome {
        Ok(KeeperOutcome::Resolved { sig, .. } | KeeperOutcome::Voided { sig, .. }) => {
            match await_final(gateway, d.market_id).await {
                Some(m) => return mirror_final(db, bus, d, &m, Some(&sig)).await,
                None => {
                    tracing::warn!(
                        market_id = d.market_id,
                        sig,
                        "sent but not final on chain yet"
                    );
                    (now + 60, "unconfirmed")
                }
            }
        }
        Ok(KeeperOutcome::Retry(next)) => (next, "transient"),
        Ok(KeeperOutcome::Idle) => return Ok(()),
        Err(e) => {
            tracing::error!(market_id = d.market_id, error = %e, "keeper send failed");
            (
                now + keeper::ladder::backoff_secs(d.attempt_no),
                "send_failed",
            )
        }
    };
    db.record_attempt(
        d.db_id,
        d.attempt_no,
        "transient_failure",
        Some(retry.1),
        None,
        Some(retry.0),
    )
    .await?;
    tracing::info!(
        market_id = d.market_id,
        next_retry_at = retry.0,
        kind = retry.1,
        "will retry"
    );
    Ok(())
}

fn is_final(status: u8) -> bool {
    status == keeper::rules::MARKET_RESOLVED || status == keeper::rules::MARKET_VOID
}

/// Wait until the chain shows the market final (the gateway sends without confirming).
async fn await_final(gateway: &RpcGateway, market_id: u64) -> Option<MarketState> {
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if let Ok(m) = gateway.get_market(market_id).await {
            if is_final(m.status) {
                return Some(m);
            }
        }
    }
    None
}

/// The fixed settlement of a final market account (spec 0018 "Claims").
fn settlement_of(m: &MarketState) -> indexer::store::SettlementUpdate {
    indexer::store::SettlementUpdate {
        payout_mode: m.payout_mode as i16,
        win_pot: m.win_pot,
        win_divisor: m.win_divisor,
        refund_pot: m.refund_pot,
        refund_divisor: m.refund_divisor,
        seed_due: m.seed_due,
    }
}

/// Mirror a market the chain shows final: the attempt, the resolutions row with the
/// attested value and the signature, the markets row at the chain's finalize time,
/// and the lifecycle event.
async fn mirror_final(
    db: &Db,
    bus: &Bus,
    d: &db::DueMarket,
    m: &MarketState,
    sig: Option<&str>,
) -> anyhow::Result<()> {
    let at = chrono::DateTime::from_timestamp(m.finalized_ts, 0).unwrap_or_else(chrono::Utc::now);
    if m.status == keeper::rules::MARKET_RESOLVED {
        db.record_attempt(
            d.db_id,
            d.attempt_no,
            "resolved",
            None,
            Some(m.observed_value),
            None,
        )
        .await?;
        db.record_resolution(
            d.db_id,
            m.winning_outcome,
            m.observed_value,
            sig,
            m.finalized_ts,
        )
        .await?;
        indexer::store::set_market_final(
            db,
            d.db_id,
            "resolved",
            Some(m.winning_outcome as i16),
            &settlement_of(m),
            at,
        )
        .await?;
        let payload = format!(
            "{{\"event\":\"resolved\",\"outcome\":{}}}",
            m.winning_outcome
        );
        bus.publish(lifecycle(d.market_id, m.finalized_ts, &payload))
            .await;
        tracing::info!(
            market_id = d.market_id,
            outcome = m.winning_outcome,
            value = m.observed_value,
            "resolved"
        );
    } else {
        let reason = db::void_reason_label(m.void_reason);
        db.record_attempt(d.db_id, d.attempt_no, "voided", Some(reason), None, None)
            .await?;
        db.record_void(d.db_id, m.void_reason, sig, m.finalized_ts)
            .await?;
        indexer::store::set_market_final(db, d.db_id, "voided", None, &settlement_of(m), at)
            .await?;
        let payload = format!("{{\"event\":\"voided\",\"reason\":{}}}", m.void_reason);
        bus.publish(lifecycle(d.market_id, m.finalized_ts, &payload))
            .await;
        tracing::info!(market_id = d.market_id, reason, "voided");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Admin on-chain legs (spec 0015, spec 0018 AC-6): an admin hold and the reopening,
// signed by the admin key through its own gateway (the keeper key can only halt
// early). Guarded by a shared secret header; unset means default-deny, never "no
// auth required" (AGENTS.md fail-fast/secrets rule).
// ---------------------------------------------------------------------------

const ADMIN_SECRET_HEADER: &str = "x-admin-secret";

#[derive(Clone)]
struct AdminState {
    gateway: Arc<RpcGateway>,
    admin_secret: Option<String>,
    db: Arc<Db>,
    oracle_key: Arc<SigningKey>,
    params: Arc<agent::AgentParams>,
}

fn admin_authorized(state: &AdminState, headers: &HeaderMap) -> bool {
    match &state.admin_secret {
        None => false, // ADMIN_ENGINE_SECRET unset: default-deny every admin call
        Some(secret) => {
            headers
                .get(ADMIN_SECRET_HEADER)
                .and_then(|v| v.to_str().ok())
                == Some(secret.as_str())
        }
    }
}

type MarketAdminIx = fn(
    &anchor_lang::solana_program::pubkey::Pubkey,
    u64,
) -> anchor_lang::solana_program::instruction::Instruction;

/// An admin hold (spec 0015 takedown and review): it also pauses the keeper's ladder.
fn admin_hold_ix(
    admin: &anchor_lang::solana_program::pubkey::Pubkey,
    market_id: u64,
) -> anchor_lang::solana_program::instruction::Instruction {
    suspend_market_ix(admin, market_id, HOLD_ADMIN)
}

fn forbidden() -> (StatusCode, Json<Value>) {
    (StatusCode::FORBIDDEN, Json(json!({ "error": "forbidden" })))
}

async fn admin_transition(
    state: &AdminState,
    market_id: u64,
    build_ix: MarketAdminIx,
    new_status: &str,
) -> (StatusCode, Json<Value>) {
    let ix = build_ix(&state.gateway.keeper_pubkey(), market_id);
    match state.gateway.submit(vec![ix]).await {
        Ok(sig) => (
            StatusCode::OK,
            Json(json!({ "market_id": market_id, "status": new_status, "sig": sig })),
        ),
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

/// POST /admin/market/:id/suspend.
async fn admin_suspend(
    State(state): State<AdminState>,
    Path(market_id): Path<u64>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    if !admin_authorized(&state, &headers) {
        return forbidden();
    }
    admin_transition(&state, market_id, admin_hold_ix, "suspended").await
}

/// POST /admin/market/:id/unsuspend.
async fn admin_unsuspend(
    State(state): State<AdminState>,
    Path(market_id): Path<u64>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    if !admin_authorized(&state, &headers) {
        return forbidden();
    }
    admin_transition(&state, market_id, unsuspend_market_ix, "open").await
}

/// The answer to an optimistic admin action: its signature, or why it was refused.
fn admin_answer(
    market_id: u64,
    r: Result<String, agent::admin::AdminError>,
) -> (StatusCode, Json<Value>) {
    match r {
        Ok(sig) => (
            StatusCode::OK,
            Json(json!({ "market_id": market_id, "sig": sig })),
        ),
        Err(agent::admin::AdminError::Refused(why)) => {
            (StatusCode::CONFLICT, Json(json!({ "error": why })))
        }
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": crate::redact::redact(&e.to_string()) })),
        ),
    }
}

#[derive(serde::Deserialize)]
struct DecideRequest {
    /// 1 upheld, 2 overturned, 3 rejected, 4 void (spec 0017 AC-17).
    decision: u8,
    #[serde(default)]
    outcome: u8,
}

/// POST /admin/market/:id/decide: the admin's dispute decision.
async fn admin_decide(
    State(state): State<AdminState>,
    Path(market_id): Path<u64>,
    headers: HeaderMap,
    Json(req): Json<DecideRequest>,
) -> (StatusCode, Json<Value>) {
    if !admin_authorized(&state, &headers) {
        return forbidden();
    }
    admin_decide_as(&state, market_id, req).await
}

async fn admin_decide_as(
    state: &AdminState,
    market_id: u64,
    req: DecideRequest,
) -> (StatusCode, Json<Value>) {
    admin_answer(
        market_id,
        agent::admin::decide(
            &state.gateway,
            &state.params.usdc_mint,
            market_id,
            req.decision,
            req.outcome,
        )
        .await,
    )
}

#[derive(serde::Deserialize)]
struct ProposeRequest {
    outcome: u8,
    value: i64,
    note: String,
}

/// POST /admin/market/:id/propose: a proposal from the escalation queue.
async fn admin_propose(
    State(state): State<AdminState>,
    Path(market_id): Path<u64>,
    headers: HeaderMap,
    Json(req): Json<ProposeRequest>,
) -> (StatusCode, Json<Value>) {
    if !admin_authorized(&state, &headers) {
        return forbidden();
    }
    admin_propose_as(&state, market_id, req).await
}

async fn admin_propose_as(
    state: &AdminState,
    market_id: u64,
    req: ProposeRequest,
) -> (StatusCode, Json<Value>) {
    let r = agent::admin::propose_as_admin(
        &state.db,
        &state.gateway,
        &state.oracle_key,
        &state.params,
        market_id,
        req.outcome,
        req.value,
        &req.note,
    )
    .await;
    admin_answer(market_id, r)
}

/// POST /admin/market/:id/void: the takedown, on chain, returning any live bonds.
async fn admin_void(
    State(state): State<AdminState>,
    Path(market_id): Path<u64>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    if !admin_authorized(&state, &headers) {
        return forbidden();
    }
    admin_void_as(&state, market_id).await
}

async fn admin_void_as(state: &AdminState, market_id: u64) -> (StatusCode, Json<Value>) {
    admin_answer(
        market_id,
        agent::admin::takedown(&state.gateway, &state.params.usdc_mint, market_id).await,
    )
}

/// `engine admin <market_id> <suspend|unsuspend|void|decide|propose> [json]`: one admin
/// action on the chain, the same code as the admin route, then exit (spec 0020 AC-28:
/// the acceptance scripts reach it while the engine's HTTP stays private). Prints one
/// `ADMIN_RESULT {json}` line; exits 1 when the action failed.
async fn one_shot_admin(cfg: &EngineConfig, args: &[String]) {
    let fail = |msg: &str| -> ! {
        eprintln!("engine admin: {msg}");
        std::process::exit(1)
    };
    let market_id: u64 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or_else(|| {
        fail("usage: engine admin <market_id> <suspend|unsuspend|void|decide|propose> [json]")
    });
    let action = args.get(3).map(String::as_str).unwrap_or("");
    let body = args.get(4).map(String::as_str).unwrap_or("{}");
    let gateway = Arc::new(
        RpcGateway::new(
            cfg.rpc_read_url.clone(),
            cfg.rpc_write_url.clone(),
            &cfg.admin_secret_key,
        )
        .unwrap_or_else(|e| fail(&format!("admin rpc gateway: {e}"))),
    );
    let chain_config = gateway
        .get_config()
        .await
        .unwrap_or_else(|e| fail(&format!("program config: {e}")));
    let db = Db::connect(&cfg.database_url)
        .await
        .unwrap_or_else(|e| fail(&format!("postgres: {e}")));
    let state = AdminState {
        gateway,
        admin_secret: None,
        db: Arc::new(db),
        oracle_key: Arc::new(oracle_key(cfg)),
        params: Arc::new(agent::AgentParams {
            program_id: program_id().to_bytes(),
            grace_secs: cfg.grace_secs,
            samples: cfg.samples,
            usdc_mint: chain_config.usdc_mint,
        }),
    };
    let parse = |what: &str| -> serde_json::Result<Value> { serde_json::from_str(what) };
    let (status, Json(answer)) = match action {
        "suspend" => admin_transition(&state, market_id, admin_hold_ix, "suspended").await,
        "unsuspend" => admin_transition(&state, market_id, unsuspend_market_ix, "open").await,
        "void" => admin_void_as(&state, market_id).await,
        "decide" => match parse(body).and_then(serde_json::from_value) {
            Ok(req) => admin_decide_as(&state, market_id, req).await,
            Err(e) => fail(&format!("decide takes {{\"decision\",\"outcome\"}}: {e}")),
        },
        "propose" => match parse(body).and_then(serde_json::from_value) {
            Ok(req) => admin_propose_as(&state, market_id, req).await,
            Err(e) => fail(&format!(
                "propose takes {{\"outcome\",\"value\",\"note\"}}: {e}"
            )),
        },
        other => fail(&format!("unknown action {other:?}")),
    };
    println!("ADMIN_RESULT {answer}");
    if !status.is_success() {
        std::process::exit(1);
    }
}

// ---------------------------------------------------------------------------
// Template validation (spec 0009, scoped to the pure gate): wires the existing
// pure checks in `templates` (anti-spam window, region allow list, horizon
// bounds, comparator partition) behind an HTTP endpoint and returns the
// derived win-condition buckets. Never touches chain; publishing a validated
// draft is the separate keeper open path (spec 0008/0009's disciplined
// publish). The full spec owns a curated `market_templates`/`regions` DB
// catalog; until that catalog lands this validates against the small
// placeholder bounds below (the checks themselves are the real pure logic).
// ---------------------------------------------------------------------------

const COMMUNITY_MAX_CREATES: usize = 5;
const COMMUNITY_RATE_WINDOW_SECS: i64 = 24 * 3_600;
const COMMUNITY_MIN_HORIZON_SECS: i64 = 3_600;
const COMMUNITY_MAX_HORIZON_SECS: i64 = 30 * 24 * 3_600;
const PLACEHOLDER_REGIONS: &[&str] = &["US", "EU", "UA", "IL", "TW", "GLOBAL"];

#[derive(serde::Deserialize)]
struct TemplateValidateRequest {
    template_id: String,
    /// "gt" | "gte" | "lt" | "lte".
    comparator: String,
    threshold: i64,
    resolve_horizon_secs: i64,
    region: Option<String>,
    #[serde(default)]
    recent_creation_ts: Vec<i64>,
}

fn parse_template_comparator(s: &str) -> Option<templates::Comparator> {
    match s.to_ascii_lowercase().as_str() {
        "gt" => Some(templates::Comparator::Gt),
        "gte" => Some(templates::Comparator::Gte),
        "lt" => Some(templates::Comparator::Lt),
        "lte" => Some(templates::Comparator::Lte),
        _ => None,
    }
}

fn win_condition_json(c: &shared::validation::WinCondition) -> Value {
    match c {
        shared::validation::WinCondition::Range { lo, hi } => json!({ "lo": lo, "hi": hi }),
        shared::validation::WinCondition::Category { name } => json!({ "category": name }),
        shared::validation::WinCondition::CatchAll => json!({ "catch_all": true }),
    }
}

/// POST /templates/validate.
async fn templates_validate(Json(req): Json<TemplateValidateRequest>) -> (StatusCode, Json<Value>) {
    let Some(comparator) = parse_template_comparator(&req.comparator) else {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "valid": false, "error": "unknown comparator" })),
        );
    };
    if !templates::within_rate_limit(
        &req.recent_creation_ts,
        now_ts(),
        COMMUNITY_RATE_WINDOW_SECS,
        COMMUNITY_MAX_CREATES,
    ) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "valid": false, "error": "rate limited" })),
        );
    }
    let input = templates::TemplateInput {
        comparator,
        threshold: req.threshold,
        resolve_horizon_secs: req.resolve_horizon_secs,
        region: req.region.clone(),
    };
    match templates::validate_template_input(
        &input,
        COMMUNITY_MIN_HORIZON_SECS,
        COMMUNITY_MAX_HORIZON_SECS,
        PLACEHOLDER_REGIONS,
    ) {
        Ok(conditions) => (
            StatusCode::OK,
            Json(json!({
                "valid": true,
                "template_id": req.template_id,
                "comparator": req.comparator,
                "threshold": req.threshold,
                "resolve_horizon_secs": req.resolve_horizon_secs,
                "region": req.region,
                "win_conditions": conditions.iter().map(win_condition_json).collect::<Vec<_>>(),
            })),
        ),
        Err(e) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "valid": false, "error": e.to_string() })),
        ),
    }
}

/// GET /viewers: every market's live viewer count (spec 0019 AC-1), keyed by market id.
async fn viewers(State(bus): State<Bus>) -> Json<Value> {
    let counts: serde_json::Map<String, Value> = bus
        .viewer_counts()
        .into_iter()
        .map(|(id, n)| (id.to_string(), json!(n)))
        .collect();
    Json(Value::Object(counts))
}

/// GET /oracle/readout/{market}: what decides a market and where it stands now
/// (spec 0019 AC-9), cached 60 s.
async fn readout(
    State(r): State<oracle::readout::Readouts>,
    Path(id): Path<String>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "market id required" })),
        ));
    }
    match r.get(&id).await {
        Ok(Some(v)) => Ok(Json(v)),
        Ok(None) => Err((
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "market not found" })),
        )),
        Err(e) => {
            tracing::warn!(market = %id, error = %e, "readout failed");
            Err((
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": "readout unavailable" })),
            ))
        }
    }
}

async fn health() -> Json<Value> {
    Json(json!({ "status": "ok", "service": shared::CRATE_NAME }))
}
