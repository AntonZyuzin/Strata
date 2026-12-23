//! The sign-in and the administrator's settings (11 §6.0, §9), over HTTP.

mod common;

use axum::body::Body;
use axum::http::{Request, header};
use common::{PASSWORD, Person, Server, Window, read};
use serde_json::{Value, json};
use std::time::Duration;

fn sign_in(login: &str, password: &str) -> Value {
    json!({ "login": login, "password": password, "device": "test" })
}

fn sign_up(login: &str) -> Value {
    json!({ "login": login, "name": login, "password": PASSWORD, "device": "test" })
}

fn code(answer: &(axum::http::StatusCode, Value)) -> (u16, &str) {
    let e = answer.1["error"].as_str().unwrap_or("-");
    (answer.0.as_u16(), e)
}

#[tokio::test(flavor = "multi_thread")]
async fn the_first_to_come_sets_the_server_up() {
    // ADR-0018 п. 10.
    let s = Server::start().await;
    assert_eq!(s.ask("GET", "/server", None).await.1["setup"], "open");
    let early = s.ask("POST", "/register", Some(sign_up("bob"))).await;
    assert_eq!(code(&early), (409, "no-admin"));
    let mut first = sign_up("ann");
    first["serverName"] = "Наш сервер".into();
    // Two at the setup page at once: one administrator.
    let (a, b) = tokio::join!(
        s.ask("POST", "/setup", Some(first)),
        s.ask("POST", "/setup", Some(sign_up("eve"))),
    );
    let mut codes = [code(&a), code(&b)];
    codes.sort_unstable();
    assert_eq!(codes, [(200, "-"), (409, "set-up")]);
    let won = if a.0 == 200 { &a.1 } else { &b.1 };
    assert_eq!(won["me"]["admin"], true);
    let server = s.ask("GET", "/server", None).await.1;
    assert_eq!(server["setup"], "done");
    if a.0 == 200 {
        assert_eq!(server["name"], "Наш сервер");
    }
}

#[tokio::test]
async fn the_first_start_may_set_the_server_password_at_once() {
    let s = Server::start().await;
    let mut first = sign_up("ann");
    first["serverPassword"] = "abc".into();
    let short = s.ask("POST", "/setup", Some(first.clone())).await;
    assert_eq!(code(&short), (422, "weak-server-password"));
    // Nobody was made by the refused one: the setup is still open.
    assert_eq!(s.ask("GET", "/server", None).await.1["setup"], "open");
    first["serverPassword"] = "opens the door".into();
    assert_eq!(s.ask("POST", "/setup", Some(first)).await.0, 200);
    let server = s.ask("GET", "/server", None).await.1;
    assert_eq!(server["serverPassword"], true);
    let bare = s.ask("POST", "/register", Some(sign_up("bob"))).await;
    assert_eq!(code(&bare), (403, "server-password"));
}

#[tokio::test]
async fn the_setup_is_not_left_open_for_whoever_finds_it() {
    let s = Server::start_with(|c| c.setup_window = Duration::ZERO).await;
    assert_eq!(s.ask("GET", "/server", None).await.1["setup"], "late");
    let late = s.ask("POST", "/setup", Some(sign_up("ann"))).await;
    assert_eq!(code(&late), (403, "setup-late"));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_server_password_is_asked_where_the_administrator_set_one() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    // No server password: one's own is enough.
    let bob = s.register("bob").await;
    let gate = "opens the door";
    let set = json!({ "serverPassword": gate });
    let settings = ann.done(&s, "PUT", "/admin/settings", Some(set)).await;
    assert_eq!(settings["serverPassword"], true);
    assert!(!settings.to_string().contains(gate));
    assert_eq!(
        s.ask("GET", "/server", None).await.1["serverPassword"],
        true
    );

    let mut r = sign_up("cat");
    assert_eq!(
        code(&s.ask("POST", "/register", Some(r.clone())).await),
        (403, "server-password")
    );
    r["serverPassword"] = "opens another".into();
    assert_eq!(
        code(&s.ask("POST", "/register", Some(r.clone())).await),
        (403, "wrong-server-password")
    );
    r["serverPassword"] = gate.into();
    assert_eq!(s.ask("POST", "/register", Some(r)).await.0, 200);

    // Bob joined before it: signed in he stays, the next sign-in asks once.
    bob.get(&s, "/me").await;
    let mut r = sign_in("bob", PASSWORD);
    assert_eq!(
        code(&s.ask("POST", "/login", Some(r.clone())).await),
        (403, "server-password")
    );
    r["serverPassword"] = gate.into();
    assert_eq!(s.ask("POST", "/login", Some(r)).await.0, 200);
    let again = s
        .ask("POST", "/login", Some(sign_in("bob", PASSWORD)))
        .await;
    assert_eq!(again.0, 200);
    // The administrator is not shut out by a password of their own making.
    let admin = s
        .ask("POST", "/login", Some(sign_in("ann", PASSWORD)))
        .await;
    assert_eq!(admin.0, 200);

    // Taken off, it is asked of nobody.
    let off = json!({ "serverPassword": "" });
    ann.done(&s, "PUT", "/admin/settings", Some(off)).await;
    s.register("dan").await;
}

