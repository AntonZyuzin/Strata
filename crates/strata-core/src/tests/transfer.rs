//! One board from a workspace into another (05 §17, ADR-0021): it goes whole
//! and leaves the rest behind, comes in one step, comes once, and is asked
//! for by those who see it only. Several people are `Space` of the tests of
//! 05 §16.

use super::sight::Space;
use super::{Editor, create, links, names, set, ws};
use crate::archive::{self, Unpacked};
use crate::value::Val;
use crate::{Label, MemoryStore, Op, Role, Store, Workspace};
use loro::LoroValue;
use std::collections::BTreeSet;
use strata_model::{Flag, NodeId, NodeKind};

type W = Workspace<MemoryStore>;

/// A picture of 07 §6.4: any bytes are one to the core.
const PICTURE: &[u8] = b"\x89PNG an owl";

/// A photo inside the drawing, as Excalidraw keeps it.
const PHOTO: &str = "data:image/png;base64,iVBORw0KGgo=";

/// A board that has all a board may have, in a folder of a workspace with
/// more in it.
fn sketch(w: &mut W) -> String {
    let root = w.root();
    let folder = create(w, &root, NodeKind::Network, "Папка с секретом");
    let id = create(w, &folder, NodeKind::Board, "Эскиз");
    let note = create(w, &folder, NodeKind::Note, "Сосед");
    let sha = w.put_asset(PICTURE).expect("the icon's picture");
    let icon = format!("asset/{sha}/engraving/t40/i");
    set(w, &id, "icon", Some(Val::str(icon))).expect("an icon");
    set(w, &id, "color", Some(Val::Int(5))).expect("a colour");
    for (map, key, value) in [
        ("set", "tags|чертёж", Val::Int(1)),
        ("set", "tags|дом", Val::Int(1)),
        ("set", "aliases|Набросок", Val::Int(1)),
        ("prop", "масштаб", Val::str("1:50")),
    ] {
        w.set_raw(&id, map, &format!("{id}|{key}"), Some(value))
            .expect("a tag, an alias, a property");
    }
    let mut ed = Editor::open(w, &id);
    let text = "См. [[Сосед]] и [[Нигде]]";
    ed.draw(w, &id, "t1", &[("text", LoroValue::from(text))]);
    ed.draw(
        w,
        &id,
        "p1",
        &[
            ("type", LoroValue::from("image")),
            ("fileId", LoroValue::from("f1")),
        ],
    );
    picture(&mut ed, w, &id, "f1");
    ed.widget(w, &id, "w1", Some("Купить доски"), &[]);
    ed.widget(w, &id, "w2", None, &["Отпилить", "Покрасить"]);
    let ops = [
        Op::SetSize {
            id: id.clone(),
            net: folder,
            size: Some("xl".to_owned()),
        },
        Op::Connect {
            from: note,
            to: id.clone(),
        },
        Op::SetFlag {
            id: id.clone(),
            flag: Flag::Key,
            on: true,
        },
    ];
    w.apply(&ops, Label::new("t.dress")).expect("dressed");
    id
}

/// A picture into the drawing (`packages/board/src/binding.ts`, `files`).
fn picture(ed: &mut Editor, w: &mut W, board: &str, file: &str) {
    photo(ed, w, board, file, PHOTO);
}

fn photo(ed: &mut Editor, w: &mut W, board: &str, file: &str, bytes: &str) {
    let data: std::collections::HashMap<String, LoroValue> = [
        ("id", LoroValue::from(file)),
        ("mimeType", LoroValue::from("image/png")),
        ("dataURL", LoroValue::from(bytes)),
        ("created", LoroValue::I64(1)),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_owned(), v))
    .collect();
    ed.doc
        .get_map("files")
        .insert(file, LoroValue::from(data))
        .expect("a file");
    ed.doc.commit();
    let update = ed
        .doc
        .export(loro::ExportMode::updates(&ed.sent))
        .expect("export");
    ed.sent = ed.doc.oplog_vv();
    w.doc_push(&format!("content/{board}"), &update)
        .expect("push");
}

