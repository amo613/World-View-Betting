//! Politics sources (spec 0017 source adapters): executive orders (the White House
//! presidential actions feed the same day, the Federal Register as confirmation),
//! votes (Congress.gov bill actions for both chambers, the House Clerk roll calls,
//! abgeordnetenwatch for the Bundestag) and polls (DAWUM). Each adapter answers a
//! query with one integer the market's rule decides on; each parser is pure and
//! tested against a saved answer in `tests/fixtures/<adapter>/`.
use async_trait::async_trait;
use chrono::NaiveDate;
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

fn reading(value: i64) -> FeedReading {
    FeedReading {
        value,
        observed_at: now_secs(),
    }
}

/// `YYYY-MM-DD..YYYY-MM-DD`: an inclusive signing date range.
pub fn date_range(q: &str) -> Option<(NaiveDate, NaiveDate)> {
    let (a, b) = q.trim().split_once("..")?;
    let (a, b) = (
        NaiveDate::parse_from_str(a, "%Y-%m-%d").ok()?,
        NaiveDate::parse_from_str(b, "%Y-%m-%d").ok()?,
    );
    (a <= b).then_some((a, b))
}

// --- Executive orders ------------------------------------------------------------

/// The Federal Register's count of executive orders signed in the range.
pub fn federal_register_count(body: &str) -> Result<i64, FeedError> {
    json(body)?
        .get("count")
        .and_then(Value::as_i64)
        .ok_or_else(|| FeedError::Parse("no count".into()))
}

pub fn federal_register_url(from: NaiveDate, to: NaiveDate) -> String {
    format!(
        "https://www.federalregister.gov/api/v1/documents.json?conditions%5Btype%5D%5B%5D=PRESDOCU\
         &conditions%5Bpresidential_document_type%5D%5B%5D=executive_order\
         &conditions%5Bsigning_date%5D%5Bgte%5D={from}&conditions%5Bsigning_date%5D%5Blte%5D={to}&per_page=100\
         &fields%5B%5D=document_number&fields%5B%5D=title&fields%5B%5D=signing_date&fields%5B%5D=executive_order_number"
    )
}

/// Executive orders in the White House presidential actions feed published inside
/// `[start, end)` (unix seconds): the items filed under "Executive Orders".
pub fn whitehouse_executive_orders(xml: &str, start: i64, end: i64) -> Result<i64, FeedError> {
    if !xml.contains("<rss") {
        return Err(FeedError::Parse("not an RSS feed".into()));
    }
    let mut n = 0;
    for item in xml.split("<item>").skip(1) {
        let item = item.split("</item>").next().unwrap_or_default();
        let is_eo = item.contains("<category><![CDATA[Executive Orders]]></category>")
            || item.contains("<category>Executive Orders</category>");
        let at = item
            .split("<pubDate>")
            .nth(1)
            .and_then(|r| r.split("</pubDate>").next())
            .and_then(|d| chrono::DateTime::parse_from_rfc2822(d.trim()).ok())
            .map(|d| d.timestamp())
            .ok_or_else(|| FeedError::Parse("an item without a date".into()))?;
        if is_eo && at >= start && at < end {
            n += 1;
        }
    }
    Ok(n)
}

pub const WHITEHOUSE_ACTIONS: &str = "https://www.whitehouse.gov/presidential-actions/feed/";

/// `executive_orders`, query `YYYY-MM-DD..YYYY-MM-DD` (signing days, US Eastern): the
/// orders signed in the range, the larger of the White House feed (same day) and the
/// Federal Register (days later, the confirmation).
pub struct ExecutiveOrders {
    client: reqwest::Client,
}

impl ExecutiveOrders {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
        }
    }
}

