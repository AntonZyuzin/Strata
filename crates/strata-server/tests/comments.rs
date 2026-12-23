//! Comments (05 §15, 06 §20, ADR-0019) against the server itself: who may
//! what by the role on the board, whose words are whose, who is told.

mod common;

use common::{Person, Server, Window};
use serde_json::{Value, json};

/// Ann's board in a workspace of hers; Bob let in to the board alone.
struct Scene {
    s: Server,
    ann: Person,
    bob: Person,
    space: String,
    board: String,
    /// Ann's window.
    a: Window,
}

fn at(x: f64, y: f64) -> Value {
    json!({ "x": x, "y": y })
}

impl Scene {
    async fn new() -> Self {
        let s = Server::start().await;
        s.admin("root").await;
        let ann = s.register("ann").await;
        let bob = s.register("bob").await;
        let space = ann.new_space(&s, "Дело").await;
        let mut a = ann.window(&s, &space).await;
        let root = a.root().await;
        let board = a.make(&root, "board", "План").await;
        Self {
            s,
            ann,
            bob,
            space,
            board,
            a,
        }
    }

    fn on_board(&self, rest: &str) -> String {
        format!("/spaces/{}/boards/{}{rest}", self.space, self.board)
    }

    async fn let_in(&self, who: &Person, role: Option<&str>) {
        let path = self.on_board(&format!("/people/{}", who.id));
        let (method, body) = match role {
            Some(r) => ("PUT", Some(json!({ "role": r }))),
            None => ("DELETE", None),
        };
        self.ann.done(&self.s, method, &path, body).await;
    }

    fn start(&self, text: &str) -> Value {
        json!({ "call": "startThread", "canvas": self.board, "at": at(10.0, 20.0), "text": text })
    }

    fn threads(&self) -> Value {
        json!({ "call": "threads", "canvas": self.board })
    }
}

/// The thread and its first comment, by their ids.
fn ids(v: &Value) -> (String, String) {
    let t = &v["thread"];
    let id = |v: &Value| v.as_str().unwrap_or_else(|| panic!("{t}")).to_owned();
    (id(&t["id"]), id(&t["comments"][0]["id"]))
}

/// `ok`, or the code of the refusal.
fn got(v: &Value) -> &str {
    if v["type"] == "error" {
        v["code"].as_str().unwrap_or("?")
    } else {
        "ok"
    }
}

fn said(v: &Value) -> Vec<&str> {
    let list = v["comments"].as_array().into_iter().flatten();
    list.filter_map(|c| c["text"].as_str()).collect()
}