fn drawing(w: &mut W, board: &str) -> loro::LoroDoc {
    let d = loro::LoroDoc::new();
    let snapshot = w
        .doc_snapshot(&format!("content/{board}"))
        .expect("a drawing");
    d.import(&snapshot).expect("import");
    d
}

fn packed(w: &mut W, board: &str) -> Unpacked {
    let zip = w.board_archive(board).expect("an archive");
    archive::unpack(&zip).expect("unpacked")
}

/// All that rule 1's table says of a board, but its place.
fn all_of(w: &mut W, board: &str) -> serde_json::Value {
    let d = w.node_details(board).expect("a board");
    let net = d.parent.clone().expect("its network");
    let view = w.network_view(&net).expect("view");
    let size = view
        .nodes
        .into_iter()
        .find(|n| n.id == board)
        .and_then(|n| n.size);
    let doc = drawing(w, board);
    let deep = serde_json::to_value(doc.get_deep_value()).expect("json");
    serde_json::json!({
        "kind": d.kind, "name": d.name, "attrs": d.attrs, "tags": d.tags,
        "aliases": d.aliases, "props": d.props, "size": size, "drawing": deep,
    })
}

fn code(e: crate::workspace::CoreError) -> String {
    e.code().map_or_else(|| e.to_string(), str::to_owned)
}

#[test]
fn a_board_goes_whole_there_and_back() {
    // 05 §17, the left column of the table, rules 1 and 2.
    let mut home = ws();
    let board = sketch(&mut home);
    let was = all_of(&mut home, &board);
    let mut server = ws();
    let there = server
        .take_board(&packed(&mut home, &board), None)
        .expect("taken");
    assert!(!there.again);
    assert_ne!(there.id, board, "a board of its own");
    assert_eq!(all_of(&mut server, &there.id), was);
    let icon = server
        .node_details(&there.id)
        .expect("details")
        .attrs
        .icon
        .expect("an icon");
    let sha = icon.split('/').nth(1).expect("a SHA-256");
    let bytes = server.asset(sha).expect("read").expect("the picture");
    assert_eq!(bytes, PICTURE);
    // The history of the drawing is with it, not only what it shows now.
    let (a, b) = (drawing(&mut home, &board), drawing(&mut server, &there.id));
    assert_eq!(a.oplog_vv(), b.oplog_vv());
    assert!(a.len_ops() > 5);
    // And back, into a workspace of its own.
    let mut back = ws();
    let copy = back
        .take_board(&packed(&mut server, &there.id), None)
        .expect("copied");
    assert_eq!(all_of(&mut back, &copy.id), was);
    assert_eq!(
        all_of(&mut server, &there.id),
        was,
        "the one on the server stays as it was"
    );
}

#[test]
fn the_archive_of_a_board_says_nothing_of_where_it_is_from() {
    // 05 §17 rule 1: no name, person, wire or change of the workspace.
    let mut s = Space::new();
    let root = s.w.root();
    let board = s.make("ann", &root, NodeKind::Board, "Эскиз");
    let note = s.make("ann", &root, NodeKind::Note, "Секрет");
    let person = Op::AddPerson {
        id: Some("ann".to_owned()),
        name: "Анна".to_owned(),
        color: None,
    };
    s.apply("ann", person).expect("a person");
    let wire = Op::Connect {
        from: board.clone(),
        to: note,
    };
    s.apply("ann", wire).expect("a wire");
    let of = s.w.id().to_owned();
    let u = s.act("ann", |w| packed(w, &board)).0;
    assert_eq!(u.info.name, "Эскиз");
    assert_ne!(u.info.workspace_id, of);
    assert!(u.changesets.iter().all(|c| c.author.is_none()));
    let mut told = serde_json::to_string(&u.changesets).expect("json");
    for (_, bytes) in &u.docs {
        let d = loro::LoroDoc::new();
        d.import(bytes).expect("a document");
        told += &serde_json::to_string(&d.get_deep_value()).expect("json");
    }
    for secret in ["Корень", "Секрет", "Анна", of.as_str(), board.as_str()] {
        assert!(!told.contains(secret), "{secret}");
    }
    let mut alone = archive::import(&u, MemoryStore::default(), false).expect("opened");
    assert_eq!(alone.wires(), []);
    assert_eq!(alone.tree().len(), 2, "the root and the board");
    // An ordinary workspace: «Импорт…» opens it (rule 8, 10 §3.5).
    let root = alone.root();
    assert_eq!(names(&mut alone, &root), ["Эскиз"]);
    assert!(alone.reconcile().expect("reconciled").is_empty());
}