#[tokio::test]
async fn an_administrator_may_make_the_accounts_themselves() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let closed = json!({ "registration": "closed" });
    ann.done(&s, "PUT", "/admin/settings", Some(closed)).await;
    assert_eq!(
        code(&s.ask("POST", "/register", Some(sign_up("bob"))).await),
        (403, "registration-closed")
    );
    let made = json!({ "login": "Bob", "name": "Боб" });
    let made = ann.done(&s, "POST", "/admin/accounts", Some(made)).await;
    assert_eq!(made["account"]["login"], "bob");
    let password = made["password"].as_str().expect("a temporary one");
    first_sign_in(&s, "bob", password).await;
    let twice = json!({ "login": "bob", "name": "Второй" });
    let twice = ann.ask(&s, "POST", "/admin/accounts", Some(twice)).await;
    assert_eq!(code(&twice), (409, "login-taken"));
}

/// A temporary password signs in only with a new one beside it.
async fn first_sign_in(s: &Server, login: &str, temporary: &str) {
    let mut r = sign_in(login, temporary);
    assert_eq!(
        code(&s.ask("POST", "/login", Some(r.clone())).await),
        (403, "change-password")
    );
    r["newPassword"] = temporary.into();
    assert_eq!(
        code(&s.ask("POST", "/login", Some(r.clone())).await),
        (422, "same-password")
    );
    r["newPassword"] = "short".into();
    assert_eq!(
        code(&s.ask("POST", "/login", Some(r.clone())).await),
        (422, "weak-password")
    );
    r["newPassword"] = "chosen by themselves".into();
    assert_eq!(s.ask("POST", "/login", Some(r)).await.0, 200);
    let old = s
        .ask("POST", "/login", Some(sign_in(login, temporary)))
        .await;
    assert_eq!(code(&old), (401, "wrong"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reset_password_ends_what_the_old_one_opened() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    let space = bob.new_space(&s, "Дело").await;
    let mut window = bob.window(&s, &space).await;
    let path = format!("/admin/accounts/{}/reset", bob.id);
    // Not anyone's to do.
    let own = bob.ask(&s, "POST", &path, None).await;
    assert_eq!(code(&own), (403, "forbidden"));
    let v = ann.done(&s, "POST", &path, None).await;
    let password = v["password"].as_str().expect("a temporary one");
    window.ended().await;
    let out = bob.ask(&s, "GET", "/me", None).await;
    assert_eq!(code(&out), (401, "signed-out"));
    let old = s
        .ask("POST", "/login", Some(sign_in("bob", PASSWORD)))
        .await;
    assert_eq!(code(&old), (401, "wrong"));
    first_sign_in(&s, "bob", password).await;
    // Their own the administrator changes as everyone: knowing the old one.
    let own = format!("/admin/accounts/{}/reset", ann.id);
    let own = ann.ask(&s, "POST", &own, None).await;
    assert_eq!(code(&own), (409, "own-password"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sign_in_that_meets_a_reset_does_not_outlive_it() {
    // The password is right as it is checked, and another by the answer.
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    for round in 0..4 {
        let bob = s.register(&format!("bob{round}")).await;
        let path = format!("/admin/accounts/{}/reset", bob.id);
        let again = || s.ask("POST", "/login", Some(sign_in(&bob.login, PASSWORD)));
        let (a, b, c, _) =
            tokio::join!(again(), again(), again(), ann.done(&s, "POST", &path, None));
        let late = [a, b, c].map(|r| r.1["token"].as_str().map(str::to_owned));
        for token in late.into_iter().flatten().chain([bob.token]) {
            assert_eq!(
                read(s.send("GET", "/me", Some(&token), None).await).await.0,
                401
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_line_dialled_before_a_reset_says_hello_in_vain() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    let mut early = Window::dial(&s, Some(&bob.token)).await.expect("a line");
    let path = format!("/admin/accounts/{}/reset", bob.id);
    ann.done(&s, "POST", &path, None).await;
    let hello = early.hello(None, "a window of bob").await;
    assert_eq!(hello, Err("signed-out".to_owned()));
}

#[tokio::test(flavor = "multi_thread")]
async fn signing_out_closes_the_windows_of_that_session_only() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let v = s
        .ask("POST", "/login", Some(sign_in("ann", PASSWORD)))
        .await;
    let there = Person {
        token: v.1["token"].as_str().expect("a token").to_owned(),
        ..ann.clone()
    };
    let space = ann.new_space(&s, "Дело").await;
    let mut tab = ann.window(&s, &space).await;
    let mut other_tab = ann.window(&s, &space).await;
    let mut phone = there.window(&s, &space).await;
    let root = tab.root().await;
    // One's own new password: this session stays in, the other is out.
    let new = json!({ "old": PASSWORD, "new": "another of mine" });
    ann.done(&s, "POST", "/me/password", Some(new)).await;
    phone.ended().await;
    assert_eq!(tab.root().await, root);
    // «Выйти»: every tab of the browser.
    ann.done(&s, "POST", "/logout", None).await;
    tab.ended().await;
    other_tab.ended().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_turned_off_is_out_at_once_and_back_as_it_was() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    let space = bob.new_space(&s, "Дело").await;
    let mut window = bob.window(&s, &space).await;
    let path = format!("/admin/accounts/{}", bob.id);
    let turn = |off: bool| Some(json!({ "disabled": off }));
    ann.done(&s, "PATCH", &path, turn(true)).await;
    window.ended().await;
    assert_eq!(bob.ask(&s, "GET", "/me", None).await.0, 401);
    let off = s
        .ask("POST", "/login", Some(sign_in("bob", PASSWORD)))
        .await;
    assert_eq!(code(&off), (403, "disabled"));
    // To whoever does not know the password it is not told.
    let guess = s
        .ask("POST", "/login", Some(sign_in("bob", "a guess")))
        .await;
    assert_eq!(code(&guess), (401, "wrong"));
    // Not to be invited, and what they did is still theirs by name.
    let people = ann.get(&s, "/people").await;
    assert_eq!(people["people"].as_array().map(Vec::len), Some(1));
    assert_eq!(people["gone"][0]["id"], json!(bob.id), "{people}");
    assert_eq!(people["gone"].as_array().map(Vec::len), Some(1));
    ann.done(&s, "PATCH", &path, turn(false)).await;
    let back = s
        .ask("POST", "/login", Some(sign_in("bob", PASSWORD)))
        .await;
    assert_eq!(back.0, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_keeps_an_administrator() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    let of = |id: &str| format!("/admin/accounts/{id}");
    for change in [json!({ "admin": false }), json!({ "disabled": true })] {
        let last = ann.ask(&s, "PATCH", &of(&ann.id), Some(change)).await;
        assert_eq!(code(&last), (409, "last-admin"));
    }
    let up = Some(json!({ "admin": true }));
    ann.done(&s, "PATCH", &of(&bob.id), up).await;
    let down = || Some(json!({ "admin": false }));
    // Each takes the right from the other at the same moment: one keeps it.
    let (a, b) = (of(&ann.id), of(&bob.id));
    let (a, b) = tokio::join!(
        bob.ask(&s, "PATCH", &a, down()),
        ann.ask(&s, "PATCH", &b, down()),
    );
    let accounts = [&ann, &bob];
    let mut admins = 0;
    for p in accounts {
        admins += u32::from(p.get(&s, "/me").await["admin"] == true);
    }
    assert_eq!(admins, 1, "{a:?} {b:?}");
}

#[tokio::test]
async fn guessing_a_password_takes_longer_and_longer() {
    let s = Server::start().await;
    s.admin("ann").await;
    for _ in 0..5 {
        let wrong = s
            .ask("POST", "/login", Some(sign_in("ann", "a guess")))
            .await;
        assert_eq!(code(&wrong), (401, "wrong"));
    }
    // Then the right one waits too: a guesser is not told it was right.
    let slow = s
        .ask("POST", "/login", Some(sign_in("ann", PASSWORD)))
        .await;
    assert_eq!(code(&slow), (429, "slow"));
    assert!(slow.1["retryAfter"].as_u64().is_some_and(|t| t > 50));
}

#[tokio::test]
async fn behind_a_proxy_the_address_is_what_our_proxy_saw() {
    let s = Server::start_with(|c| c.behind_proxy = true).await;
    s.admin("ann").await;
    let guess = |from: String| {
        let r = Request::post("/api/v1/login")
            .header("x-gexogon", "1")
            .header("x-forwarded-for", from)
            .header("x-forwarded-proto", "https")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "login": "ann", "password": "a guess" }).to_string(),
            ))
            .expect("a request");
        async { read(s.raw(r).await).await }
    };
    // A guesser who writes addresses of their own in front is still one.
    for i in 0..5 {
        let wrong = guess(format!("10.0.0.{i}, 203.0.113.7")).await;
        assert_eq!(code(&wrong), (401, "wrong"));
    }
    assert_eq!(guess("203.0.113.7".into()).await.0, 429);
    // And does not keep others from signing in.
    assert_eq!(guess("203.0.113.8".into()).await.0, 401);
}

#[tokio::test]
async fn a_page_gets_a_cookie_scripts_do_not_read_and_an_app_a_token() {
    for (https, secure) in [("http", false), ("https", true)] {
        let s = Server::start_with(|c| c.behind_proxy = true).await;
        s.admin("ann").await;
        let r = Request::post("/api/v1/login")
            .header("x-gexogon", "1")
            .header("x-forwarded-proto", https)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "login": "ann", "password": PASSWORD }).to_string(),
            ))
            .expect("a request");
        let r = s.raw(r).await;
        let cookie = r.headers()[header::SET_COOKIE]
            .to_str()
            .expect("text")
            .to_owned();
        assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"));
        assert_eq!(cookie.contains("Secure"), secure, "{cookie}");
        let (_, body) = read(r).await;
        assert!(body.get("token").is_none(), "{body}");
        let value = cookie.split(';').next().expect("a pair");
        let me = Request::get("/api/v1/me")
            .header(header::COOKIE, value)
            .body(Body::empty())
            .expect("a request");
        assert_eq!(read(s.raw(me).await).await.1["login"], "ann");
    }
}

