use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Claude,
    Codex,
    Antigravity,
}

impl Provider {
    pub const ALL: [Self; 3] = [Self::Claude, Self::Codex, Self::Antigravity];

    pub fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    pub remaining_percent: f64,
    pub resets_at: Option<i64>,
    pub resets_text: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub provider: Provider,
    pub observed_at: i64,
    pub windows: BTreeMap<String, QuotaWindow>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderState {
    pub provider: Provider,
    pub snapshot: Option<Snapshot>,
    pub error: Option<String>,
    pub next_refresh_at: Option<i64>,
}

impl ProviderState {
    pub fn pending(provider: Provider) -> Self {
        Self {
            provider,
            snapshot: None,
            error: None,
            next_refresh_at: None,
        }
    }

    pub fn apply(&mut self, result: Result<Snapshot, String>, next: i64) {
        match result {
            Ok(snapshot) => {
                self.snapshot = Some(snapshot);
                self.error = None;
            }
            Err(error) => self.error = Some(error),
        }
        self.next_refresh_at = Some(next);
    }
}

pub fn retry_delay(failures: u32) -> u64 {
    (60_u64 * (1_u64 << failures.saturating_sub(1).min(4))).min(900)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_refresh_preserves_the_last_success_and_its_age() {
        let mut state = ProviderState::pending(Provider::Claude);
        state.apply(
            Ok(Snapshot {
                provider: Provider::Claude,
                observed_at: 123,
                windows: BTreeMap::new(),
            }),
            183,
        );
        state.apply(Err("Throttled".into()), 400);
        assert_eq!(state.snapshot.unwrap().observed_at, 123);
        assert_eq!(state.error.as_deref(), Some("Throttled"));
    }

    #[test]
    fn retries_back_off_and_remain_bounded() {
        assert_eq!(
            [0, 1, 2, 3, 4, 20].map(retry_delay),
            [60, 60, 120, 240, 480, 900]
        );
    }
}
