//! The feeds catalog rows of the event sources (spec 0017 AC-25, AC-27): every
//! adapter is a `feeds` row with its status, key need, license note and poll cadence.
//! An optional key that is missing (Parallel, the Bundestag DIP, UCDP) leaves its
//! adapter `planned` and off.
use crate::config::EngineConfig;
use crate::db::Db;

/// One catalog row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub source: &'static str,
    pub name: &'static str,
    pub base_url: &'static str,
    pub needs_key: bool,
    /// False where the terms are non commercial (adsb.fi, OpenSky, MLB; spec 0017 follow-up).
    pub commercial_ok: bool,
    pub category: &'static str,
    /// The cadence of the source adapters table (seconds), None where it polls only on demand.
    pub poll_secs: Option<i32>,
    pub live: bool,
}

/// The event sources and whether each is live under this configuration.
pub fn sources(cfg: &EngineConfig) -> Vec<Source> {
    let s = |source,
             name,
             base_url,
             needs_key,
             commercial_ok,
             category,
             poll_secs: Option<i32>,
             live| Source {
        source,
        name,
        base_url,
        needs_key,
        commercial_ok,
        category,
        poll_secs,
        live,
    };
    vec![
        s(
            "truthsocial_mirror",
            "Truth Social mirror (trumpstruth.org)",
            "https://www.trumpstruth.org/feed",
            false,
            true,
            "politics",
            Some(600),
            true,
        ),
        s(
            "factbase",
            "Roll Call Factbase transcripts",
            "https://rollcall.com/factbase/trump/transcript/",
            false,
            true,
            "politics",
            Some(900),
            true,
        ),
        s(
            "youtube_captions",
            "YouTube captions (InnerTube)",
            "https://www.youtube.com/youtubei/v1/player",
            false,
            true,
            "attention",
            Some(1_800),
            true,
        ),
        s(
            "executive_orders",
            "White House presidential actions and the Federal Register",
            "https://www.federalregister.gov/api/v1/documents.json",
            false,
            true,
            "politics",
            Some(600),
            true,
        ),
        s(
            "congress_gov",
            "Congress.gov (bill actions, House votes)",
            "https://api.congress.gov/v3/",
            true,
            true,
            "politics",
            Some(900),
            !cfg.congress_gov_api_key.is_empty(),
        ),
        s(
            "house_clerk",
            "House Clerk roll calls",
            "https://clerk.house.gov/evs/",
            false,
            true,
            "politics",
            Some(900),
            true,
        ),
        s(
            "abgeordnetenwatch",
            "abgeordnetenwatch (Bundestag votes)",
            "https://www.abgeordnetenwatch.de/api/v2/",
            false,
            true,
            "politics",
            Some(1_800),
            true,
        ),
        s(
            "bundestag_dip",
            "Bundestag DIP",
            "https://search.dip.bundestag.de/api/v1/",
            true,
            true,
            "politics",
            Some(1_800),
            cfg.bundestag_dip_api_key.is_some(),
        ),
        s(
            "dawum",
            "DAWUM polls (ODbL)",
            "https://api.dawum.de/newest_surveys.json",
            false,
            true,
            "politics",
            Some(600),
            true,
        ),
        s(
            "sports",
            "OpenLigaDB, ESPN, MLB, NHL and jolpica results",
            "https://api.openligadb.de/",
            false,
            false,
            "sports",
            Some(300),
            true,
        ),
        s(
            "bls",
            "BLS time series (v1)",
            "https://api.bls.gov/publicAPI/v1/timeseries/data/",
            false,
            true,
            "economy",
            None,
            true,
        ),
        s(
            "hazards",
            "NHC current storms and SWPC Kp",
            "https://www.nhc.noaa.gov/CurrentStorms.json",
            false,
            true,
            "hazards",
            Some(900),
            true,
        ),
        s(
            "attention",
            "Wikimedia pageviews, GitHub stars, YouTube views",
            "https://wikimedia.org/api/rest_v1/",
            false,
            true,
            "attention",
            Some(600),
            true,
        ),
        // The flight median's second and third sources, read only at resolution.
        s(
            "adsb_fi",
            "adsb.fi open data",
            "https://opendata.adsb.fi/api/v2/",
            false,
            false,
            "flights",
            None,
            true,
        ),
        s(
            "opensky",
            "OpenSky Network (anonymous)",
            "https://opensky-network.org/api/states/all",
            false,
            false,
            "flights",
            None,
            true,
        ),
        s(
            "searxng",
            "SearXNG (self hosted search)",
            "",
            false,
            true,
            "search",
            None,
            !cfg.searxng_url.is_empty(),
        ),
        s(
            "parallel",
            "Parallel search (reserve)",
            "https://api.parallel.ai/v1beta/search",
            true,
            true,
            "search",
            None,
            cfg.parallel_api_key.is_some(),
        ),
        s(
            "ucdp",
            "UCDP GED events",
            "https://ucdpapi.pcr.uu.se/api/gedevents/",
            true,
            true,
            "conflict",
            Some(86_400),
            cfg.ucdp_api_key.is_some(),
        ),
        // Spec 0019 AC-18 to AC-22: the resolvable feeds of the map.
        s(
            "energy_price",
            "Energy-Charts day ahead prices (CC BY 4.0)",
            "https://api.energy-charts.info/price",
            false,
            true,
            "economy",
            Some(3_600),
            true,
        ),
        s(
            "launch",
            "Launch Library 2 (The Space Devs)",
            "https://ll.thespacedevs.com/2.3.0/launches/",
            false,
            true,
            "space",
            Some(1_800),
            true,
        ),
        s(
            "outbreak",
            "WHO Disease Outbreak News",
            "https://www.who.int/api/news/diseaseoutbreaknews",
            false,
            true,
            "health",
            Some(21_600),
            true,
        ),
        s(
            "sanctions",
            "OFAC Recent Actions and the UN Security Council list",
            "https://ofac.treasury.gov/recent-actions",
            false,
            true,
            "politics",
            Some(21_600),
            true,
        ),
        s(
            "ground_stop",
            "FAA NAS status",
            "https://nasstatus.faa.gov/api/airport-status-information",
            false,
            true,
            "aviation",
            Some(300),
            true,
        ),
        s(
            "gps_jam",
            "ADS-B position accuracy (adsb.lol NACp)",
            "https://api.adsb.lol/v2",
            false,
            true,
            "aviation",
            Some(900),
            true,
        ),
        s(
            "weather",
            "Open-Meteo, MET Norway and NWS (median)",
            "https://api.met.no/weatherapi/locationforecast/2.0/compact",
            false,
            true,
            "weather",
            None,
            true,
        ),
        s(
            "conflict_days",
            "GDELT and UCDP conflict days",
            "https://ucdp.uu.se",
            false,
            true,
            "conflict",
            Some(3_600),
            true,
        ),
        s(
            "telegram",
            "Telegram public channel previews (OSINT, evidence only)",
            "https://t.me/s/",
            false,
            true,
            "conflict",
            Some(900),
            true,
        ),
        s(
            "swpc",
            "NOAA SWPC OVATION aurora and Kp",
            "https://services.swpc.noaa.gov/json/ovation_aurora_latest.json",
            false,
            true,
            "weather",
            Some(900),
            true,
        ),
    ]
}