#[test]
fn a_board_comes_in_one_step_right_of_what_is_there() {
    // 05 §17 rule 2.
    let mut home = ws();
    let board = sketch(&mut home);
    let archive = packed(&mut home, &board);
    let mut w = ws();
    let root = w.root();
    let at = |w: &mut W, id: &str| {
        let v = w.network_view(&root).expect("view");
        v.nodes
            .iter()
            .find(|n| n.id == id)
            .map(|n| (n.x, n.y))
            .expect("in the root")
    };
    let first = w.take_board(&archive, None).expect("taken").id;
    assert_eq!(at(&mut w, &first), (0.0, 0.0), "nothing is there yet");
    let far = create(&mut w, &root, NodeKind::Note, "Дальняя");
    let there = Op::Move {
        net: root.clone(),
        id: far,
        x: 900.0,
        y: -40.0,
    };
    w.apply(&[there], Label::new("t.move")).expect("moved");
    let steps = w.store().changesets().expect("journal").len();
    let second = w.take_board(&archive, None).expect("taken").id;
    assert_eq!(at(&mut w, &second), (1120.0, -40.0));
    let journal = w.store().changesets().expect("journal");
    let own: Vec<_> = journal[steps..]
        .iter()
        .filter(|c| c.origin == strata_model::ChangesetOrigin::User)
        .collect();
    assert_eq!(own.len(), 1, "one changeset");
    assert_eq!(own[0].label.key, "core.change.board");
    assert_eq!(own[0].label.params["name"], "Эскиз");
    // One undo takes it away, one redo brings it back with its drawing.
    let was = all_of(&mut w, &second);
    w.undo().expect("undo").expect("a step");
    assert_eq!(names(&mut w, &root), ["Дальняя", "Эскиз"]);
    w.redo().expect("redo").expect("a step");
    assert_eq!(all_of(&mut w, &second), was);
}

#[test]
fn a_board_whose_drawing_does_not_open_does_not_come() {
    // 05 §17 rule 2: without its drawing there is no board.
    let mut home = ws();
    let board = sketch(&mut home);
    let mut broken = packed(&mut home, &board);
    for (doc, bytes) in &mut broken.docs {
        if doc.starts_with("content/") {
            bytes.truncate(bytes.len() / 2);
        }
    }
    let mut w = ws();
    assert!(w.take_board(&broken, None).is_err());
    let root = w.root();
    assert!(names(&mut w, &root).is_empty());
    assert_eq!(w.history().undo, None);
}

