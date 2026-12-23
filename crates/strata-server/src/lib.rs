//! The self-hosted server (11, ADR-0018): accounts and their sign-in,
//! workspaces with roles, live edits over one WebSocket, the
//! administrator's settings, the web client. One process, one folder of
//! data; the workspaces are the same folders as on a device.
//!
//! - [`roles`]: who may ask what, every call of the core sorted;
//! - [`db`]: `server.sqlite`; [`access`]: whose a board is, whom it is open to;
//! - [`auth`]: passwords, tokens, guessing;
//! - [`space`]: the open workspaces and people's windows on them;
//! - [`live`]: `/sync`; `http`, `boards`, `admin`: `/api/v1`; `web`: the pages.

pub mod access;
mod admin;
pub mod auth;
mod boards;
pub mod comments;
pub mod db;
mod http;
pub mod live;
pub mod notices;
pub mod roles;
pub mod space;
mod web;

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::TcpListener;

/// The largest file a workspace takes (11 §8.4), and an archive published.
pub const UPLOAD_MAX: usize = 200 * 1024 * 1024;

/// What the server is started with (11 §3.4); the rest is in its settings.
#[derive(Clone, Debug)]
pub struct Config {
    /// `server.sqlite`, the workspaces, their copies.
    pub data: PathBuf,
    /// The built web client; none — only the API.
    pub web: Option<PathBuf>,
    /// A reverse proxy stands in front: the address and the scheme of a
    /// request are what it says in `X-Forwarded-For` and `X-Forwarded-Proto`.
    pub behind_proxy: bool,
    /// How long after the start the first to come may become the
    /// administrator (ADR-0018 п. 10).
    pub setup_window: Duration,
    /// How often a window's session is looked at again: `strata admin` ends
    /// one from a process of its own, and a session has its last day (11 §5).
    pub session_look: Duration,
}

impl Config {
    pub fn new(data: impl Into<PathBuf>) -> Self {
        Self {
            data: data.into(),
            web: None,
            behind_proxy: false,
            setup_window: Duration::from_secs(30 * 60),
            session_look: Duration::from_secs(20),
        }
    }
}

/// The running server.
#[derive(Debug)]
pub struct App {
    pub(crate) config: Config,
    pub(crate) db: Arc<db::Db>,
    pub(crate) hub: space::Hub,
    pub(crate) passwords: auth::Passwords,
    pub(crate) limiter: auth::Limiter,
    pub(crate) started: Instant,
    /// This run of the server (`live`).
    pub(crate) epoch: String,
    /// The name of its cookie: no other server's.
    pub(crate) cookie: String,
}

/// The folder of the server's data: one it makes is closed to the other
/// users of the machine (11 §8.4); one it is given stays as it is.
fn own_folder(dir: &Path) -> std::io::Result<()> {
    if dir.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// The accounts and their password hashes are for the server alone to read,
/// before there is anything in the file; SQLite's own beside it follow it.
fn own_file(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(path)?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

impl App {
    pub fn open(config: Config) -> std::io::Result<Arc<Self>> {
        own_folder(&config.data)?;
        let base = config.data.join("server.sqlite");
        own_file(&base)?;
        let db = Arc::new(db::Db::open(&base).map_err(std::io::Error::other)?);
        let hub = space::Hub::new(Arc::clone(&db), &config.data)?;
        let id = db.id().map_err(std::io::Error::other)?;
        Ok(Arc::new(Self {
            config,
            db,
            hub,
            passwords: auth::Passwords::new(),
            limiter: auth::Limiter::default(),
            started: Instant::now(),
            epoch: auth::new_token().0,
            cookie: format!("{}-{}", http::COOKIE, id.to_lowercase()),
        }))
    }

    pub fn router(self: &Arc<Self>) -> axum::Router {
        http::router(Arc::clone(self))
    }

    /// A temporary password for account `login`, given by whoever is at the
    /// server itself (11 §9): the way back in when its last administrator
    /// forgot theirs. None — no such login.
    pub async fn reset_password(&self, login: &str) -> Result<Option<String>, db::DbError> {
        let Some(account) = self.db.by_login(login)? else {
            return Ok(None);
        };
        let password = auth::temporary_password();
        let hash = self.passwords.hash(&password).await;
        self.db.reset_password(&account.id, &hash, true)?;
        let event = "password-reset";
        self.db
            .log(None, event, Some(&account.id), Some(&account.login));
        Ok(Some(password))
    }

    /// The server has no account yet, and the time to make the first is not out.
    pub(crate) fn setup_open(&self) -> bool {
        self.started.elapsed() < self.config.setup_window
    }
}

/// Serves until `stop`; then every workspace is closed as it should be.
pub async fn serve(
    app: Arc<App>,
    listener: TcpListener,
    stop: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let tidy = {
        let app = Arc::clone(&app);
        tokio::spawn(async move {
            let mut minutes = 0u64;
            let mut tick = tokio::time::interval(Duration::from_secs(60));
            loop {
                tick.tick().await;
                let (app, daily) = (Arc::clone(&app), minutes.is_multiple_of(24 * 60));
                minutes += 1;
                let _ = tokio::task::spawn_blocking(move || {
                    app.hub.tidy();
                    if daily {
                        let _ = app.hub.empty_deleted(db::now_ms() - 30 * db::DAY_MS);
                    }
                })
                .await;
            }
        })
    };
    let (closing, mut closed) = tokio::sync::watch::channel(false);
    let service = app
        .router()
        .into_make_service_with_connect_info::<SocketAddr>();
    let server = axum::serve(listener, service).with_graceful_shutdown(async move {
        stop.await;
        let _ = closing.send(true);
    });
    let server = tokio::spawn(server.into_future());
    let _ = closed.wait_for(|c| *c).await;
    // Live connections do not end by themselves: they are told to, and the
    // rest gets a few seconds (Docker waits ten).
    app.hub.sign_out_all();
    let _ = tokio::time::timeout(Duration::from_secs(5), server).await;
    tidy.abort();
    let hub = Arc::clone(&app);
    let _ = tokio::task::spawn_blocking(move || hub.hub.close()).await;
    Ok(())
}
