//! A device's servers (11 §6.2, §7.5) against real ones: signed in once, in
//! from then on by the token of the store of keys; nothing secret in a file.

use serde_json::{Value, json};
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::{SocketAddr, TcpListener};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc::{Receiver, channel};
use std::time::Duration;
use strata_client::{Client, Error, Event, Keys, Load, MemoryKeys, Reply, Server};
use strata_server::{App, Config};
use tokio::runtime::Runtime;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

const PASSWORD: &str = "a test password";
const PATIENCE: Duration = Duration::from_secs(10);

struct Running {
    addr: SocketAddr,
    stop: oneshot::Sender<()>,
    done: JoinHandle<std::io::Result<()>>,
}

/// A device and a server on this machine, their folders and the device's keys.
struct Room {
    rt: Runtime,
    dir: PathBuf,
    keys: Arc<MemoryKeys>,
    server: Option<Running>,
}

impl Room {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("strata-client-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut room = Self {
            rt: Runtime::new().expect("a runtime"),
            dir,
            keys: Arc::default(),
            server: None,
        };
        room.up(0);
        room
    }

    /// The server comes up on its data, on `port` when it is to be the same one.
    fn up(&mut self, port: u16) {
        let config = Config::new(self.dir.join("server"));
        self.server = Some(self.rt.block_on(async {
            let app = App::open(config).expect("the server opens");
            let at = SocketAddr::from(([127, 0, 0, 1], port));
            let listener = tokio::net::TcpListener::bind(at).await.expect("a port");
            let addr = listener.local_addr().expect("its address");
            let (stop, stopped) = oneshot::channel();
            let serving = strata_server::serve(app, listener, async {
                let _ = stopped.await;
            });
            Running {
                addr,
                stop,
                done: tokio::spawn(serving),
            }
        }));
    }

    fn down(&mut self) -> u16 {
        let s = self.server.take().expect("a server");
        let _ = s.stop.send(());
        self.rt
            .block_on(s.done)
            .expect("no panic")
            .expect("it served");
        s.addr.port()
    }

    fn address(&self) -> String {
        self.server.as_ref().expect("a server").addr.to_string()
    }

    fn origin(&self) -> String {
        format!("http://{}", self.address())
    }

    /// The app starts on the device: what it knows is in its folder and in the store of keys.
    fn app(&self) -> Client {
        self.app_with(Box::new(Arc::clone(&self.keys)))
    }

    fn app_with(&self, keys: Box<dyn Keys>) -> Client {
        let dir = self.dir.join("device");
        Client::load(&dir, keys, "Gexogon, test", self.rt.handle().clone())
    }

    fn file(&self) -> String {
        std::fs::read_to_string(self.dir.join("device/servers.json")).unwrap_or_default()
    }

    /// The first account, the administrator's, made from `app`.
    fn anna(&self, app: &Client) -> String {
        app.find(&self.address()).expect("the server is found");
        let me = json!({
            "login": "anna", "name": "Анна", "password": PASSWORD, "serverName": "Студия",
        });
        let r = ask(app, &self.origin(), None, "POST", "setup", Some(me));
        assert_eq!(r.0, 200, "{:?}", r.1);
        id(&r.1["me"])
    }

    fn boris(&self, app: &Client) -> String {
        let me = json!({ "login": "boris", "name": "Борис", "password": PASSWORD });
        let r = ask(app, &self.origin(), None, "POST", "register", Some(me));
        assert_eq!(r.0, 200, "{:?}", r.1);
        id(&r.1["me"])
    }
}

