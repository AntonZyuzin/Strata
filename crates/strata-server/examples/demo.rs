//! A server to look at: three people, boards opened to each of them
//! differently, a conversation on one (11 §5, 06 §20).
//!
//! `cargo run -p strata-server --example demo`, the page built before it
//! (`pnpm --filter @strata/ui build`). It answers this machine alone and
//! keeps nothing: the folder it makes goes with it. The accounts are those of
//! the tests, `tests/common`; they are made anew at each start.

#[path = "../tests/common/mod.rs"]
mod common;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use common::{PASSWORD, Person, Server, Window};
use loro::{ExportMode, LoroDoc, LoroValue};
use serde_json::{Value, json};
use strata_model::NodeId;
use strata_server::Config;

const LISTEN: &str = "127.0.0.1:8090";
const PAGE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/ui/dist");

/// A node on the workspace's canvas; its id.
async fn put(w: &mut Window, kind: &str, name: &str, x: i32, y: i32) -> String {
    let net = w.root().await;
    let id = NodeId::new().to_text();
    let made = w
        .apply(json!([{
            "op": "createNode", "id": id, "kind": kind, "name": name, "net": net, "x": x, "y": y,
        }]))
        .await;
    assert_eq!(made["type"], "applied", "{made}");
    id
}

/// What Excalidraw keeps of anything drawn, the shape's own added.
fn drawn(n: i32, at: [i32; 4], own: Value) -> Value {
    let [x, y, width, height] = at;
    let mut e = json!({
        "id": format!("demo-{n}"), "x": x, "y": y, "width": width, "height": height,
        "angle": 0, "strokeColor": "#1e1e1e", "backgroundColor": "transparent",
        "fillStyle": "solid", "strokeWidth": 2, "strokeStyle": "solid", "roughness": 0,
        "opacity": 100, "groupIds": [], "frameId": null, "index": format!("a{n}"),
        "roundness": null, "seed": n, "version": 1, "versionNonce": n, "isDeleted": false,
        "boundElements": null, "updated": 1, "link": null, "locked": false,
    });
    for (k, v) in own.as_object().into_iter().flatten() {
        e[k] = v.clone();
    }
    e
}

fn card(n: i32, x: i32, y: i32, colour: &str) -> Value {
    let own = json!({ "type": "rectangle", "backgroundColor": colour });
    drawn(n, [x, y, 220, 130], own)
}

fn words(n: i32, x: i32, y: i32, text: &str) -> Value {
    let wide = i32::try_from(text.chars().count()).unwrap_or(20) * 12;
    let own = json!({
        "type": "text", "text": text, "originalText": text, "fontSize": 20, "fontFamily": 6,
        "textAlign": "left", "verticalAlign": "top", "containerId": null, "autoResize": true,
        "lineHeight": 1.25,
    });
    drawn(n, [x, y, wide, 25], own)
}

async fn draw(w: &mut Window, board: &str, what: Vec<Value>) {
    let doc = LoroDoc::new();
    let elements = doc.get_map("elements");
    for e in what {
        let id = e["id"].as_str().expect("an id").to_owned();
        let e: LoroValue = serde_json::from_value(e).expect("a value");
        elements.insert(&id, e).expect("inserted");
    }
    doc.commit();
    let update = doc.export(ExportMode::all_updates()).expect("exported");
    let v = w
        .call(json!({
            "call": "pushDoc", "doc": format!("content/{board}"), "update": STANDARD.encode(update),
        }))
        .await;
    assert_ne!(v["type"], "error", "{v}");
}

async fn named(s: &Server, p: Person, name: &str) -> Person {
    p.done(s, "PATCH", "/me", Some(json!({ "name": name })))
        .await;
    p
}

#[tokio::main]
async fn main() {
    let mut config =
        Config::new(std::env::temp_dir().join(format!("gexogon-demo-{}", NodeId::new().to_text())));
    config.web = Some(PAGE.into());
    let mut s = Server::run_on(config, LISTEN).await;

    let anna = named(&s, s.admin("anna").await, "Анна").await;
    let boris = named(&s, s.register("boris").await, "Борис").await;
    let vera = named(&s, s.register("vera").await, "Вера").await;
    let role = |r: &str| Some(json!({ "role": r }));

    // Anna's workspace: Boris makes things in it, Vera is not in it at all.
    let space = anna.new_space(&s, "Кофейня").await;
    let member = format!("/spaces/{space}/members/{}", boris.id);
    anna.done(&s, "PUT", &member, role("editor")).await;
    let mut a = anna.window(&s, &space).await;
    put(&mut a, "note", "Поставщики", -260, 140).await;
    put(&mut a, "task", "Договор аренды", -60, 220).await;
    let menu = put(&mut a, "board", "Меню", -160, -80).await;
    let sign = put(&mut a, "board", "Вывеска", 60, -80).await;
    put(&mut a, "board", "Черновик Анны", 280, -80).await;
    draw(
        &mut a,
        &menu,
        vec![
            card(1, 0, 0, "#ffec99"),
            words(2, 20, 20, "Эспрессо"),
            card(3, 260, 0, "#b2f2bb"),
            words(4, 280, 20, "Фильтр"),
            card(5, 520, 0, "#a5d8ff"),
            words(6, 540, 20, "Какао"),
        ],
    )
    .await;
    draw(
        &mut a,
        &sign,
        vec![card(1, 0, 0, "#ffc9c9"), words(2, 20, 20, "Открыто")],
    )
    .await;
    // Boris has a board of his own there: Anna does not see it.
    let mut b = boris.window(&s, &space).await;
    put(&mut b, "board", "Смета Бориса", 60, 220).await;

    // «Меню» — to each by name, «Вывеска» — to everyone on the server.
    let of = |board: &str, rest: &str| format!("/spaces/{space}/boards/{board}/{rest}");
    let people = |p: &Person| of(&menu, &format!("people/{}", p.id));
    anna.done(&s, "PUT", &people(&boris), role("commenter"))
        .await;
    anna.done(&s, "PUT", &people(&vera), role("viewer")).await;
    anna.done(&s, "PUT", &of(&menu, "link"), role("viewer"))
        .await;
    anna.done(&s, "PUT", &of(&sign, "everyone"), role("editor"))
        .await;

    let ask = json!({
        "call": "startThread", "canvas": menu, "at": { "x": 370, "y": 65 },
        "text": format!("<@{}>, хватит ли трёх напитков?", boris.id),
    });
    let v = a.call(ask).await;
    let threads = a.call(json!({ "call": "threads", "canvas": menu })).await;
    let thread = threads["threads"][0]["id"]
        .as_str()
        .unwrap_or_else(|| panic!("a thread: {v} {threads}"));
    b.call(json!({ "call": "reply", "thread": thread, "text": "Летом нужен холодный" }))
        .await;

    println!("http://{LISTEN}");
    println!(
        "anna — администратор и хозяйка «Кофейни», boris — редактор в ней, vera — только на досках"
    );
    println!("Пароль у всех: {PASSWORD}");
    println!("Ctrl+C — остановить; всё, что сделано, сотрётся");
    let _ = tokio::signal::ctrl_c().await;
    drop((a, b));
    s.stop().await;
}
