//! News story clustering (spec 0006 AC-8): group outlets covering one story by
//! title token similarity within a time window. Clusters feed the instability
//! information component and a de-duplicated display; raw counts never settle a
//! market. Pure and unit tested.
use std::collections::HashSet;

#[derive(Debug, Clone)]
pub struct NewsItem {
    pub id: i64,
    pub title: String,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cluster {
    /// The first item that opened the cluster (its representative).
    pub lead_id: i64,
    pub member_ids: Vec<i64>,
    pub size: usize,
}

fn tokens(title: &str) -> HashSet<String> {
    title
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| t.len() > 2)
        .map(|t| t.to_string())
        .collect()
}

fn jaccard(a: &HashSet<String>, b: &HashSet<String>) -> f64 {
    if a.is_empty() && b.is_empty() {
        return 1.0;
    }
    let inter = a.intersection(b).count() as f64;
    let union = a.union(b).count() as f64;
    if union == 0.0 {
        0.0
    } else {
        inter / union
    }
}

/// Greedy single-link clustering: an item joins the first cluster whose lead is
/// within the time window and similar enough, else opens a new cluster.
pub fn cluster_news(items: &[NewsItem], sim_threshold: f64, window_s: i64) -> Vec<Cluster> {
    struct Lead {
        tokens: HashSet<String>,
        ts: i64,
        lead_id: i64,
        members: Vec<i64>,
    }
    let mut clusters: Vec<Lead> = Vec::new();
    for item in items {
        let t = tokens(&item.title);
        let mut placed = false;
        for c in &mut clusters {
            if (item.ts - c.ts).abs() <= window_s && jaccard(&t, &c.tokens) >= sim_threshold {
                c.members.push(item.id);
                placed = true;
                break;
            }
        }
        if !placed {
            clusters.push(Lead {
                tokens: t,
                ts: item.ts,
                lead_id: item.id,
                members: vec![item.id],
            });
        }
    }
    clusters
        .into_iter()
        .map(|c| Cluster {
            lead_id: c.lead_id,
            size: c.members.len(),
            member_ids: c.members,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn n(id: i64, title: &str, ts: i64) -> NewsItem {
        NewsItem {
            id,
            title: title.into(),
            ts,
        }
    }

    #[test]
    fn groups_similar_titles_within_the_window() {
        let items = [
            n(1, "Major flooding hits coastal city", 1_000),
            n(2, "Coastal city hit by major flooding", 1_200),
            n(3, "Central bank raises interest rates", 1_100),
        ];
        let clusters = cluster_news(&items, 0.4, 3_600);
        assert_eq!(clusters.len(), 2);
        let flood = clusters.iter().find(|c| c.lead_id == 1).unwrap();
        assert_eq!(flood.size, 2);
        assert_eq!(flood.member_ids, vec![1, 2]);
    }

    #[test]
    fn same_story_outside_the_window_does_not_cluster() {
        let items = [
            n(1, "Quake strikes region", 0),
            n(2, "Quake strikes region", 100_000),
        ];
        let clusters = cluster_news(&items, 0.4, 3_600);
        assert_eq!(clusters.len(), 2);
    }
}
