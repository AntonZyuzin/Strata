//! The workspaces on the server (11 §7.3, §9): made, published, taken home,
//! deleted and brought back, handed over.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{Person, Server, read};
use serde_json::{Value, json};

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
