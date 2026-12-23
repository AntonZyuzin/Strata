//! A server in the test's own process, on a port of its own, and people
//! who use it as a client does: HTTP with a session, windows on `/sync`.
#![allow(dead_code)]

use axum::body::Body;
use axum::http::{Request, Response, StatusCode, header};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use futures_util::{SinkExt as _, StreamExt as _};
use loro::{ExportMode, LoroDoc};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use strata_model::NodeId;
use strata_server::{App, Config};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::{self, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use tower::ServiceExt as _;

/// Of every account in the tests; only this process ever serves them.
pub const PASSWORD: &str = "a test password";
/// Longer than anything here takes; a message that never comes fails sooner
/// than the test runner gives up.
const PATIENCE: Duration = Duration::from_secs(10);

pub struct Server {
    pub app: Arc<App>,
    pub addr: SocketAddr,
    pub data: PathBuf,
    stop: Option<oneshot::Sender<()>>,
    done: Option<tokio::task::JoinHandle<std::io::Result<()>>>,
}

impl Server {
    pub async fn start() -> Self {
        Self::start_with(|_| ()).await
    }

    pub async fn start_with(change: impl FnOnce(&mut Config)) -> Self {
        let name = format!("strata-server-{}", NodeId::new().to_text());
        let mut config = Config::new(std::env::temp_dir().join(name));
        change(&mut config);
        Self::run(config).await
    }

    pub async fn run(config: Config) -> Self {
        Self::run_on(config, "127.0.0.1:0").await
    }

    pub async fn run_on(config: Config, listen: &str) -> Self {
        let data = config.data.clone();
        let app = App::open(config).expect("the server opens");
        let listener = TcpListener::bind(listen).await.expect("a port");
        let addr = listener.local_addr().expect("its address");
        let (stop, stopped) = oneshot::channel();
        let serving = strata_server::serve(Arc::clone(&app), listener, async {
            let _ = stopped.await;
        });
        Self {
            app,
            addr,
            data,
            stop: Some(stop),
            done: Some(tokio::spawn(serving)),
        }
    }

    /// Stops as Docker stops it; its data stays.
    pub async fn stop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(done) = self.done.take() {
            done.await.expect("no panic").expect("served");
        }
    }

    /// A request with no session.
    pub async fn ask(&self, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        let r = self.send(method, path, None, body).await;
        read(r).await
    }

    pub async fn send(
        &self,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> Response<Body> {
        let mut r = Request::builder()
            .method(method)
            .uri(format!("/api/v1{path}"))
            .header("x-gexogon", "1");
        if let Some(t) = token {
            r = r.header(header::AUTHORIZATION, format!("Bearer {t}"));
        }
        let body = match body {
            Some(b) => {
                r = r.header(header::CONTENT_TYPE, "application/json");
                Body::from(b.to_string())
            }
            None => Body::empty(),
        };
        self.raw(r.body(body).expect("a request")).await
    }

    pub async fn raw(&self, r: Request<Body>) -> Response<Body> {
        self.app.router().oneshot(r).await.expect("an answer")
    }

    /// The first account: the administrator.
    pub async fn admin(&self, login: &str) -> Person {
        self.join("/setup", login, json!({})).await
    }

    pub async fn register(&self, login: &str) -> Person {
        self.join("/register", login, json!({})).await
    }

    async fn join(&self, path: &str, login: &str, more: Value) -> Person {
        let mut body = json!({
            "login": login, "name": login, "password": PASSWORD, "device": "test",
        });
        for (k, v) in more.as_object().into_iter().flatten() {
            body[k] = v.clone();
        }
        let (status, v) = self.ask("POST", path, Some(body)).await;
        assert_eq!(status, 200, "{path} {login}: {v}");
        Person {
            id: v["me"]["id"].as_str().expect("an id").to_owned(),
            login: login.to_owned(),
            token: v["token"].as_str().expect("a token").to_owned(),
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        // The folder of a test that failed is there to look at.
        if !std::thread::panicking() {
            let _ = std::fs::remove_dir_all(&self.data);
        }
    }
}

pub async fn read(r: Response<Body>) -> (StatusCode, Value) {
    let status = r.status();
    let bytes = axum::body::to_bytes(r.into_body(), usize::MAX)
        .await
        .expect("a body");
    let v = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()));
    (status, v)
}

