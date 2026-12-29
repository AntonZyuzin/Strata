//! A device's way to Gexogon servers (11 §6.2, §7.5; ADR-0018): which ones it
//! knows and who signed in there from here — `servers.json` in the app's data
//! folder — their tokens, in the system's store of keys and nowhere else, and
//! the requests and live connections the window's page may not make itself.
//!
//! The page never sees a token: the answer to a sign-in is taken apart here,
//! and a request names the account it is made under. No password is kept.

mod address;
pub mod api;
mod keys;
mod line;

pub use address::host;
pub use keys::{Keys, MemoryKeys, SystemKeys};
pub use line::{Event, Line};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fmt;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use ureq::http::{Request, Response};
use ureq::{Body, ResponseExt as _};

const FILE: &str = "servers.json";
const CONNECT: Duration = Duration::from_secs(6);
/// How long a server may think: it writes an archive of a workspace meanwhile.
const ANSWER: Duration = Duration::from_secs(120);
/// How long it may take to say who it is, and to hear that one leaves.
const SHORT: Duration = Duration::from_secs(10);
const API: &str = "/api/v1/";

/// Why a server was not reached; what it refused is its own answer (`Reply`).
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("no address of a server: {0}")]
    BadAddress(String),
    #[error("no answer: {0}")]
    Offline(String),
    #[error("not a server of Gexogon: {0}")]
    NotGexogon(String),
    /// The page may ask only the servers the person named.
    #[error("not a server this device knows: {0}")]
    Unknown(String),
    #[error("{0}")]
    Failed(String),
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Self::BadAddress(_) => "bad-address",
            Self::Offline(_) => "offline",
            Self::NotGexogon(_) => "not-gexogon",
            Self::Unknown(_) => "unknown-server",
            Self::Failed(_) => "failed",
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

fn failed(e: impl fmt::Display) -> Error {
    Error::Failed(e.to_string())
}

/// Who signed in to a server from this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub login: String,
    pub name: String,
    /// When one was last inside, ms.
    pub at: i64,
    /// Its token is kept: one press and one is inside. Else — by the password.
    pub signed_in: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    /// `http://192.168.1.5:8080`.
    pub origin: String,
    /// As it names itself.
    pub name: String,
    pub accounts: Vec<Account>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Saved {
    version: u32,
    servers: Vec<Server>,
}

/// A server that answered at an address someone typed.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Found {
    pub origin: String,
    /// What stood after the address: the path of a link.
    pub rest: String,
    /// What the server says of itself (`/api/v1/server`).
    pub info: Value,
}

/// What a request carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Load {
    None,
    Json(Vec<u8>),
    Bytes(Vec<u8>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub status: u16,
    pub body: Vec<u8>,
}

#[derive(Default)]
struct State {
    servers: Vec<Server>,
    /// The servers that answered in this run, by their names: one may ask them before one is known there.
    found: HashMap<String, String>,
    /// Tokens as they were read or given, by `key`.
    tokens: HashMap<String, String>,
    lines: HashMap<u32, Line>,
    lines_made: u32,
}

/// The servers of this device. Its calls wait for the network and for the
/// system's store of keys: not for a thread that draws.
pub struct Client {
    dir: PathBuf,
    keys: Box<dyn Keys>,
    /// What a server calls this device in its list of sign-ins.
    device: String,
    agent: ureq::Agent,
    rt: tokio::runtime::Handle,
    state: Arc<Mutex<State>>,
    /// Serializes atomic writes to `servers.json` across concurrent tasks.
    save_lock: Mutex<()>,
    save_seq: AtomicU64,
}

impl fmt::Debug for Client {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Client")
            .field("dir", &self.dir)
            .field("servers", &self.state().servers)
            .finish_non_exhaustive()
    }
}

/// A token's name in the store of keys.
fn key(origin: &str, account: &str) -> String {
    format!("{account}@{origin}")
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn text(v: &Value, field: &str) -> Option<String> {
    v.get(field)?.as_str().map(str::to_owned)
}

/// The server's word for a refusal.
fn refusal(body: &[u8]) -> Option<String> {
    text(&serde_json::from_slice(body).ok()?, "error")
}

fn agent() -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    ureq::Agent::config_builder()
        .timeout_connect(Some(CONNECT))
        .timeout_recv_response(Some(ANSWER))
        .http_status_as_error(false)
        // A token goes to the server one signed in to, not where it points.
        .max_redirects(0)
        .user_agent(concat!("Gexogon/", env!("CARGO_PKG_VERSION")))
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .into()
}