#[tokio::test]
async fn a_page_of_another_site_changes_nothing_here() {
    // 11 §8.7: what a browser sends by itself — a form, a socket.
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let cookie = signed_in(&s, "ann").await;
    let form = Request::post("/api/v1/logout")
        .header(header::COOKIE, &cookie)
        .body(Body::empty())
        .expect("a request");
    assert_eq!(code(&read(s.raw(form).await).await), (403, "foreign"));
    ann.get(&s, "/me").await;

    use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
    let open = |origin: String| {
        let mut r = format!("ws://{}/sync", s.addr)
            .into_client_request()
            .expect("an address");
        r.headers_mut()
            .insert(header::ORIGIN, origin.parse().expect("a header"));
        tokio_tungstenite::connect_async(r)
    };
    let foreign = open("http://evil.example".into()).await;
    assert!(foreign.is_err_and(|e| common::is_refused(&e, 403)));
    assert!(open(format!("http://{}", s.addr)).await.is_ok());
}

#[tokio::test]
async fn nobody_connects_without_a_session() {
    let s = Server::start().await;
    s.admin("ann").await;
    for token in [None, Some("made up")] {
        let refused = Window::connect(&s, token, None).await.err();
        assert_eq!(refused.as_deref(), Some("signed-out"));
    }
    for path in ["/me", "/people", "/spaces", "/boards", "/admin/accounts"] {
        assert_eq!(s.ask("GET", path, None).await.0, 401, "{path}");
    }
}