impl Drop for Room {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn id(me: &Value) -> String {
    me["id"].as_str().expect("an account").to_owned()
}

fn json_of(r: &Reply) -> Value {
    serde_json::from_slice(&r.body).unwrap_or(Value::Null)
}

fn ask(
    app: &Client,
    origin: &str,
    account: Option<&str>,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (u16, Value) {
    let load = body.map_or(Load::None, |b| Load::Json(b.to_string().into_bytes()));
    let r = app
        .request(origin, account, method, &format!("/api/v1/{path}"), load)
        .expect("the server answers");
    (r.status, json_of(&r))
}

/// Who sees what of whom: `(server's name, [(login, signed in)])`.
fn rows(servers: &[Server]) -> Vec<(String, Vec<(String, bool)>)> {
    servers
        .iter()
        .map(|s| {
            let of = |a: &strata_client::Account| (a.login.clone(), a.signed_in);
            (s.name.clone(), s.accounts.iter().map(of).collect())
        })
        .collect()
}

fn row(name: &str, accounts: &[(&str, bool)]) -> (String, Vec<(String, bool)>) {
    let of = |&(login, kept): &(&str, bool)| (login.to_owned(), kept);
    (name.to_owned(), accounts.iter().map(of).collect())
}

fn heard(rx: &Receiver<Event>) -> Event {
    rx.recv_timeout(PATIENCE).expect("the line says something")
}

#[test]
fn one_signs_in_once_and_is_in_after_the_app_starts_again() {
    let room = Room::new("once");
    let app = room.app();
    assert!(app.servers().is_empty());

    let found = app.find(&format!(" {} ", room.address())).expect("found");
    assert_eq!(
        found.origin,
        room.origin(),
        "no encryption here, and said so"
    );
    assert_eq!(found.info["setup"], "open");

    let me =
        json!({ "login": "anna", "name": "Анна", "password": PASSWORD, "serverName": "Студия" });
    let load = Load::Json(me.to_string().into_bytes());
    let r = app
        .request(&found.origin, None, "POST", "/api/v1/setup", load)
        .expect("the server answers");
    let answer = json_of(&r);
    assert_eq!(answer["me"]["login"], "anna");
    assert!(
        answer.get("token").is_none(),
        "the page is not told the token"
    );
    let anna = id(&answer["me"]);

    // The token is in the store of keys, under the account and the server; the file has none, nor the password.
    let kept = room.keys.all();
    let token = kept
        .get(&format!("{anna}@{}", room.origin()))
        .expect("the token is kept");
    assert!(!room.file().contains(token.as_str()), "{}", room.file());
    assert!(!room.file().contains(PASSWORD));
    assert!(room.file().contains("anna"));

    drop(app);
    let app = room.app();
    assert_eq!(
        rows(&app.servers()).len(),
        1,
        "the server is remembered: {}",
        room.file()
    );
    // One press: no password asked.
    let (status, me) = ask(&app, &room.origin(), Some(&anna), "GET", "me", None);
    assert_eq!((status, me["login"].as_str()), (200, Some("anna")));
    assert_eq!(rows(&app.servers()), [row("Студия", &[("anna", true)])]);
}

#[test]
fn several_accounts_of_one_server_each_under_its_own_name() {
    let room = Room::new("several");
    let app = room.app();
    let anna = room.anna(&app);
    let boris = room.boris(&app);

    for (who, login) in [(&anna, "anna"), (&boris, "boris"), (&anna, "anna")] {
        let (_, me) = ask(&app, &room.origin(), Some(who), "GET", "me", None);
        assert_eq!(me["login"], login);
        std::thread::sleep(Duration::from_millis(3));
    }
    let app = room.app();
    assert_eq!(
        rows(&app.servers()),
        [row("Студия", &[("anna", true), ("boris", true)])],
        "one server, the last inside first"
    );

    // A name changed on the server is the name in the list.
    ask(
        &app,
        &room.origin(),
        Some(&boris),
        "PATCH",
        "me",
        Some(json!({ "name": "Боря" })),
    );
    assert_eq!(app.servers()[0].accounts[0].name, "Боря");

    // So is the server's.
    let name = json!({ "name": "Мастерская" });
    ask(
        &app,
        &room.origin(),
        Some(&anna),
        "PUT",
        "admin/settings",
        Some(name),
    );
    ask(&app, &room.origin(), None, "GET", "server", None);
    assert_eq!(room.app().servers()[0].name, "Мастерская");

    // One goes, the other stays.
    let left = app.forget(&room.origin(), &anna).expect("forgotten");
    assert_eq!(rows(&left), [row("Мастерская", &[("boris", true)])]);
    let (_, me) = ask(&app, &room.origin(), Some(&boris), "GET", "me", None);
    assert_eq!(me["login"], "boris");
    let left = app.forget(&room.origin(), &boris).expect("forgotten");
    assert!(left.is_empty(), "the server goes with its last account");
    assert!(room.keys.all().is_empty());
    assert!(room.app().servers().is_empty());
}

#[test]
fn signing_out_ends_the_session_on_the_server_and_keeps_the_row() {
    let room = Room::new("out");
    let app = room.app();
    let anna = room.anna(&app);
    let name = format!("{anna}@{}", room.origin());
    let token = room.keys.all().remove(&name).expect("the token");

    let (status, _) = ask(
        &app,
        &room.origin(),
        Some(&anna),
        "POST",
        "logout",
        Some(json!({})),
    );
    assert_eq!(status, 200);
    assert!(room.keys.all().is_empty());
    assert!(
        !app.servers()[0].accounts[0].signed_in,
        "by the password next time"
    );

    // The token taken before is worth nothing: the server ended the session.
    room.keys.set(&name, &token).expect("kept");
    let file = room
        .file()
        .replace("\"signedIn\": false", "\"signedIn\": true");
    std::fs::write(room.dir.join("device/servers.json"), file).expect("written");
    let app = room.app();
    let (status, why) = ask(&app, &room.origin(), Some(&anna), "GET", "me", None);
    assert_eq!((status, why["error"].as_str()), (401, Some("signed-out")));
    assert!(room.keys.all().is_empty(), "a dead token is not kept");

    // By the password again, on the same row.
    let me = json!({ "login": "anna", "password": PASSWORD });
    let (status, _) = ask(&app, &room.origin(), Some(&anna), "POST", "login", Some(me));
    assert_eq!(status, 200);
    let servers = app.servers();
    assert_eq!(servers[0].accounts.len(), 1);
    assert!(servers[0].accounts[0].signed_in);
}

#[test]
fn a_password_reset_by_the_administrator_asks_for_the_password_alone() {
    let room = Room::new("reset");
    let app = room.app();
    let anna = room.anna(&app);
    let boris = room.boris(&app);

    let path = format!("admin/accounts/{boris}/reset");
    let (status, r) = ask(
        &app,
        &room.origin(),
        Some(&anna),
        "POST",
        &path,
        Some(json!({})),
    );
    assert_eq!(status, 200, "{r:?}");
    let temporary = r["password"].as_str().expect("a password").to_owned();

    let (status, _) = ask(&app, &room.origin(), Some(&boris), "GET", "me", None);
    assert_eq!(status, 401);
    let row = |app: &Client| {
        let servers = app.servers();
        let of = servers[0].accounts.iter().find(|a| a.id == boris).cloned();
        of.expect("the row stays")
    };
    assert_eq!(
        (row(&app).login.as_str(), row(&app).signed_in),
        ("boris", false)
    );

    // The administrator's password, then one's own.
    let login = |password: &str, new: Option<&str>| {
        let mut me = json!({ "login": "boris", "password": password });
        if let Some(new) = new {
            me["newPassword"] = json!(new);
        }
        ask(
            &app,
            &room.origin(),
            Some(&boris),
            "POST",
            "login",
            Some(me),
        )
    };
    assert_eq!(login(&temporary, None).1["error"], "change-password");
    assert!(!row(&app).signed_in);
    assert_eq!(login(&temporary, Some("another password")).0, 200);
    assert!(row(&app).signed_in);
}

#[test]
fn no_answer_leaves_the_row_and_leaving_works_without_the_server() {
    let mut room = Room::new("offline");
    let app = room.app();
    let anna = room.anna(&app);
    let origin = room.origin();
    let port = room.down();

    let me = |app: &Client| app.request(&origin, Some(&anna), "GET", "/api/v1/me", Load::None);
    assert!(matches!(me(&app), Err(Error::Offline(_))));
    assert_eq!(app.servers()[0].accounts[0].login, "anna");
    assert!(app.servers()[0].accounts[0].signed_in, "nothing is lost");

    // The server is back: in with the same token.
    room.up(port);
    assert_eq!(me(&app).expect("it answers").status, 200);

    // On a machine that is not one's own, with no network: out all the same.
    room.down();
    let out = app.request(&origin, Some(&anna), "POST", "/api/v1/logout", Load::None);
    assert!(
        matches!(out, Err(Error::Offline(_))),
        "said that the server was not told"
    );
    assert!(room.keys.all().is_empty());
    assert!(!app.servers()[0].accounts[0].signed_in);
}

/// A store that refuses: none on this machine, locked, or the person said no.
struct NoKeys;

impl Keys for NoKeys {
    fn get(&self, _: &str) -> Result<Option<String>, String> {
        Err("no store of keys".into())
    }
    fn set(&self, _: &str, _: &str) -> Result<(), String> {
        Err("no store of keys".into())
    }
    fn delete(&self, _: &str) -> Result<(), String> {
        Err("no store of keys".into())
    }
}

#[test]
fn with_no_store_of_keys_the_token_lives_as_long_as_the_app() {
    let room = Room::new("no-keys");
    let app = room.app_with(Box::new(NoKeys));
    let anna = room.anna(&app);
    let (status, _) = ask(&app, &room.origin(), Some(&anna), "GET", "me", None);
    assert_eq!(status, 200, "in this run one is in");
    assert!(!room.file().contains("oken"), "{}", room.file());

    let app = room.app_with(Box::new(NoKeys));
    assert_eq!(rows(&app.servers()), [row("Студия", &[("anna", false)])]);
    let (status, _) = ask(&app, &room.origin(), Some(&anna), "GET", "me", None);
    assert_eq!(status, 401, "the next one asks for the password");
}

#[test]
fn a_live_line_knows_who_one_is() {
    let room = Room::new("line");
    let app = room.app();
    let anna = room.anna(&app);
    let (tx, rx) = channel();
    let line = app
        .connect(&room.origin(), Some(&anna), move |e| {
            let _ = tx.send(e);
        })
        .expect("dialled");
    assert_eq!(heard(&rx), Event::Open);
    app.send(
        line,
        json!({ "t": "hello", "client": "a test window" }).to_string(),
    );
    let Event::Message { text } = heard(&rx) else {
        panic!("a message");
    };
    let hello: Value = serde_json::from_str(&text).expect("JSON");
    assert_eq!(hello["me"], anna, "{text}");
    app.close(line);
    assert_eq!(heard(&rx), Event::Close);

    // With no token it is a guest's, and that is for a link alone.
    let (tx, rx) = channel();
    app.connect(&room.origin(), None, move |e| {
        let _ = tx.send(e);
    })
    .expect("dialled");
    assert_eq!(heard(&rx), Event::Open);

    // A server that is not there: closed, said once.
    let mut room = room;
    room.down();
    let (tx, rx) = channel();
    app.connect(&format!("http://127.0.0.1:{}", 1), Some(&anna), |_| ())
        .expect_err("only the servers one named");
    app.connect(&app.servers()[0].origin, Some(&anna), move |e| {
        let _ = tx.send(e);
    })
    .expect("dialled");
    assert_eq!(heard(&rx), Event::Close);
    assert!(rx.recv_timeout(Duration::from_millis(200)).is_err());
}

/// Answers every request on a port of its own with `answer`.
fn stub(answer: impl Fn(&str) -> String + Send + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
    let at = listener.local_addr().expect("its address").to_string();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut lines = BufReader::new(&stream);
            let mut head = String::new();
            while lines.read_line(&mut head).is_ok_and(|n| n > 2) {}
            let mut stream = &stream;
            let _ = stream.write_all(answer(&head).as_bytes());
        }
    });
    at
}

