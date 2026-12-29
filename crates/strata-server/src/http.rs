//! `/api/v1` (11 §7.1): the sign-in, the workspaces and who is in them,
//! their files; the boards are `boards`'. JSON; an error is
//! `{error, message, retryAfter?}`, `error` — a code the interface words itself.

use crate::auth::{self, PASSWORD_MAX, PASSWORD_MIN};
use crate::db::{Account, Creators, Registration};
use crate::roles::Action;
use crate::space::SpaceError;
use crate::{App, UPLOAD_MAX, admin, boards, live, roles, web};
use axum::Router;
use axum::body::Bytes;
use axum::extract::{
    ConnectInfo, DefaultBodyLimit, FromRequest, FromRequestParts, Path, Query, Request, State,
    WebSocketUpgrade,
};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use strata_core::{CoreError, Role};

/// The cookie of a session, with the server's own mark after it: a browser
/// keeps one jar for all the ports of an address, and two servers on it would
/// sign each other's people out.
pub const COOKIE: &str = "gexogon";
/// The protocol of `/sync` and `/api/v1`: a client of another one says so.
pub const PROTOCOL: u32 = 1;

pub type Shared = State<Arc<App>>;

/// A request refused or failed.
#[derive(Debug)]
pub struct Fail {
    status: StatusCode,
    code: &'static str,
    message: String,
    retry: Option<u64>,
}

pub type Answer<T> = std::result::Result<T, Fail>;

pub fn fail(status: StatusCode, code: &'static str, message: impl Into<String>) -> Fail {
    Fail {
        status,
        code,
        message: message.into(),
        retry: None,
    }
}

impl IntoResponse for Fail {
    fn into_response(self) -> Response {
        let mut body = json!({ "error": self.code, "message": self.message });
        if let Some(s) = self.retry {
            body["retryAfter"] = s.into();
        }
        (self.status, Json(body)).into_response()
    }
}

impl From<crate::db::DbError> for Fail {
    fn from(e: crate::db::DbError) -> Self {
        fail(StatusCode::INTERNAL_SERVER_ERROR, "failed", e.to_string())
    }
}

impl From<SpaceError> for Fail {
    fn from(e: SpaceError) -> Self {
        let status = match &e {
            SpaceError::Closed => StatusCode::NOT_FOUND,
            SpaceError::Forbidden | SpaceError::Core(CoreError::Forbidden) => StatusCode::FORBIDDEN,
            SpaceError::OthersBoards => StatusCode::CONFLICT,
            SpaceError::Core(CoreError::Refused("gone", _)) => StatusCode::NOT_FOUND,
            SpaceError::Core(CoreError::Refused("taken", _)) => StatusCode::CONFLICT,
            SpaceError::Core(CoreError::Refused("too-large", _)) => StatusCode::PAYLOAD_TOO_LARGE,
            SpaceError::Core(CoreError::Depends(_)) => StatusCode::CONFLICT,
            SpaceError::Core(CoreError::Invalid(_) | CoreError::Refused(..)) => {
                StatusCode::UNPROCESSABLE_ENTITY
            }
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        e.note("a request");
        fail(status, e.code(), e.to_string())
    }
}

/// JSON in and out: a body that is not what is asked for is refused in the
/// shape of every other refusal.
#[derive(Debug)]
pub struct Json<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for Json<T> {
    type Rejection = Fail;

    async fn from_request(request: Request, state: &S) -> Answer<Self> {
        match axum::Json::from_request(request, state).await {
            Ok(axum::Json(v)) => Ok(Json(v)),
            Err(e) => Err(fail(e.status(), "bad-request", e.body_text())),
        }
    }
}

impl<T: Serialize> IntoResponse for Json<T> {
    fn into_response(self) -> Response {
        axum::Json(self.0).into_response()
    }
}

/// Work on a workspace, off the threads that serve connections.
pub async fn blocking<T: Send + 'static>(
    app: &Arc<App>,
    f: impl FnOnce(&App) -> Answer<T> + Send + 'static,
) -> Answer<T> {
    let app = Arc::clone(app);
    tokio::task::spawn_blocking(move || f(&app))
        .await
        .unwrap_or_else(|_| {
            Err(fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                "failed",
                "the server failed",
            ))
        })
}

// --- who asks

/// The signed-in account; its session's token — by its hash.
#[derive(Debug)]
pub struct Me {
    pub account: Account,
    pub token: Vec<u8>,
}

/// An administrator of the server (11 §5).
#[derive(Debug)]
pub struct Admin(pub Account);

fn cookie<'h>(headers: &'h HeaderMap, name: &str) -> Option<&'h str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|c| c.trim().strip_prefix(name)?.strip_prefix('='))
}

