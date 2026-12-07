//! Validated names used in the protocol.

use std::fmt;

use thiserror::Error;

/// Why a name was rejected.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum NameError {
    /// Empty after trimming.
    #[error("{0} must not be empty")]
    Empty(&'static str),
    /// Longer than allowed.
    #[error("{0} is too long (max {1} characters)")]
    TooLong(&'static str, usize),
    /// Contains a character outside the allowed set.
    #[error("{0} contains invalid characters")]
    Invalid(&'static str),
}

fn check(
    what: &'static str,
    raw: &str,
    max: usize,
    allowed: impl Fn(char) -> bool,
) -> Result<String, NameError> {
    let s = raw.trim();
    if s.is_empty() {
        return Err(NameError::Empty(what));
    }
    if s.chars().count() > max {
        return Err(NameError::TooLong(what, max));
    }
    if !s.chars().all(allowed) {
        return Err(NameError::Invalid(what));
    }
    Ok(s.to_owned())
}

macro_rules! name_type {
    ($(#[$doc:meta])* $name:ident, $what:literal, $max:literal, $allowed:expr) => {
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub struct $name(String);

        impl $name {
            /// Validate and trim `raw`.
            ///
            /// # Errors
            ///
            /// Returns a [`NameError`] if the trimmed value is empty, too long,
            /// or contains characters outside the allowed set.
            pub fn new(raw: &str) -> Result<Self, NameError> {
                check($what, raw, $max, $allowed).map(Self)
            }

            /// The validated value.
            #[must_use]
            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }
    };
}

name_type!(
    /// A game id: 1–32 lowercase ASCII letters, digits or `-`.
    GameId, "game id", 32, |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'
);
name_type!(
    /// A room name: 1–32 ASCII letters, digits, spaces, `-` or `_`.
    RoomName, "room name", 32, |c: char| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_')
);
name_type!(
    /// A player's display name: 1–24 printable characters.
    PlayerName, "name", 24, |c: char| !c.is_control()
);
name_type!(
    /// A shared-state key: 1–64 ASCII graphic characters.
    StateKey, "state key", 64, |c: char| c.is_ascii_graphic()
);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_and_accepts_valid_names() {
        assert_eq!(RoomName::new("  Main Hall ").unwrap().as_str(), "Main Hall");
        assert_eq!(GameId::new("arcana").unwrap().as_str(), "arcana");
        assert_eq!(PlayerName::new("Zoë ✨").unwrap().as_str(), "Zoë ✨");
    }

    #[test]
    fn rejects_bad_names() {
        assert_eq!(GameId::new("Arcana"), Err(NameError::Invalid("game id")));
        assert_eq!(RoomName::new("   "), Err(NameError::Empty("room name")));
        assert_eq!(
            PlayerName::new(&"x".repeat(25)),
            Err(NameError::TooLong("name", 24))
        );
        assert_eq!(PlayerName::new("a\nb"), Err(NameError::Invalid("name")));
    }
}
