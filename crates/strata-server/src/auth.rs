//! Passwords, session tokens and the limit on guessing (11 §6.0, §8.4).

use argon2::Argon2;
use argon2::password_hash::{PasswordHash, PasswordHasher as _, PasswordVerifier as _, SaltString};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest as _, Sha256};
use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

/// The shortest password a person may choose, and the longest: a hash of a
/// megabyte would be a way to keep the server busy.
pub const PASSWORD_MIN: usize = 8;
pub const PASSWORD_MAX: usize = 200;

pub fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).expect("the system's random source");
    bytes
}

/// Argon2id with OWASP's least (19 MiB, 2 passes): the crate's defaults.
/// Two at a time: a flood of sign-ins does not take the server's memory.
#[derive(Debug)]
pub struct Passwords {
    turns: Semaphore,
    /// Checked when there is no such login: the answer takes as long.
    nobody: String,
}

fn hash(password: &str) -> String {
    let salt = SaltString::encode_b64(&random::<16>()).expect("a salt of 16 bytes");
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .expect("a password of a length checked before")
        .to_string()
}

impl Passwords {
    pub fn new() -> Self {
        Self {
            turns: Semaphore::new(2),
            nobody: hash("nobody"),
        }
    }

    pub async fn hash(&self, password: &str) -> String {
        let _turn = self.turns.acquire().await;
        let p = password.to_owned();
        tokio::task::spawn_blocking(move || hash(&p))
            .await
            .expect("hashing does not panic")
    }

    /// Whether `password` is the one behind `stored`; none — no such
    /// account, and the answer is «no» after the same work.
    pub async fn check(&self, password: &str, stored: Option<&str>) -> bool {
        let _turn = self.turns.acquire().await;
        let known = stored.is_some();
        let stored = stored.unwrap_or(&self.nobody).to_owned();
        let p = password.to_owned();
        let same = tokio::task::spawn_blocking(move || {
            PasswordHash::new(&stored)
                .is_ok_and(|h| Argon2::default().verify_password(p.as_bytes(), &h).is_ok())
        })
        .await
        .unwrap_or(false);
        same && known
    }
}

impl Default for Passwords {
    fn default() -> Self {
        Self::new()
    }
}

/// A session's token: what the client keeps, and its SHA-256 — all the server does.
pub fn new_token() -> (String, Vec<u8>) {
    let token = URL_SAFE_NO_PAD.encode(random::<32>());
    let hash = token_hash(&token);
    (token, hash)
}

/// A board's link (05 §16): 128 bits nobody guesses. Kept as it is — its
/// owner copies it again.
pub fn link_token() -> String {
    URL_SAFE_NO_PAD.encode(random::<16>())
}

pub fn token_hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

/// A password an administrator passes on by voice or a note: 60 bits,
/// no letters that read as others.
pub fn temporary_password() -> String {
    const LETTERS: &[u8; 32] = b"abcdefghijkmnpqrstuvwxyz23456789";
    let picked: Vec<u8> = random::<12>()
        .iter()
        .map(|b| LETTERS[usize::from(b & 31)])
        .collect();
    picked
        .chunks(4)
        .map(|c| String::from_utf8_lossy(c).into_owned())
        .collect::<Vec<_>>()
        .join("-")
}

/// A login as the server keeps it: lower case; none — not one (11 §6.0).
pub fn login_of(s: &str) -> Option<String> {
    let s = s.trim().to_lowercase();
    let ok = (2..=32).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || ".-_".contains(c))
        && s.starts_with(|c: char| c.is_ascii_alphanumeric());
    ok.then_some(s)
}

/// A person's, a workspace's or the server's name: one line of 1–80
/// characters, some of them seen, none that turns the text round.
pub fn name_of(s: &str) -> Option<String> {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let ok = s.chars().count() <= 80
        && s.chars().any(|c| !unseen(c))
        && !s.chars().any(|c| c.is_control() || turns(c));
    ok.then_some(s)
}

/// Takes a place in the text and shows nothing: a name of these is no name.
fn unseen(c: char) -> bool {
    c.is_whitespace()
        || turns(c)
        || matches!(c,
            '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
            | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{2060}'..='\u{206f}'
            | '\u{2800}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}'
            | '\u{e0000}'..='\u{e0fff}')
}