impl Client {
    /// The servers known in `dir`; a file that does not read is an empty list.
    pub fn load(
        dir: &Path,
        keys: Box<dyn Keys>,
        device: impl Into<String>,
        rt: tokio::runtime::Handle,
    ) -> Self {
        let saved: Saved = std::fs::read(dir.join(FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self {
            dir: dir.to_owned(),
            keys,
            device: device.into(),
            agent: agent(),
            rt,
            state: Arc::new(Mutex::new(State {
                servers: saved.servers,
                ..State::default()
            })),
            save_lock: Mutex::new(()),
            save_seq: AtomicU64::new(0),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn save(&self) -> Result<()> {
        let _saving = self
            .save_lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let saved = Saved {
            version: 1,
            servers: self.state().servers.clone(),
        };
        std::fs::create_dir_all(&self.dir).map_err(failed)?;
        let json = serde_json::to_vec_pretty(&saved).map_err(failed)?;
        // Written aside and renamed under `save_lock` so concurrent saves never
        // clobber the temp file or overwrite newer state with older state.
        let seq = self.save_seq.fetch_add(1, Ordering::Relaxed);
        let next = self.dir.join(format!("{FILE}.{seq}.tmp"));
        if let Err(e) =
            std::fs::write(&next, json).and_then(|()| std::fs::rename(&next, self.dir.join(FILE)))
        {
            let _ = std::fs::remove_file(&next);
            return Err(failed(e));
        }
        Ok(())
    }

    /// The servers one signed in to from here, the last visited first.
    pub fn servers(&self) -> Vec<Server> {
        let mut servers = self.state().servers.clone();
        for s in &mut servers {
            s.accounts.sort_by_key(|a| std::cmp::Reverse(a.at));
        }
        servers.sort_by_key(|s| std::cmp::Reverse(s.accounts.first().map_or(0, |a| a.at)));
        servers
    }

    // --- finding a server

    /// The server at an address as a person types it: with no scheme the
    /// encrypted way is taken when it answers, the plain one otherwise.
    pub fn find(&self, typed: &str) -> Result<Found> {
        let asked = address::read(typed).ok_or_else(|| Error::BadAddress(typed.into()))?;
        let answers = std::thread::scope(|s| {
            let asks: Vec<_> = asked
                .origins
                .iter()
                .map(|o| s.spawn(|| self.look(o)))
                .collect();
            asks.into_iter()
                .map(|a| a.join().unwrap_or_else(|_| Err(failed("no answer"))))
                .collect::<Vec<_>>()
        });
        let mut why = None;
        for answer in answers {
            match answer {
                Ok((origin, info)) => {
                    let name = text(&info, "name").unwrap_or_default();
                    self.state().found.insert(origin.clone(), name);
                    let rest = asked.rest;
                    return Ok(Found { origin, rest, info });
                }
                // Something answered there: more to say than that the other way is shut.
                Err(e @ Error::NotGexogon(_)) => why = Some(e),
                Err(e) => why = why.or(Some(e)),
            }
        }
        Err(why.unwrap_or_else(|| Error::BadAddress(typed.into())))
    }

    /// What answers at `origin`, and where it is: a proxy may point to itself,
    /// encrypted. An encrypted address leads to no plain one.
    fn look(&self, origin: &str) -> Result<(String, Value)> {
        let ask = Request::get(format!("{origin}{API}server"));
        let ask = self
            .agent
            .configure_request(ask.body(()).map_err(failed)?)
            .max_redirects(3)
            .https_only(origin.starts_with("https://"))
            .timeout_global(Some(SHORT))
            .build();
        let mut r = self
            .agent
            .run(ask)
            .map_err(|e| Error::Offline(e.to_string()))?;
        let at = url::Url::parse(&r.get_uri().to_string())
            .map(|u| u.origin().ascii_serialization())
            .map_err(failed)?;
        let info = (r.status().as_u16() == 200)
            .then(|| read(&mut r).ok())
            .flatten()
            .and_then(|body| serde_json::from_slice::<Value>(&body).ok())
            .filter(|v| v["protocol"].is_u64() && v["name"].is_string());
        match info {
            Some(info) => Ok((at, info)),
            None => Err(Error::NotGexogon(origin.into())),
        }
    }

    // --- asking it

    fn known(&self, origin: &str) -> Result<()> {
        let state = self.state();
        if state.found.contains_key(origin) || state.servers.iter().any(|s| s.origin == origin) {
            Ok(())
        } else {
            Err(Error::Unknown(origin.into()))
        }
    }

    /// The account's token: as kept in this run, else from the store of keys.
    fn token(&self, origin: &str, account: &str) -> Option<String> {
        let key = key(origin, account);
        if let Some(t) = self.state().tokens.get(&key) {
            return Some(t.clone());
        }
        let kept = self
            .state()
            .servers
            .iter()
            .find(|s| s.origin == origin)
            .is_some_and(|s| s.accounts.iter().any(|a| a.id == account && a.signed_in));
        if !kept {
            return None;
        }
        // Outside the lock: the system may ask the person first.
        let token = self.keys.get(&key).ok().flatten()?;
        self.state().tokens.insert(key, token.clone());
        Some(token)
    }

    fn change(&self, origin: &str, account: &str, f: impl FnOnce(&mut Account)) {
        let mut state = self.state();
        if let Some(a) = state
            .servers
            .iter_mut()
            .find(|s| s.origin == origin)
            .and_then(|s| s.accounts.iter_mut().find(|a| a.id == account))
        {
            f(a);
        }
    }

    /// The account's token is no more, here; its row asks for the password.
    fn drop_token(&self, origin: &str, account: &str) {
        let key = key(origin, account);
        self.state().tokens.remove(&key);
        let _ = self.keys.delete(&key);
        self.change(origin, account, |a| a.signed_in = false);
        let _ = self.save();
    }

    /// One signed in: the token to the store of keys, who one is to the list.
    fn keep(&self, origin: &str, me: &Value, token: String) {
        let (Some(id), Some(login)) = (text(me, "id"), text(me, "login")) else {
            return;
        };
        let name = text(me, "name").unwrap_or_else(|| login.clone());
        let key = key(origin, &id);
        // A store that refuses leaves the token to this run alone: the row
        // asks for the password at the next one.
        let signed_in = self.keys.set(&key, &token).is_ok();
        {
            let mut state = self.state();
            state.tokens.insert(key, token);
            let named = state
                .found
                .get(origin)
                .filter(|n| !n.is_empty())
                .cloned()
                .unwrap_or_else(|| host(origin).to_owned());
            if !state.servers.iter().any(|s| s.origin == origin) {
                state.servers.push(Server {
                    origin: origin.into(),
                    name: named,
                    accounts: Vec::new(),
                });
            }
            let account = Account {
                id,
                login,
                name,
                at: now(),
                signed_in,
            };
            if let Some(s) = state.servers.iter_mut().find(|s| s.origin == origin) {
                s.accounts.retain(|a| a.id != account.id);
                s.accounts.push(account);
            }
        }
        let _ = self.save();
    }

    fn ask(
        &self,
        origin: &str,
        token: Option<&str>,
        method: &str,
        path: &str,
        load: Load,
        wait: Option<Duration>,
    ) -> Result<Response<Body>> {
        let mut r = Request::builder()
            .method(method)
            .uri(format!("{origin}{path}"))
            // No page of another site can send it (11 §8.3).
            .header("x-gexogon", "1");
        if let Some(t) = token {
            r = r.header("authorization", format!("Bearer {t}"));
        }
        let offline = |e: ureq::Error| Error::Offline(e.to_string());
        let (kind, body) = match load {
            Load::None => {
                let r = r.body(()).map_err(failed)?;
                let r = self.agent.configure_request(r).timeout_global(wait).build();
                return self.agent.run(r).map_err(offline);
            }
            Load::Json(body) => ("application/json", body),
            Load::Bytes(body) => ("application/octet-stream", body),
        };
        let r = r.header("content-type", kind).body(body).map_err(failed)?;
        let r = self.agent.configure_request(r).timeout_global(wait).build();
        self.agent.run(r).map_err(offline)
    }

    /// One request of the page to `origin`, made as `account`. A sign-in's
    /// token stays here; what the answers say of the account and the server
    /// keeps the list fresh.
    pub fn request(
        &self,
        origin: &str,
        account: Option<&str>,
        method: &str,
        path: &str,
        load: Load,
    ) -> Result<Reply> {
        self.known(origin)?;
        let method = method.to_ascii_uppercase();
        let at = api_route(path)?;
        let signing = method == "POST" && matches!(at.as_str(), "login" | "register" | "setup");
        let leaving = method == "POST" && matches!(at.as_str(), "logout" | "me/sign-out-all");
        let token = account.and_then(|a| self.token(origin, a));
        let load = match load {
            Load::Json(body) if signing => Load::Json(self.with_device(&body)?),
            other => other,
        };
        let wait = leaving.then_some(SHORT);
        let answer = self
            .ask(origin, token.as_deref(), &method, path, load, wait)
            .and_then(|mut r| {
                Ok(Reply {
                    status: r.status().as_u16(),
                    body: read(&mut r).map_err(Error::Offline)?,
                })
            });
        // One who leaves is out on this device, whether or not the server heard it.
        if let (true, Some(a)) = (at == "logout", account) {
            self.drop_token(origin, a);
        }
        let mut reply = answer?;
        let ok = (200..300).contains(&reply.status);
        if signing && ok {
            // The first administrator has just named the server.
            if at == "setup"
                && let Ok((_, info)) = self.look(origin)
                && let Some(name) = text(&info, "name")
            {
                self.state().found.insert(origin.into(), name);
            }
            reply.body = self.signed_in(origin, &reply.body)?;
        } else if let Some(a) = account {
            let out = reply.status == 401 && refusal(&reply.body).as_deref() == Some("signed-out");
            if out || (leaving && ok) {
                self.drop_token(origin, a);
            } else if at == "me" && ok {
                self.seen(origin, a, &reply.body);
            }
        }
        if at == "server" && ok {
            self.named(origin, &reply.body);
        }
        Ok(reply)
    }

    /// A sign-in says it is an app's: the server answers with a token, not a cookie.
    fn with_device(&self, body: &[u8]) -> Result<Vec<u8>> {
        let mut v: Value = serde_json::from_slice(body).map_err(failed)?;
        v["device"] = json!(self.device);
        serde_json::to_vec(&v).map_err(failed)
    }

    /// The answer to a sign-in for the page: without the token.
    fn signed_in(&self, origin: &str, body: &[u8]) -> Result<Vec<u8>> {
        let mut v: Value = serde_json::from_slice(body).map_err(failed)?;
        let token = v.as_object_mut().and_then(|o| o.remove("token"));
        if let Some(token) = token.as_ref().and_then(Value::as_str) {
            self.keep(origin, &v["me"], token.to_owned());
        }
        serde_json::to_vec(&v).map_err(failed)
    }

    /// The account as the server has it now: one is inside.
    fn seen(&self, origin: &str, account: &str, body: &[u8]) {
        let Ok(me) = serde_json::from_slice::<Value>(body) else {
            return;
        };
        self.change(origin, account, |a| {
            a.at = now();
            if let Some(name) = text(&me, "name") {
                a.name = name;
            }
        });
        let _ = self.save();
    }

    fn named(&self, origin: &str, body: &[u8]) {
        let Some(name) = serde_json::from_slice(body)
            .ok()
            .and_then(|v| text(&v, "name"))
        else {
            return;
        };
        let changed = {
            let mut state = self.state();
            state.found.insert(origin.into(), name.clone());
            match state.servers.iter_mut().find(|s| s.origin == origin) {
                Some(s) if s.name != name => {
                    s.name = name;
                    true
                }
                _ => false,
            }
        };
        if changed {
            let _ = self.save();
        }
    }

    /// An archive or a file of the server into `to`, whole or not at all.
    /// What the server refused comes back as its answer.
    pub fn download(
        &self,
        origin: &str,
        account: Option<&str>,
        path: &str,
        to: &Path,
    ) -> Result<Reply> {
        self.known(origin)?;
        api_route(path)?;
        let token = account.and_then(|a| self.token(origin, a));
        let mut r = self.ask(origin, token.as_deref(), "GET", path, Load::None, None)?;
        let status = r.status().as_u16();
        if status != 200 {
            let body = read(&mut r).map_err(Error::Offline)?;
            return Ok(Reply { status, body });
        }
        let mut part = to.as_os_str().to_owned();
        part.push(".part");
        let part = PathBuf::from(part);
        let written = std::fs::File::create(&part)
            .and_then(|mut f| {
                std::io::copy(&mut r.body_mut().as_reader(), &mut f)?;
                f.sync_all()
            })
            .and_then(|()| std::fs::rename(&part, to));
        if let Err(e) = written {
            let _ = std::fs::remove_file(&part);
            return Err(failed(e));
        }
        Ok(Reply {
            status,
            body: Vec::new(),
        })
    }

    /// «Забыть»: the account's row goes, its token with it, on the server too
    /// when it hears; the last account takes the server along.
    pub fn forget(&self, origin: &str, account: &str) -> Result<Vec<Server>> {
        if let Some(token) = self.token(origin, account) {
            let path = format!("{API}logout");
            let load = Load::Json(b"{}".to_vec());
            let _ = self.ask(origin, Some(&token), "POST", &path, load, Some(SHORT));
        }
        let key = key(origin, account);
        let _ = self.keys.delete(&key);
        {
            let mut state = self.state();
            state.tokens.remove(&key);
            if let Some(s) = state.servers.iter_mut().find(|s| s.origin == origin) {
                s.accounts.retain(|a| a.id != account);
            }
            state.servers.retain(|s| !s.accounts.is_empty());
        }
        self.save()?;
        Ok(self.servers())
    }

    // --- the live connection

    /// A live connection to `origin` as `account`; `on` hears what comes. Its
    /// number is for `send` and `close`.
    pub fn connect(
        &self,
        origin: &str,
        account: Option<&str>,
        on: impl Fn(Event) + Send + Sync + 'static,
    ) -> Result<u32> {
        self.known(origin)?;
        let token = account.and_then(|a| self.token(origin, a));
        let mut state = self.state();
        state.lines_made = state.lines_made.wrapping_add(1);
        let n = state.lines_made;
        let shared = Arc::clone(&self.state);
        // Hold `state` across spawn + insert so an immediate `Event::Close` on
        // the spawned task always finds and removes `n`.
        let line = line::dial(&self.rt, origin, token.as_deref(), move |e| {
            if matches!(e, Event::Close) {
                shared
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .lines
                    .remove(&n);
            }
            on(e);
        });
        state.lines.insert(n, line);
        Ok(n)
    }

    pub fn send(&self, line: u32, text: String) {
        if let Some(l) = self.state().lines.get(&line) {
            l.send(text);
        }
    }

    pub fn close(&self, line: u32) {
        self.state().lines.remove(&line);
    }
}

fn read(r: &mut Response<Body>) -> std::result::Result<Vec<u8>, String> {
    let mut body = Vec::new();
    r.body_mut()
        .as_reader()
        .read_to_end(&mut body)
        .map_err(|e| e.to_string())?;
    Ok(body)
}

/// Validates an API path and returns its canonical route under `/api/v1/`
/// (without query string) so auth endpoints cannot bypass token stripping via
/// query strings, dot segments, or percent-encoding (11 §7.0).
fn api_route(path: &str) -> Result<String> {
    let bad = || failed(format!("not a path of the server's API: {path}"));
    if path.bytes().any(|b| b < 0x20 || b == 0x7f) || path.contains(['\\', '#']) {
        return Err(bad());
    }
    let route = path.split('?').next().unwrap_or(path);
    let rest = route.strip_prefix(API).ok_or_else(bad)?;
    if rest.is_empty() {
        return Err(bad());
    }
    let mut segs = Vec::new();
    for raw in rest.split('/') {
        let seg = percent_decode(raw).ok_or_else(bad)?;
        if seg.is_empty()
            || seg == "."
            || seg == ".."
            || seg.contains(['/', '\\'])
            || seg.bytes().any(|b| b < 0x20 || b == 0x7f)
        {
            return Err(bad());
        }
        segs.push(seg);
    }
    Ok(segs.join("/"))
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hi = hex_nibble(*bytes.get(i + 1)?)?;
            let lo = hex_nibble(*bytes.get(i + 2)?)?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