#[test]
fn what_is_not_a_server_of_gexogon_is_told_from_one_that_is_silent() {
    let room = Room::new("others");
    let app = room.app();
    let page = "<!doctype html><h1>It works</h1>";
    let other = stub(move |_| {
        format!(
            "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{page}",
            page.len()
        )
    });
    assert_eq!(
        app.find(&other).expect_err("a web page").code(),
        "not-gexogon"
    );
    assert_eq!(
        app.find("http://127.0.0.1:1").expect_err("silence").code(),
        "offline"
    );
    assert_eq!(
        app.find("two words").expect_err("no address").code(),
        "bad-address"
    );

    // Not one the person named: the page may not ask it.
    let r = app.request(
        &format!("http://{other}"),
        None,
        "GET",
        "/api/v1/server",
        Load::None,
    );
    assert_eq!(r.expect_err("refused").code(), "unknown-server");
    app.find(&room.address()).expect("found");
    let r = app.request(&room.origin(), None, "GET", "/healthz", Load::None);
    assert_eq!(r.expect_err("not the API").code(), "failed");
}

#[test]
fn a_proxy_pointing_elsewhere_is_followed_once_and_gets_no_token() {
    let room = Room::new("proxy");
    let app = room.app();
    let real = room.origin();
    let to = real.clone();
    let seen = Arc::new(std::sync::Mutex::new(String::new()));
    let log = Arc::clone(&seen);
    let door = stub(move |head| {
        log.lock().expect("the log").push_str(head);
        let path = head.split(' ').nth(1).unwrap_or("/");
        format!(
            "HTTP/1.1 301 Moved Permanently\r\nlocation: {to}{path}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
        )
    });
    // `http://…` that sends one to where the server is: that is its address.
    let found = app.find(&format!("http://{door}/w/01A")).expect("found");
    assert_eq!(
        (found.origin.as_str(), found.rest.as_str()),
        (real.as_str(), "/w/01A")
    );

    let anna = room.anna(&app);
    let file = room.file().replace(&real, &format!("http://{door}"));
    std::fs::write(room.dir.join("device/servers.json"), file).expect("written");
    let token = room.keys.all().into_values().next().expect("the token");
    let name = format!("{anna}@http://{door}");
    room.keys.set(&name, &token).expect("kept");
    let app = room.app();
    let r = app
        .request(
            &format!("http://{door}"),
            Some(&anna),
            "GET",
            "/api/v1/me",
            Load::None,
        )
        .expect("an answer");
    assert_eq!(r.status, 301, "a request with a token goes nowhere else");

    // Nor is what it says instead of an archive one.
    let archive = room.dir.join("elsewhere.zip");
    let path = "/api/v1/spaces/01A/archive";
    let r = app
        .download(&format!("http://{door}"), Some(&anna), path, &archive)
        .expect("an answer");
    assert_eq!(r.status, 301);
    assert!(!archive.exists());
}