#[tokio::test]
async fn passwords_and_tokens_are_not_kept() {
    let mut s = Server::start().await;
    let ann = s.admin("ann").await;
    let set = json!({ "serverPassword": "opens the door" });
    ann.done(&s, "PUT", "/admin/settings", Some(set)).await;
    s.stop().await;
    let mut kept = Vec::new();
    for f in std::fs::read_dir(&s.data).expect("the folder").flatten() {
        if f.path().is_file() {
            kept.extend(std::fs::read(f.path()).expect("a file"));
        }
    }
    let has = |what: &str| kept.windows(what.len()).any(|w| w == what.as_bytes());
    assert!(has("$argon2id$") && has("ann"), "the file is read");
    for secret in [PASSWORD, "opens the door", &ann.token] {
        assert!(!has(secret));
    }
}

#[tokio::test]
async fn a_new_password_of_ones_own_leaves_this_session_alone() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let other = s
        .ask("POST", "/login", Some(sign_in("ann", PASSWORD)))
        .await;
    let other = common::Person {
        token: other.1["token"].as_str().expect("a token").to_owned(),
        ..ann.clone()
    };
    let change = |old: &str| Some(json!({ "old": old, "new": "another password" }));
    let wrong = ann.ask(&s, "POST", "/me/password", change("a guess")).await;
    assert_eq!(code(&wrong), (403, "wrong"));
    ann.done(&s, "POST", "/me/password", change(PASSWORD)).await;
    ann.get(&s, "/me").await;
    assert_eq!(other.ask(&s, "GET", "/me", None).await.0, 401);
    // «Выйти везде» ends this one too.
    ann.done(&s, "POST", "/me/sign-out-all", None).await;
    assert_eq!(ann.ask(&s, "GET", "/me", None).await.0, 401);
}

