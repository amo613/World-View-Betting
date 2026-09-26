//! Evidence research (spec 0017 evidence child): fetching pages under the SSRF guard,
//! their main text and event date, and the search that finds them.
pub mod extract;
pub mod fetch;
pub mod search;

/// What the agent searches, reads and judges with, built once at startup.
pub struct Research {
    pub search: search::Search,
    pub captions: crate::sources::youtube::Captions,
    /// AGENT_MODEL: free form rules, approvals and free form judgments.
    pub model: crate::agent::model::Model,
    /// AGENT_JUDGE_MODELS: the two more judges of a free form result (spec 0019 AC-29).
    pub judges: Vec<crate::agent::model::Model>,
}
