//! The workspaces on the server (11 §7.3, §9): made, published, taken home,
//! deleted and brought back, handed over.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{Person, Server, read};
use serde_json::{Value, json};
use strata_core::{Label, MemoryStore, Op, Workspace, archive};
use strata_model::{NodeId, NodeKind, WorkspaceId};

/// Bytes sent and bytes got back.
async fn bytes(
    s: &Server,
    who: &Person,
    method: &str,
    path: &str,
    body: Vec<u8>,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let r = Request::builder()
        .method(method)
        .uri(format!("/api/v1{path}"))
        .header("x-gexogon", "1")
        .header(header::AUTHORIZATION, format!("Bearer {}", who.token))
        .body(Body::from(body))
        .expect("a request");
    let r = s.raw(r).await;
    let (parts, body) = r.into_parts();
    let body = axum::body::to_bytes(body, usize::MAX)
        .await
        .expect("a body");
    (parts.status, parts.headers, body.to_vec())
}

fn error(body: &[u8]) -> Value {
    serde_json::from_slice::<Value>(body).expect("JSON")["error"].clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_workspace_goes_home_whole_and_comes_back() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    let space = ann.new_space(&s, "Дело").await;
    let mut w = ann.window(&s, &space).await;
    let root = w.root().await;
    let board = w.make(&root, "board", "План").await;
    w.draw(&board, "hers").await;
    let archive = format!("/spaces/{space}/archive");
    let (status, _, zip) = bytes(&s, &ann, "GET", &archive, vec![]).await;
    assert_eq!(status, 200);
    // «Опубликовать на сервер»: Bob's own copy, the board his.
    let (status, _, v) = bytes(&s, &bob, "POST", "/spaces/import", zip).await;
    let v: Value = serde_json::from_slice(&v).expect("JSON");
    assert_eq!(status, 200, "{v}");
    assert_eq!([&v["name"], &v["role"]], ["Дело", "owner"]);
    let copy = v["id"].as_str().expect("an id");
    assert_ne!(copy, space, "the server has that one already");
    let mut b = bob.window(&s, copy).await;
    let root = b.root().await;
    assert_eq!(b.names(&root).await, ["План"]);
    let boards = bob.get(&s, "/boards").await;
    assert_eq!(boards["boards"][0]["role"], "owner", "{boards}");
    // Ann, who drew it, has hers where it was, and none of his.
    let boards = ann.get(&s, "/boards").await;
    let boards = boards["boards"].as_array().expect("a list");
    assert_eq!(boards.len(), 1);
    assert_eq!(boards[0]["space"], space.as_str());
    let (status, _, e) = bytes(&s, &bob, "POST", "/spaces/import", b"no zip".to_vec()).await;
    let e: Value = serde_json::from_slice(&e).expect("JSON");
    assert_eq!((status.as_u16(), &e["error"]), (422, &json!("not-archive")));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_address_of_no_file_is_not_the_servers_trouble() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let space = ann.new_space(&s, "Дело").await;
    let none = "0".repeat(64);
    for sha in ["zz", "..%2F..%2Fserver.sqlite", none.as_str()] {
        let path = format!("/spaces/{space}/assets/{sha}");
        let (status, body) = ann.ask(&s, "GET", &path, None).await;
        assert_eq!(
            (status.as_u16(), &body["error"]),
            (404, &json!("no-such")),
            "{sha}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_archive_does_not_carry_boards_closed_to_who_asks() {
    let s = Server::start().await;
    let admin = s.admin("root").await;
    let ann = s.register("ann").await;
    let bob = s.register("bob").await;
    let space = ann.new_space(&s, "Дело").await;
    let member = format!("/spaces/{space}/members/{}", bob.id);
    let role = Some(json!({ "role": "editor" }));
    ann.done(&s, "PUT", &member, role).await;
    let mut w = bob.window(&s, &space).await;
    let root = w.root().await;
    let board = w.make(&root, "board", "Моё").await;
    let archive = format!("/spaces/{space}/archive");
    // Not the workspace's owner either; Bob sees all there is.
    let (status, _, e) = bytes(&s, &ann, "GET", &archive, vec![]).await;
    assert_eq!((status.as_u16(), error(&e)), (409, json!("others-boards")));
    assert_eq!(bytes(&s, &bob, "GET", &archive, vec![]).await.0, 200);
    // Whose disk it is may copy it anyhow.
    assert_eq!(bytes(&s, &admin, "GET", &archive, vec![]).await.0, 200);
    let share = format!("/spaces/{space}/boards/{board}/everyone");
    let role = Some(json!({ "role": "viewer" }));
    bob.done(&s, "PUT", &share, role).await;
    assert_eq!(bytes(&s, &ann, "GET", &archive, vec![]).await.0, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_is_kept_and_given_to_who_sees_its_node() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    let space = ann.new_space(&s, "Дело").await;
    let files = format!("/spaces/{space}/assets");
    let page = b"<script>alert(1)</script>".to_vec();
    let (status, _, v) = bytes(&s, &ann, "POST", &files, page.clone()).await;
    assert_eq!(status, 200);
    let v: Value = serde_json::from_slice(&v).expect("JSON");
    let sha = v["sha"].as_str().expect("its hash");
    let mut w = ann.window(&s, &space).await;
    let root = w.root().await;
    let node = w.make(&root, "asset", "Файл").await;
    let set = json!([{ "op": "setAttr", "id": node, "key": "asset", "value": sha }]);
    let set = w.apply(set).await;
    assert_eq!(set["type"], "applied", "{set}");
    let at = format!("{files}/{sha}");
    let (status, headers, got) = bytes(&s, &ann, "GET", &at, vec![]).await;
    assert_eq!((status.as_u16(), got), (200, page));
    // 11 §8.7: it is a file, never a page of this site.
    assert_eq!(headers[header::CONTENT_DISPOSITION], "attachment");
    assert!(
        headers[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .is_ok_and(|p| p.starts_with("sandbox"))
    );
    assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert_eq!(bytes(&s, &bob, "GET", &at, vec![]).await.0, 404);
    assert_eq!(bytes(&s, &bob, "POST", &files, vec![1]).await.0, 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_deleted_workspace_is_the_administrators_to_bring_back() {
    let s = Server::start().await;
    let admin = s.admin("root").await;
    let ann = s.register("ann").await;
    let space = ann.new_space(&s, "Дело").await;
    let mut w = ann.window(&s, &space).await;
    let root = w.root().await;
    w.make(&root, "board", "План").await;
    w.told().await;
    let path = format!("/spaces/{space}");
    ann.done(&s, "DELETE", &path, None).await;
    // An open window is out, the lists are without it.
    let access = w.event("access").await;
    assert_eq!(access["role"], Value::Null);
    assert_eq!(ann.get(&s, "/spaces").await["spaces"], json!([]));
    assert_eq!(ann.get(&s, "/boards").await["boards"], json!([]));
    assert_eq!(w.open(&space).await["error"], "closed");
    let listed = admin.get(&s, "/admin/spaces").await;
    let row = &listed["spaces"][0];
    assert!(
        row["deletedAt"].is_i64() && row["size"].as_u64() > Some(0),
        "{row}"
    );
    assert_eq!(row["owner"]["login"], "ann");
    let back = format!("/admin/spaces/{space}/restore");
    assert_eq!(ann.ask(&s, "POST", &back, None).await.0, 403);
    admin.done(&s, "POST", &back, None).await;
    let mut w = ann.window(&s, &space).await;
    assert_eq!(w.names(&root).await, ["План"]);
    assert_eq!(ann.get(&s, "/boards").await["boards"][0]["name"], "План");
    // Once back, there is nothing more to bring back.
    assert_eq!(admin.ask(&s, "POST", &back, None).await.0, 404);
    // Past its thirty days it goes for good.
    ann.done(&s, "DELETE", &path, None).await;
    let kept = s.data.join("deleted").join(&space);
    assert!(kept.is_dir());
}

#[tokio::test(flavor = "multi_thread")]
async fn what_someone_gone_owned_passes_to_another() {
    let s = Server::start().await;
    let admin = s.admin("root").await;
    let ann = s.register("ann").await;
    let bob = s.register("bob").await;
    let cat = s.register("cat").await;
    let hers = ann.new_space(&s, "Анны").await;
    let his = bob.new_space(&s, "Боба").await;
    let member = format!("/spaces/{his}/members/{}", ann.id);
    let role = Some(json!({ "role": "editor" }));
    bob.done(&s, "PUT", &member, role).await;
    let mut w = ann.window(&s, &his).await;
    let root = w.root().await;
    w.make(&root, "board", "Её доска").await;
    let off = Some(json!({ "disabled": true }));
    let account = format!("/admin/accounts/{}", ann.id);
    let v = admin.done(&s, "PATCH", &account, off).await;
    assert_eq!(v["owns"], 2, "a workspace and a board: {v}");
    let to = Some(json!({ "account": cat.id }));
    let v = admin
        .done(&s, "POST", &format!("{account}/hand-over"), to)
        .await;
    assert_eq!(v, json!({ "spaces": 1, "boards": 1 }));
    let spaces = cat.get(&s, "/spaces").await;
    assert_eq!(spaces["spaces"][0]["id"], hers.as_str());
    let boards = cat.get(&s, "/boards").await;
    assert_eq!(boards["boards"][0]["name"], "Её доска", "{boards}");
    assert_eq!(boards["boards"][0]["role"], "owner");
}

#[tokio::test(flavor = "multi_thread")]
async fn who_makes_workspaces_is_a_setting() {
    let s = Server::start().await;
    let admin = s.admin("root").await;
    let ann = s.register("ann").await;
    let name = || Some(json!({ "name": "Дело" }));
    ann.done(&s, "POST", "/spaces", name()).await;
    let only = Some(json!({ "creators": "admins" }));
    admin.done(&s, "PUT", "/admin/settings", only).await;
    assert_eq!(ann.get(&s, "/me").await["mayCreate"], false);
    assert_eq!(ann.ask(&s, "POST", "/spaces", name()).await.0, 403);
    assert_eq!(
        bytes(&s, &ann, "POST", "/spaces/import", vec![]).await.0,
        403
    );
    admin.done(&s, "POST", "/spaces", name()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_picture_of_a_card_is_ones_own() {
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    let space = ann.new_space(&s, "Дело").await;
    let everyone = Some(json!({ "role": "viewer" }));
    ann.done(&s, "PUT", &format!("/spaces/{space}/everyone"), everyone)
        .await;
    let path = format!("/spaces/{space}/preview");
    let png = b"\x89PNG\r\n\x1a\nhers".to_vec();
    assert_eq!(bytes(&s, &ann, "PUT", &path, png.clone()).await.0, 200);
    assert_eq!(bytes(&s, &ann, "GET", &path, vec![]).await.2, png);
    // What she sees there is not for him, even by its picture.
    let (code, _, none) = bytes(&s, &bob, "GET", &path, vec![]).await;
    assert_eq!((code.as_u16(), none.len()), (204, 0));
    let page = b"<svg onload=alert(1)>".to_vec();
    assert_eq!(bytes(&s, &ann, "PUT", &path, page).await.0, 422);
}

#[tokio::test]
async fn the_web_client_is_one_page_for_every_address_of_its() {
    let web = std::env::temp_dir().join(format!(
        "strata-web-{}",
        strata_model::NodeId::new().to_text()
    ));
    std::fs::create_dir_all(web.join("assets")).expect("a folder");
    std::fs::write(web.join("index.html"), "<html><head></head></html>").expect("a page");
    std::fs::write(web.join("assets/app-1a2b.js"), "1").expect("a script");
    let s = Server::start_with(|c| c.web = Some(web.clone())).await;
    let get = |path: &str| {
        let r = Request::get(path)
            .header(header::HOST, "10.0.0.5:8080")
            .body(Body::empty())
            .expect("a request");
        s.raw(r)
    };
    for path in ["/", "/w/01ABC", "/w/01ABC/n/01DEF", "/b/a-link"] {
        let r = get(path).await;
        let policy = r.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .expect("text")
            .to_owned();
        assert!(policy.contains("ws://10.0.0.5:8080"), "{policy}");
        // The address with a link's token is not told to other sites.
        assert_eq!(r.headers()[header::REFERRER_POLICY], "no-referrer");
        assert_eq!(r.headers()[header::CACHE_CONTROL], "no-cache");
        let (status, page) = read(r).await;
        assert_eq!(status, 200, "{path}");
        assert!(page.as_str().is_some_and(|p| p.contains("gexogon-server")));
    }
    let script = get("/assets/app-1a2b.js").await;
    let kept = script.headers()[header::CACHE_CONTROL]
        .to_str()
        .expect("text");
    assert!(kept.contains("immutable"));
    // Packed beforehand, as in the image, it goes out as it is.
    std::fs::write(web.join("assets/app-1a2b.js.gz"), "packed").expect("a packed script");
    let r = Request::get("/assets/app-1a2b.js")
        .header(header::ACCEPT_ENCODING, "gzip")
        .body(Body::empty())
        .expect("a request");
    let packed = s.raw(r).await;
    assert_eq!(packed.headers()[header::CONTENT_ENCODING], "gzip");
    let body = axum::body::to_bytes(packed.into_body(), 100).await;
    assert_eq!(body.expect("a body"), "packed");
    assert_eq!(get("/assets/none.js").await.status(), 404);
    assert_eq!(get("/../server.sqlite").await.status(), 404);
    // Under the API an address there is not is the API's answer, not the page.
    let (status, v) = s.ask("GET", "/nothing", None).await;
    assert_eq!((status.as_u16(), &v["error"]), (404, &json!("no-such")));
    let _ = std::fs::remove_dir_all(web);
}

/// A device's workspace with a board that has `text` in its drawing.
struct Device {
    w: Workspace<MemoryStore>,
    board: String,
}

impl Device {
    fn new(name: &str) -> Self {
        let mut w = Workspace::create(MemoryStore::default(), "Компьютер").expect("a workspace");
        let board = NodeId::new().to_text();
        let make = Op::CreateNode {
            id: Some(board.clone()),
            kind: NodeKind::Board,
            name: name.to_owned(),
            net: w.root(),
            x: 0.0,
            y: 0.0,
        };
        w.apply(&[make], Label::new("t")).expect("a board");
        let mut d = Self { w, board };
        d.draw("дома", "нарисовано");
        d
    }

    fn draw(&mut self, what: &str, text: &str) {
        let doc = loro::LoroDoc::new();
        let elements = doc.get_map("elements");
        elements.insert(what, text).expect("drawn");
        doc.commit();
        let update = doc.export(loro::ExportMode::all_updates()).expect("export");
        self.w
            .doc_push(&format!("content/{}", self.board), &update)
            .expect("pushed");
    }

    fn zip(&mut self) -> Vec<u8> {
        self.w.board_archive(&self.board).expect("an archive")
    }
}

async fn bring(s: &Server, who: &Person, at: &str, zip: Vec<u8>) -> (u16, Value) {
    let (status, _, v) = bytes(s, who, "PUT", at, zip).await;
    (status.as_u16(), serde_json::from_slice(&v).expect("JSON"))
}

#[tokio::test(flavor = "multi_thread")]
async fn a_board_comes_from_a_device_once_and_is_its_bringers() {
    // 05 §17 rules 2, 3 and 5, 11 §7.3.
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    let space = ann.new_space(&s, "Дело").await;
    let member = format!("/spaces/{space}/members/{}", bob.id);
    let role = Some(json!({ "role": "editor" }));
    ann.done(&s, "PUT", &member, role).await;
    let mut hers = ann.window(&s, &space).await;
    let mut his = bob.window(&s, &space).await;
    let root = hers.root().await;
    let mut device = Device::new("Эскиз");
    let id = NodeId::new().to_text();
    let at = format!("/spaces/{space}/boards/{id}");
    hers.told().await;
    his.told().await;
    let done = bring(&s, &ann, &at, device.zip()).await;
    assert_eq!(done, (200, json!({ "again": false })));
    // Her open window shows it, with her role on it; Bob is told nothing of
    // it, in a window or in a list.
    let told = hers.told().await;
    let access = told.iter().find(|e| e["t"] == "access").expect("her role");
    assert_eq!(access["boards"][&id], "owner", "{access}");
    assert!(
        told.iter()
            .any(|e| e["t"] == "changed" && e["graph"] == true)
    );
    assert_eq!(hers.names(&root).await, ["Эскиз"]);
    assert_eq!(hers.drawn(&id).await, Ok(vec!["дома".to_owned()]));
    let told = json!(his.told().await).to_string();
    assert!(!told.contains(&id) && !told.contains("Эскиз"), "{told}");
    assert!(his.names(&root).await.is_empty());
    assert_eq!(bob.get(&s, "/boards").await["boards"], json!([]));
    let row = ann.get(&s, "/boards").await["boards"][0].clone();
    assert_eq!(
        [&row["id"], &row["name"], &row["role"]],
        [id.as_str(), "Эскиз", "owner"]
    );
    let closed = json!({ "people": 0, "everyone": null, "link": null });
    assert_eq!(row["shared"], closed);

    // The answer was lost, and it is asked again; a line was drawn between.
    let again = json!({ "again": true });
    assert_eq!(
        bring(&s, &ann, &at, device.zip()).await,
        (200, again.clone())
    );
    device.draw("ещё", "дома");
    assert_eq!(bring(&s, &ann, &at, device.zip()).await, (200, again));
    assert_eq!(hers.names(&root).await, ["Эскиз"]);
    let both = ["дома".to_owned(), "ещё".to_owned()];
    assert_eq!(hers.drawn(&id).await, Ok(both.to_vec()));

    // Bob cannot come upon it by its id, and brings his own under another.
    let (status, v) = bring(&s, &bob, &at, device.zip()).await;
    assert_eq!((status, &v["error"]), (409, &json!("taken")));
    let own = format!("/spaces/{space}/boards/{}", NodeId::new().to_text());
    assert_eq!(bring(&s, &bob, &own, device.zip()).await.0, 200);
    assert_eq!(his.names(&root).await, ["Эскиз"]);
    assert_eq!(hers.names(&root).await, ["Эскиз"], "each sees one's own");

    // The log says who brought what, and not its name (11 §8.3).
    let log = ann.get(&s, "/admin/audit").await;
    let rows: Vec<_> = log["rows"]
        .as_array()
        .expect("rows")
        .iter()
        .filter(|r| r["event"] == "board-brought")
        .collect();
    assert_eq!(rows.len(), 2, "a repeat is no news");
    let subject = format!("{space}/{id}");
    assert_eq!(rows[1]["subject"], subject.as_str());
    assert!(!log.to_string().contains("Эскиз"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_board_comes_with_a_new_workspace_or_not_at_all() {
    // ADR-0021 item 4: one request, the ids of both the sender's.
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let bob = s.register("bob").await;
    let mut device = Device::new("Эскиз");
    let (space, id) = (WorkspaceId::new().to_text(), NodeId::new().to_text());
    let into = |space: &str| format!("/spaces/{space}/boards/{id}?name=%D0%9C%D0%BE%D1%91");
    let at = into(&space);

    // What does not come leaves no workspace and no folder.
    let folders =
        || std::fs::read_dir(s.data.join("workspaces")).map_or(0, |list| list.flatten().count());
    let mut other = Workspace::create(MemoryStore::default(), "Два").expect("a workspace");
    let note = Op::CreateNode {
        id: None,
        kind: NodeKind::Note,
        name: "Заметка".to_owned(),
        net: other.root(),
        x: 0.0,
        y: 0.0,
    };
    other.apply(&[note], Label::new("t")).expect("a note");
    let whole = archive::export(&other).expect("an archive");
    for (zip, error) in [(b"no zip".to_vec(), "not-archive"), (whole, "not-a-board")] {
        let (status, v) = bring(&s, &bob, &at, zip).await;
        assert_eq!((status, &v["error"]), (422, &json!(error)));
    }
    let odd = bring(&s, &bob, &into("..%2Fout"), device.zip()).await;
    assert_eq!(odd.0, 422, "{odd:?}");
    assert_eq!(bob.get(&s, "/spaces").await["spaces"], json!([]));
    assert_eq!(folders(), 0);

    // It comes, and again: one workspace, one board.
    for again in [false, true] {
        let done = bring(&s, &bob, &at, device.zip()).await;
        assert_eq!(done, (200, json!({ "again": again })));
    }
    let list = bob.get(&s, "/spaces").await["spaces"].clone();
    assert_eq!(list.as_array().map(Vec::len), Some(1));
    assert_eq!(
        [&list[0]["id"], &list[0]["name"], &list[0]["role"]],
        [space.as_str(), "Моё", "owner"]
    );
    assert_eq!(ann.get(&s, "/spaces").await["spaces"], json!([]));
    let mut w = bob.window(&s, &space).await;
    let root = w.root().await;
    assert_eq!(w.names(&root).await, ["Эскиз"]);
    assert_eq!(w.drawn(&id).await, Ok(vec!["дома".to_owned()]));
    // Its history names who brought it (05 §17 rule 5).
    let journal = w.call(json!({ "call": "journal" })).await["journal"].clone();
    let steps = journal["entries"].as_array().expect("steps").iter();
    let brought: Vec<_> = steps
        .filter(|e| e["label"]["key"] == "core.change.board")
        .map(|e| (e["author"].clone(), e["label"]["params"]["name"].clone()))
        .collect();
    assert_eq!(brought, [(json!(bob.id), json!("Эскиз"))]);
    // Another's workspace is not told of: the id is just not free.
    let (status, v) = bring(&s, &ann, &at, device.zip()).await;
    assert_eq!((status, &v["error"]), (409, &json!("taken")));
    // Nor is one deleted since.
    let path = format!("/spaces/{space}");
    bob.done(&s, "DELETE", &path, None).await;
    let (status, v) = bring(&s, &bob, &at, device.zip()).await;
    assert_eq!((status, &v["error"]), (409, &json!("taken")));
    // With no name asked, a workspace that is not there is not there.
    let none = format!("/spaces/{}/boards/{id}", WorkspaceId::new().to_text());
    let (status, v) = bring(&s, &bob, &none, device.zip()).await;
    assert_eq!((status, &v["error"]), (404, &json!("closed")));

    // Where only administrators make workspaces, a board comes into one
    // that is there (11 §5).
    let set = Some(json!({ "creators": "admins" }));
    ann.done(&s, "PUT", "/admin/settings", set).await;
    let new = WorkspaceId::new().to_text();
    let (status, v) = bring(&s, &bob, &into(&new), device.zip()).await;
    assert_eq!((status, &v["error"]), (403, &json!("forbidden")));
    assert_eq!(bring(&s, &ann, &into(&new), device.zip()).await.0, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_board_goes_to_a_device_and_stays() {
    // 05 §17, the table: the drawing goes, the comments and the access stay.
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let space = ann.new_space(&s, "Дело").await;
    let mut w = ann.window(&s, &space).await;
    let root = w.root().await;
    let board = w.make(&root, "board", "План").await;
    let note = w.make(&root, "note", "Заметка").await;
    w.draw(&board, "hers").await;
    let wire = json!([{ "op": "connect", "from": note, "to": board }]);
    w.apply(wire).await;
    let said = w
        .call(json!({
            "call": "startThread", "canvas": board, "text": "Тихо",
            "at": { "x": 1.0, "y": 2.0, "w": null, "h": null },
        }))
        .await;
    assert_ne!(said["type"], "error", "{said}");
    let facts = w.call(json!({ "call": "boardFacts", "id": board })).await;
    assert_eq!(
        [&facts["facts"]["name"], &facts["facts"]["wires"]],
        [&json!("План"), &json!(1)]
    );
    let path = format!("/spaces/{space}/boards/{board}/archive");
    let (status, headers, zip) = bytes(&s, &ann, "GET", &path, vec![]).await;
    assert_eq!(status, 200);
    assert_eq!(headers[header::CONTENT_DISPOSITION], "attachment");
    let from = archive::unpack(&zip).expect("an archive");
    let mut device = Workspace::create(MemoryStore::default(), "Компьютер").expect("a workspace");
    let copy = device.take_board(&from, None).expect("taken").id;
    let all = archive::export(&device).expect("an archive");
    let mut told = String::new();
    for (_, bytes) in archive::unpack(&all).expect("unpacked").docs {
        let doc = loro::LoroDoc::new();
        doc.import(&bytes).expect("a document");
        told += &serde_json::to_string(&doc.get_deep_value()).expect("JSON");
    }
    assert!(told.contains("План") && told.contains("hers"));
    for stays in ["Заметка", "Дело", "Тихо", ann.id.as_str()] {
        assert!(!told.contains(stays), "{stays}");
    }
    assert_eq!(device.board_facts(&copy).expect("facts").wires, 0);
    // Where it was it stays, comments and all.
    assert_eq!(w.names(&root).await, ["Заметка", "План"]);
    let threads = w.call(json!({ "call": "threads", "canvas": board })).await;
    assert!(threads.to_string().contains("Тихо"), "{threads}");
    let log = ann.get(&s, "/admin/audit").await;
    assert_eq!(log["rows"][0]["event"], "board-copied");
    assert!(!log.to_string().contains("План"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_board_too_large_is_refused_and_the_limit_is_told() {
    // 11 §8.4: what one call may be.
    let s = Server::start().await;
    let ann = s.admin("ann").await;
    let space = ann.new_space(&s, "Дело").await;
    let info = s.ask("GET", "/server", None).await.1;
    let most = info["boardMax"].as_u64().expect("the limit");
    assert_eq!(most, 32 << 20);
    let mut device = Device::new("Эскиз");
    // A picture as a board keeps it, and no zip makes less of it.
    let mut seed = 7u64;
    let picture: String = (0..=most)
        .map(|_| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            char::from(b'0' + u8::try_from(seed >> 58).expect("six bits"))
        })
        .collect();
    device.draw("photo", &picture);
    let size = device.w.board_facts(&device.board).expect("facts").size;
    assert!(size as u64 > most, "{size}: known before anything is sent");
    let at = format!("/spaces/{space}/boards/{}", NodeId::new().to_text());
    let (status, v) = bring(&s, &ann, &at, device.zip()).await;
    assert_eq!((status, &v["error"]), (413, &json!("too-large")));
    assert_eq!(ann.get(&s, "/boards").await["boards"], json!([]));
}

#[tokio::test]
async fn the_log_names_people_by_login_and_a_workspace_by_name() {
    let s = Server::start().await;
    let root = s.admin("root").await;
    let ann = s.register("ann").await;
    let bob = s.register("bob").await;
    let space = ann.new_space(&s, "Дело").await;
    let mut w = ann.window(&s, &space).await;
    let net = w.root().await;
    let board = w.make(&net, "board", "План").await;
    for path in [
        format!("/spaces/{space}/boards/{board}/people/{}", bob.id),
        format!("/spaces/{space}/members/{}", bob.id),
    ] {
        let role = json!({ "role": "viewer" });
        ann.done(&s, "PUT", &path, Some(role)).await;
        ann.done(&s, "DELETE", &path, None).await;
    }
    let log = root.get(&s, "/admin/audit").await;
    let out: Vec<_> = log["rows"]
        .as_array()
        .expect("rows")
        .iter()
        .filter(|r| r["event"] == "removed" || r["event"] == "board-unshared")
        .map(|r| (r["event"].clone(), r["detail"].clone()))
        .collect();
    // The latest first.
    let told = |event: &str| (json!(event), json!("bob"));
    assert_eq!(out, [told("removed"), told("board-unshared")]);

    root.done(&s, "DELETE", &format!("/admin/spaces/{space}"), None)
        .await;
    let log = root.get(&s, "/admin/audit").await;
    let last = &log["rows"][0];
    assert_eq!(last["event"], "space-deleted");
    assert_eq!(last["detail"], "Дело");
}
