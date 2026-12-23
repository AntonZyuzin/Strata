//! Several people in one workspace at once (ADR-0018): what one does the
//! others hear, each undoes their own, an answer lost on the way is asked
//! for again — over real sockets.

mod common;

use common::{Person, Server, Window};
use serde_json::{Value, json};

struct Scene {
    s: Server,
    ann: Person,
    bob: Person,
    space: String,
    root: String,
}

/// Ann's workspace with Bob in it as an editor.
async fn scene() -> Scene {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    let space = ann.new_space(&s, "Дело").await;
    let path = format!("/spaces/{space}/members/{}", bob.id);
    let role = Some(json!({ "role": "editor" }));
    ann.done(&s, "PUT", &path, role).await;
    let root = ann.window(&s, &space).await.root().await;
    Scene {
        s,
        ann,
        bob,
        space,
        root,
    }
}

fn changes(told: &[Value]) -> Vec<&Value> {
    told.iter().filter(|v| v["t"] == "changed").collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn what_one_does_the_other_hears_and_reads() {
    let c = scene().await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    let mut bob = c.bob.window(&c.s, &c.space).await;
    bob.told().await;
    ann.told().await;
    let note = ann.make(&c.root, "note", "Заметка").await;
    let heard = bob.event("changed").await;
    assert_eq!(heard["by"], c.ann.id.as_str());
    assert_eq!(heard["graph"], true);
    assert_eq!(bob.names(&c.root).await, ["Заметка"]);
    // The window that did it is not told of it: it knows.
    assert_eq!(changes(&ann.told().await), Vec::<&Value>::new());
    let rename = json!([{ "op": "rename", "id": note, "name": "Наша" }]);
    bob.apply(rename).await;
    ann.event("changed").await;
    assert_eq!(ann.names(&c.root).await, ["Наша"]);
    // The author is written down for each.
    let journal = ann.call(json!({ "call": "journal" })).await;
    let authors: Vec<&str> = journal["journal"]["entries"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|e| e["label"]["key"] == "t")
        .filter_map(|e| e["author"].as_str())
        .collect();
    assert_eq!(authors, [c.bob.id.as_str(), c.ann.id.as_str()], "{journal}");
}

#[tokio::test(flavor = "multi_thread")]
async fn two_draw_on_one_board_and_both_drawings_stay() {
    let c = scene().await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    let board = ann.make(&c.root, "board", "План").await;
    let path = format!("/spaces/{}/boards/{board}/people/{}", c.space, c.bob.id);
    let role = Some(json!({ "role": "editor" }));
    c.ann.done(&c.s, "PUT", &path, role).await;
    let mut bob = c.bob.window(&c.s, &c.space).await;
    ann.told().await;
    let doc = format!("content/{board}");
    // At the same moment.
    let (a, b) = tokio::join!(ann.draw(&board, "hers"), bob.draw(&board, "his"));
    assert_eq!([&a["type"], &b["type"]], ["pushed", "pushed"]);
    let heard = ann.event("changed").await;
    assert_eq!(heard["docs"], json!([doc]), "{heard}");
    let both = Ok(vec!["hers".to_owned(), "his".to_owned()]);
    assert_eq!(ann.drawn(&board).await, both);
    assert_eq!(bob.drawn(&board).await, both);
}

#[tokio::test(flavor = "multi_thread")]
async fn each_window_undoes_its_own() {
    let c = scene().await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    let mut bob = c.bob.window(&c.s, &c.space).await;
    ann.make(&c.root, "note", "Анна").await;
    bob.make(&c.root, "note", "Боб").await;
    // The last step is Bob's; Ann's undo takes back hers.
    let undone = ann.call(json!({ "call": "undo" })).await;
    assert_eq!(undone["type"], "reverted", "{undone}");
    assert_eq!(bob.names(&c.root).await, ["Боб"]);
    let more = ann.call(json!({ "call": "undo" })).await;
    assert_eq!(more["report"], Value::Null, "nothing more of hers");
    // Another window of the same person has an undo of its own.
    let mut second = c.bob.window(&c.s, &c.space).await;
    let none = second.call(json!({ "call": "undo" })).await;
    assert_eq!(none["report"], Value::Null);
    bob.call(json!({ "call": "undo" })).await;
    assert_eq!(ann.names(&c.root).await, Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread")]
async fn undo_takes_no_ones_work_away() {
    // ADR-0018 п. 4: the board was Ann's step, what is on it is Bob's.
    let c = scene().await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    let mut bob = c.bob.window(&c.s, &c.space).await;
    let role = Some(json!({ "role": "editor" }));
    let share = async |board: &str| {
        let path = format!("/spaces/{}/boards/{board}/people/{}", c.space, c.bob.id);
        c.ann.done(&c.s, "PUT", &path, role.clone()).await;
    };
    let drawn = ann.make(&c.root, "board", "С рисунком").await;
    share(&drawn).await;
    bob.draw(&drawn, "his").await;
    let refused = ann.call(json!({ "call": "undo" })).await;
    assert_eq!(refused["code"], "depends", "{refused}");
    assert_eq!(bob.drawn(&drawn).await, Ok(vec!["his".to_owned()]));

    let talked = ann.make(&c.root, "board", "С разговором").await;
    share(&talked).await;
    let begun = bob
        .call(json!({
            "call": "startThread", "canvas": talked, "at": { "x": 1.0, "y": 2.0 }, "text": "Вот",
        }))
        .await;
    assert_ne!(begun["type"], "error", "{begun}");
    let refused = ann.call(json!({ "call": "undo" })).await;
    assert_eq!(refused["code"], "depends", "{refused}");

    // Nobody but her in it: hers to take back.
    let own = ann.make(&c.root, "board", "Своя").await;
    ann.draw(&own, "hers").await;
    let undone = ann.call(json!({ "call": "undo" })).await;
    assert_eq!(undone["type"], "reverted", "{undone}");
    let mut left = ann.names(&c.root).await;
    left.sort();
    assert_eq!(left, ["С разговором", "С рисунком"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_member_is_named_as_their_account_is() {
    // 05 §10: Bob edits the workspace, not who Ann is.
    let c = scene().await;
    let mut bob = c.bob.window(&c.s, &c.space).await;
    let name = |id: &str| {
        json!({
            "call": "apply", "label": { "key": "t" },
            "ops": [{ "op": "renamePerson", "id": id, "name": "Чужое имя" }],
        })
    };
    for id in [&c.ann.id, &c.bob.id] {
        assert_eq!(bob.call(name(id)).await["code"], "forbidden");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_ended_from_outside_closes_its_windows() {
    // `strata admin reset-password` is a process of its own (11 §4.2).
    let s = Server::start_with(|c| c.session_look = std::time::Duration::ZERO).await;
    let ann = s.admin("ann").await;
    let space = ann.new_space(&s, "Дело").await;
    let mut w = ann.window(&s, &space).await;
    w.root().await;
    rusqlite::Connection::open(s.data.join("server.sqlite"))
        .and_then(|db| db.execute("DELETE FROM sessions", []))
        .expect("the sessions end");
    w.say(json!({ "t": "ping" })).await;
    w.ended().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_write_asked_again_is_done_once() {
    // ADR-0018 п. 6: the answer was lost with the connection.
    let c = scene().await;
    let client = "window-of-ann";
    let token = Some(c.ann.token.as_str());
    let connect = || Window::connect_as(&c.s, token, None, client);
    let mut w = connect().await.expect("in");
    w.open(&c.space).await;
    let make = json!({
        "call": "apply", "label": { "key": "t" }, "ops": [{
            "op": "createNode", "kind": "note", "name": "Одна", "net": c.root, "x": 0, "y": 0,
        }],
    });
    let first = w.call_as(7, make.clone()).await;
    let mut again = connect().await.expect("in");
    // One window has one connection: the old one ends.
    w.ended().await;
    assert_eq!(again.welcome["epoch"], w.welcome["epoch"]);
    again.open(&c.space).await;
    assert_eq!(again.call_as(7, make.clone()).await, first);
    assert_eq!(again.names(&c.root).await, ["Одна"]);
    // Its undo came back with it too.
    let undone = again.call_as(8, json!({ "call": "undo" })).await;
    assert_eq!(undone["type"], "reverted");
    assert_eq!(again.names(&c.root).await, Vec::<String>::new());
    // The number is the window's own: another's 7 is another call.
    let mut other = c.ann.window(&c.s, &c.space).await;
    other.call_as(7, make).await;
    assert_eq!(other.names(&c.root).await, ["Одна"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_closed_board_is_not_heard_of() {
    let c = scene().await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    let mut bob = c.bob.window(&c.s, &c.space).await;
    bob.told().await;
    let board = ann.make(&c.root, "board", "Тайна").await;
    ann.draw(&board, "hers").await;
    let rename = json!([{ "op": "rename", "id": board, "name": "Тайна 2" }]);
    ann.apply(rename).await;
    let told = bob.told().await;
    assert_eq!(told, Vec::<Value>::new(), "not even that something changed");
    // Shared, it is there at once; closed again, gone at once.
    let path = format!("/spaces/{}/boards/{board}/people/{}", c.space, c.bob.id);
    let role = Some(json!({ "role": "viewer" }));
    c.ann.done(&c.s, "PUT", &path, role).await;
    let access = bob.event("access").await;
    assert_eq!(access["role"], "editor");
    assert_eq!(access["boards"], json!({ (board.clone()): "viewer" }));
    bob.event("changed").await;
    bob.event("lists").await;
    assert_eq!(bob.names(&c.root).await, ["Тайна 2"]);
    c.ann.done(&c.s, "DELETE", &path, None).await;
    assert_eq!(bob.event("access").await["boards"], json!({}));
    assert_eq!(bob.names(&c.root).await, Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread")]
async fn one_taken_out_is_out_at_once() {
    let c = scene().await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    let mut bob = c.bob.window(&c.s, &c.space).await;
    let here = |who: &[&Person]| {
        let mut ids: Vec<&str> = who.iter().map(|p| p.id.as_str()).collect();
        ids.sort_unstable();
        json!(ids)
    };
    let mut last = Value::Null;
    for v in ann.told().await {
        if v["t"] == "here" {
            last = v["people"].clone();
        }
    }
    assert_eq!(last, here(&[&c.ann, &c.bob]));
    let path = format!("/spaces/{}/members/{}", c.space, c.bob.id);
    c.ann.done(&c.s, "DELETE", &path, None).await;
    let access = bob.event("access").await;
    assert_eq!(
        (&access["role"], &access["boards"]),
        (&Value::Null, &json!({}))
    );
    assert_eq!(ann.event("here").await["people"], here(&[&c.ann]));
    bob.told().await;
    // What goes on there he hears no more, and his call is refused.
    ann.make(&c.root, "note", "Без Боба").await;
    assert_eq!(bob.told().await, Vec::<Value>::new());
    let refused = bob.call(json!({ "call": "view", "net": c.root })).await;
    assert_eq!(refused["code"], "closed");
    // Not told what there is: the same words as for no workspace at all.
    let there = bob.open(&c.space).await["error"].clone();
    let nowhere = bob.open("01MAFW79Z5E18T7NJFM1KRKSG8").await["error"].clone();
    assert_eq!([there, nowhere], ["closed", "closed"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn everyone_in_a_workspace_is_a_person_of_it() {
    // 05 §10: tasks are given to people; a member is one, named as they are.
    let c = scene().await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    let names = |v: Value| {
        let mut names: Vec<String> = v["people"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| p["name"].as_str().map(str::to_owned))
            .collect();
        names.sort();
        names
    };
    let people = json!({ "call": "people" });
    // Bob has not come yet: he may be given a task already.
    assert_eq!(names(ann.call(people.clone()).await), ["ann", "bob"]);
    let name = Some(json!({ "name": "Борис" }));
    c.bob.done(&c.s, "PATCH", "/me", name).await;
    assert_eq!(names(ann.call(people).await), ["ann", "Борис"]);
    // None of this is a step of anyone's to undo.
    let undone = ann.call(json!({ "call": "undo" })).await;
    assert_eq!(undone["report"], Value::Null);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_workspace_survives_the_server_started_again() {
    let mut c = scene().await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    let board = ann.make(&c.root, "board", "План").await;
    ann.draw(&board, "hers").await;
    let epoch = ann.welcome["epoch"].clone();
    c.s.stop().await;
    ann.ended().await;
    let config = strata_server::Config::new(c.s.data.clone());
    // The old one is done with the folder: its lock is off.
    let again = Server::run(config).await;
    let mut ann = c.ann.window(&again, &c.space).await;
    assert_ne!(
        ann.welcome["epoch"], epoch,
        "answers are not asked of another run"
    );
    assert_eq!(ann.names(&c.root).await, ["План"]);
    assert_eq!(ann.drawn(&board).await, Ok(vec!["hers".to_owned()]));
    let mut bob = c.bob.window(&again, &c.space).await;
    assert_eq!(bob.names(&c.root).await, Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_the_server_does_not_know_is_an_answer() {
    let c = scene().await;
    let mut ann = c.ann.window(&c.s, &c.space).await;
    let unknown = ann.call(json!({ "call": "fly" })).await;
    assert_eq!(unknown["type"], "error");
    // An import writes for minutes: a workspace comes here whole (11 §7.3).
    let import = json!({ "call": "importStep" });
    assert_eq!(ann.call(import).await["code"], "unsupported");
    assert_eq!(ann.root().await, c.root);
    // Not a message at all: not our client.
    ann.say(json!("?")).await;
    ann.ended().await;
}