#[tokio::test]
async fn the_way_back_in_is_at_the_server_itself() {
    let s = Server::start().await;
    s.admin("ann").await;
    assert_eq!(s.app.reset_password("nobody").await.expect("asked"), None);
    let password = s.app.reset_password("Ann").await.expect("asked");
    first_sign_in(&s, "ann", &password.expect("an account")).await;
}

#[tokio::test]
async fn only_administrators_see_the_administration() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    for path in ["settings", "accounts", "spaces", "audit"] {
        let path = format!("/admin/{path}");
        ann.get(&s, &path).await;
        let no = bob.ask(&s, "GET", &path, None).await;
        assert_eq!(code(&no), (403, "forbidden"), "{path}");
    }
    let audit = ann.get(&s, "/admin/audit").await;
    let events: Vec<&str> = audit["rows"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| r["event"].as_str())
        .collect();
    assert_eq!(events, ["register", "setup"]);
    let bad = json!({ "registration": "maybe" });
    let bad = ann.ask(&s, "PUT", "/admin/settings", Some(bad)).await;
    assert_eq!(code(&bad), (422, "bad-request"));
}

/// The cookie a browser keeps after `login` signs in from the page.
async fn signed_in(s: &Server, login: &str) -> String {
    let r = Request::post("/api/v1/login")
        .header("x-gexogon", "1")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({ "login": login, "password": PASSWORD }).to_string(),
        ))
        .expect("a request");
    let r = s.raw(r).await;
    let cookie = r.headers()[header::SET_COOKIE].to_str().expect("text");
    cookie.split(';').next().expect("a pair").to_owned()
}

#[tokio::test]
async fn two_servers_of_one_address_keep_their_own_people() {
    // A browser has one jar for all the ports of an address: both cookies
    // go to both servers, and each knows its own.
    let (one, two) = (Server::start().await, Server::start().await);
    one.admin("ann").await;
    two.admin("bob").await;
    let jar = format!(
        "{}; {}",
        signed_in(&one, "ann").await,
        signed_in(&two, "bob").await
    );
    for (s, login) in [(&one, "ann"), (&two, "bob")] {
        let me = Request::get("/api/v1/me")
            .header(header::COOKIE, &jar)
            .body(Body::empty())
            .expect("a request");
        assert_eq!(read(s.raw(me).await).await.1["login"], login);
    }
}

#[tokio::test]
async fn one_account_does_not_open_the_way_to_guess_at_the_others() {
    // 11 §6: 30 attempts a minute from an address, a right one among them or not.
    let s = Server::start().await;
    s.admin("ann").await;
    let ask = async |login: &str, password: &str| {
        let body = json!({ "login": login, "password": password });
        s.ask("POST", "/login", Some(body)).await
    };
    let mut wrong = 0;
    for n in 0..60 {
        let guess = ask(&format!("nobody{n}"), "letmein-2026").await;
        match code(&guess).1 {
            "wrong" => wrong += 1,
            "slow" => break,
            other => panic!("{other}"),
        }
        if n % 5 == 0 {
            ask("ann", PASSWORD).await;
        }
    }
    assert!((29..=30).contains(&wrong), "{wrong}");
}