#[async_trait]
impl FeedAdapter for ExecutiveOrders {
    fn source_id(&self) -> &str {
        "executive_orders"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (from, to) = date_range(query)
            .ok_or_else(|| FeedError::Parse(format!("not a date range: {query}")))?;
        let fr =
            federal_register_count(&get(&self.client, &federal_register_url(from, to)).await?)?;
        // The feed's days in UTC around the Eastern range: a day of slack each side.
        let start = (from - chrono::Days::new(1))
            .and_hms_opt(0, 0, 0)
            .map(|d| d.and_utc().timestamp())
            .unwrap_or(0);
        let end = (to + chrono::Days::new(2))
            .and_hms_opt(0, 0, 0)
            .map(|d| d.and_utc().timestamp())
            .unwrap_or(0);
        let wh = match get(&self.client, WHITEHOUSE_ACTIONS).await {
            Ok(xml) => whitehouse_executive_orders(&xml, start, end)?,
            Err(_) => 0,
        };
        Ok(reading(fr.max(wh)))
    }
}

// --- Votes ------------------------------------------------------------------------

/// Whether a bill passed a chamber, from its Congress.gov actions: "Passed/agreed to in
/// House" or "Passed/agreed to in Senate" (Senate record votes ride in these actions).
pub fn passed_in(actions_body: &str, chamber: &str) -> Result<bool, FeedError> {
    let v = json(actions_body)?;
    let actions = v
        .get("actions")
        .and_then(Value::as_array)
        .ok_or_else(|| FeedError::Parse("no actions".into()))?;
    let want = format!("Passed/agreed to in {chamber}");
    Ok(actions
        .iter()
        .filter_map(|a| a.get("text").and_then(Value::as_str))
        .any(|t| t.starts_with(&want)))
}

/// `congress_gov`, query `119/hr/3424:house` (or `:senate`): 1 once the bill passed
/// that chamber, else 0.
pub struct Congress {
    client: reqwest::Client,
    key: String,
}

impl Congress {
    pub fn new(key: String) -> Self {
        Self {
            client: crate::layers::http(),
            key,
        }
    }
}

pub fn bill_query(q: &str) -> Option<(String, &'static str)> {
    let (bill, chamber) = q.trim().split_once(':')?;
    let chamber = match chamber {
        "house" => "House",
        "senate" => "Senate",
        _ => return None,
    };
    let parts: Vec<&str> = bill.split('/').collect();
    (parts.len() == 3 && parts[0].parse::<u32>().is_ok() && parts[2].parse::<u32>().is_ok())
        .then(|| (bill.to_lowercase(), chamber))
}

#[async_trait]
impl FeedAdapter for Congress {
    fn source_id(&self) -> &str {
        "congress_gov"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (bill, chamber) = bill_query(query)
            .ok_or_else(|| FeedError::Parse(format!("not a bill query: {query}")))?;
        let url = format!(
            "https://api.congress.gov/v3/bill/{bill}/actions?format=json&limit=250&api_key={}",
            self.key
        );
        Ok(reading(i64::from(passed_in(
            &get(&self.client, &url).await?,
            chamber,
        )?)))
    }
}

/// The House Clerk's roll call: whether it passed, and its bill.
pub fn house_roll(xml: &str) -> Result<(bool, String), FeedError> {
    let tag = |t: &str| {
        xml.split(&format!("<{t}>"))
            .nth(1)
            .and_then(|r| r.split(&format!("</{t}>")).next())
            .map(str::trim)
    };
    let result = tag("vote-result").ok_or_else(|| FeedError::Parse("no vote-result".into()))?;
    Ok((
        matches!(result, "Passed" | "Agreed to"),
        tag("legis-num").unwrap_or_default().to_string(),
    ))
}

/// abgeordnetenwatch: whether a Bundestag poll was accepted; None before the vote.
pub fn bundestag_poll(body: &str) -> Result<Option<bool>, FeedError> {
    let v = json(body)?;
    let poll = v
        .get("data")
        .ok_or_else(|| FeedError::Parse("no data".into()))?;
    let poll = poll.as_array().and_then(|a| a.first()).unwrap_or(poll);
    Ok(poll.get("field_accepted").and_then(Value::as_bool))
}

