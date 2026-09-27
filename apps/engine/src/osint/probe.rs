//! `engine osint-probe [handle ...]`: a dry run of the analyst against the live channels
//! and the real model (spec 0021). It reads the channels and the open events, fetches
//! the given previews (three by default), sends one batch of up to 30 fresh posts, and
//! prints the validated verdicts with where each would land. It writes nothing.
use std::collections::HashSet;

use super::analyze::{self, EventRef};
use super::queue::Queued;
use super::{gazetteer, preview, rules};
use crate::agent::model::Model;
use crate::config::EngineConfig;
use crate::db::Db;

const DEFAULT: [&str; 3] = ["militarysummary", "financialjuice", "DeepStateUA"];

pub async fn run(cfg: &EngineConfig, handles: &[String]) -> i32 {
    let db = match Db::connect(&cfg.database_url).await {
        Ok(d) => d,
        Err(e) => {
            eprintln!("osint-probe: cannot reach postgres: {e}");
            return 1;
        }
    };
    let handles: Vec<String> = if handles.is_empty() {
        DEFAULT.iter().map(|h| h.to_string()).collect()
    } else {
        handles.to_vec()
    };
    let channels = match analyze::channel_infos(&db).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("osint-probe: {e}");
            return 1;
        }
    };
    let http = crate::layers::http();
    let now = crate::now_ts();
    let mut posts: Vec<Queued> = Vec::new();
    for h in &handles {
        let Some((id, _)) = channels
            .iter()
            .find(|(_, c)| c.handle.eq_ignore_ascii_case(h))
        else {
            eprintln!("osint-probe: @{h} is not in osint_channels");
            continue;
        };
        let html = match crate::layers::get_text(&http, &format!("https://t.me/s/{h}")).await {
            Ok(t) => t,
            Err(e) => {
                eprintln!("osint-probe: @{h}: {e}");
                continue;
            }
        };
        let page = preview::parse(&html);
        println!(
            "@{h}: {} posts on the page, title {:?}, verified {}, {:.1} posts a day",
            page.posts.len(),
            page.title,
            page.verified,
            rules::posts_per_day(&page.posts.iter().map(|p| p.posted).collect::<Vec<_>>())
        );
        posts.extend(
            page.posts
                .iter()
                .rev()
                .filter(|p| !p.text.is_empty() && now - p.posted <= rules::WINDOW_SECS)
                .take(10)
                .map(|p| Queued {
                    channel_id: *id,
                    tg_post_id: p.id,
                    posted_at: p.posted,
                    text: p.text.clone(),
                    views: p.views,
                    forwarded_from: p.forwarded_from.clone(),
                    enqueued_at: now,
                    retried: 0,
                }),
        );
    }
    posts.truncate(analyze::BATCH);
    if posts.is_empty() {
        eprintln!("osint-probe: no fresh posts");
        return 1;
    }
    let offered = analyze::offered(&db).await.unwrap_or_default();
    let ids: HashSet<i64> = offered.iter().map(|e| e.id).collect();
    let model = Model::new(
        cfg.openrouter_api_key.clone(),
        cfg.osint_model.clone(),
        cfg.osint_budget_daily_usd,
    );
    let started = std::time::Instant::now();
    let reply = match model
        .ask(
            "osint_analyze",
            &analyze::schema(),
            analyze::SYSTEM,
            &analyze::user_message(now, &offered, &posts, &channels),
            analyze::MAX_TOKENS,
        )
        .await
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("osint-probe: the model call failed: {e}");
            return 1;
        }
    };
    let countries = crate::geo::countries();
    let (verdicts, missing) = analyze::validate(&reply.value, posts.len(), &ids, |c| {
        countries.name_of(c).is_some()
    });
    println!(
        "\n{} posts sent, {} relevant, {} missing, {} offered events, model {}, {:.1} s, cost {:.5} USD\n",
        posts.len(), verdicts.len(), missing.len(), offered.len(), reply.model, started.elapsed().as_secs_f64(), reply.cost_usd
    );
    for v in &verdicts {
        let p = &posts[v.index];
        let at = gazetteer::locate(v.place.as_deref(), v.country.as_deref());
        let handle = channels
            .get(&p.channel_id)
            .map_or("?", |c| c.handle.as_str());
        let event = match &v.event {
            EventRef::Existing(id) => format!("event {id}"),
            EventRef::New(l) => l.clone(),
        };
        println!(
            "[{}] @{handle} {} {} {} imp {:.2} | {} | {} | {:?}/{:?} -> {} {:?},{:?} | {event}",
            v.index,
            v.category,
            v.event_type,
            v.stance,
            v.importance,
            v.title_en,
            v.title_de,
            v.place,
            v.country,
            at.precision.as_str(),
            at.lat.map(|x| (x * 100.0).round() / 100.0),
            at.lon.map(|x| (x * 100.0).round() / 100.0)
        );
    }
    0
}
