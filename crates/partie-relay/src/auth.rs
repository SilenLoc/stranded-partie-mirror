//! Entry-code and admin-code authentication.
//!
//! Everyone shares one entry code (from the environment). A correct code is
//! exchanged for a session token derived from it, so the browser never has to
//! store the code itself, and rotating the code invalidates every token.
//!
//! An optional, separate admin code works the same way and yields an admin
//! token, which lets a connection delete any room.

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
    /// Admin code and its token; `None` when admin is disabled.
    admin: Option<(String, String)>,
    failures: Mutex<HashMap<String, (Instant, u32)>>,
}

/// Hex SHA-256 of `code` under a purpose label, so tokens of different kinds never match.
fn derive(label: &str, code: &str) -> String {
    let digest = Sha256::digest(format!("partie/{label}/v1\0{code}").as_bytes());
    digest.iter().fold(String::with_capacity(64), |mut s, b| {
        use std::fmt::Write;
        let _ = write!(s, "{b:02x}");
        s
    })
}

impl Auth {
    pub(crate) fn new(entry_code: &str, admin_code: Option<&str>) -> Self {
        Self {
            code: entry_code.to_owned(),
            token: derive("session", entry_code),
            admin: admin_code.map(|c| (c.to_owned(), derive("admin", c))),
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

    /// The admin token for a correct admin code. `None` if admin is disabled
    /// or the code is wrong.
    pub(crate) fn admin_login(&self, code: &str) -> Option<&str> {
        let (admin_code, token) = self.admin.as_ref()?;
        constant_time_eq(code.trim().as_bytes(), admin_code.as_bytes()).then_some(token.as_str())
    }

    pub(crate) fn admin_enabled(&self) -> bool {
        self.admin.is_some()
    }

    pub(crate) fn check_admin_token(&self, token: &str) -> bool {
        self.admin
            .as_ref()
            .is_some_and(|(_, t)| constant_time_eq(token.as_bytes(), t.as_bytes()))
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
        let auth = Auth::new("open sesame", None);
        assert!(auth.check_code(" open sesame "));
        assert!(!auth.check_code("open"));
        assert_eq!(auth.token().len(), 64);
        assert!(auth.check_token(Auth::new("open sesame", None).token()));
        assert!(!auth.check_token(Auth::new("other", None).token()));
    }

    #[test]
    fn admin_tokens_are_separate_from_session_tokens() {
        let auth = Auth::new("open sesame", Some("keys"));
        assert!(auth.admin_login("nope").is_none());
        let token = auth.admin_login(" keys ").unwrap().to_owned();
        assert!(auth.check_admin_token(&token));
        assert!(!auth.check_token(&token));
        assert!(!auth.check_admin_token(auth.token()));
        // The same code as an entry code gives a different token.
        assert_ne!(token, Auth::new("keys", None).token());

        let off = Auth::new("open sesame", None);
        assert!(!off.admin_enabled());
        assert!(off.admin_login("keys").is_none());
        assert!(!off.check_admin_token(&token));
    }

    #[test]
    fn throttles_repeated_failures() {
        let auth = Auth::new("x", None);
        (0..MAX_FAILURES).for_each(|_| auth.record_failure("1.2.3.4"));
        assert!(!auth.allowed("1.2.3.4"));
        assert!(auth.allowed("5.6.7.8"));
    }
}