async fn notices(s: &Server, who: &Person) -> Vec<Value> {
    let v = who.get(s, "/me/notices").await;
    v["notices"].as_array().cloned().unwrap_or_default()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_role_on_the_board_is_a_role_in_its_talk() {
    let mut c = Scene::new().await;
    let begun = c.a.call(c.start("Тут пусто")).await;
    let (hers, first) = ids(&begun);
    let answer = json!({ "call": "reply", "thread": hers, "text": "да" });
    let second = c.a.call(answer).await["thread"]["comments"][1]["id"].clone();
    // What Bob asks, and what comes of it as nobody, viewer, commenter, editor.
    let asks: [(Value, [&str; 4]); 10] = [
        (c.threads(), ["closed", "ok", "ok", "ok"]),
        (
            json!({ "call": "readThreads", "canvas": c.board, "on": true }),
            ["closed", "ok", "ok", "ok"],
        ),
        (c.start("Моё"), ["closed", "forbidden", "ok", "ok"]),
        (
            json!({ "call": "reply", "thread": hers, "text": "нет" }),
            ["closed", "forbidden", "ok", "ok"],
        ),
        (
            json!({ "call": "react", "comment": first, "sign": "👍", "on": true }),
            ["closed", "forbidden", "ok", "ok"],
        ),
        (
            json!({ "call": "resolveThread", "thread": hers, "on": true }),
            ["closed", "forbidden", "ok", "ok"],
        ),
        // Hers to edit, whatever his role is.
        (
            json!({ "call": "editComment", "comment": first, "text": "Тут густо" }),
            ["closed", "forbidden", "forbidden", "forbidden"],
        ),
        (
            json!({ "call": "deleteComment", "comment": second }),
            ["closed", "forbidden", "forbidden", "forbidden"],
        ),
        // An editor arranges the board: pins too.
        (
            json!({ "call": "moveThread", "thread": hers, "at": at(1.0, 2.0) }),
            ["closed", "forbidden", "forbidden", "ok"],
        ),
        (
            json!({ "call": "reply", "thread": "01NOSUCHTHREAD", "text": "а" }),
            ["closed", "closed", "closed", "closed"],
        ),
    ];
    for (i, role) in [None, Some("viewer"), Some("commenter"), Some("editor")]
        .into_iter()
        .enumerate()
    {
        c.let_in(&c.bob, role).await;
        let mut b = Window::connect(&c.s, Some(&c.bob.token), None)
            .await
            .expect("connected");
        b.open(&c.space).await;
        for (req, want) in &asks {
            let v = b.call(req.clone()).await;
            assert_eq!(got(&v), want[i], "{role:?}: {req}\n{v}");
        }
    }
    // The board's owner may take away what is not hers; its author is Bob.
    let all = c.a.call(c.threads()).await;
    let his = all["threads"]
        .as_array()
        .and_then(|l| l.iter().find(|t| said(t) == ["Моё"]))
        .cloned()
        .expect("his thread");
    assert_eq!(his["comments"][0]["author"], c.bob.id.as_str());
    let edit =
        json!({ "call": "editComment", "comment": his["comments"][0]["id"], "text": "Не моё" });
    assert_eq!(got(&c.a.call(edit).await), "forbidden");
    let gone =
        c.a.call(json!({ "call": "deleteComment", "comment": his["comments"][0]["id"] }))
            .await;
    assert_eq!(gone["type"], "threadGone");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_guest_has_no_part_in_the_talk() {
    let mut c = Scene::new().await;
    c.a.call(c.start("Привет")).await;
    let link = Some(json!({ "role": "editor" }));
    c.ann.done(&c.s, "PUT", &c.on_board("/link"), link).await;
    let access = c.ann.get(&c.s, &c.on_board("/access")).await;
    let token = access["link"]["token"].as_str().expect("a token");
    let mut g = Window::connect(&c.s, None, Some(token))
        .await
        .expect("connected");
    g.open(&c.space).await;
    // The board is theirs to see, and to draw on by this link; what the team says is not.
    let read = json!({ "call": "readThreads", "canvas": c.board, "on": true });
    for call in [c.threads(), c.start("Я"), read] {
        assert_eq!(got(&g.call(call).await), "forbidden");
    }
    // Nor are they told that something was said, as those with an account are.
    c.let_in(&c.bob, Some("viewer")).await;
    let mut b = c.bob.window(&c.s, &c.space).await;
    for w in [&mut g, &mut b] {
        w.told().await;
    }
    c.a.call(c.start("Ещё")).await;
    let talk = |news: &[Value]| news.iter().any(|e| e["t"] == "talk");
    assert!(talk(&b.told().await));
    assert!(!talk(&g.told().await));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_thread_lives_by_its_rules() {
    let mut c = Scene::new().await;
    c.let_in(&c.bob, Some("commenter")).await;
    let mut b = Window::connect(&c.s, Some(&c.bob.token), None)
        .await
        .expect("connected");
    b.open(&c.space).await;
    // Fixed to an item, with a region.
    let spot =
        json!({ "x": 5.0, "y": 6.0, "w": 40.0, "h": 30.0, "item": "el1", "dx": 1.0, "dy": 2.0 });
    let req = json!({ "call": "startThread", "canvas": c.board, "at": spot, "text": " Кто? " });
    // One asked again after a lost answer is not said twice.
    let first = b.call_as(1_000, req.clone()).await;
    assert_eq!(b.call_as(1_000, req).await, first);
    let (thread, comment) = ids(&first);
    assert_eq!(first["thread"]["at"], spot);
    assert_eq!(said(&first["thread"]), ["Кто?"]);
    // New to Ann till she reads it, never to its author.
    assert_eq!(first["thread"]["unread"], false);
    let unread = |v: &Value| v["threads"][0]["unread"] == true;
    assert!(unread(&c.a.call(c.threads()).await));
    let read =
        |on: bool| json!({ "call": "readThreads", "canvas": c.board, "thread": thread, "on": on });
    c.a.call(read(true)).await;
    assert!(!unread(&c.a.call(c.threads()).await));
    c.a.call(read(false)).await;
    assert!(unread(&c.a.call(c.threads()).await));

    // Resolved by anyone who may comment; an answer opens it again.
    let resolve = json!({ "call": "resolveThread", "thread": thread, "on": true });
    let done = c.a.call(resolve).await;
    assert_eq!(done["thread"]["resolved"]["by"], c.ann.id.as_str());
    let reply = json!({ "call": "reply", "thread": thread, "text": "Я" });
    let open = c.a.call(reply).await;
    assert_eq!(open["thread"]["resolved"], Value::Null);
    assert_eq!(open["thread"]["unread"], false);

    // The same sign twice is one; taken back it is gone.
    let react = |on: bool| json!({ "call": "react", "comment": comment, "sign": "👍", "on": on });
    b.call(react(true)).await;
    b.call(react(true)).await;
    let both = c.a.call(react(true)).await;
    assert_eq!(
        both["thread"]["comments"][0]["reactions"],
        json!([{ "sign": "👍", "people": [c.bob.id, c.ann.id] }])
    );
    let one = b.call(react(false)).await;
    assert_eq!(
        one["thread"]["comments"][0]["reactions"],
        json!([{ "sign": "👍", "people": [c.ann.id] }])
    );
    for bad in ["", "ok", "<b>"] {
        let req = json!({ "call": "react", "comment": comment, "sign": bad, "on": true });
        assert_eq!(got(&b.call(req).await), "bad-request", "{bad}");
    }
    for bad in ["", "   ", &"я".repeat(10_001)] {
        let req = json!({ "call": "reply", "thread": thread, "text": bad });
        assert_eq!(got(&b.call(req).await), "bad-request");
    }

    // An answer goes alone, the first comment with the whole thread.
    let answer = open["thread"]["comments"][1]["id"].clone();
    let left =
        c.a.call(json!({ "call": "deleteComment", "comment": answer }))
            .await;
    assert_eq!(said(&left["thread"]), ["Кто?"]);
    let gone = b
        .call(json!({ "call": "deleteComment", "comment": comment }))
        .await;
    assert_eq!(gone, json!({ "type": "threadGone", "thread": thread }));
    assert_eq!(c.a.call(c.threads()).await["threads"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_talk_is_outside_undo_and_the_history() {
    // 05 §15 п. 5: comments are no changes of the workspace.
    let mut c = Scene::new().await;
    let board = c.board.clone();
    c.a.apply(json!([{ "op": "rename", "id": board, "name": "План 2" }]))
        .await;
    let journal = json!({ "call": "journal", "limit": 50 });
    let before = c.a.call(journal.clone()).await;
    let (thread, comment) = ids(&c.a.call(c.start("Вот")).await);
    let edited = json!({ "call": "editComment", "comment": comment, "text": "Вот так" });
    assert_ne!(c.a.call(edited).await["type"], "error");
    let resolve = json!({ "call": "resolveThread", "thread": thread, "on": true });
    assert_ne!(c.a.call(resolve).await["type"], "error");
    assert_eq!(
        c.a.call(journal).await,
        before,
        "nothing of it in the history"
    );
    // Undo takes back the name, the last change there is; the talk stays.
    let undone = c.a.call(json!({ "call": "undo" })).await;
    assert_eq!(undone["type"], "reverted", "{undone}");
    let node = c.a.call(json!({ "call": "node", "id": board })).await;
    assert_eq!(node["node"]["name"], "План", "{node}");
    let threads = c.a.call(c.threads()).await;
    assert_eq!(said(&threads["threads"][0]), ["Вот так"]);
    assert_eq!(threads["threads"][0]["resolved"]["by"], c.ann.id.as_str());
}

#[tokio::test(flavor = "multi_thread")]
async fn whoever_is_named_or_answered_is_told_if_the_board_is_open_to_them() {
    let mut c = Scene::new().await;
    let eve = c.s.register("eve").await;
    c.let_in(&c.bob, Some("viewer")).await;
    let mut b = Window::connect(&c.s, Some(&c.bob.token), None)
        .await
        .expect("connected");
    b.open(&c.space).await;
    let mut e = Window::connect(&c.s, Some(&eve.token), None)
        .await
        .expect("connected");
    b.told().await;
    e.told().await;
    c.a.told().await;

    let text = format!("<@{}>, <@{}>, смотрите", c.bob.id, eve.id);
    let (thread, comment) = ids(&c.a.call(c.start(&text)).await);
    // He sees the board and is named; she is named and sees nothing of it.
    b.event("notices").await;
    b.event("talk").await;
    assert_eq!(e.told().await, Vec::<Value>::new());
    assert_eq!(notices(&c.s, &eve).await, Vec::<Value>::new());
    let his = notices(&c.s, &c.bob).await;
    assert_eq!(his.len(), 1);
    assert_eq!(
        (
            &his[0]["named"],
            &his[0]["seen"],
            &his[0]["name"],
            &his[0]["authorName"]
        ),
        (&json!(true), &json!(false), &json!("План"), &json!("ann"))
    );
    assert_eq!(his[0]["text"], text.as_str());

    // Named once, he takes part: an answer is told of too. Read, it is seen.
    let reply = json!({ "call": "reply", "thread": thread, "text": "и ещё" });
    let second = c.a.call(reply).await["thread"]["comments"][1]["id"].clone();
    let his = notices(&c.s, &c.bob).await;
    assert_eq!((his.len(), &his[0]["named"]), (2, &json!(false)));
    b.told().await;
    let mut other = c.bob.window(&c.s, &c.space).await;
    b.call(json!({ "call": "readThreads", "canvas": c.board, "on": true }))
        .await;
    assert!(
        notices(&c.s, &c.bob)
            .await
            .iter()
            .all(|n| n["seen"] == true)
    );
    // His other window is told what he has read; hers is not.
    other.event("talk").await;
    other.event("notices").await;
    assert!(!c.a.told().await.iter().any(|v| v["t"] == "talk"));

    // The words of a notice are the comment's; a deleted one tells nothing.
    let edit =
        json!({ "call": "editComment", "comment": comment, "text": format!("<@{}>!", c.bob.id) });
    c.a.call(edit).await;
    c.a.call(json!({ "call": "deleteComment", "comment": second }))
        .await;
    let his = notices(&c.s, &c.bob).await;
    assert_eq!(
        (his.len(), his[0]["text"].as_str()),
        (1, Some(format!("<@{}>!", c.bob.id).as_str()))
    );

    // Whom to name is known at once in the windows open: one is let in, one is out.
    let may_name = |v: &Value, who: &Person| {
        let people = v["people"].as_array().cloned().unwrap_or_default();
        people
            .iter()
            .any(|p| p["id"] == who.id && p["sees"] == true)
    };
    c.a.told().await;
    c.let_in(&eve, Some("commenter")).await;
    c.a.event("talk").await;
    assert!(may_name(&c.a.call(c.threads()).await, &eve));
    c.let_in(&eve, None).await;
    c.a.event("talk").await;
    assert!(!may_name(&c.a.call(c.threads()).await, &eve));

    // Closed to him, the board is silent: neither the list nor the line.
    c.let_in(&c.bob, None).await;
    b.told().await;
    assert_eq!(notices(&c.s, &c.bob).await, Vec::<Value>::new());
    c.a.call(c.start(&format!("<@{}>?", c.bob.id))).await;
    let told = b.told().await;
    assert!(
        told.iter().all(|v| v["t"] != "talk" && v["t"] != "notices"),
        "{told:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_talk_outlives_a_restart_and_goes_with_its_board() {
    let mut c = Scene::new().await;
    c.a.call(c.start("Останется")).await;
    let old = c.board.clone();
    let root = c.a.root().await;
    let other = c.a.make(&root, "board", "Другая").await;
    let path = format!("/spaces/{}/boards/{other}/people/{}", c.space, c.bob.id);
    let role = Some(json!({ "role": "viewer" }));
    c.ann.done(&c.s, "PUT", &path, role).await;
    let text = format!("Уйдёт, <@{}>", c.bob.id);
    let start = json!({ "call": "startThread", "canvas": other, "at": at(0.0, 0.0), "text": text });
    c.a.call(start).await;
    let ask = |board: &str| json!({ "call": "threads", "canvas": board });
    // In the trash there is no talk on it; put back, there is again.
    c.a.apply(json!([{ "op": "trash", "ids": [other] }])).await;
    assert_eq!(got(&c.a.call(ask(&other)).await), "closed");
    c.a.apply(json!([{ "op": "restore", "ids": [other] }]))
        .await;
    assert_eq!(
        said(&c.a.call(ask(&other)).await["threads"][0]),
        [text.as_str()]
    );
    c.a.apply(json!([{ "op": "trash", "ids": [other] }])).await;
    let data = c.s.data.clone();
    let store = data.join("workspaces").join(&c.space).join("store.sqlite");
    let count = |path: &std::path::Path, table: &str| -> i64 {
        let db = rusqlite::Connection::open(path).expect("a base");
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .expect("a count")
    };
    let base = data.join("server.sqlite");
    assert_eq!((count(&store, "comments"), count(&base, "notices")), (2, 1));
    let purged = c.a.call(json!({ "call": "purgeTrash" })).await;
    assert_ne!(purged["type"], "error", "{purged}");
    assert_eq!(got(&c.a.call(ask(&other)).await), "closed");
    // At once, not when someone next opens the workspace (05 §15 rule 4).
    assert_eq!((count(&store, "comments"), count(&base, "notices")), (1, 0));

    c.s.stop().await;
    let mut again = Server::run(strata_server::Config::new(data.clone())).await;
    let mut a = c.ann.window(&again, &c.space).await;
    let v = a.call(ask(&old)).await;
    assert_eq!(said(&v["threads"][0]), ["Останется"]);
    again.stop().await;
    assert_eq!(
        count(&store, "comments"),
        1,
        "the talk of a purged board is not kept"
    );
}