impl FromRequestParts<Arc<App>> for Me {
    type Rejection = Fail;

    async fn from_request_parts(parts: &mut Parts, app: &Arc<App>) -> Answer<Self> {
        let bearer = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "));
        let found = match bearer.or_else(|| cookie(&parts.headers, &app.cookie)) {
            Some(t) => {
                let token = auth::token_hash(t);
                app.db.session(&token)?.map(|account| Me { account, token })
            }
            None => None,
        };
        found.ok_or_else(|| fail(StatusCode::UNAUTHORIZED, "signed-out", "sign in first"))
    }
}

impl FromRequestParts<Arc<App>> for Admin {
    type Rejection = Fail;

    async fn from_request_parts(parts: &mut Parts, app: &Arc<App>) -> Answer<Self> {
        let me = Me::from_request_parts(parts, app).await?;
        if me.account.admin {
            Ok(Admin(me.account))
        } else {
            Err(fail(
                StatusCode::FORBIDDEN,
                "forbidden",
                "only for administrators",
            ))
        }
    }
}

/// Where a request comes from: the address behind it, and whether its
/// connection is encrypted.
#[derive(Clone, Copy, Debug)]
pub struct From_ {
    pub ip: IpAddr,
    pub https: bool,
}

pub fn origin_of(app: &App, headers: &HeaderMap, peer: IpAddr) -> From_ {
    if !app.config.behind_proxy {
        return From_ {
            ip: peer,
            https: false,
        };
    }
    let last = |name: &str| {
        headers
            .get_all(name)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .next_back()
            .map(str::trim)
    };
    From_ {
        // The last one is what our proxy saw; the ones before anyone may write.
        ip: last("x-forwarded-for")
            .and_then(|v| v.parse().ok())
            .unwrap_or(peer),
        https: last("x-forwarded-proto").is_some_and(|v| v.eq_ignore_ascii_case("https")),
    }
}

impl FromRequestParts<Arc<App>> for From_ {
    type Rejection = Fail;

    async fn from_request_parts(parts: &mut Parts, app: &Arc<App>) -> Answer<Self> {
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map_or(IpAddr::from([127, 0, 0, 1]), |c| c.0.ip());
        Ok(origin_of(app, &parts.headers, peer))
    }
}

/// A page of another site cannot set a header here without asking, and it
/// is never allowed to (11 §8.7): what changes anything needs ours.
async fn ours_only(request: Request, next: Next) -> Response {
    let reads = matches!(*request.method(), Method::GET | Method::HEAD);
    if !reads && !request.headers().contains_key("x-gexogon") {
        return fail(
            StatusCode::FORBIDDEN,
            "foreign",
            "a request from another site",
        )
        .into_response();
    }
    let mut response = next.run(request).await;
    let h = response.headers_mut();
    h.entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
}

pub fn router(app: Arc<App>) -> Router {
    let api = Router::new()
        .route("/server", get(server))
        .route("/setup", post(setup))
        .route("/register", post(register))
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/me", get(me).patch(change_me))
        .route("/me/password", post(change_password))
        .route("/me/sign-out-all", post(sign_out_all))
        .route("/me/notices", get(notices))
        .route("/me/notices/seen", post(notices_seen))
        .route("/people", get(people))
        .route("/spaces", get(spaces).post(create_space))
        .route("/spaces/import", post(import_space))
        .route(
            "/spaces/{id}",
            get(one_space).patch(rename_space).delete(delete_space),
        )
        .route("/spaces/{id}/archive", get(archive))
        .route("/spaces/{id}/preview", get(preview).put(set_preview))
        .route("/spaces/{id}/assets", post(put_asset))
        .route("/spaces/{id}/assets/{sha}", get(asset))
        .route("/spaces/{id}/access", get(access))
        .route(
            "/spaces/{id}/members/{account}",
            put(set_member).delete(remove_member),
        )
        .route("/spaces/{id}/everyone", put(set_everyone))
        .route("/spaces/{id}/owner", post(set_owner))
        .merge(boards::router())
        .nest("/admin", admin::router())
        .fallback(|| async { fail(StatusCode::NOT_FOUND, "no-such", "no such address") })
        .layer(middleware::from_fn(ours_only))
        .layer(DefaultBodyLimit::max(UPLOAD_MAX));
    Router::new()
        .nest("/api/v1", api)
        .route("/sync", get(sync))
        .route("/healthz", get(|| async { "ok" }))
        .merge(web::router(app.config.web.as_deref()))
        .layer(tower_http::compression::CompressionLayer::new())
        .with_state(app)
}

// --- the server and the sign-in (11 §6.0)

