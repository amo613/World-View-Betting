//! Sports results (spec 0017 `sports_result`): OpenLigaDB (Bundesliga), ESPN (its
//! site.web host; site.api answers 403), MLB, NHL and jolpica (F1). A game's value is
//! the home score minus the away score once it is final, so a win, draw, loss market is
//! a partition of that difference; before the final whistle there is no data and the
//! agent waits (it proposes "at final status"). F1 answers 1 when the named driver won.
use async_trait::async_trait;
use serde_json::Value;

use crate::feeds::{now_secs, FeedAdapter, FeedError, FeedReading};

fn json(body: &str) -> Result<Value, FeedError> {
    serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))
}

async fn get(client: &reqwest::Client, url: &str) -> Result<String, FeedError> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| FeedError::Http(e.without_url().to_string()))?;
    if !resp.status().is_success() {
        return Err(FeedError::Http(format!(
            "{} answered {}",
            url.split('?').next().unwrap_or(url),
            resp.status()
        )));
    }
    resp.text()
        .await
        .map_err(|e| FeedError::Http(e.to_string()))
}

fn int(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_str()?.parse().ok())
}

/// OpenLigaDB: a match (object) or a list of matches; the final score difference.
pub fn openligadb_diff(body: &str, match_id: i64) -> Result<Option<i64>, FeedError> {
    let v = json(body)?;
    let one = |m: &Value| -> Option<Option<i64>> {
        if m.get("matchID").and_then(Value::as_i64)? != match_id {
            return None;
        }
        if !m
            .get("matchIsFinished")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            return Some(None);
        }
        let end = m
            .get("matchResults")?
            .as_array()?
            .iter()
            .find(|r| r.get("resultTypeID").and_then(Value::as_i64) == Some(2))?;
        Some(Some(
            int(end.get("pointsTeam1")?)? - int(end.get("pointsTeam2")?)?,
        ))
    };
    let found = match &v {
        Value::Array(list) => list.iter().find_map(one),
        m => one(m),
    };
    found.ok_or_else(|| FeedError::Parse(format!("match {match_id} not in the answer")))
}

/// A game missing from the day asked for.
const NOT_ON_DAY: &str = "is not on that day's schedule";

fn not_on_day(e: &FeedError) -> bool {
    matches!(e, FeedError::Parse(m) if m.ends_with(NOT_ON_DAY))
}

/// The day before a query day, in the query's own format (`2026-09-24` or `20260924`).
pub fn previous_day(day: &str) -> Option<String> {
    let dashed = day.contains('-');
    let d =
        chrono::NaiveDate::parse_from_str(day, if dashed { "%Y-%m-%d" } else { "%Y%m%d" }).ok()?;
    Some(
        d.pred_opt()?
            .format(if dashed { "%Y-%m-%d" } else { "%Y%m%d" })
            .to_string(),
    )
}

/// A US game's official date is its local day, but a query dated in UTC names the next
/// day for an evening game (7 pm Pacific is 2 am UTC): a game missing on its day is
/// looked up on the day before.
async fn day_or_before<F, Fut>(day: &str, read: F) -> Result<Option<i64>, FeedError>
where
    F: Fn(String) -> Fut,
    Fut: std::future::Future<Output = Result<Option<i64>, FeedError>>,
{
    match read(day.to_string()).await {
        Err(e) if not_on_day(&e) => match previous_day(day) {
            Some(prev) => read(prev).await,
            None => Err(e),
        },
        r => r,
    }
}

/// ESPN scoreboard: the event's home minus away score once completed.
pub fn espn_diff(body: &str, event_id: &str) -> Result<Option<i64>, FeedError> {
    let v = json(body)?;
    let ev = v
        .get("events")
        .and_then(Value::as_array)
        .and_then(|e| {
            e.iter()
                .find(|x| x.get("id").and_then(Value::as_str) == Some(event_id))
        })
        .ok_or_else(|| FeedError::Parse(format!("event {event_id} {NOT_ON_DAY}")))?;
    if !ev
        .pointer("/status/type/completed")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Ok(None);
    }
    let comps = ev
        .pointer("/competitions/0/competitors")
        .and_then(Value::as_array)
        .ok_or_else(|| FeedError::Parse("no competitors".into()))?;
    let score = |side: &str| {
        comps
            .iter()
            .find(|c| c.get("homeAway").and_then(Value::as_str) == Some(side))
            .and_then(|c| int(c.get("score")?))
    };
    match (score("home"), score("away")) {
        (Some(h), Some(a)) => Ok(Some(h - a)),
        _ => Err(FeedError::Parse("no final scores".into())),
    }
}