/// A signed-in account.
#[derive(Clone, Debug)]
pub struct Person {
    pub id: String,
    pub login: String,
    pub token: String,
}

impl Person {
    pub async fn ask(
        &self,
        s: &Server,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        read(s.send(method, path, Some(&self.token), body).await).await
    }

    /// [`Self::ask`] that is to succeed.
    pub async fn get(&self, s: &Server, path: &str) -> Value {
        self.done(s, "GET", path, None).await
    }

    pub async fn done(&self, s: &Server, method: &str, path: &str, body: Option<Value>) -> Value {
        let (status, v) = self.ask(s, method, path, body).await;
        assert_eq!(status, 200, "{} {method} {path}: {v}", self.login);
        v
    }

    pub async fn new_space(&self, s: &Server, name: &str) -> String {
        let v = self
            .done(s, "POST", "/spaces", Some(json!({ "name": name })))
            .await;
        v["id"].as_str().expect("an id").to_owned()
    }

    /// A window of theirs with `space` open.
    pub async fn window(&self, s: &Server, space: &str) -> Window {
        let mut w = Window::connect(s, Some(&self.token), None)
            .await
            .expect("connected");
        let opened = w.open(space).await;
        assert!(opened.get("error").is_none(), "{}: {opened}", self.login);
        w
    }
}

/// A window on `/sync`.
pub struct Window {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
    n: u64,
    /// What came while something else was waited for.
    heard: VecDeque<Value>,
    pub welcome: Value,
    space: String,
}

impl Window {
    /// Connects and says hello; the server's refusal, if it is one.
    pub async fn connect(
        s: &Server,
        token: Option<&str>,
        link: Option<&str>,
    ) -> Result<Self, String> {
        Self::connect_as(s, token, link, &NodeId::new().to_text()).await
    }

    pub async fn connect_as(
        s: &Server,
        token: Option<&str>,
        link: Option<&str>,
        client: &str,
    ) -> Result<Self, String> {
        let mut w = Self::dial(s, token).await?;
        w.hello(link, client).await?;
        Ok(w)
    }

    /// The connection before its hello.
    pub async fn dial(s: &Server, token: Option<&str>) -> Result<Self, String> {
        let mut r = format!("ws://{}/sync", s.addr)
            .into_client_request()
            .expect("an address");
        if let Some(t) = token {
            let v = format!("Bearer {t}").parse().expect("a header");
            r.headers_mut().insert(header::AUTHORIZATION, v);
        }
        let (socket, _) = tokio_tungstenite::connect_async(r)
            .await
            .map_err(|e| e.to_string())?;
        Ok(Self {
            socket,
            n: 0,
            heard: VecDeque::new(),
            welcome: Value::Null,
            space: String::new(),
        })
    }

    pub async fn hello(&mut self, link: Option<&str>, client: &str) -> Result<(), String> {
        self.say(json!({ "t": "hello", "client": client, "link": link }))
            .await;
        let first = self.next().await.ok_or("closed")?;
        if first["t"] != "welcome" {
            return Err(first["error"].as_str().unwrap_or("?").to_owned());
        }
        self.welcome = first;
        Ok(())
    }

    pub async fn say(&mut self, v: Value) {
        self.socket
            .send(Message::Text(v.to_string().into()))
            .await
            .expect("sent");
    }