async fn server(State(app): Shared, from: From_) -> Answer<Json<Value>> {
    let s = app.db.settings()?;
    let fresh = !app.db.has_accounts()?;
    Ok(Json(json!({
        "name": s.name,
        "version": env!("CARGO_PKG_VERSION"),
        "protocol": PROTOCOL,
        "registration": s.registration,
        "serverPassword": s.password.is_some(),
        // `open` — the first to come becomes the administrator; `late` —
        // the time for it is out until the server is started again.
        "setup": if !fresh { "done" } else if app.setup_open() { "open" } else { "late" },
        "https": from.https,
        "guests": s.guests,
        "passwordMin": PASSWORD_MIN,
        "uploadMax": UPLOAD_MAX,
        // A board of a device is brought here whole (05 §17); an earlier
        // server has no word of it.
        "boardMax": crate::space::BOARD_MAX,
        // AGPL-3.0 §13 (11 §12): the source of what runs here.
        "source": env!("CARGO_PKG_REPOSITORY"),
    })))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    id: String,
    login: String,
    name: String,
}

pub fn person(a: Account) -> Person {
    Person {
        id: a.id,
        login: a.login,
        name: a.name,
    }
}

fn me_of(app: &App, a: &Account) -> Answer<Value> {
    let s = app.db.settings()?;
    Ok(json!({
        "id": a.id, "login": a.login, "name": a.name, "admin": a.admin,
        "mayCreate": a.admin || s.creators == Creators::All,
    }))
}

/// A session of `account` begins: in the cookie for a page, as `token` for
/// an app that asks for one (it has no cookies of ours).
fn begin(app: &App, from: From_, account: &Account, device: Option<&str>) -> Answer<Response> {
    let (token, hash) = auth::new_token();
    let named: String = device.unwrap_or("web").chars().take(80).collect();
    if !app.db.begin_session(&hash, account, &named)? {
        return Err(wrong());
    }
    let mut body = json!({ "me": me_of(app, account)? });
    if device.is_some() {
        body["token"] = token.into();
        return Ok(Json(body).into_response());
    }
    let mut response = Json(body).into_response();
    let days = crate::db::SESSION_DAYS * 86_400;
    set_cookie(&mut response, &app.cookie, &token, days, from.https);
    Ok(response)
}

fn set_cookie(response: &mut Response, name: &str, token: &str, seconds: i64, https: bool) {
    let secure = if https { "; Secure" } else { "" };
    let value =
        format!("{name}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={seconds}{secure}");
    if let Ok(v) = HeaderValue::from_str(&value) {
        response.headers_mut().append(header::SET_COOKIE, v);
    }
}

fn wrong() -> Fail {
    fail(
        StatusCode::UNAUTHORIZED,
        "wrong",
        "no such login or not its password",
    )
}

fn slow(seconds: u64) -> Fail {
    Fail {
        retry: Some(seconds),
        ..fail(
            StatusCode::TOO_MANY_REQUESTS,
            "slow",
            format!("too many attempts: wait {seconds} s"),
        )
    }
}

