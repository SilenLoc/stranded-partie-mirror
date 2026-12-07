//! Entry-code authentication.
//!
//! Everyone shares one entry code (from the environment). A correct code is
//! exchanged for a session token derived from it, so the browser never has to
//! store the code itself, and rotating the code invalidates every token.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use crate::lock;

/// Failed attempts allowed per client within [`WINDOW`].
const MAX_FAILURES: u32 = 10;
const WINDOW: Duration = Duration::from_secs(600);

/// Checks entry codes and session tokens, and throttles guessing.
pub(crate) struct Auth {
    code: String,
    token: String,
    failures: Mutex<HashMap<String, (Instant, u32)>>,
}

impl Auth {
    pub(crate) fn new(entry_code: &str) -> Self {
        let digest = Sha256::digest(format!("partie/session/v1\0{entry_code}").as_bytes());
        let token = digest.iter().fold(String::with_capacity(64), |mut s, b| {
            use std::fmt::Write;
            let _ = write!(s, "{b:02x}");
            s
        });
        Self {
            code: entry_code.to_owned(),
            token,
            failures: Mutex::new(HashMap::new()),
        }
    }

    /// The token handed out for a correct code.
    pub(crate) fn token(&self) -> &str {
        &self.token
    }

    pub(crate) fn check_code(&self, code: &str) -> bool {
        constant_time_eq(code.trim().as_bytes(), self.code.as_bytes())
    }

    pub(crate) fn check_token(&self, token: &str) -> bool {
        constant_time_eq(token.as_bytes(), self.token.as_bytes())
    }

    /// Whether `client` may try another code right now.
    pub(crate) fn allowed(&self, client: &str) -> bool {
        let mut failures = lock(&self.failures);
        let now = Instant::now();
        failures.retain(|_, (since, _)| now.duration_since(*since) < WINDOW);
        failures.get(client).is_none_or(|(_, n)| *n < MAX_FAILURES)
    }

    pub(crate) fn record_failure(&self, client: &str) {
        let mut failures = lock(&self.failures);
        failures
            .entry(client.to_owned())
            .or_insert((Instant::now(), 0))
            .1 += 1;
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issues_stable_tokens_only_for_the_right_code() {
        let auth = Auth::new("open sesame");
        assert!(auth.check_code(" open sesame "));
        assert!(!auth.check_code("open"));
        assert_eq!(auth.token().len(), 64);
        assert!(auth.check_token(Auth::new("open sesame").token()));
        assert!(!auth.check_token(Auth::new("other").token()));
    }

    #[test]
    fn throttles_repeated_failures() {
        let auth = Auth::new("x");
        (0..MAX_FAILURES).for_each(|_| auth.record_failure("1.2.3.4"));
        assert!(!auth.allowed("1.2.3.4"));
        assert!(auth.allowed("5.6.7.8"));
    }
}