/// Overrides the direction of what comes after it: another's name read backwards.
fn turns(c: char) -> bool {
    matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// Attempts by a key — an address with a login, an address: past the limit
/// each one costs a wait, twice the last one, up to a quarter of an hour.
/// Counted when they come, not when they fail: a hundred at once are a hundred.
#[derive(Debug, Default)]
pub struct Limiter {
    tries: Mutex<HashMap<String, Tries>>,
}

#[derive(Debug)]
struct Tries {
    count: u32,
    until: Instant,
    last: Instant,
}

const LONGEST: Duration = Duration::from_secs(15 * 60);
const MINUTE: Duration = Duration::from_secs(60);

impl Limiter {
    /// One more attempt; the seconds to wait when it is one too many.
    pub fn take(&self, key: &str, limit: u32) -> Result<(), u64> {
        self.take_at(key, limit, Instant::now())
    }

    fn take_at(&self, key: &str, limit: u32, now: Instant) -> Result<(), u64> {
        let mut tries = self.tries.lock().unwrap_or_else(PoisonError::into_inner);
        if tries.len() > 10_000 {
            tries.retain(|_, t| now < t.last + LONGEST);
            // If flooded with > 10_000 distinct fresh keys, evict the oldest half
            // so the map cannot stay above the cap and trigger O(N) scans per request.
            if tries.len() > 10_000 {
                let mut by_age: Vec<(Instant, String)> =
                    tries.iter().map(|(k, t)| (t.last, k.clone())).collect();
                by_age.sort_unstable_by_key(|(at, _)| *at);
                for (_, k) in by_age.into_iter().take(tries.len() / 2) {
                    tries.remove(&k);
                }
            }
        }
        let t = tries.entry(key.to_owned()).or_insert(Tries {
            count: 0,
            until: now,
            last: now,
        });
        if now < t.until {
            return Err((t.until - now).as_secs() + 1);
        }
        // A quiet while forgives: the count of the limit's own minutes.
        let quiet = if t.count >= limit { LONGEST } else { MINUTE };
        if now.duration_since(t.last) > quiet {
            t.count = 0;
        }
        t.count += 1;
        t.last = now;
        if t.count >= limit {
            let doubled = MINUTE * 2u32.saturating_pow((t.count - limit).min(10));
            t.until = now + doubled.min(LONGEST);
        }
        Ok(())
    }

    /// The attempt just taken was no guess: it does not count. The others of
    /// the key do — one's own password would open the way to guess at others'.
    pub fn give_back(&self, key: &str) {
        let mut tries = self.tries.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(t) = tries.get_mut(key) {
            t.count = t.count.saturating_sub(1);
            t.until = t.last;
        }
    }

    /// The right password: its attempts are forgotten.
    pub fn clear(&self, key: &str) {
        self.tries
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_password_is_kept_as_argon2id_and_checked() {
        let p = Passwords::new();
        let stored = p.hash("correct horse").await;
        assert!(stored.starts_with("$argon2id$"));
        assert_ne!(stored, p.hash("correct horse").await, "a salt of its own");
        assert!(p.check("correct horse", Some(&stored)).await);
        assert!(!p.check("wrong horse", Some(&stored)).await);
        assert!(
            !p.check("nobody", None).await,
            "no account, whatever the password"
        );
    }

    #[test]
    fn guessing_waits_longer_and_longer() {
        let l = Limiter::default();
        let t0 = Instant::now();
        for _ in 0..5 {
            assert_eq!(l.take_at("k", 5, t0), Ok(()));
        }
        assert_eq!(l.take_at("k", 5, t0), Err(61));
        assert_eq!(l.take_at("other", 5, t0), Ok(()));
        let t1 = t0 + Duration::from_secs(61);
        assert_eq!(l.take_at("k", 5, t1), Ok(()));
        assert_eq!(l.take_at("k", 5, t1), Err(121));
        l.clear("k");
        assert_eq!(l.take_at("k", 5, t1), Ok(()));
    }

    #[test]
    fn ones_own_password_does_not_open_the_way_to_guess() {
        // 11 §6: 30 a minute from an address, whatever else comes from there.
        let l = Limiter::default();
        let t0 = Instant::now();
        let mut wrong = 0;
        for _ in 0..40 {
            if l.take_at("address", 30, t0).is_err() {
                break;
            }
            wrong += 1;
            if l.take_at("address", 30, t0).is_ok() {
                l.give_back("address");
            }
        }
        assert_eq!(wrong, 30);
        // A team behind one address signs in in the morning.
        let l = Limiter::default();
        for _ in 0..100 {
            assert_eq!(l.take_at("address", 30, t0), Ok(()));
            l.give_back("address");
        }
    }

    #[test]
    fn a_name_is_seen_and_reads_one_way() {
        assert_eq!(name_of("  Анна   Б. "), Some("Анна Б.".to_owned()));
        assert_eq!(name_of("👩\u{200d}💻"), Some("👩\u{200d}💻".to_owned()));
        for bad in [
            "",
            " ",
            "\u{200b}\u{200b}",
            "\u{3164}",
            "\u{2800}\u{fe0f}",
            "Аня\u{202e}яинА",
            "а\nб\u{7}",
        ] {
            assert_eq!(name_of(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_limit_forgets_after_a_quiet_quarter_of_an_hour() {
        let l = Limiter::default();
        let t0 = Instant::now();
        for _ in 0..5 {
            let _ = l.take_at("k", 5, t0);
        }
        let t1 = t0 + LONGEST + Duration::from_secs(1);
        for _ in 0..4 {
            assert_eq!(l.take_at("k", 5, t1), Ok(()));
        }
    }

    #[test]
    fn logins_and_names_are_cleaned() {
        assert_eq!(login_of(" Anton.Z "), Some("anton.z".to_owned()));
        for bad in ["a", "", "антон", "a b", ".anton", &"x".repeat(33)] {
            assert_eq!(login_of(bad), None, "{bad}");
        }
        assert_eq!(name_of("  Антон \n Зюзин "), Some("Антон Зюзин".to_owned()));
        assert_eq!(name_of("  "), None);
        assert_eq!(name_of(&"ы".repeat(81)), None);
    }

    #[test]
    fn a_temporary_password_is_easy_to_read_out() {
        let p = temporary_password();
        assert_eq!(p.len(), 14);
        assert!(p.chars().all(|c| c == '-' || c.is_ascii_alphanumeric()));
        assert!(!p.contains(['l', 'o', '0', '1']));
        assert_ne!(p, temporary_password());
    }
}
