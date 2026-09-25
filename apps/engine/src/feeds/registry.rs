//! Source id -> adapter lookup. The keeper resolves a market by looking up its
//! bound source here, then fetching its query.
use std::collections::HashMap;
use std::sync::Arc;

use super::FeedAdapter;

#[derive(Default)]
pub struct FeedRegistry {
    adapters: HashMap<String, Arc<dyn FeedAdapter>>,
}

impl FeedRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&mut self, adapter: Arc<dyn FeedAdapter>) {
        self.adapters
            .insert(adapter.source_id().to_string(), adapter);
    }

    pub fn get(&self, source_id: &str) -> Option<Arc<dyn FeedAdapter>> {
        self.adapters.get(source_id).cloned()
    }

    pub fn source_ids(&self) -> Vec<String> {
        self.adapters.keys().cloned().collect()
    }
}