/// A password fit to be one: no other rule than its length (NIST 800-63B).
pub fn fit(password: &str) -> Answer<()> {
    if password.chars().count() < PASSWORD_MIN || password.len() > PASSWORD_MAX {
        return Err(fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "weak-password",
            format!("a password of {PASSWORD_MIN} characters or more"),
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignUp {
    login: String,
    name: String,
    password: String,
    #[serde(default)]
    server_password: Option<String>,
    #[serde(default)]
    server_name: Option<String>,
    #[serde(default)]
    device: Option<String>,
}

/// The account a sign-up asks for, its password hashed.
pub async fn new_account(app: &App, login: &str, name: &str, password: &str) -> Answer<Account> {
    let bad = |code, message| fail(StatusCode::UNPROCESSABLE_ENTITY, code, message);
    let login = auth::login_of(login)
        .ok_or_else(|| bad("bad-login", "2–32 latin letters, digits, «.», «_», «-»"))?;
    let name = auth::name_of(name).ok_or_else(|| bad("bad-name", "a name of 1–80 characters"))?;
    Ok(Account {
        id: strata_model::NodeId::new().to_text(),
        login,
        name,
        password: app.passwords.hash(password).await,
        must_change: false,
        admin: false,
        disabled: false,
        gate: 0,
        created_at: crate::db::now_ms(),
        seen_at: None,
    })
}

/// The first account, the administrator's (ADR-0018 п. 10).
async fn setup(State(app): Shared, from: From_, Json(r): Json<SignUp>) -> Answer<Response> {
    if app.db.has_accounts()? {
        return Err(fail(
            StatusCode::CONFLICT,
            "set-up",
            "there is an administrator",
        ));
    }
    if !app.setup_open() {
        return Err(fail(
            StatusCode::FORBIDDEN,
            "setup-late",
            "the time is out: start the server again",
        ));
    }
    fit(&r.password)?;
    let gate = match r.server_password.as_deref().filter(|p| !p.is_empty()) {
        Some(p) => Some(crate::admin::gate_password(&app, p).await?),
        None => None,
    };
    let account = Account {
        admin: true,
        ..new_account(&app, &r.login, &r.name, &r.password).await?
    };
    let made = app.db.set_up(&account, |s| {
        if let Some(name) = r.server_name.as_deref().and_then(auth::name_of) {
            s.name = name;
        }
        if gate.is_some() {
            s.password = gate;
            s.gate += 1;
        }
    })?;
    if !made {
        return Err(fail(
            StatusCode::CONFLICT,
            "set-up",
            "there is an administrator",
        ));
    }
    app.db.log(Some(&account.id), "setup", None, None);
    begin(&app, from, &account, r.device.as_deref())
}

/// The server password (11 §6.0), where there is one: `Ok` with its number.
async fn gate(app: &App, from: From_, given: Option<&str>) -> Answer<i64> {
    let s = app.db.settings()?;
    let Some(stored) = s.password.as_deref() else {
        return Ok(s.gate);
    };
    let given = given.filter(|g| !g.is_empty()).ok_or_else(|| {
        fail(
            StatusCode::FORBIDDEN,
            "server-password",
            "the server asks for its password",
        )
    })?;
    let key = format!("gate {}", from.ip);
    app.limiter.take("gate-global", 30).map_err(slow)?;
    app.limiter.take(&key, 10).map_err(slow)?;
    if given.len() > PASSWORD_MAX || !app.passwords.check(given, Some(stored)).await {
        return Err(fail(
            StatusCode::FORBIDDEN,
            "wrong-server-password",
            "not the server's password",
        ));
    }
    app.limiter.clear(&key);
    app.limiter.give_back("gate-global");
    Ok(s.gate)
}

async fn register(State(app): Shared, from: From_, Json(r): Json<SignUp>) -> Answer<Response> {
    if !app.db.has_accounts()? {
        return Err(fail(
            StatusCode::CONFLICT,
            "no-admin",
            "set the server up first",
        ));
    }
    if app.db.settings()?.registration == Registration::Closed {
        return Err(fail(
            StatusCode::FORBIDDEN,
            "registration-closed",
            "an administrator makes the accounts here",
        ));
    }
    app.limiter
        .take(&format!("register {}", from.ip), 30)
        .map_err(slow)?;
    let passed = gate(&app, from, r.server_password.as_deref()).await?;
    fit(&r.password)?;
    let account = Account {
        gate: passed,
        ..new_account(&app, &r.login, &r.name, &r.password).await?
    };
    if !app.db.add_account(&account)? {
        return Err(fail(
            StatusCode::CONFLICT,
            "login-taken",
            "the login is taken",
        ));
    }
    app.db
        .log(Some(&account.id), "register", Some(&account.login), None);
    begin(&app, from, &account, r.device.as_deref())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignIn {
    login: String,
    password: String,
    #[serde(default)]
    server_password: Option<String>,
    /// The person's own, instead of the one an administrator gave.
    #[serde(default)]
    new_password: Option<String>,
    #[serde(default)]
    device: Option<String>,
}

async fn login(State(app): Shared, from: From_, Json(r): Json<SignIn>) -> Answer<Response> {
    let login = r.login.trim().to_lowercase();
    let shown: String = login.chars().take(40).collect();
    let key = format!("login {} {shown}", from.ip);
    let account_key = format!("login-account {shown}");
    app.limiter
        .take(&format!("address {}", from.ip), 30)
        .map_err(slow)?;
    app.limiter.take(&account_key, 20).map_err(slow)?;
    app.limiter.take(&key, 5).map_err(slow)?;
    let found = app.db.by_login(&login)?;
    let right = r.password.len() <= PASSWORD_MAX
        && app
            .passwords
            .check(&r.password, found.as_ref().map(|a| a.password.as_str()))
            .await;
    let Some(mut account) = found.filter(|_| right) else {
        app.db.log(None, "login-failed", Some(&shown), None);
        return Err(wrong());
    };
    // The password was right: what else is asked is no guess at it.
    app.limiter.clear(&key);
    app.limiter.clear(&account_key);
    app.limiter.give_back(&format!("address {}", from.ip));
    if account.disabled {
        return Err(fail(
            StatusCode::FORBIDDEN,
            "disabled",
            "the account is off",
        ));
    }
    if !account.admin && account.gate != app.db.settings()?.gate {
        let passed = gate(&app, from, r.server_password.as_deref()).await?;
        app.db.pass_gate(&account.id, passed)?;
    }
    if account.must_change {
        let new = r.new_password.as_deref().ok_or_else(|| {
            fail(
                StatusCode::FORBIDDEN,
                "change-password",
                "the password is temporary: choose your own",
            )
        })?;
        fit(new)?;
        if new == r.password {
            return Err(fail(
                StatusCode::UNPROCESSABLE_ENTITY,
                "same-password",
                "the temporary one is not to stay",
            ));
        }
        let new = app.passwords.hash(new).await;
        if !app
            .db
            .change_password(&account.id, &account.password, &new, None)?
        {
            return Err(wrong());
        }
        account.password = new;
        app.db
            .log(Some(&account.id), "password-changed", None, None);
    }
    app.db.log(Some(&account.id), "login", None, None);
    begin(&app, from, &account, r.device.as_deref())
}

async fn logout(State(app): Shared, from: From_, me: Me) -> Answer<Response> {
    app.db.end_session(&me.token)?;
    app.hub.end_session(&me.token);
    let mut response = Json(json!({})).into_response();
    set_cookie(&mut response, &app.cookie, "", 0, from.https);
    Ok(response)
}

async fn me(State(app): Shared, me: Me) -> Answer<Json<Value>> {
    Ok(Json(me_of(&app, &me.account)?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Named {
    name: String,
}

pub fn named(name: &str) -> Answer<String> {
    auth::name_of(name).ok_or_else(|| {
        fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "bad-name",
            "a name of 1–80 characters",
        )
    })
}

async fn change_me(State(app): Shared, me: Me, Json(r): Json<Named>) -> Answer<Json<Value>> {
    let account = Account {
        name: named(&r.name)?,
        ..me.account
    };
    app.db.set_name(&account.id, &account.name)?;
    // Their person in every workspace is named as they are (05 §10).
    blocking(&app, move |app| {
        for (space, _, _) in app.db.spaces_of(&account.id)? {
            app.hub.follow_member(&space.id, &account)?;
        }
        Ok(Json(me_of(app, &account)?))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewPassword {
    old: String,
    new: String,
}

async fn change_password(
    State(app): Shared,
    me: Me,
    Json(r): Json<NewPassword>,
) -> Answer<Json<Value>> {
    let key = format!("password {}", me.account.id);
    app.limiter.take(&key, 5).map_err(slow)?;
    let account = me.account;
    let not_it = || fail(StatusCode::FORBIDDEN, "wrong", "not the password you have");
    let same =
        r.old.len() <= PASSWORD_MAX && app.passwords.check(&r.old, Some(&account.password)).await;
    if !same {
        return Err(not_it());
    }
    app.limiter.clear(&key);
    fit(&r.new)?;
    let new = app.passwords.hash(&r.new).await;
    // Whoever else had the old one is out.
    let changed = app
        .db
        .change_password(&account.id, &account.password, &new, Some(&me.token))?;
    if !changed {
        return Err(not_it());
    }
    app.hub.sign_out(&account.id, Some(&me.token));
    app.db
        .log(Some(&account.id), "password-changed", None, None);
    Ok(Json(json!({})))
}

async fn sign_out_all(State(app): Shared, from: From_, me: Me) -> Answer<Response> {
    app.db.end_sessions(&me.account.id)?;
    app.hub.sign_out(&me.account.id, None);
    let mut response = Json(json!({})).into_response();
    set_cookie(&mut response, &app.cookie, "", 0, from.https);
    Ok(response)
}

/// What one is told of: named in a comment, answered (06 §20.5).
async fn notices(State(app): Shared, me: Me) -> Answer<Json<Value>> {
    blocking(&app, move |app| {
        Ok(Json(json!({ "notices": app.db.notices(&me.account.id)? })))
    })
    .await
}

async fn notices_seen(State(app): Shared, me: Me) -> Answer<Json<Value>> {
    app.db.noticed(&me.account.id, None, None)?;
    Ok(Json(json!({})))
}

/// The accounts of the server (☑ Q-11-13): to invite and to mention.
async fn people(State(app): Shared, _me: Me) -> Answer<Json<Value>> {
    let (gone, people): (Vec<_>, Vec<_>) = app.db.accounts()?.into_iter().partition(|a| a.disabled);
    let named = |all: Vec<_>| all.into_iter().map(person).collect::<Vec<Person>>();
    Ok(Json(
        json!({ "people": named(people), "gone": named(gone) }),
    ))
}

fn strip_default_port(host: &str, https: bool) -> &str {
    let port = if https { ":443" } else { ":80" };
    if let Some(rest) = host.strip_suffix(port)
        && (rest.starts_with('[') || !rest.contains(':'))
    {
        return rest;
    }
    host
}

fn same_host(a: &str, b: &str, https: bool) -> bool {
    strip_default_port(a, https).eq_ignore_ascii_case(strip_default_port(b, https))
}

/// `/sync` (`live`). A page's connection carries the cookie by itself: only
/// our own page may open one. With no session it is a guest's, by a link.
async fn sync(
    State(app): Shared,
    me: Answer<Me>,
    from: From_,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Answer<Response> {
    if let Some(origin) = headers.get(header::ORIGIN) {
        let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
        let want_scheme = if from.https { "https" } else { "http" };
        let ours = origin
            .to_str()
            .ok()
            .and_then(|o| o.split_once("://"))
            .zip(host)
            .is_some_and(|((scheme, o), h)| {
                scheme.eq_ignore_ascii_case(want_scheme) && same_host(o, h, from.https)
            });
        if !ours {
            return Err(fail(
                StatusCode::FORBIDDEN,
                "foreign",
                "a connection from another site",
            ));
        }
    }
    Ok(upgrade
        .max_message_size(live::MESSAGE_MAX)
        .max_frame_size(live::MESSAGE_MAX)
        .on_upgrade(move |socket| live::serve(app, me.ok(), from.ip, socket)))
}

// --- workspaces

fn space_json(app: &App, s: &crate::db::Space, role: Role, at: Option<i64>) -> Value {
    let owner = app.db.account(&s.owner).ok().flatten().map(person);
    json!({
        "id": s.id, "name": s.name, "role": role, "owner": owner, "everyone": s.everyone,
        "openedAt": at, "editedAt": s.edited_at, "createdAt": s.created_at,
    })
}

async fn spaces(State(app): Shared, me: Me) -> Answer<Json<Value>> {
    let list: Vec<Value> = app
        .db
        .spaces_of(&me.account.id)?
        .iter()
        .map(|(s, role, at)| space_json(&app, s, *role, *at))
        .collect();
    Ok(Json(json!({ "spaces": list })))
}

fn role_in(app: &App, me: &Me, id: &str, action: Action) -> Answer<(crate::db::Space, Role)> {
    let role = app.db.role(&me.account.id, id)?.ok_or(SpaceError::Closed)?;
    let sight = strata_core::Sight {
        space: Some(role),
        ..Default::default()
    };
    roles::may(&sight, action).map_err(SpaceError::from)?;
    let space = app.db.space(id)?.ok_or(SpaceError::Closed)?;
    Ok((space, role))
}

async fn one_space(State(app): Shared, me: Me, Path(id): Path<String>) -> Answer<Json<Value>> {
    let (space, role) = role_in(&app, &me, &id, Action::Read)?;
    Ok(Json(space_json(&app, &space, role, None)))
}

pub fn may_create(app: &App, me: &Me) -> Answer<()> {
    if me.account.admin || app.db.settings()?.creators == Creators::All {
        return Ok(());
    }
    Err(fail(
        StatusCode::FORBIDDEN,
        "forbidden",
        "only administrators make workspaces here",
    ))
}

async fn create_space(State(app): Shared, me: Me, Json(r): Json<Named>) -> Answer<Json<Value>> {
    may_create(&app, &me)?;
    let name = named(&r.name)?;
    blocking(&app, move |app| {
        let id = app.hub.create(&me.account, &name)?;
        app.db.log(
            Some(&me.account.id),
            "space-created",
            Some(&id),
            Some(&name),
        );
        let (space, role) = role_in(app, &me, &id, Action::Read)?;
        Ok(Json(space_json(app, &space, role, None)))
    })
    .await
}

/// «Опубликовать на сервер» (11 §7.3): a `.strata.zip`.
async fn import_space(State(app): Shared, me: Me, bytes: Bytes) -> Answer<Json<Value>> {
    may_create(&app, &me)?;
    blocking(&app, move |app| {
        let id = app.hub.import(&me.account, &bytes)?;
        app.db
            .log(Some(&me.account.id), "space-published", Some(&id), None);
        let (space, role) = role_in(app, &me, &id, Action::Read)?;
        Ok(Json(space_json(app, &space, role, None)))
    })
    .await
}

async fn rename_space(
    State(app): Shared,
    me: Me,
    Path(id): Path<String>,
    Json(r): Json<Named>,
) -> Answer<Json<Value>> {
    let name = named(&r.name)?;
    blocking(&app, move |app| {
        app.hub.rename(&me.account, &id, &name)?;
        Ok(Json(json!({})))
    })
    .await
}

async fn delete_space(State(app): Shared, me: Me, Path(id): Path<String>) -> Answer<Json<Value>> {
    let (space, _) = role_in(&app, &me, &id, Action::Manage)?;
    blocking(&app, move |app| {
        app.hub.delete(Some(&me.account.id), &id)?;
        app.db.log(
            Some(&me.account.id),
            "space-deleted",
            Some(&id),
            Some(&space.name),
        );
        Ok(Json(json!({})))
    })
    .await
}

/// A file never runs as a page here (11 §8.7), whatever is in it.
pub fn file(bytes: Vec<u8>, kind: &'static str, forever: bool) -> Response {
    let cache = if forever {
        "private, max-age=31536000, immutable"
    } else {
        "private, no-cache"
    };
    (
        [
            (header::CONTENT_TYPE, kind),
            (header::CONTENT_DISPOSITION, "attachment"),
            (
                header::CONTENT_SECURITY_POLICY,
                "sandbox; default-src 'none'",
            ),
            (header::CACHE_CONTROL, cache),
        ],
        bytes,
    )
        .into_response()
}

async fn archive(State(app): Shared, me: Me, Path(id): Path<String>) -> Answer<Response> {
    blocking(&app, move |app| {
        let bytes = app.hub.export(&me.account.id, &id, me.account.admin)?;
        app.db
            .log(Some(&me.account.id), "space-exported", Some(&id), None);
        Ok(file(bytes, "application/zip", false))
    })
    .await
}

async fn put_asset(
    State(app): Shared,
    me: Me,
    Path(id): Path<String>,
    bytes: Bytes,
) -> Answer<Json<Value>> {
    blocking(&app, move |app| {
        let sha = app.hub.with(&me.account.id, &id, Action::Edit, |ws| {
            Ok(ws.put_asset(&bytes)?)
        })?;
        Ok(Json(json!({ "sha": sha })))
    })
    .await
}

async fn asset(
    State(app): Shared,
    me: Me,
    Path((id, sha)): Path<(String, String)>,
) -> Answer<Response> {
    let no_such = || fail(StatusCode::NOT_FOUND, "no-such", "no such file");
    if sha.len() != 64 || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(no_such());
    }
    blocking(&app, move |app| {
        let bytes = app
            .hub
            .with(&me.account.id, &id, Action::Read, |ws| Ok(ws.asset(&sha)?))?
            .ok_or_else(no_such)?;
        Ok(file(bytes, "application/octet-stream", true))
    })
    .await
}

/// The picture of a workspace's card, one's own: made by one's client of
/// what one sees there. None yet — nothing is sent, and that is no error.
async fn preview(State(app): Shared, me: Me, Path(id): Path<String>) -> Answer<Response> {
    role_in(&app, &me, &id, Action::Read)?;
    blocking(&app, move |app| {
        Ok(
            match std::fs::read(app.hub.preview_file(&id, &me.account.id)) {
                Ok(png) => file(png, "image/png", false),
                Err(_) => StatusCode::NO_CONTENT.into_response(),
            },
        )
    })
    .await
}

async fn set_preview(
    State(app): Shared,
    me: Me,
    Path(id): Path<String>,
    bytes: Bytes,
) -> Answer<Json<Value>> {
    role_in(&app, &me, &id, Action::Read)?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") || bytes.len() > 4 * 1024 * 1024 {
        return Err(fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "bad-picture",
            "a PNG of 4 MB at most",
        ));
    }
    blocking(&app, move |app| {
        let file = app.hub.preview_file(&id, &me.account.id);
        file.parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(&file, &bytes))
            .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, "failed", e.to_string()))?;
        Ok(Json(json!({})))
    })
    .await
}

// --- who is in it (11 §5)

/// The members, whom it is open to: for everyone who is in it.
async fn access(State(app): Shared, me: Me, Path(id): Path<String>) -> Answer<Json<Value>> {
    let (space, role) = role_in(&app, &me, &id, Action::Read)?;
    let mut members = Vec::new();
    for (account, role) in app.db.members(&id)? {
        if let Some(a) = app.db.account(&account)? {
            members.push(json!({ "person": person(a), "role": role }));
        }
    }
    Ok(Json(json!({
        "role": role,
        "owner": app.db.account(&space.owner)?.map(person),
        "everyone": space.everyone,
        "members": members,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GivenRole {
    pub role: Option<Role>,
}

/// A role one may give in a workspace: to look or to edit. It has one
/// owner, and passes apart; comments are a board's (11 §5).
fn giveable(role: Role) -> Answer<Role> {
    match role {
        Role::Viewer | Role::Editor => Ok(role),
        Role::Owner => Err(one_owner()),
        Role::Commenter => Err(fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "bad-role",
            "a commenter is a role on a board",
        )),
    }
}

pub fn one_owner() -> Fail {
    fail(
        StatusCode::UNPROCESSABLE_ENTITY,
        "one-owner",
        "there is one owner, and it passes apart",
    )
}

/// An account one may invite or pass something to.
pub fn invited(app: &App, account: &str) -> Answer<Account> {
    app.db
        .account(account)?
        .filter(|a| !a.disabled)
        .ok_or_else(|| fail(StatusCode::NOT_FOUND, "no-account", "no such account"))
}

async fn set_member(
    State(app): Shared,
    me: Me,
    Path((id, account)): Path<(String, String)>,
    Json(r): Json<GivenRole>,
) -> Answer<Json<Value>> {
    let (space, _) = role_in(&app, &me, &id, Action::Manage)?;
    let role = giveable(r.role.unwrap_or(Role::Viewer))?;
    let who = invited(&app, &account)?;
    if who.id == space.owner {
        return Err(one_owner());
    }
    blocking(&app, move |app| {
        let by = me.account.id.clone();
        app.hub.change_access(&by, &id, None, |db| {
            owns(db, &by, &id)?;
            Ok(db.set_member(&id, &who.id, Some(role))?)
        })?;
        // The invited may be given a task before they come (05 §10).
        app.hub.follow_member(&id, &who)?;
        app.db.log(
            Some(&me.account.id),
            "role",
            Some(&id),
            Some(&format!("{}: {}", who.login, role.as_str())),
        );
        Ok(Json(json!({})))
    })
    .await
}

/// Taken out by the owner, or gone by themselves.
async fn remove_member(
    State(app): Shared,
    me: Me,
    Path((id, account)): Path<(String, String)>,
) -> Answer<Json<Value>> {
    let own = account == me.account.id;
    let action = if own { Action::Read } else { Action::Manage };
    role_in(&app, &me, &id, action)?;
    let whom = app.db.account(&account)?.map(|a| a.login);
    blocking(&app, move |app| {
        app.hub.change_access(&me.account.id, &id, None, |db| {
            if !own {
                owns(db, &me.account.id, &id)?;
            }
            Ok(db.set_member(&id, &account, None)?)
        })?;
        // Who left is who did it.
        let (event, whom) = if own {
            ("left", None)
        } else {
            ("removed", whom)
        };
        app.db
            .log(Some(&me.account.id), event, Some(&id), whom.as_deref());
        Ok(Json(json!({})))
    })
    .await
}

/// Asked again with the workspace in hand: it may have passed on meanwhile.
fn owns(db: &crate::db::Db, account: &str, space: &str) -> crate::space::Result<()> {
    match db.role(account, space)? {
        Some(Role::Owner) => Ok(()),
        Some(_) => Err(SpaceError::Forbidden),
        None => Err(SpaceError::Closed),
    }
}

async fn set_everyone(
    State(app): Shared,
    me: Me,
    Path(id): Path<String>,
    Json(r): Json<GivenRole>,
) -> Answer<Json<Value>> {
    let role = r.role.map(giveable).transpose()?;
    blocking(&app, move |app| {
        app.hub.change_access(&me.account.id, &id, None, |db| {
            owns(db, &me.account.id, &id)?;
            Ok(db.set_everyone(&id, role)?)
        })?;
        app.db.log(
            Some(&me.account.id),
            "everyone",
            Some(&id),
            Some(role.map_or("closed", Role::as_str)),
        );
        Ok(Json(json!({})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewOwner {
    pub account: String,
}

/// The workspace passes to another account: its owner's doing, or — `admin`,
/// when the owner is gone — an administrator's (11 §5).
pub fn pass_space(app: &App, by: &str, id: &str, to: &str, admin: bool) -> Answer<()> {
    let who = invited(app, to)?;
    app.hub.change_access(by, id, None, |db| {
        if !admin {
            owns(db, by, id)?;
        }
        Ok(db.set_owner(id, &who.id)?)
    })?;
    app.hub.follow_member(id, &who)?;
    app.db.log(Some(by), "owner", Some(id), Some(&who.login));
    Ok(())
}

async fn set_owner(
    State(app): Shared,
    me: Me,
    Path(id): Path<String>,
    Json(r): Json<NewOwner>,
) -> Answer<Json<Value>> {
    blocking(&app, move |app| {
        pass_space(app, &me.account.id, &id, &r.account, false)?;
        Ok(Json(json!({})))
    })
    .await
}

#[derive(Deserialize)]
pub struct Page {
    pub before: Option<i64>,
}

pub type PageQuery = Query<Page>;