#[test]
fn an_archive_goes_into_a_file_whole() {
    let room = Room::new("archive");
    let app = room.app();
    let anna = room.anna(&app);
    let (_, made) = ask(
        &app,
        &room.origin(),
        Some(&anna),
        "POST",
        "spaces",
        Some(json!({ "name": "Проект" })),
    );
    let to = room.dir.join("Проект.strata.zip");
    let path = format!("/api/v1/spaces/{}/archive", id(&made));
    let r = app
        .download(&room.origin(), Some(&anna), &path, &to)
        .expect("written");
    assert_eq!(r.status, 200);
    let mut head = [0; 2];
    let mut f = std::fs::File::open(&to).expect("the archive");
    f.read_exact(&mut head).expect("its first bytes");
    assert_eq!(&head, b"PK");
    let left: Vec<_> = std::fs::read_dir(&room.dir)
        .expect("the folder")
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".part"))
        .collect();
    assert!(left.is_empty());

    // Not one's own: the refusal, and no file.
    let none = room.dir.join("none.zip");
    let r = app
        .download(&room.origin(), None, &path, &none)
        .expect("an answer");
    assert_eq!(r.status, 401);
    assert!(!none.exists());
}

#[test]
fn login_path_or_method_variants_never_expose_raw_token() {
    // N4: query strings, lowercase method, dot segments, or percent-encoding
    // must never bypass token stripping in `Client::request`.
    let room = Room::new("token-strip");
    let app = room.app();
    room.anna(&app);
    let body = || {
        Load::Json(
            json!({ "login": "anna", "password": PASSWORD, "device": "rogue" })
                .to_string()
                .into_bytes(),
        )
    };
    for (method, path, expect_ok) in [
        ("POST", "/api/v1/login?x=1", true),
        ("post", "/api/v1/login", true),
        ("POST", "/api/v1/%6cogin", false),
    ] {
        let r = app
            .request(&room.origin(), None, method, path, body())
            .expect("answer");
        if expect_ok {
            assert_eq!(r.status, 200, "{method} {path}");
        }
        if !r.body.is_empty()
            && let Ok(answer) = serde_json::from_slice::<serde_json::Value>(&r.body)
        {
            assert!(
                answer.get("token").is_none(),
                "token leaked via {method} {path}: {answer}"
            );
        }
    }
    for bad in ["/api/v1/./login", "/api/v1/a/../login", "/api/v1//login"] {
        assert!(
            app.request(&room.origin(), None, "POST", bad, body())
                .is_err(),
            "non-canonical path must be refused: {bad}"
        );
    }
}

/// The system's own store, by hand: `cargo test -p strata-client -- --ignored system`.
#[test]
#[ignore = "writes to the system's store of keys, and may ask the person"]
fn the_system_keeps_a_key_and_lets_it_go() {
    let keys = strata_client::SystemKeys::new("Gexogon test");
    let name = format!("test@{}", std::process::id());
    assert_eq!(keys.get(&name), Ok(None));
    keys.set(&name, "one").expect("kept");
    keys.set(&name, "another").expect("kept over");
    assert_eq!(keys.get(&name), Ok(Some("another".into())));
    keys.delete(&name).expect("gone");
    keys.delete(&name).expect("gone already");
    assert_eq!(keys.get(&name), Ok(None));
}