/// MLB schedule: the game's home minus away runs once final.
pub fn mlb_diff(body: &str, game_pk: i64) -> Result<Option<i64>, FeedError> {
    let v = json(body)?;
    let game = v
        .get("dates")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|d| d.get("games")?.as_array())
        .flatten()
        .find(|g| g.get("gamePk").and_then(Value::as_i64) == Some(game_pk))
        .ok_or_else(|| FeedError::Parse(format!("game {game_pk} {NOT_ON_DAY}")))?;
    if game
        .pointer("/status/abstractGameState")
        .and_then(Value::as_str)
        != Some("Final")
    {
        return Ok(None);
    }
    let runs = |side: &str| game.pointer(&format!("/teams/{side}/score")).and_then(int);
    match (runs("home"), runs("away")) {
        (Some(h), Some(a)) => Ok(Some(h - a)),
        _ => Err(FeedError::Parse("no final runs".into())),
    }
}

/// NHL score of a day: the game's home minus away goals once final.
pub fn nhl_diff(body: &str, game_id: i64) -> Result<Option<i64>, FeedError> {
    let v = json(body)?;
    let game = v
        .get("games")
        .and_then(Value::as_array)
        .and_then(|g| {
            g.iter()
                .find(|x| x.get("id").and_then(Value::as_i64) == Some(game_id))
        })
        .ok_or_else(|| FeedError::Parse(format!("game {game_id} {NOT_ON_DAY}")))?;
    if !matches!(
        game.get("gameState").and_then(Value::as_str),
        Some("FINAL" | "OFF")
    ) {
        return Ok(None);
    }
    let goals = |side: &str| game.pointer(&format!("/{side}/score")).and_then(int);
    match (goals("homeTeam"), goals("awayTeam")) {
        (Some(h), Some(a)) => Ok(Some(h - a)),
        _ => Err(FeedError::Parse("no final goals".into())),
    }
}

/// jolpica (Ergast): whether the driver won the race; None before results exist.
pub fn f1_won(body: &str, driver: &str) -> Result<Option<bool>, FeedError> {
    let v = json(body)?;
    let Some(race) = v.pointer("/MRData/RaceTable/Races/0") else {
        return Ok(None);
    };
    let winner = race
        .get("Results")
        .and_then(Value::as_array)
        .and_then(|r| {
            r.iter()
                .find(|x| x.get("position").and_then(Value::as_str) == Some("1"))
        })
        .and_then(|x| x.pointer("/Driver/driverId")?.as_str().map(str::to_string));
    Ok(winner.map(|w| w == driver))
}

/// `sports`, query `<source>:<id>[:<day or league path>]`:
/// `openligadb:83156`, `espn:football/nfl:401872948:20260924`, `mlb:824223:2026-09-23`,
/// `nhl:2026010035:2026-09-23`, `f1:2026/14:max_verstappen`.
pub struct Sports {
    client: reqwest::Client,
}

impl Sports {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
        }
    }
}

fn some_or_wait(v: Option<i64>) -> Result<FeedReading, FeedError> {
    v.map(|value| FeedReading {
        value,
        observed_at: now_secs(),
    })
    .ok_or(FeedError::NoData)
}