/// `abgeordnetenwatch`, query `poll=<id>`: 1 accepted, 0 rejected; no data before the vote.
pub struct Abgeordnetenwatch {
    client: reqwest::Client,
}

impl Abgeordnetenwatch {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
        }
    }
}

#[async_trait]
impl FeedAdapter for Abgeordnetenwatch {
    fn source_id(&self) -> &str {
        "abgeordnetenwatch"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let id: u64 = query
            .trim()
            .strip_prefix("poll=")
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| FeedError::Parse(format!("not a poll: {query}")))?;
        let body = get(
            &self.client,
            &format!("https://www.abgeordnetenwatch.de/api/v2/polls/{id}"),
        )
        .await?;
        bundestag_poll(&body)?
            .map(|a| reading(i64::from(a)))
            .ok_or(FeedError::NoData)
    }
}

// --- Polls ------------------------------------------------------------------------

/// A poll market's query: `parliament=0;institute=5;party=7;after=2026-09-22;until=2026-10-06`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PollQuery {
    pub parliament: String,
    pub institute: String,
    pub party: String,
    /// The first matching survey published after this day counts.
    pub after: NaiveDate,
    /// The market's last day: a survey published later never counts (the market is No by then).
    pub until: Option<NaiveDate>,
}

pub fn poll_query(q: &str) -> Option<PollQuery> {
    let get = |k: &str| {
        q.split(';')
            .find_map(|kv| kv.trim().strip_prefix(&format!("{k}=")))
            .map(str::to_string)
    };
    Some(PollQuery {
        parliament: get("parliament")?,
        institute: get("institute")?,
        party: get("party")?,
        after: NaiveDate::parse_from_str(&get("after")?, "%Y-%m-%d").ok()?,
        until: match get("until") {
            Some(d) => Some(NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()?),
            None => None,
        },
    })
}

/// The party's share in tenths of a percent in the first matching survey published
/// after the day (and by `until`), with that survey's id and date; None while none is published.
pub fn first_poll(
    body: &str,
    q: &PollQuery,
) -> Result<Option<(String, NaiveDate, i64)>, FeedError> {
    let v = json(body)?;
    let surveys = v
        .get("Surveys")
        .and_then(Value::as_object)
        .ok_or_else(|| FeedError::Parse("no Surveys".into()))?;
    let mut hits: Vec<(NaiveDate, String, i64)> = surveys
        .iter()
        .filter_map(|(id, s)| {
            let date = NaiveDate::parse_from_str(s.get("Date")?.as_str()?, "%Y-%m-%d").ok()?;
            let ok = s.get("Parliament_ID")?.as_str()? == q.parliament
                && s.get("Institute_ID")?.as_str()? == q.institute
                && date > q.after
                && q.until.is_none_or(|u| date <= u);
            let share = s.get("Results")?.get(&q.party)?.as_f64()?;
            ok.then(|| (date, id.clone(), (share * 10.0).round() as i64))
        })
        .collect();
    hits.sort();
    Ok(hits.into_iter().next().map(|(d, id, v)| (id, d, v)))
}

/// `dawum`, query as `poll_query`: the share in tenths of a percent (29.5 % gives 295).
pub struct Dawum {
    client: reqwest::Client,
}

impl Dawum {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
        }
    }
}

