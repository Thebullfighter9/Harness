use super::{
    model::{ActiveRefresh, RefreshOutcome, RefreshState, TerminalRefresh},
    providers::CancellationToken,
};

#[derive(Clone)]
pub struct RefreshLifecycle {
    operation_token: String,
    state: RefreshState,
    started_at_ms: u64,
    deadline_at_ms: u64,
    cancellation: CancellationToken,
    terminal: Option<TerminalRefresh>,
}

impl RefreshLifecycle {
    pub fn queued(operation_token: String, started_at_ms: u64, deadline_at_ms: u64) -> Self {
        Self {
            operation_token,
            state: RefreshState::Queued,
            started_at_ms,
            deadline_at_ms,
            cancellation: CancellationToken::default(),
            terminal: None,
        }
    }

    pub fn transition(&mut self, next: RefreshState) -> Result<(), &'static str> {
        let allowed = matches!(
            (self.state, next),
            (
                RefreshState::Queued,
                RefreshState::Acquiring | RefreshState::Cancelling
            ) | (
                RefreshState::Acquiring,
                RefreshState::Running | RefreshState::Cancelling
            ) | (RefreshState::Running, RefreshState::Cancelling)
        );
        if self.terminal.is_some() || !allowed {
            return Err("invalid refresh lifecycle transition");
        }
        self.state = next;
        Ok(())
    }

    pub fn request_cancellation(&mut self) -> Result<(), &'static str> {
        self.transition(RefreshState::Cancelling)?;
        self.cancellation.cancel();
        Ok(())
    }

    pub fn complete(
        &mut self,
        outcome: RefreshOutcome,
        completed_at_ms: u64,
    ) -> Result<TerminalRefresh, &'static str> {
        if self.terminal.is_some() || self.state == RefreshState::Completed {
            return Err("refresh already has a terminal result");
        }
        self.state = RefreshState::Completed;
        let terminal = TerminalRefresh {
            operation_token: self.operation_token.clone(),
            state: RefreshState::Completed,
            outcome,
            started_at_ms: self.started_at_ms,
            deadline_at_ms: self.deadline_at_ms,
            completed_at_ms,
        };
        self.terminal = Some(terminal.clone());
        Ok(terminal)
    }

    pub fn active_view(&self) -> Option<ActiveRefresh> {
        (self.state != RefreshState::Completed).then(|| ActiveRefresh {
            operation_token: self.operation_token.clone(),
            state: self.state,
            started_at_ms: self.started_at_ms,
            deadline_at_ms: self.deadline_at_ms,
        })
    }

    pub fn operation_token(&self) -> &str {
        &self.operation_token
    }

    pub fn state(&self) -> RefreshState {
        self.state
    }

    pub fn cancellation(&self) -> CancellationToken {
        self.cancellation.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_follows_the_documented_success_lifecycle() {
        let mut lifecycle = RefreshLifecycle::queued("op_0000000000000001".to_owned(), 10, 20);
        assert_eq!(lifecycle.state(), RefreshState::Queued);
        lifecycle
            .transition(RefreshState::Acquiring)
            .expect("queued may acquire");
        lifecycle
            .transition(RefreshState::Running)
            .expect("acquiring may run");
        let terminal = lifecycle
            .complete(RefreshOutcome::Succeeded, 15)
            .expect("running may complete");
        assert_eq!(terminal.state, RefreshState::Completed);
        assert_eq!(terminal.outcome, RefreshOutcome::Succeeded);
        assert!(lifecycle.active_view().is_none());
    }

    #[test]
    fn cancellation_is_owned_and_terminal_is_exactly_once() {
        let mut lifecycle = RefreshLifecycle::queued("op_0000000000000001".to_owned(), 10, 20);
        lifecycle
            .transition(RefreshState::Acquiring)
            .expect("queued may acquire");
        lifecycle
            .request_cancellation()
            .expect("acquiring may cancel");
        assert!(lifecycle.cancellation().is_cancelled());
        lifecycle
            .complete(RefreshOutcome::Cancelled, 14)
            .expect("cancelled work has one terminal result");
        assert!(lifecycle.complete(RefreshOutcome::Failed, 15).is_err());
        assert!(lifecycle.request_cancellation().is_err());
    }

    #[test]
    fn invalid_lifecycle_jumps_fail_closed() {
        let mut lifecycle = RefreshLifecycle::queued("op_0000000000000001".to_owned(), 10, 20);
        assert!(lifecycle.transition(RefreshState::Running).is_err());
        assert!(lifecycle.transition(RefreshState::Completed).is_err());
    }
}
