//! «Роль × действие» (11 §5, 05 §16): the role in the workspace, the role on
//! a board and each thing a person may ask for — against the server itself,
//! over HTTP and `/sync`, as a client that hides nothing would ask.

mod common;

use axum::body::Body;
use axum::http::Request;
use common::{Person, Server, Window, read};
use serde_json::{Value, json};

/// What became of a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Got {
    Done,
    /// They see it, and the role is not enough.
    Forbidden,
    /// For them it is not there.
    Closed,
}
use Got::{Closed, Done, Forbidden};

fn of_http((status, v): (axum::http::StatusCode, Value)) -> Got {
    match (status.as_u16(), v["error"].as_str()) {
        (200, None) => Done,
        (403, Some("forbidden")) => Forbidden,
        (404, Some("closed")) => Closed,
        other => panic!("{other:?}: {v}"),
    }
}

fn of_call(v: &Value) -> Got {
    match (v["type"].as_str(), v["code"].as_str()) {
        (Some("error"), Some("forbidden")) => Forbidden,
        // A board one does not see is told of as a node there is not (05 §16
        // rule 2): the two are not to be told apart.
        (Some("error"), Some("closed" | "gone")) => Closed,
        (Some("error"), _) => panic!("{v}"),
        _ => Done,
    }
}

/// A workspace of Ann's with a note, a board of hers and a board of Eve's.
struct Scene {
    s: Server,
    ann: Person,
    /// Whose roles are tried.
    bob: Person,
    space: String,
    root: String,
    note: String,
    board: String,
}

impl Scene {
    async fn new() -> Self {
        let s = Server::start().await;
        // The administrator is someone else: a role of the server's gives
        // none in a workspace.
        s.admin("root").await;
        let ann = s.register("ann").await;
        let bob = s.register("bob").await;
        let space = ann.new_space(&s, "Дело").await;
        let mut w = ann.window(&s, &space).await;
        let root = w.root().await;
        let note = w.make(&root, "note", "Заметка").await;
        let board = w.make(&root, "board", "План").await;
        w.draw(&board, "first").await;
        Self {
            s,
            ann,
            bob,
            space,
            root,
            note,
            board,
        }
    }

    /// Bob's roles: in the workspace, on the board.
    async fn give(&self, space: Option<&str>, board: Option<&str>) {
        let (ws, bob) = (&self.space, &self.bob.id);
        for (path, role) in [
            (format!("/spaces/{ws}/members/{bob}"), space),
            (
                format!("/spaces/{ws}/boards/{}/people/{bob}", self.board),
                board,
            ),
        ] {
            let method = if role.is_some() { "PUT" } else { "DELETE" };
            let body = role.map(|r| json!({ "role": r }));
            self.ann.done(&self.s, method, &path, body).await;
        }
    }

    /// Bob's window with the workspace open; none — it is closed to him.
    async fn window(&self) -> Option<Window> {
        let mut w = Window::connect(&self.s, Some(&self.bob.token), None)
            .await
            .expect("connected");
        let opened = w.open(&self.space).await;
        match opened["error"].as_str() {
            None => Some(w),
            Some("closed") => None,
            Some(e) => panic!("{e}"),
        }
    }

    async fn call(&self, req: Value) -> Got {
        // Asked even when the workspace did not open: a client of someone
        // else's may.
        let mut w = Window::connect(&self.s, Some(&self.bob.token), None)
            .await
            .expect("connected");
        w.open(&self.space).await;
        of_call(&w.call(req).await)
    }

    async fn http(&self, method: &str, path: &str, body: Option<Value>) -> Got {
        let path = format!("/spaces/{}{path}", self.space);
        of_http(self.bob.ask(&self.s, method, &path, body).await)
    }

    fn apply(&self, op: Value) -> Value {
        json!({ "call": "apply", "ops": [op], "label": { "key": "t" } })
    }
}

const SPACE: [Option<&str>; 3] = [None, Some("viewer"), Some("editor")];
const BOARD: [Option<&str>; 4] = [None, Some("viewer"), Some("commenter"), Some("editor")];