#[test]
fn the_same_transfer_twice_makes_one_board() {
    // 05 §17 rule 3: the id is the sender's, and what was changed between
    // the tries is added.
    let mut home = ws();
    let board = sketch(&mut home);
    let mut server = ws();
    let root = server.root();
    let id = NodeId::new().to_text();
    let first = server
        .take_board(&packed(&mut home, &board), Some(&id))
        .expect("taken");
    assert_eq!((first.id.as_str(), first.again), (id.as_str(), false));
    let (steps, revision) = (server.history(), journal(&server));
    let again = server
        .take_board(&packed(&mut home, &board), Some(&id))
        .expect("the same again");
    assert!(again.again);
    assert_eq!(again.id, id);
    assert_eq!(names(&mut server, &root), ["Эскиз"]);
    assert_eq!(server.history(), steps, "nothing new, no step");
    assert_eq!(journal(&server), revision, "and nothing in the journal");
    // It was moved there and drawn on at home in between.
    let there = Op::Move {
        net: root.clone(),
        id: id.clone(),
        x: 7.0,
        y: 8.0,
    };
    server.apply(&[there], Label::new("t.move")).expect("moved");
    let name = Op::Rename {
        id: board.clone(),
        name: "Чертёж".to_owned(),
    };
    home.apply(&[name], Label::new("t.name")).expect("renamed");
    set(&mut home, &board, "color", None).expect("no colour");
    home.set_raw(&board, "set", &format!("{board}|tags|дом"), None)
        .expect("a tag less");
    let mut ed = Editor::open(&mut home, &board);
    ed.draw(
        &mut home,
        &board,
        "t2",
        &[("text", LoroValue::from("[[Гараж]]"))],
    );
    let lock = Op::SetFlag {
        id: board.clone(),
        flag: Flag::Lock,
        on: true,
    };
    home.apply(&[lock], Label::new("t.lock")).expect("locked");
    create(&mut server, &root, NodeKind::Note, "Гараж");
    for _ in 0..2 {
        // The second time under the lock that came with it.
        let t = server
            .take_board(&packed(&mut home, &board), Some(&id))
            .expect("caught up");
        assert!(t.again);
        assert_eq!(all_of(&mut server, &id), {
            let mut want = all_of(&mut home, &board);
            // Its size is its placement's: where it lies now is the
            // server's business.
            want["size"] = "xl".into();
            want
        });
    }
    assert_eq!(names(&mut server, &root), ["Гараж", "Чертёж"]);
    let v = server.network_view(&root).expect("view");
    let at = v.nodes.iter().find(|n| n.id == id).expect("there");
    assert_eq!((at.x, at.y), (7.0, 8.0), "it lies where it was put");
    // The new text's link found its node.
    let (wires, _) = links(&mut server, &root);
    assert_eq!(wires.len(), 1);
    // One undo takes back the fields, not the board.
    server.undo().expect("undo").expect("the note");
    server.undo().expect("undo").expect("the fields");
    assert_eq!(server.node_details(&id).expect("there").name, "Эскиз");
}

fn journal(w: &W) -> usize {
    w.store().changesets().expect("journal").len()
}

#[test]
fn an_id_that_was_ever_something_else_is_refused() {
    // 05 §17 rule 3, §14 rule 1: `taken`, and the sender takes a new one.
    let mut home = ws();
    let board = sketch(&mut home);
    let archive = packed(&mut home, &board);
    let mut w = ws();
    let root = w.root();
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let trashed = w.take_board(&archive, None).expect("taken").id;
    let purged = w.take_board(&archive, None).expect("taken").id;
    let trash = |id: &String| Op::Trash {
        ids: vec![id.clone()],
    };
    w.apply(&[trash(&purged)], Label::new("t.trash"))
        .expect("in the trash");
    w.purge_trash(false).expect("purged");
    w.apply(&[trash(&trashed)], Label::new("t.trash"))
        .expect("in the trash");
    let left = journal(&w);
    for id in [&note, &trashed, &purged, &root] {
        let e = w.take_board(&archive, Some(id)).expect_err("not free");
        assert_eq!(code(e), "taken");
    }
    assert_eq!(journal(&w), left);
    assert_eq!(names(&mut w, &root), ["Заметка"]);
    // An undone arrival is no trace of one: the same transfer makes it again.
    let id = NodeId::new().to_text();
    w.take_board(&archive, Some(&id)).expect("taken");
    w.undo().expect("undo").expect("a step");
    let t = w.take_board(&archive, Some(&id)).expect("taken again");
    assert!(!t.again);
    let was = all_of(&mut home, &board);
    assert_eq!(all_of(&mut w, &id), was);
}