/// Write the rows: a live source becomes `live`, one missing its optional key `planned`.
pub async fn register(db: &Db, cfg: &EngineConfig) -> Result<(), tokio_postgres::Error> {
    for s in sources(cfg) {
        let status = if s.live { "live" } else { "planned" };
        db.client()
            .execute(
                "INSERT INTO feeds (source, name, base_url, needs_key, commercial_ok, category, default_poll_interval_secs, adapter_status) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text::feed_adapter_status) \
                 ON CONFLICT (source) DO UPDATE SET name = EXCLUDED.name, base_url = EXCLUDED.base_url, needs_key = EXCLUDED.needs_key, \
                   commercial_ok = EXCLUDED.commercial_ok, category = EXCLUDED.category, \
                   default_poll_interval_secs = EXCLUDED.default_poll_interval_secs, adapter_status = EXCLUDED.adapter_status",
                &[&s.source, &s.name, &s.base_url, &s.needs_key, &s.commercial_ok, &s.category, &s.poll_secs, &status],
            )
            .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(parallel: bool, dip: bool, ucdp: bool) -> EngineConfig {
        let key: Vec<u8> = (0u16..64).map(|i| (i % 256) as u8).collect();
        let k = serde_json::to_string(&key).unwrap();
        let mut m = std::collections::HashMap::new();
        for (a, b) in [
            ("HELIUS_KEEPER_WRITE_RPC_URL", "https://w"),
            ("KEEPER_SECRET_KEY", k.as_str()),
            ("SOLANA_ADMIN_SECRET_KEY", k.as_str()),
            ("ORACLE_SIGNING_KEY", k.as_str()),
            ("SEARXNG_URL", "http://127.0.0.1:8888"),
            ("AGENT_MODEL", "m"),
            ("CONGRESS_GOV_API_KEY", "c"),
            ("OPENROUTER_API_KEY", "o"),
            ("SOCKET_TICKET_SECRET", "t"),
            ("OSINT_MODEL", "o"),
            ("REDIS_URL", "redis://127.0.0.1:6379"),
            (
                "RAILWAY_DATABASE_PUBLIC_URL",
                "postgresql://u:p@altaria.proxy.rlwy.net:1/railway",
            ),
        ] {
            m.insert(a.to_string(), b.to_string());
        }
        m.insert("MARKET_PROGRAM_ID".into(), market::ID.to_string());
        if parallel {
            m.insert("PARALLEL_API_KEY".into(), "p".into());
        }
        if dip {
            m.insert("BUNDESTAG_DIP_API_KEY".into(), "d".into());
        }
        if ucdp {
            m.insert("UCDP_API_KEY".into(), "u".into());
        }
        EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap()
    }

    #[test]
    fn a_missing_optional_key_leaves_its_adapter_planned() {
        let off = sources(&cfg(false, false, false));
        let live = |list: &[Source], id: &str| list.iter().find(|s| s.source == id).unwrap().live;
        for id in ["parallel", "bundestag_dip", "ucdp"] {
            assert!(!live(&off, id), "{id}");
        }
        let on = sources(&cfg(true, true, true));
        for id in [
            "parallel",
            "bundestag_dip",
            "ucdp",
            "congress_gov",
            "dawum",
            "truthsocial_mirror",
        ] {
            assert!(live(&on, id), "{id}");
        }
    }

    #[test]
    fn every_source_is_listed_once_with_a_cadence_inside_its_limit() {
        let all = sources(&cfg(true, true, true));
        let mut ids: Vec<_> = all.iter().map(|s| s.source).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), all.len());
        // The Truth Social mirror polls every 10 minutes; DAWUM so a poll halts within minutes.
        assert_eq!(
            all.iter()
                .find(|s| s.source == "truthsocial_mirror")
                .unwrap()
                .poll_secs,
            Some(600)
        );
        assert!(
            all.iter()
                .find(|s| s.source == "dawum")
                .unwrap()
                .poll_secs
                .unwrap()
                <= 600
        );
        assert!(
            !all.iter()
                .find(|s| s.source == "sports")
                .unwrap()
                .commercial_ok
        ); // MLB terms
        for id in ["adsb_fi", "opensky"] {
            assert!(
                !all.iter().find(|s| s.source == id).unwrap().commercial_ok,
                "{id}"
            ); // non commercial terms
        }
    }
}
