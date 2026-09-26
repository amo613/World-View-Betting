//! Event market sources (spec 0017 source adapters): the free data behind the
//! optimistic kinds. Each adapter is a pure parser tested against saved fixtures in
//! `tests/fixtures/<adapter>/`, plus a thin fetch.
pub mod calendars;
pub mod catalog;
pub mod energy;
pub mod factbase;
pub mod ground_stops;
pub mod launches;
pub mod osint;
pub mod outbreaks;
pub mod politics;
pub mod sanctions;
pub mod signals;
pub mod singjupost;
pub mod sports;
pub mod transcript;
pub mod truth_social;
pub mod youtube;