#[test]
fn a_picture_in_a_drawing_weighs_once() {
    // 05 §17, 11 §8.4: a server takes so much of pictures as there is, not
    // twice as much, as a snapshot of the document keeps them.
    let mut home = ws();
    let root = home.root();
    let board = create(&mut home, &root, NodeKind::Board, "Снимки");
    let mut ed = Editor::open(&mut home, &board);
    const LONG: usize = 400_000;
    let mut seed = 7_u64;
    // Letters that do not pack, as those of a photo.
    let letters = std::iter::repeat_with(|| {
        seed = seed
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        char::from(b'A' + u8::try_from((seed >> 33) % 26).expect("a letter"))
    });
    photo(
        &mut ed,
        &mut home,
        &board,
        "f1",
        &letters.take(LONG).collect::<String>(),
    );
    let size = home.board_facts(&board).expect("facts").size;
    assert!((LONG..LONG * 11 / 10).contains(&size), "{size}");
    // What the window says is what the server measures.
    let from = packed(&mut home, &board);
    let largest = from.docs.iter().map(|(_, b)| b.len()).max();
    assert_eq!(largest, Some(size));
    let mut w = ws();
    let id = w.take_board(&from, None).expect("taken").id;
    let was = all_of(&mut home, &board);
    assert_eq!(all_of(&mut w, &id), was);
}

#[test]
fn a_locked_board_goes_with_its_lock() {
    // 05 §17 rule 4: it cannot go to the trash where it is, and may go.
    let mut home = ws();
    let board = sketch(&mut home);
    assert!(!home.board_facts(&board).expect("facts").locked);
    let lock = Op::SetFlag {
        id: board.clone(),
        flag: Flag::Lock,
        on: true,
    };
    home.apply(&[lock], Label::new("t.lock")).expect("locked");
    assert!(home.board_facts(&board).expect("facts").locked);
    let trash = Op::Trash {
        ids: vec![board.clone()],
    };
    assert!(home.apply(&[trash], Label::new("t.trash")).is_err());
    let mut w = ws();
    let id = w
        .take_board(&packed(&mut home, &board), None)
        .expect("taken")
        .id;
    let flags = w.node_details(&id).expect("details").attrs.flags;
    assert_eq!(flags, [Flag::Key, Flag::Lock]);
}

#[test]
fn links_in_a_board_find_nodes_of_the_new_place() {
    // 05 §17 rule 7, §8.5: a name that is there answers, another is a ghost;
    // and the ghosts that waited for the board's name find it.
    let mut home = ws();
    let board = sketch(&mut home);
    assert_eq!(home.board_facts(&board).expect("facts").wires, 2);
    let mut w = ws();
    let root = w.root();
    let near = create(&mut w, &root, NodeKind::Task, "Сосед");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    Editor::open(&mut w, &note).type_text(&mut w, &note, "Вот [[Эскиз]]");
    assert_eq!(links(&mut w, &root).1.len(), 1, "a ghost waits");
    let id = w
        .take_board(&packed(&mut home, &board), None)
        .expect("taken")
        .id;
    let (wires, ghosts) = links(&mut w, &root);
    assert_eq!(
        wires.into_iter().collect::<BTreeSet<_>>(),
        BTreeSet::from([(id.clone(), near), (note, id.clone())])
    );
    assert_eq!(ghosts, [(id.clone(), "Нигде".to_owned())]);
    assert_eq!(w.board_facts(&id).expect("facts").wires, 2);
    // Undone, it leaves no wire and no ghost of its own.
    w.undo().expect("undo").expect("a step");
    let (wires, ghosts) = links(&mut w, &root);
    assert!(wires.is_empty(), "{wires:?}");
    assert_eq!(ghosts.len(), 1, "the note waits again: {ghosts:?}");
}