#[async_trait]
impl FeedAdapter for Dawum {
    fn source_id(&self) -> &str {
        "dawum"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let q = poll_query(query)
            .ok_or_else(|| FeedError::Parse(format!("not a poll query: {query}")))?;
        let body = get(&self.client, "https://api.dawum.de/newest_surveys.json").await?;
        first_poll(&body, &q)?
            .map(|(_, _, v)| reading(v))
            .ok_or(FeedError::NoData)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FR: &str = include_str!("../../../../tests/fixtures/federal_register/eo-2026-09.json");
    const WH: &str =
        include_str!("../../../../tests/fixtures/whitehouse_feeds/presidential-actions.xml");
    const ACTIONS: &str =
        include_str!("../../../../tests/fixtures/congress_gov/hr3424-actions.json");
    const ROLL: &str = include_str!("../../../../tests/fixtures/house_clerk/roll240-2025.xml");
    const AW: &str = include_str!("../../../../tests/fixtures/abgeordnetenwatch/polls.json");
    const DAWUM: &str = include_str!("../../../../tests/fixtures/dawum/newest_surveys.json");

    fn at(s: &str) -> i64 {
        chrono::DateTime::parse_from_rfc3339(s).unwrap().timestamp()
    }

    #[test]
    fn executive_orders_count_on_both_sources() {
        assert_eq!(federal_register_count(FR).unwrap(), 8);
        // Sep 17 (two orders) and Sep 18 (one) in the feed; the proclamation and memoranda do not count.
        assert_eq!(
            whitehouse_executive_orders(WH, at("2026-09-17T00:00:00Z"), at("2026-09-19T00:00:00Z"))
                .unwrap(),
            3
        );
        assert_eq!(
            whitehouse_executive_orders(WH, at("2026-09-19T00:00:00Z"), at("2026-09-20T00:00:00Z"))
                .unwrap(),
            0
        );
        assert!(whitehouse_executive_orders("<html/>", 0, 1).is_err());
        assert_eq!(
            date_range("2026-09-01..2026-09-24").map(|(a, b)| (a.to_string(), b.to_string())),
            Some(("2026-09-01".into(), "2026-09-24".into()))
        );
        assert_eq!(date_range("2026-09-24..2026-09-01"), None);
    }

    #[test]
    fn a_bill_passes_a_chamber_by_its_actions_and_the_clerk_agrees() {
        assert!(passed_in(ACTIONS, "House").unwrap());
        assert!(!passed_in(ACTIONS, "Senate").unwrap());
        assert_eq!(
            bill_query("119/HR/3424:house"),
            Some(("119/hr/3424".into(), "House"))
        );
        assert_eq!(bill_query("119/hr/x:house"), None);
        assert_eq!(bill_query("119/hr/3424:both"), None);
        let (passed, bill) = house_roll(ROLL).unwrap();
        assert!(passed);
        assert_eq!(bill, "H R 3424");
    }

    #[test]
    fn a_bundestag_poll_reads_accepted() {
        assert_eq!(bundestag_poll(AW).unwrap(), Some(true));
        assert_eq!(
            bundestag_poll(r#"{"data":{"id":1,"field_accepted":null}}"#).unwrap(),
            None
        );
    }

    #[test]
    fn the_first_matching_poll_after_the_day_counts_in_tenths() {
        let q = poll_query("parliament=0;institute=9;party=7;after=2026-09-20").unwrap();
        let (id, date, value) = first_poll(DAWUM, &q).unwrap().unwrap();
        assert_eq!(
            (id.as_str(), date.to_string().as_str(), value),
            ("4332", "2026-09-24", 280)
        );
        let later = poll_query("parliament=0;institute=9;party=7;after=2026-09-24").unwrap();
        assert_eq!(first_poll(DAWUM, &later).unwrap(), None);
        assert_eq!(poll_query("parliament=0;party=7"), None);
        // A survey published after the market's last day never counts.
        let closed =
            poll_query("parliament=0;institute=9;party=7;after=2026-09-20;until=2026-09-23")
                .unwrap();
        assert_eq!(first_poll(DAWUM, &closed).unwrap(), None);
        let open = poll_query("parliament=0;institute=9;party=7;after=2026-09-20;until=2026-09-24")
            .unwrap();
        assert_eq!(first_poll(DAWUM, &open).unwrap().map(|p| p.2), Some(280));
        assert_eq!(
            poll_query("parliament=0;institute=9;party=7;after=2026-09-20;until=soon"),
            None
        );
    }
}