#[async_trait]
impl FeedAdapter for Sports {
    fn source_id(&self) -> &str {
        "sports"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let bad = || FeedError::Parse(format!("not a sports query: {query}"));
        let parts: Vec<&str> = query.trim().split(':').collect();
        match parts.as_slice() {
            ["openligadb", id] => {
                let id: i64 = id.parse().map_err(|_| bad())?;
                some_or_wait(openligadb_diff(
                    &get(
                        &self.client,
                        &format!("https://api.openligadb.de/getmatchdata/{id}"),
                    )
                    .await?,
                    id,
                )?)
            }
            ["espn", path, id, day] => {
                let client = &self.client;
                let read = |d: String| async move {
                    espn_diff(&get(client, &format!("https://site.web.api.espn.com/apis/site/v2/sports/{path}/scoreboard?dates={d}")).await?, id)
                };
                some_or_wait(day_or_before(day, read).await?)
            }
            ["mlb", id, day] => {
                let id: i64 = id.parse().map_err(|_| bad())?;
                let client = &self.client;
                let read = |d: String| async move {
                    mlb_diff(
                        &get(
                            client,
                            &format!("https://statsapi.mlb.com/api/v1/schedule?sportId=1&date={d}"),
                        )
                        .await?,
                        id,
                    )
                };
                some_or_wait(day_or_before(day, read).await?)
            }
            ["nhl", id, day] => {
                let id: i64 = id.parse().map_err(|_| bad())?;
                let client = &self.client;
                let read = |d: String| async move {
                    nhl_diff(
                        &get(client, &format!("https://api-web.nhle.com/v1/score/{d}")).await?,
                        id,
                    )
                };
                some_or_wait(day_or_before(day, read).await?)
            }
            ["f1", race, driver] => {
                let body = get(
                    &self.client,
                    &format!("https://api.jolpi.ca/ergast/f1/{race}/results.json"),
                )
                .await?;
                some_or_wait(f1_won(&body, driver)?.map(i64::from))
            }
            _ => Err(bad()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OLDB: &str = include_str!("../../../../tests/fixtures/openligadb/bl1-2026.json");
    const ESPN: &str = include_str!("../../../../tests/fixtures/espn/nfl-scoreboard.json");
    const MLB: &str = include_str!("../../../../tests/fixtures/mlb/schedule-2026-09-23.json");
    const NHL: &str = include_str!("../../../../tests/fixtures/nhl/score-2026-09-23.json");
    const F1: &str = include_str!("../../../../tests/fixtures/jolpica/f1-last.json");

    #[test]
    fn final_scores_give_the_home_minus_away_difference() {
        assert_eq!(openligadb_diff(OLDB, 83156).unwrap(), Some(4)); // Bayern 5:1 Stuttgart
        assert_eq!(mlb_diff(MLB, 824223).unwrap(), Some(-2)); // Tigers 2, Nationals 4
        assert_eq!(nhl_diff(NHL, 2026010035).unwrap(), Some(5)); // Maple Leafs 6, Senators 1
    }

    #[test]
    fn a_game_not_final_has_no_value_yet_and_an_unknown_game_is_an_error() {
        assert_eq!(espn_diff(ESPN, "401872948").unwrap(), None); // scheduled
        assert!(espn_diff(ESPN, "1").is_err());
        assert!(openligadb_diff(OLDB, 1).is_err());
        let done = r#"{"events":[{"id":"9","status":{"type":{"completed":true}},"competitions":[{"competitors":[
            {"homeAway":"home","score":"24"},{"homeAway":"away","score":"27"}]}]}]}"#;
        assert_eq!(espn_diff(done, "9").unwrap(), Some(-3));
    }

    #[test]
    fn an_evening_game_dated_in_utc_is_found_on_the_day_before() {
        assert_eq!(previous_day("2026-09-25").as_deref(), Some("2026-09-24"));
        assert_eq!(previous_day("20261001").as_deref(), Some("20260930"));
        assert_eq!(previous_day("soon"), None);
        // Missing games on all three schedules are recognized as "not on that day".
        assert!(not_on_day(&mlb_diff(MLB, 1).unwrap_err()));
        assert!(not_on_day(&nhl_diff(NHL, 1).unwrap_err()));
        assert!(not_on_day(&espn_diff(ESPN, "1").unwrap_err()));
        assert!(!not_on_day(&FeedError::Parse("no final runs".into())));
        // The MLB game of Sep 23 (US date), asked for with the UTC date of Sep 24.
        let read = |d: String| async move {
            if d == "2026-09-23" {
                mlb_diff(MLB, 824223)
            } else {
                mlb_diff(r#"{"dates":[]}"#, 824223)
            }
        };
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        assert_eq!(
            rt.block_on(day_or_before("2026-09-24", read)).unwrap(),
            Some(-2)
        );
        // A game on neither day stays an error (an invalid id is never published).
        let never = |_d: String| async move { mlb_diff(r#"{"dates":[]}"#, 824223) };
        assert!(rt.block_on(day_or_before("2026-09-24", never)).is_err());
    }

    #[test]
    fn f1_answers_whether_the_driver_won() {
        assert_eq!(f1_won(F1, "antonelli").unwrap(), Some(true));
        assert_eq!(f1_won(F1, "max_verstappen").unwrap(), Some(false));
        assert_eq!(
            f1_won(r#"{"MRData":{"RaceTable":{"Races":[]}}}"#, "x").unwrap(),
            None
        );
    }
}