#[test]
fn an_archive_of_anything_else_is_not_a_board() {
    // 05 §17 rule 8: the rest of it would be lost without a word.
    let refused = |w: &W| {
        let u = archive::unpack(&archive::export(w).expect("export")).expect("unpack");
        let mut into = ws();
        let e = into.take_board(&u, None).expect_err("refused");
        let root = into.root();
        assert!(names(&mut into, &root).is_empty());
        code(e)
    };
    let mut w = ws();
    let root = w.root();
    assert_eq!(refused(&w), "not-a-board", "nothing in it");
    let board = create(&mut w, &root, NodeKind::Board, "Доска");
    let folder = create(&mut w, &root, NodeKind::Network, "Папка");
    assert_eq!(refused(&w), "not-a-board", "a folder beside it");
    let into = Op::Relocate {
        id: board.clone(),
        from: root.clone(),
        to: folder.clone(),
        x: 0.0,
        y: 0.0,
    };
    w.apply(&[into], Label::new("t.into")).expect("moved");
    assert_eq!(refused(&w), "not-a-board", "it lies in a folder");
    let mut one = ws();
    let root = one.root();
    create(&mut one, &root, NodeKind::Note, "Заметка");
    assert_eq!(refused(&one), "not-a-board", "a note");
    // What is in the trash there is not in the way, and does not come.
    let mut w = ws();
    let root = w.root();
    create(&mut w, &root, NodeKind::Board, "Доска");
    let old = create(&mut w, &root, NodeKind::Board, "Старая");
    let trash = Op::Trash { ids: vec![old] };
    w.apply(&[trash], Label::new("t.trash")).expect("trash");
    let u = archive::unpack(&archive::export(&w).expect("export")).expect("unpack");
    let mut into = ws();
    into.take_board(&u, None).expect("one living board");
    let root = into.root();
    assert_eq!(names(&mut into, &root), ["Доска"]);
}

#[test]
fn a_strange_archive_brings_only_what_the_model_takes() {
    // 05 §4.1, §6: colours, icons and sizes are of the lists of the model
    // whatever an archive says.
    let mut w = ws();
    let root = w.root();
    let board = create(&mut w, &root, NodeKind::Board, "Доска");
    let missing = "0".repeat(64);
    for (map, key, value) in [
        ("color", board.clone(), Val::Int(99)),
        (
            "attr",
            format!("{board}|icon"),
            Val::str(format!("asset/{missing}/pixel")),
        ),
        ("flag", format!("{board}|нет такого"), Val::Int(1)),
    ] {
        w.set_raw(&board, map, &key, Some(value)).expect("raw");
    }
    let u = archive::unpack(&archive::export(&w).expect("export")).expect("unpack");
    let mut into = ws();
    let id = into.take_board(&u, None).expect("taken").id;
    let d = into.node_details(&id).expect("details");
    assert_eq!(d.attrs, crate::Attrs::default());
    // A picture that is not what it is called does not come either.
    let mut home = ws();
    let board = sketch(&mut home);
    let mut u = packed(&mut home, &board);
    assert_eq!(u.assets.len(), 1);
    u.assets[0].1 = b"another picture".to_vec();
    if let Ok(t) = into.take_board(&u, None) {
        let icon = into.node_details(&t.id).expect("details").attrs.icon;
        assert_eq!(icon, None);
    }
}

#[test]
fn only_a_board_goes() {
    // 05 §17: folders and projects are not this step's.
    let mut w = ws();
    let root = w.root();
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    for id in [&note, &root] {
        assert!(w.board_facts(id).is_err());
        assert!(w.board_archive(id).is_err());
    }
    let board = create(&mut w, &root, NodeKind::Board, "Доска");
    let trash = Op::Trash {
        ids: vec![board.clone()],
    };
    w.apply(&[trash], Label::new("t.trash")).expect("trash");
    let e = w.board_archive(&board).expect_err("in the trash");
    assert_eq!(code(e), "gone");
}

