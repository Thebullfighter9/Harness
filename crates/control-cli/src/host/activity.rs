use std::collections::VecDeque;

use super::{
    model::{ActivityCategory, ActivityEvent, ActivitySeverity, ActivitySummary},
    protocol::{ACTIVITY_CAPACITY, ACTIVITY_PAGE_SIZE, bounded_public_text, opaque_token},
};

pub struct ActivityStore {
    session_seed: u64,
    next_id: u64,
    events: VecDeque<ActivityEvent>,
}

pub struct ActivityPage {
    pub events: Vec<ActivityEvent>,
    pub offset: usize,
    pub limit: usize,
    pub total: usize,
    pub next_offset: Option<usize>,
}

impl ActivityStore {
    pub fn new(session_seed: u64) -> Self {
        Self {
            session_seed,
            next_id: 1,
            events: VecDeque::with_capacity(ACTIVITY_CAPACITY),
        }
    }

    pub fn push(
        &mut self,
        timestamp_ms: u64,
        category: ActivityCategory,
        severity: ActivitySeverity,
        message: &str,
        project_token: Option<String>,
        studio_token: Option<String>,
    ) -> ActivityEvent {
        let token = opaque_token("evt", self.session_seed, &self.next_id.to_string());
        self.next_id = self.next_id.saturating_add(1);
        let event = ActivityEvent {
            token,
            timestamp_ms,
            category,
            severity,
            message: bounded_public_text(message, 512),
            project_token,
            studio_token,
        };
        if self.events.len() == ACTIVITY_CAPACITY {
            self.events.pop_front();
        }
        self.events.push_back(event.clone());
        event
    }

    pub fn summary(&self) -> ActivitySummary {
        ActivitySummary {
            retained_count: self.events.len(),
            capacity: ACTIVITY_CAPACITY,
            last_event_at_ms: self.events.back().map(|event| event.timestamp_ms),
        }
    }

    pub fn page(
        &self,
        offset: usize,
        limit: usize,
        category: Option<&str>,
        severity: Option<&str>,
    ) -> ActivityPage {
        let limit = limit.clamp(1, ACTIVITY_PAGE_SIZE);
        let filtered = self
            .events
            .iter()
            .rev()
            .filter(|event| {
                category.is_none_or(|filter| {
                    serde_json::to_value(&event.category)
                        .ok()
                        .and_then(|value| value.as_str().map(str::to_owned))
                        .is_some_and(|value| value == filter)
                }) && severity.is_none_or(|filter| {
                    serde_json::to_value(&event.severity)
                        .ok()
                        .and_then(|value| value.as_str().map(str::to_owned))
                        .is_some_and(|value| value == filter)
                })
            })
            .cloned()
            .collect::<Vec<_>>();
        let total = filtered.len();
        let events = filtered
            .into_iter()
            .skip(offset)
            .take(limit)
            .collect::<Vec<_>>();
        let consumed = offset.saturating_add(events.len());
        ActivityPage {
            events,
            offset,
            limit,
            total,
            next_offset: (consumed < total).then_some(consumed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activity_is_bounded_filtered_and_paginated_newest_first() {
        let mut store = ActivityStore::new(1);
        for index in 0..=ACTIVITY_CAPACITY {
            store.push(
                index as u64,
                if index % 2 == 0 {
                    ActivityCategory::Host
                } else {
                    ActivityCategory::Refresh
                },
                ActivitySeverity::Info,
                "bounded event",
                None,
                None,
            );
        }
        assert_eq!(store.summary().retained_count, ACTIVITY_CAPACITY);
        let page = store.page(0, 10, Some("refresh"), Some("info"));
        assert_eq!(page.events.len(), 10);
        assert!(
            page.events
                .windows(2)
                .all(|pair| pair[0].timestamp_ms > pair[1].timestamp_ms)
        );
        assert_eq!(page.next_offset, Some(10));
    }
}
