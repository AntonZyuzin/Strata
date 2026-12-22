//! Where the tokens lie: the system's store of keys, never a file (11 §6.2).

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

/// A store of keys. It may refuse — there is none on this machine, it is
/// locked, the person said no: a token then lives as long as the app runs.
pub trait Keys: Send + Sync {
    fn get(&self, name: &str) -> Result<Option<String>, String>;
    fn set(&self, name: &str, token: &str) -> Result<(), String>;
    fn delete(&self, name: &str) -> Result<(), String>;
}

/// Keychain on macOS, Credential Manager on Windows, Secret Service on Linux.
#[derive(Debug)]
pub struct SystemKeys {
    service: String,
}

impl SystemKeys {
    /// `service` is what the person sees in the system's own list of keys.
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }

    fn entry(&self, name: &str) -> Result<keyring::v1::Entry, String> {
        keyring::v1::Entry::new(&self.service, name).map_err(|e| e.to_string())
    }
}

impl Keys for SystemKeys {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        match self.entry(name)?.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(keyring::v1::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    fn set(&self, name: &str, token: &str) -> Result<(), String> {
        self.entry(name)?
            .set_password(token)
            .map_err(|e| e.to_string())
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        match self.entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::v1::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// Keys kept while the program runs: for tests.
#[derive(Debug, Default)]
pub struct MemoryKeys(Mutex<HashMap<String, String>>);

impl MemoryKeys {
    /// Every key kept, by its name.
    pub fn all(&self) -> HashMap<String, String> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

impl Keys for MemoryKeys {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        Ok(self.all().remove(name))
    }

    fn set(&self, name: &str, token: &str) -> Result<(), String> {
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        kept.insert(name.to_owned(), token.to_owned());
        Ok(())
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        kept.remove(name);
        Ok(())
    }
}

impl<K: Keys + ?Sized> Keys for std::sync::Arc<K> {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        (**self).get(name)
    }

    fn set(&self, name: &str, token: &str) -> Result<(), String> {
        (**self).set(name, token)
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        (**self).delete(name)
    }
}