#[test]
fn a_closed_board_is_not_there_to_copy() {
    // 05 §17 rule 6, §16 rule 2: the refusal is that of an id nobody had.
    let mut s = Space::new();
    let root = s.w.root();
    let board = s.make("ann", &root, NodeKind::Board, "Тайна");
    let hidden = s.make("ann", &root, NodeKind::Board, "Глубже");
    let open = s.make("bob", &root, NodeKind::Note, "Заметка");
    for to in [&hidden, &open] {
        let wire = Op::Connect {
            from: board.clone(),
            to: to.clone(),
        };
        s.apply("ann", wire).expect("a wire");
    }
    let nobody = NodeId::new().to_text();
    let ask = |s: &mut Space, who, id: &str| {
        let id = id.to_owned();
        s.act(who, |w| {
            let facts = w.board_facts(&id).map_err(code);
            let zip = w.board_archive(&id).map(drop).map_err(code);
            (facts, zip)
        })
        .0
    };
    for who in ["bob", "eve", "gus"] {
        let there = ask(&mut s, who, &board);
        assert_eq!(there, (Err("gone".into()), Err("gone".into())));
        assert_eq!(there, ask(&mut s, who, &nobody));
    }
    assert_eq!(ask(&mut s, "ann", &board).0.expect("hers").wires, 2);
    // Whoever it is shown to copies it, a viewer and one of no workspace too;
    // the wire to a board closed to them is not in the count.
    for (who, wires) in [("bob", 1), ("gus", 0)] {
        s.share(&board, who, Some(Role::Viewer));
        let (facts, zip) = ask(&mut s, who, &board);
        assert_eq!(facts.expect("facts").wires, wires, "{who}");
        zip.expect("a copy");
    }
}

#[test]
fn a_brought_board_is_its_bringers() {
    // 05 §17 rule 5, §16 rules 1, 2 and 11, §11 table of roles.
    let mut home = ws();
    let board = sketch(&mut home);
    let archive = packed(&mut home, &board);
    let mut s = Space::new();
    let root = s.w.root();
    let hidden = s.make("ann", &root, NodeKind::Board, "Тайна");
    let far = Op::Move {
        net: root.clone(),
        id: hidden.clone(),
        x: 5000.0,
        y: 0.0,
    };
    s.apply("ann", far).expect("moved");
    // One who only looks at the workspace brings nothing, nor one of no
    // workspace.
    let id = NodeId::new().to_text();
    let e = s.act("eve", |w| w.take_board(&archive, Some(&id))).0;
    assert_eq!(code(e.expect_err("not hers to bring")), "forbidden");
    let e = s.act("gus", |w| w.take_board(&archive, Some(&id))).0;
    assert!(e.is_err());
    let (t, changes) = s.act("bob", |w| w.take_board(&archive, Some(&id)));
    assert_eq!(t.expect("taken").id, id);
    assert_eq!(
        changes.made,
        [id.as_str()],
        "the server registers its owner"
    );
    assert_eq!(s.view("bob", &root).0, ["Эскиз"]);
    assert_eq!(s.view("ann", &root).0, ["Тайна"], "closed till shared");
    assert_eq!(s.view("eve", &root).0, Vec::<String>::new());
    // No gap tells of the board that is closed to them.
    let bobs = s.act("bob", |w| w.network_view(&root)).0.expect("view");
    assert_eq!((bobs.nodes[0].x, bobs.nodes[0].y), (0.0, 0.0));
    // Another's id is not to be guessed at: neither merged into nor told of.
    let e = s.act("ann", |w| w.take_board(&archive, Some(&id))).0;
    assert_eq!(code(e.expect_err("Bob's")), "taken");
    // It is work of its own from the start: shared, it is not taken away by
    // another's «Откатить».
    s.share(&id, "ann", Some(Role::Editor));
    let step = s
        .act("bob", |w| w.journal(None, 1))
        .0
        .expect("journal")
        .entries[0]
        .id
        .clone();
    let e = s.act("ann", |w| w.revert_changeset(&step)).0;
    assert!(e.is_err(), "the step is Bob's work");
    assert_eq!(s.view("bob", &root).0, ["Эскиз"]);
    // Bob takes it back himself.
    let undone = s.act("bob", |w| w.undo()).0;
    assert!(undone.expect("undo").is_some());
    assert!(s.view("bob", &root).0.is_empty());
}