    /// The next message; none — the server ended the connection.
    pub async fn next(&mut self) -> Option<Value> {
        loop {
            let next = tokio::time::timeout(PATIENCE, self.socket.next())
                .await
                .expect("a message in time");
            match next {
                Some(Ok(Message::Text(t))) => {
                    return Some(serde_json::from_str(&t).expect("JSON"));
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                Some(Ok(Message::Close(_)) | Err(_)) | None => return None,
                Some(Ok(other)) => panic!("{other:?}"),
            }
        }
    }

    /// The first message `like` this one, those before it kept for later.
    async fn wait(&mut self, like: impl Fn(&Value) -> bool) -> Value {
        if let Some(i) = self.heard.iter().position(&like) {
            return self.heard.remove(i).expect("just found");
        }
        loop {
            let v = self.next().await.expect("still connected");
            if like(&v) {
                return v;
            }
            self.heard.push_back(v);
        }
    }

    pub async fn open(&mut self, space: &str) -> Value {
        space.clone_into(&mut self.space);
        self.say(json!({ "t": "open", "ws": space })).await;
        self.wait(|v| v["t"] == "opened").await
    }

    /// A core call on the open workspace and its answer.
    pub async fn call(&mut self, req: Value) -> Value {
        self.n += 1;
        let n = self.n;
        self.call_as(n, req).await
    }

    pub async fn call_as(&mut self, n: u64, req: Value) -> Value {
        let ws = self.space.clone();
        self.say(json!({ "t": "call", "n": n, "ws": ws, "req": req }))
            .await;
        let mut v = self.wait(|v| v["t"] == "answer" && v["n"] == n).await;
        v["res"].take()
    }

    /// Operations as one changeset.
    pub async fn apply(&mut self, ops: Value) -> Value {
        self.call(json!({ "call": "apply", "ops": ops, "label": { "key": "t" } }))
            .await
    }

    /// The workspace's root network.
    pub async fn root(&mut self) -> String {
        let v = self.call(json!({ "call": "workspace" })).await;
        v["root"].as_str().expect("a root").to_owned()
    }

    /// A node made in `net`; its id.
    pub async fn make(&mut self, net: &str, kind: &str, name: &str) -> String {
        let id = NodeId::new().to_text();
        let v = self
            .apply(json!([{
                "op": "createNode", "id": id, "kind": kind, "name": name, "net": net,
                "x": 0, "y": 0,
            }]))
            .await;
        assert_eq!(v["type"], "applied", "{v}");
        id
    }

    /// Draws on a board as its editor does; the server's answer.
    pub async fn draw(&mut self, board: &str, what: &str) -> Value {
        let doc = LoroDoc::new();
        let elements = doc.get_map("elements");
        elements.insert(what, "drawn").expect("inserted");
        doc.commit();
        let update = doc.export(ExportMode::all_updates()).expect("export");
        self.call(json!({
            "call": "pushDoc", "doc": format!("content/{board}"),
            "update": STANDARD.encode(update),
        }))
        .await
    }

    /// What is drawn on a board, or the server's refusal.
    pub async fn drawn(&mut self, board: &str) -> Result<Vec<String>, Value> {
        let v = self
            .call(json!({ "call": "openDoc", "doc": format!("content/{board}") }))
            .await;
        let Some(snapshot) = v["snapshot"].as_str() else {
            return Err(v);
        };
        let doc = LoroDoc::new();
        doc.import(&STANDARD.decode(snapshot).expect("base64"))
            .expect("a document");
        let mut keys: Vec<String> = doc
            .get_map("elements")
            .keys()
            .map(|k| k.to_string())
            .collect();
        keys.sort();
        Ok(keys)
    }

    /// The names on a network, sorted.
    pub async fn names(&mut self, net: &str) -> Vec<String> {
        let v = self.call(json!({ "call": "view", "net": net })).await;
        let mut names: Vec<String> = v["view"]["nodes"]
            .as_array()
            .unwrap_or_else(|| panic!("a view: {v}"))
            .iter()
            .map(|n| n["name"].as_str().expect("a name").to_owned())
            .collect();
        names.sort();
        names
    }

    /// The next event of kind `t`.
    pub async fn event(&mut self, t: &str) -> Value {
        self.wait(|v| v["t"] == t).await
    }

    /// Everything that comes until the server answers a ping: what has been
    /// said to this window so far.
    pub async fn told(&mut self) -> Vec<Value> {
        self.say(json!({ "t": "ping" })).await;
        self.wait(|v| v["t"] == "pong").await;
        self.heard.drain(..).collect()
    }

    /// The server ends the connection, sooner or later.
    pub async fn ended(&mut self) {
        while self.next().await.is_some() {}
    }
}

pub fn is_refused(e: &tungstenite::Error, status: u16) -> bool {
    matches!(e, tungstenite::Error::Http(r) if r.status().as_u16() == status)
}