#[tokio::test(flavor = "multi_thread")]
async fn a_role_in_the_workspace_is_a_role_in_what_has_no_owner() {
    let c = Scene::new().await;
    let (root, note) = (&c.root, &c.note);
    let doc = json!({ "call": "openDoc", "doc": format!("content/{note}") });
    let rename = c.apply(json!({ "op": "rename", "id": note, "name": "Заметка" }));
    let own = c.bob.id.clone();
    for (space, [see, edit, manage]) in [
        (None, [Closed, Closed, Closed]),
        (Some("viewer"), [Done, Forbidden, Forbidden]),
        (Some("editor"), [Done, Done, Forbidden]),
    ] {
        c.give(space, None).await;
        assert_eq!(c.window().await.is_some(), see == Done, "{space:?}");
        // To see.
        for req in [
            json!({ "call": "view", "net": root }),
            json!({ "call": "node", "id": note }),
            json!({ "call": "tree" }),
            json!({ "call": "journal" }),
            json!({ "call": "trash" }),
            json!({ "call": "people" }),
            json!({ "call": "purgeTrash", "dry": true }),
            doc.clone(),
        ] {
            assert_eq!(c.call(req.clone()).await, see, "{space:?} {req}");
        }
        for path in ["", "/access"] {
            assert_eq!(c.http("GET", path, None).await, see, "{space:?} {path}");
        }
        // To edit.
        let make = c.apply(json!({
            "op": "createNode", "kind": "note", "name": "Ещё", "net": root, "x": 1, "y": 1,
        }));
        for req in [rename.clone(), make, json!({ "call": "undo" })] {
            assert_eq!(c.call(req.clone()).await, edit, "{space:?} {req}");
        }
        // To manage: its people, its name, its end.
        let role = |r: &str| Some(json!({ "role": r }));
        for (method, path, body) in [
            ("PUT", format!("/members/{own}"), role("editor")),
            ("PUT", "/everyone".to_owned(), role("editor")),
            ("POST", "/owner".to_owned(), Some(json!({ "account": own }))),
            ("PATCH", String::new(), Some(json!({ "name": "Моё" }))),
            ("DELETE", String::new(), None),
        ] {
            let got = c.http(method, &path, body).await;
            assert_eq!(got, manage, "{space:?} {method} {path}");
        }
        let purge = json!({ "call": "purgeTrash", "dry": false });
        assert_eq!(c.call(purge).await, manage, "{space:?}");
    }
    // Nothing of what was refused was done.
    let access = c
        .ann
        .get(&c.s, &format!("/spaces/{}/access", c.space))
        .await;
    assert_eq!(access["owner"]["login"], "ann");
    assert_eq!(access["everyone"], Value::Null);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_role_on_a_board_is_one_on_the_board_alone() {
    let c = Scene::new().await;
    let (board, note) = (&c.board, &c.note);
    let doc = format!("content/{board}");
    for space in SPACE {
        for role in BOARD {
            c.give(space, role).await;
            let at = format!("{space:?} {role:?}");
            // To look: anyone let in, whatever they are around it. Not let
            // in — it is not there, for an editor of the workspace too.
            let see = if role.is_some() { Done } else { Closed };
            for req in [
                json!({ "call": "openDoc", "doc": doc }),
                json!({ "call": "node", "id": board }),
            ] {
                assert_eq!(c.call(req.clone()).await, see, "{at} {req}");
            }
            let access = c
                .http("GET", &format!("/boards/{board}/access"), None)
                .await;
            assert_eq!(access, see, "{at}");
            // To take a copy of it: whoever looks at it (05 §17 rule 6).
            let facts = json!({ "call": "boardFacts", "id": board });
            assert_eq!(c.call(facts).await, see, "{at}");
            let copy = c
                .http("GET", &format!("/boards/{board}/archive"), None)
                .await;
            assert_eq!(copy, see, "{at}");
            // To draw and to rename: its editors.
            let edit = match role {
                Some("editor") => Done,
                Some(_) => Forbidden,
                None => Closed,
            };
            let mut w = Window::connect(&c.s, Some(&c.bob.token), None)
                .await
                .expect("connected");
            w.open(&c.space).await;
            let drawn = w.draw(board, &format!("by bob {at}")).await;
            // A viewer of the workspace edits nothing in it: told so at once,
            // before what it is about.
            let told = |got: Got| match (got, space, role) {
                (Closed, Some("viewer"), None) => Forbidden,
                _ => got,
            };
            assert_eq!(of_call(&drawn), told(edit), "{at}: {drawn}");
            let rename = c.apply(json!({ "op": "rename", "id": board, "name": "План" }));
            assert_eq!(c.call(rename).await, told(edit), "{at}");
            // To say who sees it: its owner, and nobody else.
            let share = match role {
                Some(_) => Forbidden,
                None => Closed,
            };
            for (method, path, body) in [
                (
                    "PUT",
                    format!("people/{}", c.ann.id),
                    json!({ "role": "viewer" }),
                ),
                ("PUT", "everyone".to_owned(), json!({ "role": "viewer" })),
                ("PUT", "link".to_owned(), json!({ "role": "viewer" })),
                ("POST", "link".to_owned(), Value::Null),
                ("POST", "owner".to_owned(), json!({ "account": c.bob.id })),
            ] {
                let path = format!("/boards/{board}/{path}");
                let got = c.http(method, &path, Some(body)).await;
                assert_eq!(got, share, "{at} {method} {path}");
            }
            // The role on the board is none around it.
            let listed = c.bob.get(&c.s, "/boards").await["boards"][0].clone();
            let around = space.and(role).map(|_| "Дело");
            assert_eq!(listed["spaceName"].as_str(), around, "{at}: {listed}");
            if space.is_none() {
                for req in [
                    json!({ "call": "tree" }),
                    json!({ "call": "view", "net": c.root }),
                    json!({ "call": "journal" }),
                ] {
                    assert_eq!(c.call(req.clone()).await, Closed, "{at} {req}");
                }
                let near = json!({ "call": "openDoc", "doc": format!("content/{note}") });
                assert_eq!(c.call(near).await, Closed, "{at}");
                assert_eq!(c.http("GET", "/access", None).await, Closed, "{at}");
            }
        }
    }
    // Only what an editor drew is there.
    let mut w = c.ann.window(&c.s, &c.space).await;
    let drawn = w.drawn(board).await.expect("hers");
    assert_eq!(drawn.len(), 1 + SPACE.len(), "{drawn:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_board_is_brought_by_who_may_make_one_there() {
    // 05 §17 rule 5: an editor of the workspace, whatever they are on the
    // boards that are in it.
    let c = Scene::new().await;
    let mut device = strata_core::Workspace::create(strata_core::MemoryStore::default(), "Свои")
        .expect("a workspace");
    let (id, net) = (strata_model::NodeId::new().to_text(), device.root());
    let make = strata_core::Op::CreateNode {
        id: Some(id.clone()),
        kind: strata_model::NodeKind::Board,
        name: "Принесённая".to_owned(),
        net,
        x: 0.0,
        y: 0.0,
    };
    let label = strata_core::Label::new("t");
    device.apply(&[make], label).expect("a board");
    let zip = device.board_archive(&id).expect("an archive");
    for (space, got) in [
        (None, Closed),
        (Some("viewer"), Forbidden),
        (Some("editor"), Done),
    ] {
        for role in BOARD {
            c.give(space, role).await;
            let id = strata_model::NodeId::new().to_text();
            let path = format!("/api/v1/spaces/{}/boards/{id}", c.space);
            let bring = Request::builder()
                .method("PUT")
                .uri(path)
                .header("x-gexogon", "1")
                .header("authorization", format!("Bearer {}", c.bob.token))
                .body(Body::from(zip.clone()))
                .expect("a request");
            let answer = read(c.s.raw(bring).await).await;
            assert_eq!(of_http(answer), got, "{space:?} {role:?}");
        }
    }
    let boards = c.bob.get(&c.s, "/boards").await;
    let mine = boards["boards"].as_array().expect("a list").iter();
    assert_eq!(mine.filter(|b| b["role"] == "owner").count(), BOARD.len());
    // Over the line neither goes: they are files, by requests of their own.
    let mut w = c.bob.window(&c.s, &c.space).await;
    for req in [
        json!({ "call": "boardArchive", "id": c.board }),
        json!({ "call": "takeBoard", "zip": "" }),
    ] {
        assert_eq!(w.call(req).await["code"], "unsupported");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_board_of_ones_own_is_ones_own_whatever_ones_role() {
    let c = Scene::new().await;
    c.give(Some("editor"), None).await;
    let mut bob = c.bob.window(&c.s, &c.space).await;
    let mine = bob.make(&c.root, "board", "Мой план").await;
    // Not for the workspace's owner, nor the server's administrator.
    let mut ann = c.ann.window(&c.s, &c.space).await;
    assert_eq!(ann.names(&c.root).await, ["Заметка", "План"]);
    assert_eq!(ann.drawn(&mine).await.map_err(|e| of_call(&e)), Err(Closed));
    let share = format!("/spaces/{}/boards/{mine}/everyone", c.space);
    let role = || Some(json!({ "role": "editor" }));
    let hers = c.ann.ask(&c.s, "PUT", &share, role()).await;
    assert_eq!(of_http(hers), Closed);
    // Out of the workspace, he keeps his board: his list opens it.
    c.give(None, None).await;
    let boards = c.bob.get(&c.s, "/boards").await;
    assert_eq!(boards["boards"][0]["name"], "Мой план", "{boards}");
    assert_eq!(boards["boards"][0]["role"], "owner");
    let mut bob = c.bob.window(&c.s, &c.space).await;
    assert_eq!(of_call(&bob.draw(&mine, "still").await), Done);
    c.bob.done(&c.s, "PUT", &share, role()).await;
    assert_eq!(ann.names(&c.root).await, ["Заметка", "Мой план", "План"]);
    assert_eq!(ann.drawn(&mine).await, Ok(vec!["still".to_owned()]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_changeset_of_anothers_is_the_owners_to_revert() {
    let c = Scene::new().await;
    c.give(Some("editor"), None).await;
    let mut bob = c.bob.window(&c.s, &c.space).await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    let rename = |name: &str| json!([{ "op": "rename", "id": c.note, "name": name }]);
    let hers = ann.apply(rename("Анна")).await["changeset"].clone();
    let revert = |id: &Value| json!({ "call": "revertChangeset", "id": id });
    assert_eq!(of_call(&bob.call(revert(&hers)).await), Forbidden);
    let his = bob.apply(rename("Боб")).await["changeset"].clone();
    assert_eq!(of_call(&bob.call(revert(&his)).await), Done);
    assert_eq!(ann.names(&c.root).await, ["Анна", "План"]);
    let his = bob.apply(rename("Боб")).await["changeset"].clone();
    assert_eq!(of_call(&ann.call(revert(&his)).await), Done);
    assert_eq!(ann.names(&c.root).await, ["Анна", "План"]);
    // A node he has made and done nothing in since (05 §16 rule 11).
    let make = json!([{ "op": "createNode", "kind": "note", "name": "Лишняя",
        "net": c.root, "x": 0, "y": 0 }]);
    let his = bob.apply(make).await["changeset"].clone();
    assert_eq!(ann.names(&c.root).await, ["Анна", "Лишняя", "План"]);
    assert_eq!(of_call(&ann.call(revert(&his)).await), Done);
    assert_eq!(ann.names(&c.root).await, ["Анна", "План"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn open_to_all_on_the_server_is_open_to_every_account() {
    let c = Scene::new().await;
    let path = format!("/spaces/{}/boards/{}/everyone", c.space, c.board);
    let set = |role: Value| Some(json!({ "role": role }));
    c.ann
        .done(&c.s, "PUT", &path, set("commenter".into()))
        .await;
    // Not in the workspace, Bob finds the board in his list.
    let boards = c.bob.get(&c.s, "/boards").await;
    let b = &boards["boards"][0];
    assert_eq!(
        [&b["name"], &b["role"], &b["via"], &b["owner"]["login"]],
        ["План", "commenter", "everyone", "ann"]
    );
    // Of two roles the greater (05 §16 rule 3).
    c.give(None, Some("editor")).await;
    let b = c.bob.get(&c.s, "/boards").await["boards"][0].clone();
    assert_eq!([&b["role"], &b["via"]], ["editor", "person"]);
    c.give(None, Some("viewer")).await;
    let b = c.bob.get(&c.s, "/boards").await["boards"][0].clone();
    assert_eq!([&b["role"], &b["via"]], ["commenter", "everyone"]);
    c.ann.done(&c.s, "PUT", &path, set(Value::Null)).await;
    let b = c.bob.get(&c.s, "/boards").await["boards"][0].clone();
    assert_eq!([&b["role"], &b["via"]], ["viewer", "person"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_lets_in_whoever_has_it_till_it_is_replaced() {
    let c = Scene::new().await;
    let path = format!("/spaces/{}/boards/{}/link", c.space, c.board);
    let set = |role: Value| Some(json!({ "role": role }));
    let on = c.ann.done(&c.s, "PUT", &path, set("editor".into())).await;
    let token = on["token"].as_str().expect("a link").to_owned();
    let link = format!("/links/{token}");
    // Known, it is not yet used: the board is not in Bob's list till he comes.
    let what = c.bob.get(&c.s, &link).await;
    assert_eq!([&what["name"], &what["role"]], ["План", "editor"]);
    assert_eq!(c.bob.get(&c.s, "/boards").await["boards"], json!([]));
    let came = c.bob.done(&c.s, "POST", &link, None).await;
    assert_eq!([&came["role"], &came["via"]], ["editor", "link"]);
    let mut bob = c.bob.window(&c.s, &c.space).await;
    assert_eq!(of_call(&bob.draw(&c.board, "by the link").await), Done);
    // He is told who is let in, not the link itself: that is hers to give.
    let access = format!("/spaces/{}/boards/{}/access", c.space, c.board);
    assert_eq!(c.bob.get(&c.s, &access).await["link"]["token"], Value::Null);
    assert_eq!(
        c.ann.get(&c.s, &access).await["link"]["token"],
        token.as_str()
    );

    // With no account one looks, and only looks, at this board.
    let mut guest = Window::connect(&c.s, None, Some(&token)).await.expect("in");
    assert_eq!(guest.welcome["me"], Value::Null);
    let opened = guest.open(&c.space).await;
    assert_eq!(opened["role"], Value::Null);
    assert_eq!(opened["boards"], json!({ (c.board.clone()): "viewer" }));
    let seen = guest.drawn(&c.board).await.expect("open");
    assert!(seen.contains(&"by the link".to_owned()), "{seen:?}");
    assert_eq!(of_call(&guest.draw(&c.board, "guest").await), Forbidden);
    let near = json!({ "call": "tree" });
    assert_eq!(of_call(&guest.call(near).await), Closed);
    assert_eq!(c.s.ask("GET", &link, None).await.1["guest"], true);
    // A copy is an account's to take (☑ Q-11-20).
    let copy = format!("/spaces/{}/boards/{}/archive", c.space, c.board);
    assert_eq!(c.s.ask("GET", &copy, None).await.0, 401);

    // Off and on again it is the same link; a new one lets the old in no more.
    c.ann.done(&c.s, "PUT", &path, set(Value::Null)).await;
    assert_eq!(bob.event("access").await["boards"], json!({}));
    assert_eq!(guest.event("access").await["boards"], json!({}));
    assert_eq!(c.s.ask("GET", &link, None).await.0, 404);
    let on = c.ann.done(&c.s, "PUT", &path, set("viewer".into())).await;
    assert_eq!(on["token"], token.as_str());
    assert_eq!(
        c.bob.get(&c.s, "/boards").await["boards"][0]["role"],
        "viewer"
    );
    let new = c.ann.done(&c.s, "POST", &path, None).await;
    assert_ne!(new["token"], token.as_str());
    assert_eq!(c.bob.get(&c.s, "/boards").await["boards"], json!([]));
    assert_eq!(c.bob.ask(&c.s, "POST", &link, None).await.0, 404);
    let old = Window::connect(&c.s, None, Some(&token)).await.err();
    assert_eq!(old.as_deref(), Some("signed-out"));
}

#[tokio::test(flavor = "multi_thread")]
async fn guests_are_the_administrators_to_turn_away() {
    let s = Server::start().await;
    let admin = s.admin("root").await;
    let ann = s.register("ann").await;
    let space = ann.new_space(&s, "Дело").await;
    let mut w = ann.window(&s, &space).await;
    let root = w.root().await;
    let board = w.make(&root, "board", "План").await;
    let path = format!("/spaces/{space}/boards/{board}/link");
    let role = Some(json!({ "role": "viewer" }));
    let on = ann.done(&s, "PUT", &path, role).await;
    let token = on["token"].as_str().expect("a link");
    let mut guest = Window::connect(&s, None, Some(token)).await.expect("in");
    guest.open(&space).await;
    let off = Some(json!({ "guests": false }));
    admin.done(&s, "PUT", "/admin/settings", off).await;
    // The one who was looking is out at once: access is cleared and the guest
    // socket closes right after flushing the `access` event.
    assert_eq!(guest.event("access").await["boards"], json!({}));
    assert!(guest.next().await.is_none());
    let refused = Window::connect(&s, None, Some(token)).await.err();
    assert_eq!(refused.as_deref(), Some("signed-out"));
    // The link asks them to sign in; with an account it opens as before.
    let link = format!("/links/{token}");
    let (status, v) = s.ask("GET", &link, None).await;
    assert_eq!((status.as_u16(), &v["error"]), (401, &json!("signed-out")));
    let bob = s.register("bob").await;
    assert_eq!(bob.done(&s, "POST", &link, None).await["role"], "viewer");
}

#[tokio::test(flavor = "multi_thread")]
async fn access_is_outside_undo_and_the_history() {
    // 05 §16 п. 7: who may what is no change of the workspace.
    let c = Scene::new().await;
    c.give(None, Some("editor")).await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    ann.apply(json!([{ "op": "rename", "id": c.board, "name": "План 2" }]))
        .await;
    let journal = json!({ "call": "journal", "limit": 50 });
    let before = ann.call(journal.clone()).await;
    c.give(None, Some("commenter")).await;
    assert_eq!(
        ann.call(journal).await,
        before,
        "nothing of it in the history"
    );
    let undone = ann.call(json!({ "call": "undo" })).await;
    assert_eq!(undone["type"], "reverted", "{undone}");
    let boards = c.bob.get(&c.s, "/boards").await;
    assert_eq!(
        (&boards["boards"][0]["name"], &boards["boards"][0]["role"]),
        (&json!("План"), &json!("commenter"))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_board_leaves_ones_list_when_one_leaves_it() {
    let c = Scene::new().await;
    c.give(None, Some("editor")).await;
    let people = format!("/spaces/{}/boards/{}/people", c.space, c.board);
    let mine = format!("{people}/{}", c.bob.id);
    c.bob.done(&c.s, "DELETE", &mine, None).await;
    assert_eq!(c.bob.get(&c.s, "/boards").await["boards"], json!([]));
    assert_eq!(
        of_http(c.bob.ask(&c.s, "DELETE", &mine, None).await),
        Closed
    );
    // Its owner does not leave it with nobody.
    let hers = format!("{people}/{}", c.ann.id);
    assert_eq!(
        of_http(c.ann.ask(&c.s, "DELETE", &hers, None).await),
        Forbidden
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_board_and_a_workspace_pass_to_another_owner() {
    let c = Scene::new().await;
    c.give(Some("editor"), None).await;
    let to = |p: &Person| Some(json!({ "account": p.id }));
    let path = format!("/spaces/{}/boards/{}/owner", c.space, c.board);
    c.ann.done(&c.s, "POST", &path, to(&c.bob)).await;
    // Who had it stays as an editor.
    assert_eq!(
        c.ann.get(&c.s, "/boards").await["boards"][0]["role"],
        "editor"
    );
    assert_eq!(
        c.bob.get(&c.s, "/boards").await["boards"][0]["role"],
        "owner"
    );
    let space = format!("/spaces/{}", c.space);
    c.ann
        .done(&c.s, "POST", &format!("{space}/owner"), to(&c.bob))
        .await;
    assert_eq!(c.ann.get(&c.s, &space).await["role"], "editor");
    assert_eq!(c.bob.get(&c.s, &space).await["role"], "owner");
}

/// Ann's board with a link of its own, in a server someone else runs.
async fn a_linked_board() -> (Server, Person, Person, String) {
    let s = Server::start().await;
    let admin = s.admin("root").await;
    let ann = s.register("ann").await;
    let space = ann.new_space(&s, "Дело").await;
    let mut w = ann.window(&s, &space).await;
    let root = w.root().await;
    let board = w.make(&root, "board", "План").await;
    let path = format!("/spaces/{space}/boards/{board}/link");
    let role = Some(json!({ "role": "viewer" }));
    let on = ann.done(&s, "PUT", &path, role).await;
    let token = on["token"].as_str().expect("a link").to_owned();
    (s, admin, ann, token)
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_turned_off_lets_nobody_in_by_its_links() {
    let (s, admin, ann, token) = a_linked_board().await;
    let space = ann.get(&s, "/spaces").await["spaces"][0]["id"].clone();
    let space = space.as_str().expect("a workspace");
    let mut inside = Window::connect(&s, None, Some(&token)).await.expect("in");
    let opened = inside.open(space).await["boards"].clone();
    assert_ne!(opened, json!({}));
    let link = format!("/links/{token}");
    let account = format!("/admin/accounts/{}", ann.id);
    let turn = |off: bool| Some(json!({ "disabled": off }));
    assert_eq!(s.ask("GET", &link, None).await.0, 200);
    admin.done(&s, "PATCH", &account, turn(true)).await;
    // The one who was looking is out at once.
    assert_eq!(inside.event("access").await["boards"], json!({}));
    assert_eq!(s.ask("GET", &link, None).await.0, 404);
    let refused = Window::connect(&s, None, Some(&token)).await.err();
    assert_eq!(refused.as_deref(), Some("signed-out"));
    admin.done(&s, "PATCH", &account, turn(false)).await;
    assert_eq!(s.ask("GET", &link, None).await.0, 200, "back with it");
}

#[tokio::test(flavor = "multi_thread")]
async fn one_guest_does_not_take_all_the_room() {
    let (s, _, ann, token) = a_linked_board().await;
    let mut kept = Vec::new();
    for n in 0..50 {
        let client = format!("window-{n:04}");
        let w = Window::connect_as(&s, None, Some(&token), &client).await;
        kept.push(w.expect("there is room"));
    }
    let more = Window::connect_as(&s, None, Some(&token), "window-more").await;
    assert_eq!(more.err().as_deref(), Some("signed-out"));
    // The people of the server have their own.
    Window::connect(&s, Some(&ann.token), None)
        .await
        .expect("in");
    kept.pop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_disabled_owners_board_link_closes_for_visited_accounts_too() {
    // N2: disabling a board owner revokes `Via::Link` access for signed-in
    // accounts who previously opened the link, and restores it on re-enable.
    let (s, admin, ann, token) = a_linked_board().await;
    let bob = s.register("bob").await;
    let opened = bob.done(&s, "POST", &format!("/links/{token}"), None).await;
    let space = opened["space"].as_str().expect("space").to_owned();
    let board = opened["id"].as_str().expect("board").to_owned();

    assert_eq!(
        bob.get(&s, "/boards").await["boards"]
            .as_array()
            .map(Vec::len),
        Some(1)
    );
    let mut w = Window::connect(&s, Some(&bob.token), None)
        .await
        .expect("in");
    assert!(w.open(&space).await["boards"][&board].is_string());

    let account = format!("/admin/accounts/{}", ann.id);
    admin
        .done(&s, "PATCH", &account, Some(json!({ "disabled": true })))
        .await;
    assert_eq!(w.event("access").await["boards"], json!({}));
    assert_eq!(bob.get(&s, "/boards").await["boards"], json!([]));

    admin
        .done(&s, "PATCH", &account, Some(json!({ "disabled": false })))
        .await;
    assert_eq!(
        bob.get(&s, "/boards").await["boards"]
            .as_array()
            .map(Vec::len),
        Some(1)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn invalid_view_requests_are_rejected_without_failing_valid_views() {
    // N5: malformed / nonexistent `View` targets return error without breaking
    // subsequent valid views or polluting cache with invalid keys.
    let c = Scene::new().await;
    c.give(Some("viewer"), None).await;
    let mut w = c.window().await.expect("viewer window");
    for i in 0..8 {
        let bogus = format!("not-a-node-id-{i}-{}", "x".repeat(4096));
        let ans = w.call(json!({ "call": "view", "net": bogus })).await;
        assert_eq!(ans["type"], "error");
    }
    let ok = w.call(json!({ "call": "view", "net": c.root })).await;
    assert_eq!(ok["type"], "view");
}
