//! The model's rules on the core (CLAUDE.md: every rule of 05 has a test).

use crate::{Background, CopyAt, Label, MemoryStore, Op, Store, Workspace};
use strata_model::{NodeId, NodeKind};

mod dots;
mod import;
mod journal;
mod paths;
mod props;
mod reconcile;
mod session;
mod sight;
mod transfer;

fn ws() -> Workspace<MemoryStore> {
    let mut w = Workspace::create(MemoryStore::default(), "Корень").expect("create");
    w.set_clock(|| 1_760_000_000_000);
    w
}

fn create(w: &mut Workspace<MemoryStore>, net: &str, kind: NodeKind, name: &str) -> String {
    let id = NodeId::new().to_text();
    w.apply(
        &[Op::CreateNode {
            id: Some(id.clone()),
            kind,
            name: name.to_owned(),
            net: net.to_owned(),
            x: 10.0,
            y: 20.0,
        }],
        Label::new("t.create"),
    )
    .expect("create a node");
    id
}

fn names(w: &mut Workspace<MemoryStore>, net: &str) -> Vec<String> {
    let mut v: Vec<String> = w
        .network_view(net)
        .expect("view")
        .nodes
        .into_iter()
        .map(|n| n.name)
        .collect();
    v.sort();
    v
}

#[test]
fn a_new_workspace_has_an_empty_root_network() {
    let mut w = ws();
    let root = w.root();
    let v = w.network_view(&root).expect("view");
    assert_eq!(v.name, "Корень");
    assert!(v.nodes.is_empty() && v.edges.is_empty());
    assert_eq!(v.path, vec![(root.clone(), "Корень".to_owned())]);
    assert_eq!(
        w.history().undo,
        None,
        "creating the workspace is no step of undo"
    );
}

#[test]
fn a_gesture_of_several_ops_is_one_step_of_undo() {
    let mut w = ws();
    let root = w.root();
    let (a, b) = (NodeId::new().to_text(), NodeId::new().to_text());
    let mk = |id: &str, name: &str| Op::CreateNode {
        id: Some(id.to_owned()),
        kind: NodeKind::Note,
        name: name.to_owned(),
        net: root.clone(),
        x: 0.0,
        y: 0.0,
    };
    w.apply(
        &[
            mk(&a, "Первая"),
            mk(&b, "Вторая"),
            Op::Connect {
                from: a.clone(),
                to: b.clone(),
            },
        ],
        Label::new("t.chain"),
    )
    .expect("apply");
    let v = w.network_view(&root).expect("view");
    assert_eq!(v.nodes.len(), 2);
    assert_eq!(v.edges.len(), 1);
    assert_eq!(w.history().undo.map(|l| l.key), Some("t.chain".to_owned()));

    w.undo().expect("undo");
    assert!(names(&mut w, &root).is_empty());
    assert_eq!(w.history().redo.map(|l| l.key), Some("t.chain".to_owned()));
    w.redo().expect("redo");
    assert_eq!(names(&mut w, &root), vec!["Вторая", "Первая"]);
    assert_eq!(w.network_view(&root).expect("view").edges.len(), 1);
}

#[test]
fn wires_follow_the_rules_of_05_8() {
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Note, "A");
    let b = create(&mut w, &root, NodeKind::Note, "B");
    let steps = w.store().changesets().expect("changesets").len();
    // No loop on one node; no wire to a node that does not exist.
    assert!(
        w.apply(
            &[Op::Connect {
                from: a.clone(),
                to: a.clone()
            }],
            Label::new("t")
        )
        .is_err()
    );
    let ghost = NodeId::new().to_text();
    assert!(
        w.apply(
            &[Op::Connect {
                from: a.clone(),
                to: ghost
            }],
            Label::new("t")
        )
        .is_err()
    );
    assert_eq!(
        w.store().changesets().expect("changesets").len(),
        steps,
        "nothing written"
    );
    // One wire per ordered pair: connecting twice keeps one.
    for _ in 0..2 {
        w.apply(
            &[Op::Connect {
                from: a.clone(),
                to: b.clone(),
            }],
            Label::new("t"),
        )
        .expect("connect");
    }
    // A cycle is allowed (05 §8.2 rule 3).
    w.apply(
        &[Op::Connect {
            from: b.clone(),
            to: a.clone(),
        }],
        Label::new("t"),
    )
    .expect("back");
    assert_eq!(w.network_view(&root).expect("view").edges.len(), 2);
    w.apply(
        &[Op::Disconnect {
            from: a.clone(),
            to: b.clone(),
        }],
        Label::new("t"),
    )
    .expect("cut");
    let v = w.network_view(&root).expect("view");
    assert_eq!(v.edges.len(), 1);
    assert_eq!(
        (v.edges[0].from.as_str(), v.edges[0].to.as_str()),
        (b.as_str(), a.as_str())
    );
}

#[test]
fn a_failed_list_writes_nothing() {
    let mut w = ws();
    let root = w.root();
    let id = NodeId::new().to_text();
    let res = w.apply(
        &[
            Op::CreateNode {
                id: Some(id.clone()),
                kind: NodeKind::Note,
                name: "Будет".to_owned(),
                net: root.clone(),
                x: 0.0,
                y: 0.0,
            },
            Op::Rename {
                id: NodeId::new().to_text(),
                name: "Нет такой".to_owned(),
            },
        ],
        Label::new("t"),
    );
    assert!(res.is_err());
    assert!(names(&mut w, &root).is_empty());
    assert_eq!(w.history().undo, None);
}

#[test]
fn nodes_live_in_networks_and_the_path_leads_home() {
    let mut w = ws();
    let root = w.root();
    let project = create(&mut w, &root, NodeKind::Network, "Проект");
    let note = create(&mut w, &project, NodeKind::Note, "Заметка");
    assert_eq!(names(&mut w, &root), vec!["Проект"]);
    assert_eq!(names(&mut w, &project), vec!["Заметка"]);
    let v = w.network_view(&project).expect("view");
    let path: Vec<&str> = v.path.iter().map(|(_, n)| n.as_str()).collect();
    assert_eq!(path, vec!["Корень", "Проект"]);
    // Only a network takes nodes.
    assert!(
        w.apply(
            &[Op::CreateNode {
                id: None,
                kind: NodeKind::Note,
                name: "x".to_owned(),
                net: note,
                x: 0.0,
                y: 0.0,
            }],
            Label::new("t"),
        )
        .is_err()
    );
}

#[test]
fn moves_rename_and_the_view_follow() {
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Note, "A");
    w.apply(
        &[
            Op::Move {
                net: root.clone(),
                id: a.clone(),
                x: 300.0,
                y: -40.5,
            },
            Op::Rename {
                id: a.clone(),
                name: "  Новое имя ".to_owned(),
            },
        ],
        Label::new("t"),
    )
    .expect("apply");
    let v = w.network_view(&root).expect("view");
    assert_eq!((v.nodes[0].x, v.nodes[0].y), (300.0, -40.5));
    assert_eq!(v.nodes[0].name, "Новое имя");
    w.undo().expect("undo");
    let v = w.network_view(&root).expect("view");
    assert_eq!(
        (v.nodes[0].x, v.nodes[0].y, v.nodes[0].name.as_str()),
        (10.0, 20.0, "A")
    );
}

#[test]
fn the_trash_hides_and_gives_back() {
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Note, "A");
    let b = create(&mut w, &root, NodeKind::Board, "B");
    w.apply(
        &[Op::Connect {
            from: a.clone(),
            to: b.clone(),
        }],
        Label::new("t"),
    )
    .expect("connect");
    w.apply(
        &[Op::Trash {
            ids: vec![b.clone()],
        }],
        Label::new("t.trash"),
    )
    .expect("trash");
    let v = w.network_view(&root).expect("view");
    assert_eq!(v.nodes.len(), 1);
    assert!(
        v.edges.is_empty(),
        "a wire to a node in the trash is hidden (05 §14 item 6)"
    );
    let trash = w.trash();
    assert_eq!(trash.len(), 1);
    assert_eq!(
        (trash[0].id.as_str(), trash[0].name.as_str()),
        (b.as_str(), "B")
    );
    // The root stays; a node in the trash takes no wires.
    assert!(
        w.apply(
            &[Op::Trash {
                ids: vec![root.clone()]
            }],
            Label::new("t")
        )
        .is_err()
    );
    assert!(
        w.apply(
            &[Op::Connect {
                from: a.clone(),
                to: b.clone()
            }],
            Label::new("t")
        )
        .is_err(),
        "a node in the trash takes no new wires"
    );
    w.apply(
        &[Op::Restore {
            ids: vec![b.clone()],
        }],
        Label::new("t.restore"),
    )
    .expect("restore");
    let v = w.network_view(&root).expect("view");
    assert_eq!(v.nodes.len(), 2);
    assert_eq!(v.edges.len(), 1, "everything back in place (05 §11)");
    assert!(w.trash().is_empty());
}

#[test]
fn undo_skips_a_key_changed_since_and_says_so() {
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Note, "A");
    w.apply(
        &[Op::Rename {
            id: a.clone(),
            name: "B".to_owned(),
        }],
        Label::new("t1"),
    )
    .expect("b");
    w.apply(
        &[Op::Move {
            net: root.clone(),
            id: a.clone(),
            x: 1.0,
            y: 1.0,
        }],
        Label::new("t2"),
    )
    .expect("move");
    // Undo the move, then the rename: both clean.
    assert!(w.undo().expect("undo").expect("a step").skipped.is_empty());
    assert!(w.undo().expect("undo").expect("a step").skipped.is_empty());
    assert_eq!(names(&mut w, &root), vec!["A"]);
}

#[test]
fn a_workspace_opens_again_from_its_store() {
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Note, "A");
    let b = create(&mut w, &root, NodeKind::Note, "B");
    w.apply(&[Op::Connect { from: a, to: b }], Label::new("t"))
        .expect("connect");
    let before = w.network_view(&root).expect("view");
    let id = w.id().to_owned();
    let store = w.into_store();
    let mut again = Workspace::open(store).expect("open");
    assert_eq!(again.id(), id);
    assert_eq!(again.root(), root);
    assert_eq!(again.network_view(&root).expect("view"), before);
    assert_eq!(again.history().undo, None, "undo belongs to the session");
}

#[test]
fn build_info_mentions_version() {
    assert!(crate::build_info().contains(crate::VERSION));
}

#[test]
fn the_rest_of_a_gesture_joins_its_step() {
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Note, "Без имени");
    let mut label = Label::new("t.named");
    label.params.insert("name".into(), "Имя".into());
    w.amend(
        &[Op::Rename {
            id: a.clone(),
            name: "Имя".to_owned(),
        }],
        label,
    )
    .expect("amend");
    assert_eq!(names(&mut w, &root), vec!["Имя"]);
    assert_eq!(w.history().undo.map(|l| l.key), Some("t.named".to_owned()));
    // One undo takes the node and its name away together.
    w.undo().expect("undo");
    assert!(names(&mut w, &root).is_empty());
    assert_eq!(w.history().undo, None);
    w.redo().expect("redo");
    assert_eq!(names(&mut w, &root), vec!["Имя"]);
    // Only a new label: the step keeps its writes.
    w.amend(&[], Label::new("t.relabel")).expect("relabel");
    assert_eq!(
        w.history().undo.map(|l| l.key),
        Some("t.relabel".to_owned())
    );
}

#[test]
fn a_cancelled_gesture_leaves_no_step() {
    let mut w = ws();
    let root = w.root();
    create(&mut w, &root, NodeKind::Note, "A");
    w.cancel().expect("cancel");
    assert!(names(&mut w, &root).is_empty());
    assert_eq!(
        w.history(),
        crate::History::default(),
        "nothing to redo either"
    );
}

/// The editor's side of a note: its own Loro document, sending updates.
struct Editor {
    doc: loro::LoroDoc,
    sent: loro::VersionVector,
}

impl Editor {
    fn open(w: &mut Workspace<MemoryStore>, note: &str) -> Self {
        let doc = loro::LoroDoc::new();
        doc.import(
            &w.doc_snapshot(&format!("content/{note}"))
                .expect("snapshot"),
        )
        .expect("import");
        let sent = doc.oplog_vv();
        Self { doc, sent }
    }

    fn type_text(&mut self, w: &mut Workspace<MemoryStore>, note: &str, text: &str) -> bool {
        let t = self.doc.get_text("text");
        t.delete(0, t.len_unicode()).expect("clear");
        t.insert(0, text).expect("type");
        self.doc.commit();
        let update = self
            .doc
            .export(loro::ExportMode::updates(&self.sent))
            .expect("export");
        self.sent = self.doc.oplog_vv();
        w.doc_push(&format!("content/{note}"), &update)
            .expect("push")
    }
}

impl Editor {
    /// A board's element as Excalidraw writes it (ADR-0006): whole, by id.
    fn draw(
        &mut self,
        w: &mut Workspace<MemoryStore>,
        board: &str,
        id: &str,
        fields: &[(&str, loro::LoroValue)],
    ) -> bool {
        use loro::LoroValue;
        let mut el: std::collections::HashMap<String, LoroValue> = [
            ("id", LoroValue::from(id)),
            ("type", LoroValue::from("text")),
            ("version", LoroValue::I64(1)),
            ("versionNonce", LoroValue::I64(7)),
            ("isDeleted", LoroValue::Bool(false)),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_owned(), v))
        .collect();
        for (k, v) in fields {
            el.insert((*k).to_owned(), v.clone());
        }
        self.doc
            .get_map("elements")
            .insert(id, LoroValue::from(el))
            .expect("draw");
        self.doc.commit();
        let update = self
            .doc
            .export(loro::ExportMode::updates(&self.sent))
            .expect("export");
        self.sent = self.doc.oplog_vv();
        w.doc_push(&format!("content/{board}"), &update)
            .expect("push")
    }

    /// A widget of a board (ADR-0006 item 4) as the board writes it: a note
    /// with `text`, or a to-do with `items`, each its own LoroText.
    fn widget(
        &mut self,
        w: &mut Workspace<MemoryStore>,
        board: &str,
        id: &str,
        text: Option<&str>,
        items: &[&str],
    ) -> bool {
        use loro::{LoroMap, LoroMovableList, LoroText};
        let m = self
            .doc
            .get_map("widgets")
            .insert_container(id, LoroMap::new())
            .expect("widget");
        if let Some(text) = text {
            m.insert("kind", "note").expect("kind");
            let t = m.insert_container("text", LoroText::new()).expect("text");
            t.insert(0, text).expect("type");
        } else {
            m.insert("kind", "todo").expect("kind");
            let list = m
                .insert_container("items", LoroMovableList::new())
                .expect("items");
            for (i, item) in items.iter().enumerate() {
                let it = list.insert_container(i, LoroMap::new()).expect("item");
                it.insert("done", false).expect("done");
                let t = it.insert_container("text", LoroText::new()).expect("text");
                t.insert(0, item).expect("type");
            }
        }
        self.doc.commit();
        let update = self
            .doc
            .export(loro::ExportMode::updates(&self.sent))
            .expect("export");
        self.sent = self.doc.oplog_vv();
        w.doc_push(&format!("content/{board}"), &update)
            .expect("push")
    }

    /// A widget's texts as the core keeps them now: a note's, or each item's.
    fn widget_texts(w: &mut Workspace<MemoryStore>, board: &str, id: &str) -> Vec<String> {
        let doc = loro::LoroDoc::new();
        doc.import(
            &w.doc_snapshot(&format!("content/{board}"))
                .expect("snapshot"),
        )
        .expect("import");
        let loro::LoroValue::Map(all) = doc.get_map("widgets").get_deep_value() else {
            return Vec::new();
        };
        let Some(loro::LoroValue::Map(wd)) = all.get(id) else {
            return Vec::new();
        };
        if let Some(loro::LoroValue::String(t)) = wd.get("text") {
            return vec![t.to_string()];
        }
        let Some(loro::LoroValue::List(items)) = wd.get("items") else {
            return Vec::new();
        };
        items
            .iter()
            .filter_map(|i| match i {
                loro::LoroValue::Map(m) => match m.get("text") {
                    Some(loro::LoroValue::String(t)) => Some(t.to_string()),
                    _ => None,
                },
                _ => None,
            })
            .collect()
    }

    /// A board's element as the core keeps it now.
    fn element(w: &mut Workspace<MemoryStore>, board: &str, id: &str) -> loro::LoroMapValue {
        let doc = loro::LoroDoc::new();
        doc.import(
            &w.doc_snapshot(&format!("content/{board}"))
                .expect("snapshot"),
        )
        .expect("import");
        match doc.get_map("elements").get(id) {
            Some(loro::ValueOrContainer::Value(loro::LoroValue::Map(m))) => m,
            other => panic!("no element {id}: {other:?}"),
        }
    }
}

#[test]
fn a_boards_links_are_its_text_wires_as_a_notes_are() {
    // 13 §2.8, 05 §8.2 rule 4, §8.5: `[[links]]` in a board's texts and in
    // its elements' `link` are its text wires and ghosts, kept by the core
    // as the board changes, outside undo; a deleted element says nothing.
    use loro::LoroValue;
    let mut w = ws();
    let root = w.root();
    let board = create(&mut w, &root, NodeKind::Board, "Доска");
    let goal = create(&mut w, &root, NodeKind::Task, "Цель");
    let other = create(&mut w, &root, NodeKind::Note, "Другая");
    let steps = w.history();
    let mut ed = Editor::open(&mut w, &board);
    assert!(ed.draw(
        &mut w,
        &board,
        "t1",
        &[
            ("text", LoroValue::from("См. [[Цель]]\nи [[Нигде]]")),
            ("originalText", LoroValue::from("См. [[Цель]] и [[Нигде]]")),
        ],
    ));
    assert!(ed.draw(
        &mut w,
        &board,
        "r1",
        &[
            ("type", LoroValue::from("rectangle")),
            ("link", LoroValue::from("[[Другая]]")),
        ],
    ));
    let (mut wires, ghosts) = links(&mut w, &root);
    wires.sort();
    let mut want = vec![
        (board.clone(), goal.clone()),
        (board.clone(), other.clone()),
    ];
    want.sort();
    assert_eq!(wires, want);
    assert_eq!(ghosts, vec![(board.clone(), "Нигде".to_owned())]);
    assert_eq!(
        w.history(),
        steps,
        "drawing is no step of the canvas's undo"
    );
    // The same scene again changes nothing; a deleted element, its links go.
    assert!(!ed.draw(
        &mut w,
        &board,
        "t1",
        &[
            ("text", LoroValue::from("См. [[Цель]]\nи [[Нигде]]")),
            ("originalText", LoroValue::from("См. [[Цель]] и [[Нигде]]")),
            ("version", LoroValue::I64(2)),
        ],
    ));
    assert!(ed.draw(
        &mut w,
        &board,
        "t1",
        &[
            ("isDeleted", LoroValue::Bool(true)),
            ("version", LoroValue::I64(3))
        ],
    ));
    assert_eq!(
        links(&mut w, &root),
        (vec![(board.clone(), other.clone())], vec![])
    );
    // A board's Tasks-like text lights nothing: only notes have items (13 §2.9.1).
    assert!(!ed.draw(
        &mut w,
        &board,
        "t2",
        &[("text", LoroValue::from("- [ ] сдать 📅 2026-11-02"))],
    ));
    let v = w.network_view(&root).expect("view");
    assert!(
        v.nodes
            .iter()
            .find(|n| n.id == board)
            .expect("board")
            .fold
            .is_none()
    );
}

#[test]
fn a_boards_widgets_say_their_links_too_and_a_rename_retypes_them() {
    // ADR-0006 item 4, 13 §2.8, §6.5: the texts of the widgets a board's live
    // elements show — a note's, a to-do's items — are its text wires as its
    // elements' texts are; a widget whose element is gone says nothing; a
    // rename retypes them in place, merged by character.
    use loro::LoroValue;
    let mut w = ws();
    let root = w.root();
    let board = create(&mut w, &root, NodeKind::Board, "Доска");
    let goal = create(&mut w, &root, NodeKind::Task, "Цель");
    let other = create(&mut w, &root, NodeKind::Note, "Другая");
    let mut ed = Editor::open(&mut w, &board);
    let link = |id: &str| format!("strata://{root}/widget/{board}/{id}");
    // No element shows them yet: they say nothing.
    assert!(!ed.widget(&mut w, &board, "W1", Some("См. [[Цель]]"), &[]));
    assert!(!ed.widget(
        &mut w,
        &board,
        "W2",
        None,
        &["купить", "[[Другая]] и [[Нигде]]"]
    ));
    assert_eq!(links(&mut w, &root), (vec![], vec![]));
    for (el, id) in [("e1", "W1"), ("e2", "W2")] {
        assert!(ed.draw(
            &mut w,
            &board,
            el,
            &[
                ("type", LoroValue::from("embeddable")),
                ("link", LoroValue::from(link(id).as_str())),
            ],
        ));
    }
    let (mut wires, ghosts) = links(&mut w, &root);
    wires.sort();
    let mut want = vec![
        (board.clone(), goal.clone()),
        (board.clone(), other.clone()),
    ];
    want.sort();
    assert_eq!(wires, want);
    assert_eq!(ghosts, vec![(board.clone(), "Нигде".to_owned())]);
    // A rename retypes the note's text; the wire stays.
    rename(&mut w, &goal, "Миссия");
    assert_eq!(
        Editor::widget_texts(&mut w, &board, "W1"),
        vec!["См. [[Миссия]]".to_owned()]
    );
    assert!(
        links(&mut w, &root)
            .0
            .contains(&(board.clone(), goal.clone()))
    );
    // The to-do's element deleted: its items say nothing.
    assert!(ed.draw(
        &mut w,
        &board,
        "e2",
        &[
            ("type", LoroValue::from("embeddable")),
            ("link", LoroValue::from(link("W2").as_str())),
            ("isDeleted", LoroValue::Bool(true)),
            ("version", LoroValue::I64(2)),
        ],
    ));
    assert_eq!(
        links(&mut w, &root),
        (vec![(board.clone(), goal.clone())], vec![])
    );
}

#[test]
fn a_rename_rewrites_a_boards_links_with_a_version_excalidraw_takes() {
    // 13 §6.5 on a board (13 §2.8): the texts and links that named the node
    // say its new name; the element's version goes up, so Excalidraw takes
    // the core's element over its own (ADR-0006); the wire stays.
    use loro::LoroValue;
    let mut w = ws();
    let root = w.root();
    let board = create(&mut w, &root, NodeKind::Board, "Доска");
    let goal = create(&mut w, &root, NodeKind::Task, "Цель");
    let mut ed = Editor::open(&mut w, &board);
    ed.draw(
        &mut w,
        &board,
        "t1",
        &[
            ("text", LoroValue::from("См. [[Цель]]")),
            ("originalText", LoroValue::from("См. [[Цель]]")),
            ("link", LoroValue::from("[[Цель|к цели]]")),
            ("version", LoroValue::I64(4)),
        ],
    );
    let seen = w.edited(0).seq;
    rename(&mut w, &goal, "Миссия");
    let el = Editor::element(&mut w, &board, "t1");
    let field = |k: &str| el.get(k).and_then(|v| v.as_string()).map(|s| s.to_string());
    assert_eq!(field("text").as_deref(), Some("См. [[Миссия]]"));
    assert_eq!(field("originalText").as_deref(), Some("См. [[Миссия]]"));
    assert_eq!(field("link").as_deref(), Some("[[Миссия|к цели]]"));
    assert_eq!(el.get("version"), Some(&LoroValue::I64(5)));
    assert_ne!(el.get("versionNonce"), Some(&LoroValue::I64(7)));
    assert_eq!(links(&mut w, &root).0, vec![(board.clone(), goal.clone())]);
    // The open board reads the core's edit (15 §3.4).
    assert_eq!(w.edited(seen).docs, Some(vec![format!("content/{board}")]));
}

#[test]
fn links_in_a_note_become_its_text_wires() {
    let mut w = ws();
    let root = w.root();
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let board = create(&mut w, &root, NodeKind::Board, "Доска идей");
    let steps = w.history();
    let mut ed = Editor::open(&mut w, &note);

    assert!(ed.type_text(&mut w, &note, "См. [[доска идей]] и [[Нет такой]]"));
    let v = w.network_view(&root).expect("view");
    assert_eq!(v.edges.len(), 1);
    let e = &v.edges[0];
    assert_eq!(
        (e.from.as_str(), e.to.as_str(), e.text, e.manual),
        (note.as_str(), board.as_str(), true, false)
    );
    assert_eq!(w.history(), steps, "typing is no step of the canvas's undo");

    // The same text again changes nothing.
    assert!(!ed.type_text(&mut w, &note, "См. [[Доска идей]] и [[Нет такой]]"));

    // A wire drawn by hand outlives its link (05 §8.2 rule 5).
    w.apply(
        &[Op::Connect {
            from: note.clone(),
            to: board.clone(),
        }],
        Label::new("t"),
    )
    .expect("connect");
    assert!(ed.type_text(&mut w, &note, "Без ссылок"));
    let v = w.network_view(&root).expect("view");
    assert_eq!(
        (v.edges.len(), v.edges[0].text, v.edges[0].manual),
        (1, false, true)
    );
    w.apply(
        &[Op::Disconnect {
            from: note.clone(),
            to: board,
        }],
        Label::new("t"),
    )
    .expect("cut");
    assert!(w.network_view(&root).expect("view").edges.is_empty());

    // The text is in the core: a second editor opens it.
    let again = Editor::open(&mut w, &note);
    assert_eq!(again.doc.get_text("text").to_string(), "Без ссылок");
}

#[test]
fn a_list_rolls_up_its_ticked_items_at_any_depth() {
    // A list's items are a tree in its content document (05 §4.2, 10 §2.4);
    // the bubble and the panel show the ticked of all (05 §6.4).
    let mut w = ws();
    let root = w.root();
    let list = create(&mut w, &root, NodeKind::Checklist, "Покупки");
    let fold = |w: &mut Workspace<MemoryStore>| {
        let v = w.network_view(&root).expect("view");
        let n = v.nodes.iter().find(|n| n.id == list).expect("the list");
        n.fold.clone().map(|f| (f.done, f.total, f.nearest))
    };
    assert_eq!(fold(&mut w), Some((0, 0, None)), "an empty list");

    let ed = Editor::open(&mut w, &list);
    let tree = ed.doc.get_tree(crate::workspace::LIST_ITEMS);
    let item = |parent: Option<loro::TreeID>, text: &str, done: bool| {
        let id = tree.create(parent).expect("item");
        let meta = tree.get_meta(id).expect("meta");
        meta.insert("done", done).expect("done");
        meta.insert("text", text).expect("text");
        id
    };
    let bread = item(None, "Хлеб", true);
    item(Some(bread), "Белый", true);
    let milk = item(Some(bread), "Ржаной", false);
    item(None, "Молоко", false);
    tree.delete(milk).expect("delete");
    ed.doc.commit();
    let steps = w.history();
    let update = ed
        .doc
        .export(loro::ExportMode::all_updates())
        .expect("export");
    assert!(
        !w.doc_push(&format!("content/{list}"), &update)
            .expect("push")
    );
    assert_eq!(
        w.history(),
        steps,
        "ticking is no step of the canvas's undo"
    );
    // A deleted item does not count; a nested one does.
    assert_eq!(fold(&mut w), Some((2, 3, None)));
    let d = w.node_details(&list).expect("details");
    assert_eq!(d.fold.map(|f| (f.done, f.total)), Some((2, 3)));

    // From the store too, after the workspace opens again.
    let mut again = Workspace::open(w.into_store()).expect("open");
    let d = again.node_details(&list).expect("details");
    assert_eq!(d.fold.map(|f| (f.done, f.total)), Some((2, 3)));
    let v = again.network_view(&root).expect("view");
    assert_eq!(v.nodes[0].fold.as_ref().map(|f| f.total), Some(3));

    // A note shows no roll-up.
    let note = create(&mut again, &root, NodeKind::Note, "Заметка");
    assert_eq!(again.node_details(&note).expect("details").fold, None);
}

#[test]
fn every_node_has_a_content_document() {
    // A folder's description is its content document (05 §4.2, ADR-0010).
    let mut w = ws();
    let root = w.root();
    assert!(w.doc_snapshot(&format!("content/{root}")).is_ok());
    assert!(w.doc_snapshot("net/whatever").is_err());
    assert!(
        w.doc_snapshot(&format!("content/{}", NodeId::new().to_text()))
            .is_err()
    );
}

#[test]
fn the_memory_store_counts_what_writes_it_and_not_what_reads_it() {
    // The browser keeps the store's bytes after any call that moved this
    // count (10 §3.3): a step, a revert, a copy, an asset, an editor's text.
    let mut w = ws();
    let root = w.root();
    let call = |w: &mut Workspace<MemoryStore>, json: String| {
        let out = crate::api::call(w, &json);
        assert!(!out.contains("\"type\":\"error\""), "{json}: {out}");
        out
    };
    fn moved(w: &Workspace<MemoryStore>, seen: &mut u64, what: &str) {
        assert!(w.store().revision() > *seen, "{what} wrote nothing");
        *seen = w.store().revision();
    }
    let mut seen = w.store().revision();
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    moved(&w, &mut seen, "a step");
    for read in [
        r#"{"call":"tree"}"#.to_owned(),
        r#"{"call":"journal"}"#.to_owned(),
        format!(r#"{{"call":"node","id":"{note}"}}"#),
        format!(r#"{{"call":"view","net":"{root}"}}"#),
    ] {
        call(&mut w, read.clone());
        assert_eq!(w.store().revision(), seen, "{read} wrote");
    }
    call(
        &mut w,
        format!(
            r#"{{"call":"apply","label":{{"key":"change.color"}},"ops":[{{"op":"setAttr","id":"{note}","key":"color","value":2}}]}}"#
        ),
    );
    moved(&w, &mut seen, "a colour");
    let journal: serde_json::Value =
        serde_json::from_str(&call(&mut w, r#"{"call":"journal"}"#.to_owned())).expect("json");
    let colour = journal["journal"]["entries"][0]["id"]
        .as_str()
        .expect("the colour's changeset")
        .to_owned();
    call(
        &mut w,
        format!(r#"{{"call":"revertChangeset","id":"{colour}"}}"#),
    );
    moved(&w, &mut seen, "a revert");
    call(
        &mut w,
        format!(
            r#"{{"call":"copyNode","from":"{note}","net":"{root}","x":100,"y":0,"inputs":[],"label":{{"key":"core.change.copy"}}}}"#
        ),
    );
    moved(&w, &mut seen, "a copy");
    call(&mut w, r#"{"call":"putAsset","bytes":"AQID"}"#.to_owned());
    moved(&w, &mut seen, "an asset");
    // The same bytes again: written once, never changed (10 §11).
    call(&mut w, r#"{"call":"putAsset","bytes":"AQID"}"#.to_owned());
    assert_eq!(w.store().revision(), seen, "the same asset again wrote");
    let mut ed = Editor::open(&mut w, &note);
    ed.type_text(&mut w, &note, "текст");
    moved(&w, &mut seen, "an editor's text");
}

#[test]
fn the_browser_keeps_a_workspace_as_bytes() {
    let mut w = ws();
    let root = w.root();
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    create(&mut w, &root, NodeKind::Note, "Цель");
    let mut ed = Editor::open(&mut w, &note);
    ed.type_text(&mut w, &note, "[[Цель]]");
    let before = w.network_view(&root).expect("view");
    let bytes = w.into_store().to_bytes();
    let mut again = Workspace::open(MemoryStore::from_bytes(&bytes).expect("bytes")).expect("open");
    assert_eq!(again.network_view(&root).expect("view"), before);
    let ed = Editor::open(&mut again, &note);
    assert_eq!(ed.doc.get_text("text").to_string(), "[[Цель]]");
}

fn set(
    w: &mut Workspace<MemoryStore>,
    id: &str,
    key: &str,
    value: Option<crate::value::Val>,
) -> crate::workspace::Result<crate::Changeset> {
    w.apply(
        &[Op::SetAttr {
            id: id.to_owned(),
            key: key.to_owned(),
            value,
        }],
        Label::new("t.attr"),
    )
}

#[test]
fn attributes_take_only_the_values_of_05_6() {
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Task, "A");
    set(&mut w, &a, "status", Some(Val::str("doing"))).expect("status");
    set(&mut w, &a, "deadline", Some(Val::str("2026-02-28"))).expect("deadline");
    set(&mut w, &a, "start", Some(Val::str("2024-02-29"))).expect("leap day");
    // A time of day too, as Obsidian's datetime (05 §6.1).
    set(&mut w, &a, "start", Some(Val::str("2024-02-29T09:05"))).expect("a day and a time");
    set(&mut w, &a, "start", Some(Val::str("2024-02-29"))).expect("the day alone again");
    set(&mut w, &a, "priority", Some(Val::str("urgent"))).expect("priority");
    set(&mut w, &a, "color", Some(Val::Int(7))).expect("colour");
    for (key, bad) in [
        ("status", Val::str("someday")),
        ("deadline", Val::str("2026-02-30")),
        ("deadline", Val::str("30.10.2026")),
        ("deadline", Val::str("2026-02-28T24:00")),
        ("deadline", Val::str("2026-02-28T9:05")),
        ("deadline", Val::str("2026-02-30T10:00")),
        ("start", Val::str("2026-02-28T10:00:00")),
        ("priority", Val::Int(3)),
        ("color", Val::Int(8)),
        ("weather", Val::str("sunny")),
    ] {
        assert!(
            set(&mut w, &a, key, Some(bad.clone())).is_err(),
            "{key} = {bad:?}"
        );
    }
    let n = &w.network_view(&root).expect("view").nodes[0];
    assert_eq!(n.attrs.status.as_deref(), Some("doing"));
    assert_eq!(n.attrs.deadline.as_deref(), Some("2026-02-28"));
    assert_eq!(n.attrs.priority.as_deref(), Some("urgent"));
    assert_eq!(n.attrs.color, Some(7));
    // «Ноды» frame the icon in it (owner 2026-11-15).
    let item = w
        .tree()
        .into_iter()
        .find(|i| i.id == a)
        .expect("in the tree");
    assert_eq!(item.color, Some(7));
    // Cleared, and back with undo.
    set(&mut w, &a, "status", None).expect("clear");
    assert_eq!(
        w.network_view(&root).expect("view").nodes[0].attrs.status,
        None
    );
    w.undo().expect("undo");
    assert_eq!(
        w.network_view(&root).expect("view").nodes[0]
            .attrs
            .status
            .as_deref(),
        Some("doing")
    );
}

#[test]
fn people_are_assigned_and_only_people_of_the_workspace() {
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Task, "A");
    let anton = NodeId::new().to_text();
    w.apply(
        &[Op::AddPerson {
            id: Some(anton.clone()),
            name: " Антон ".to_owned(),
            color: Some(3),
        }],
        Label::new("t.person"),
    )
    .expect("person");
    let assign = |w: &mut Workspace<MemoryStore>, person: &str, on: bool| {
        w.apply(
            &[Op::Assign {
                id: a.clone(),
                person: person.to_owned(),
                on,
            }],
            Label::new("t.assign"),
        )
    };
    assign(&mut w, &anton, true).expect("assign");
    assert!(
        assign(&mut w, &NodeId::new().to_text(), true).is_err(),
        "a stranger"
    );
    assert_eq!(
        w.network_view(&root).expect("view").nodes[0]
            .attrs
            .assignees,
        vec![anton.clone()]
    );
    assert_eq!(
        w.people(),
        vec![crate::Person {
            id: anton.clone(),
            name: "Антон".to_owned(),
            color: 3
        }]
    );
    assign(&mut w, &anton, false).expect("unassign");
    assert!(
        w.network_view(&root).expect("view").nodes[0]
            .attrs
            .assignees
            .is_empty()
    );
}

#[test]
fn task_fields_belong_to_tasks_and_projects() {
    use crate::value::Val;
    // ADR-0010: status, priority, dates and assignees are a task's fields.
    let mut w = ws();
    let root = w.root();
    let task = create(&mut w, &root, NodeKind::Task, "Боёвка");
    let project = create(&mut w, &root, NodeKind::Project, "Срез");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let folder = create(&mut w, &root, NodeKind::Network, "Папка");
    for id in [&task, &project] {
        set(&mut w, id, "status", Some(Val::str("doing"))).expect("status");
        set(&mut w, id, "priority", Some(Val::str("high"))).expect("priority");
        set(&mut w, id, "deadline", Some(Val::str("2026-11-01"))).expect("deadline");
    }
    for id in [&note, &folder] {
        assert!(set(&mut w, id, "status", Some(Val::str("doing"))).is_err());
        assert!(set(&mut w, id, "deadline", Some(Val::str("2026-11-01"))).is_err());
        // Colour is everyone's.
        set(&mut w, id, "color", Some(Val::Int(2))).expect("colour");
        // A field left from before ADR-0010 can still be cleared.
        set(&mut w, id, "status", None).expect("clearing is open to any kind");
        set(&mut w, id, "deadline", None).expect("clearing is open to any kind");
    }
    assert!(set(&mut w, &task, "url", None).is_ok());
    w.apply(
        &[Op::AddPerson {
            id: Some("p1".to_owned()),
            name: "Иван".to_owned(),
            color: None,
        }],
        Label::new("t.person"),
    )
    .expect("person");
    let assign = |id: &str| Op::Assign {
        id: id.to_owned(),
        person: "p1".to_owned(),
        on: true,
    };
    w.apply(&[assign(&task)], Label::new("t"))
        .expect("a task's assignee");
    assert!(w.apply(&[assign(&note)], Label::new("t")).is_err());
    let unassign = Op::Assign {
        id: note.clone(),
        person: "p1".to_owned(),
        on: false,
    };
    assert!(w.apply(&[unassign], Label::new("t")).is_ok());
    // An asset's fields are an asset's.
    assert!(set(&mut w, &task, "url", Some(Val::str("https://example.org"))).is_err());
    // «Ноды» show the deadline's state (Q-07-22): the tree carries it.
    let row = w
        .tree()
        .into_iter()
        .find(|i| i.id == task)
        .expect("in the tree");
    assert_eq!(row.deadline.as_deref(), Some("2026-11-01"));
    // The description is the node's own content document (05 §4.2).
    assert!(w.doc_snapshot(&format!("content/{task}")).is_ok());
    assert!(w.doc_snapshot(&format!("content/{folder}")).is_ok());
}

#[test]
fn one_dives_into_folders_and_projects_not_tasks() {
    let mut w = ws();
    let root = w.root();
    let task = create(&mut w, &root, NodeKind::Task, "Задача");
    let project = create(&mut w, &root, NodeKind::Project, "Проект");
    create(&mut w, &project, NodeKind::Task, "Внутри проекта");
    let into_task = w.apply(
        &[Op::CreateNode {
            id: None,
            kind: NodeKind::Note,
            name: "Нельзя".to_owned(),
            net: task.clone(),
            x: 0.0,
            y: 0.0,
        }],
        Label::new("t"),
    );
    assert!(into_task.is_err(), "a task has no canvas (ADR-0010)");
    assert!(w.network_view(&project).is_ok());
    assert!(w.network_view(&task).is_err());
}

#[test]
fn subtasks_are_the_tasks_a_task_wires_to() {
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let task = create(&mut w, &root, NodeKind::Task, "Боёвка");
    let anim = create(&mut w, &root, NodeKind::Task, "Анимации");
    let hit = create(&mut w, &root, NodeKind::Task, "Хитбоксы");
    let deep = create(&mut w, &root, NodeKind::Task, "Глубже");
    let spec = create(&mut w, &root, NodeKind::Note, "Спецификация");
    let wire = |from: &str, to: &str| Op::Connect {
        from: from.to_owned(),
        to: to.to_owned(),
    };
    w.apply(
        &[
            wire(&task, &anim),
            wire(&task, &hit),
            wire(&hit, &deep),
            // A cycle and a second parent: each subtask counts once.
            wire(&deep, &task),
            wire(&anim, &deep),
            // A note is a material, not a subtask.
            wire(&task, &spec),
        ],
        Label::new("t.wires"),
    )
    .expect("wires");
    set(&mut w, &anim, "status", Some(Val::str("done"))).expect("done");
    set(&mut w, &anim, "deadline", Some(Val::str("2026-10-01"))).expect("d0");
    set(&mut w, &hit, "deadline", Some(Val::str("2026-11-03"))).expect("d1");
    set(&mut w, &deep, "deadline", Some(Val::str("2026-11-01"))).expect("d2");

    let view = w.network_view(&root).expect("view");
    let fold_of = |id: &str| {
        view.nodes
            .iter()
            .find(|n| n.id == id)
            .and_then(|n| n.fold.clone())
            .expect("a task has a fold")
    };
    let f = fold_of(&task);
    assert_eq!((f.done, f.total), (1, 3), "the whole depth, each once");
    assert_eq!(
        f.nearest.as_deref(),
        Some("2026-11-01"),
        "a finished one's deadline does not count"
    );
    let f = fold_of(&hit);
    assert_eq!(
        (f.done, f.total),
        (1, 3),
        "through the cycle back to the top and down again"
    );

    // The checklist preview: subtasks by wires, each node once.
    let d = w.node_details(&task).expect("details");
    let names: Vec<(&str, Vec<&str>)> = d
        .subtasks
        .iter()
        .map(|r| {
            (
                r.name.as_str(),
                r.rows.iter().map(|c| c.name.as_str()).collect(),
            )
        })
        .collect();
    assert_eq!(
        names,
        vec![("Анимации", vec!["Глубже"]), ("Хитбоксы", vec![])],
        "creation order; «Глубже» once, under its first parent"
    );
    assert!(
        d.outputs.iter().any(|l| l.name == "Спецификация"),
        "materials are the wires out to other kinds"
    );
    assert!(w.node_details(&spec).expect("note").subtasks.is_empty());
}

#[test]
fn a_project_rolls_up_the_tasks_inside_and_their_subtasks() {
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let project = create(&mut w, &root, NodeKind::Project, "Срез");
    let a = create(&mut w, &project, NodeKind::Task, "Боёвка");
    let b = create(&mut w, &project, NodeKind::Task, "Анимации");
    let folder = create(&mut w, &project, NodeKind::Network, "Арт");
    let c = create(&mut w, &folder, NodeKind::Task, "Свет");
    create(&mut w, &project, NodeKind::Network, "Пустая папка");
    // Subtask by a wire, placed elsewhere.
    let far = create(&mut w, &root, NodeKind::Task, "Снаружи");
    w.apply(
        &[
            Op::Connect {
                from: a.clone(),
                to: b.clone(),
            },
            Op::Connect {
                from: a.clone(),
                to: far.clone(),
            },
        ],
        Label::new("t.wires"),
    )
    .expect("wires");
    set(&mut w, &c, "status", Some(Val::str("done"))).expect("done");

    let d = w.node_details(&project).expect("details");
    let fold = d.fold.clone().expect("a project has a fold");
    assert_eq!(
        (fold.done, fold.total),
        (1, 4),
        "inside at any depth, and by wires"
    );
    // The preview: tasks inside that are nobody's subtask here; folders with tasks.
    let rows: Vec<(&str, Vec<&str>)> = d
        .subtasks
        .iter()
        .map(|r| {
            (
                r.name.as_str(),
                r.rows.iter().map(|c| c.name.as_str()).collect(),
            )
        })
        .collect();
    assert_eq!(
        rows,
        vec![
            ("Боёвка", vec!["Анимации", "Снаружи"]),
            ("Арт", vec!["Свет"]),
        ]
    );
    // A folder's own roll-up counts the tasks inside too.
    let outside = w.network_view(&project).expect("view");
    let art = outside
        .nodes
        .iter()
        .find(|n| n.id == folder)
        .expect("folder");
    assert_eq!(art.fold.as_ref().map(|f| (f.done, f.total)), Some((1, 1)));
}

#[test]
fn a_project_preview_shows_what_its_roll_up_counts() {
    let mut w = ws();
    let root = w.root();
    let project = create(&mut w, &root, NodeKind::Project, "Срез");
    // A cycle of wires with no root inside the project.
    let a = create(&mut w, &project, NodeKind::Task, "Сценарий");
    let b = create(&mut w, &project, NodeKind::Task, "Раскадровка");
    // A folder with a task, wired from a task: a material, still a row.
    let lead = create(&mut w, &project, NodeKind::Task, "Арт-дирекция");
    let folder = create(&mut w, &project, NodeKind::Network, "Арт");
    create(&mut w, &folder, NodeKind::Task, "Свет");
    let wire = |from: &str, to: &str| Op::Connect {
        from: from.to_owned(),
        to: to.to_owned(),
    };
    w.apply(
        &[wire(&a, &b), wire(&b, &a), wire(&lead, &folder)],
        Label::new("t.wires"),
    )
    .expect("wires");

    let d = w.node_details(&project).expect("details");
    let fold = d.fold.clone().expect("a project has a fold");
    assert_eq!(fold.total, 4, "the roll-up counts every task");
    let rows: Vec<(&str, Vec<&str>)> = d
        .subtasks
        .iter()
        .map(|r| {
            (
                r.name.as_str(),
                r.rows.iter().map(|c| c.name.as_str()).collect(),
            )
        })
        .collect();
    assert_eq!(
        rows,
        vec![
            ("Арт-дирекция", vec![]),
            ("Арт", vec!["Свет"]),
            ("Сценарий", vec!["Раскадровка"]),
        ],
        "a folder a task wires to stays; a cycle shows from its first task"
    );
    fn tasks(rows: &[crate::workspace::TaskRow]) -> u32 {
        rows.iter()
            .map(|r| u32::from(r.kind.is_task()) + tasks(&r.rows))
            .sum()
    }
    assert_eq!(tasks(&d.subtasks), fold.total, "each counted task once");
}

#[test]
fn dependencies_are_the_wires_in_and_out() {
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Note, "Прототип");
    let b = create(&mut w, &root, NodeKind::Note, "Боёвка");
    let c = create(&mut w, &root, NodeKind::Note, "Плейтест");
    w.apply(
        &[
            Op::Connect {
                from: a.clone(),
                to: b.clone(),
            },
            Op::Connect {
                from: b.clone(),
                to: c.clone(),
            },
        ],
        Label::new("t"),
    )
    .expect("wires");
    let d = w.node_details(&b).expect("details");
    assert_eq!(
        d.inputs.iter().map(|l| l.name.as_str()).collect::<Vec<_>>(),
        vec!["Прототип"]
    );
    assert_eq!(
        d.outputs
            .iter()
            .map(|l| l.name.as_str())
            .collect::<Vec<_>>(),
        vec!["Плейтест"]
    );
}

#[test]
fn a_picture_is_an_asset_by_its_hash_and_travels_in_the_archive() {
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let media = create(&mut w, &root, NodeKind::Asset, "Скетч");
    let png = b"\x89PNG not really".to_vec();
    let sha = w.put_asset(&png).expect("asset");
    assert_eq!(sha.len(), 64);
    assert_eq!(
        w.put_asset(&png).expect("again"),
        sha,
        "the same bytes, the same id"
    );
    set(&mut w, &media, "asset", Some(Val::str(sha.clone()))).expect("picture");
    assert!(set(&mut w, &media, "asset", Some(Val::str("not-a-hash"))).is_err());
    set(&mut w, &media, "mime", Some(Val::str("image/png"))).expect("type");
    assert!(set(&mut w, &media, "mime", Some(Val::str("png"))).is_err());
    set(
        &mut w,
        &media,
        "url",
        Some(Val::str("https://example.org/a b")),
    )
    .unwrap_err();
    set(
        &mut w,
        &media,
        "url",
        Some(Val::str("https://example.org/a")),
    )
    .expect("link");
    set(&mut w, &media, "icon", Some(Val::str("filetype-video"))).expect("icon");
    assert!(set(&mut w, &media, "icon", Some(Val::str("../x"))).is_err());
    // A preset of 07 §6.3 too (05 §4.1 `IconRef`).
    set(
        &mut w,
        &media,
        "icon",
        Some(Val::str("game-icons/lorc/eyeball")),
    )
    .expect("preset");
    set(&mut w, &media, "icon", Some(Val::str("filetype-video"))).expect("back");
    let d = w.node_details(&media).expect("details");
    assert_eq!(d.attrs.mime.as_deref(), Some("image/png"));
    assert_eq!(d.attrs.icon.as_deref(), Some("filetype-video"));
    assert_eq!(w.asset(&sha).expect("read"), Some(png.clone()));

    let zip = crate::archive::export(&w).expect("export");
    let unpacked = crate::archive::unpack(&zip).expect("unpack");
    let again = crate::archive::import(&unpacked, MemoryStore::default(), false).expect("import");
    assert_eq!(again.asset(&sha).expect("read"), Some(png));
    // And through the browser's bytes.
    let back =
        Workspace::open(MemoryStore::from_bytes(&again.into_store().to_bytes()).expect("bytes"))
            .expect("open");
    assert!(back.asset(&sha).expect("read").is_some());
}

#[test]
fn any_node_takes_an_icon_preset_and_only_an_asset_a_chrome_icon() {
    // 05 §4.1: `icon` is an `IconRef` — a preset `game-icons/<author>/<id>`
    // (07 §6.3) on any node; a Chrome icon by name is an asset's (05 §4.4).
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    for kind in [
        NodeKind::Network,
        NodeKind::Project,
        NodeKind::Task,
        NodeKind::Note,
        NodeKind::Board,
        NodeKind::Checklist,
    ] {
        let n = create(&mut w, &root, kind, "Нода");
        set(
            &mut w,
            &n,
            "icon",
            Some(Val::str("game-icons/lorc/compass")),
        )
        .expect("preset");
        assert_eq!(
            w.node_details(&n).expect("details").attrs.icon.as_deref(),
            Some("game-icons/lorc/compass")
        );
        assert!(
            set(&mut w, &n, "icon", Some(Val::str("filetype-video"))).is_err(),
            "{kind:?}: a Chrome icon is an asset's"
        );
        set(&mut w, &n, "icon", None).expect("back to the kind's");
        assert_eq!(w.node_details(&n).expect("details").attrs.icon, None);
    }
    let n = create(&mut w, &root, NodeKind::Note, "Заметка");
    for bad in [
        "game-icons/lorc",
        "game-icons/../compass",
        "game-icons/Lorc/compass",
        "icons/lorc/compass",
        "game-icons/lorc/compass/x",
    ] {
        assert!(
            set(&mut w, &n, "icon", Some(Val::str(bad))).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn ones_own_icon_is_a_stored_picture_and_its_style() {
    // 07 §6.5–6.6: one's own icon keeps the original's SHA-256 and the style
    // it is drawn in, one spelling per style; the mask is a derivative (05 §12).
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let sha = w.put_asset(b"\x89PNG a picture").expect("store");
    for kind in [NodeKind::Network, NodeKind::Task, NodeKind::Asset] {
        let n = create(&mut w, &root, kind, "Нода");
        for good in [
            format!("asset/{sha}/engraving"),
            format!("asset/{sha}/pixel/t96"),
            format!("asset/{sha}/silhouette/i"),
            format!("asset/{sha}/photo/t0/i"),
            format!("asset/{sha}/as-is/t255/i"),
            // Only the transparent as background (07 §6.4).
            format!("asset/{sha}/silhouette/a"),
            format!("asset/{sha}/engraving/t40/a/i"),
        ] {
            set(&mut w, &n, "icon", Some(Val::str(good.clone()))).expect(&good);
            let icon = w.node_details(&n).expect("details").attrs.icon;
            assert_eq!(icon.as_deref(), Some(good.as_str()), "{kind:?}");
        }
    }
    let n = create(&mut w, &root, NodeKind::Note, "Заметка");
    let missing = "0".repeat(64);
    for bad in [
        // The original is not in the store.
        format!("asset/{missing}/engraving"),
        // Not a SHA-256.
        format!("asset/{}/engraving", &sha[..63]),
        // No style, or one 07 §6.5 does not know.
        format!("asset/{sha}"),
        format!("asset/{sha}/"),
        format!("asset/{sha}/sepia"),
        // A threshold out of 0–255 or spelled otherwise.
        format!("asset/{sha}/pixel/t256"),
        format!("asset/{sha}/pixel/t"),
        format!("asset/{sha}/pixel/t-1"),
        format!("asset/{sha}/pixel/t+9"),
        format!("asset/{sha}/pixel/t09"),
        // Twice, out of order, or more.
        format!("asset/{sha}/pixel/t9/t9"),
        format!("asset/{sha}/pixel/i/t9"),
        format!("asset/{sha}/pixel/i/i"),
        format!("asset/{sha}/pixel/i/"),
        format!("asset/{sha}/pixel/x"),
        format!("asset/{sha}/pixel/a/a"),
        format!("asset/{sha}/pixel/i/a"),
        format!("asset/{sha}/pixel/a/t9"),
    ] {
        assert!(
            set(&mut w, &n, "icon", Some(Val::str(bad.clone()))).is_err(),
            "{bad}"
        );
    }
    assert_eq!(w.node_details(&n).expect("details").attrs.icon, None);
    // The original goes along with the workspace (10 §3.5).
    let icon = format!("asset/{sha}/engraving/t128");
    set(&mut w, &n, "icon", Some(Val::str(icon.clone()))).expect("own icon");
    let zip = crate::archive::export(&w).expect("export");
    let unpacked = crate::archive::unpack(&zip).expect("unpack");
    let again = crate::archive::import(&unpacked, MemoryStore::default(), false).expect("import");
    assert!(again.asset(&sha).expect("read").is_some());
    let back = again.node_details(&n).expect("details");
    assert_eq!(back.attrs.icon.as_deref(), Some(icon.as_str()));
}

#[test]
fn a_kinds_icon_is_the_workspaces_setting_one_step_of_undo() {
    // 05 §3, §4.1 (S10 step 5): what the nodes of a kind without an icon of
    // their own show is the workspace's — a preset, or one's own icon whose
    // original is stored; an asset has none; one step of undo each.
    let mut w = ws();
    let root = w.root();
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let shown = |w: &mut Workspace<MemoryStore>| w.network_view(&root).expect("view").kind_icons;
    let step = |w: &mut Workspace<MemoryStore>, kind: NodeKind, icon: Option<&str>| {
        w.apply(
            &[Op::SetKindIcon {
                kind,
                icon: icon.map(str::to_owned),
            }],
            Label::new("t.kindIcon"),
        )
    };
    assert!(shown(&mut w).is_empty());
    step(&mut w, NodeKind::Note, Some("game-icons/lorc/quill")).expect("preset");
    assert_eq!(
        shown(&mut w).get("note").map(String::as_str),
        Some("game-icons/lorc/quill")
    );
    // The node keeps no icon of its own: it shows its kind's.
    assert_eq!(w.node_details(&note).expect("details").attrs.icon, None);
    w.undo().expect("undo");
    assert!(shown(&mut w).is_empty());
    w.redo().expect("redo");
    assert_eq!(shown(&mut w).len(), 1);
    // One's own icon, its original stored, is among «Свои» (07 §6.5).
    let sha = w.put_asset(b"\x89PNG a kind's").expect("store");
    let own = format!("asset/{sha}/silhouette");
    step(&mut w, NodeKind::Task, Some(&own)).expect("own icon");
    assert_eq!(w.own_icons(), vec![own.clone()]);
    // An asset has none; a value a node would not take is refused.
    let missing = format!("asset/{}/engraving", "0".repeat(64));
    for (kind, bad) in [
        (NodeKind::Asset, "game-icons/lorc/quill"),
        (NodeKind::Note, "filetype-pdf"),
        (NodeKind::Note, missing.as_str()),
        (NodeKind::Note, "asset/xyz"),
    ] {
        assert!(step(&mut w, kind, Some(bad)).is_err(), "{kind:?} {bad}");
    }
    // `null` gives the kind its built-in glyph back.
    step(&mut w, NodeKind::Note, None).expect("back");
    assert_eq!(shown(&mut w).keys().collect::<Vec<_>>(), vec!["task"]);
    // It goes along with the workspace (10 §3.5).
    let zip = crate::archive::export(&w).expect("export");
    let unpacked = crate::archive::unpack(&zip).expect("unpack");
    let again = crate::archive::import(&unpacked, MemoryStore::default(), false).expect("import");
    assert_eq!(again.kind_icons().get("task"), Some(&own));
}

#[test]
fn the_palettes_own_row_is_the_own_icons_live_nodes_have() {
    // 07 §6.5: «Свои» of the palette `Z` — each own icon of the workspace's
    // live nodes once, in any network, the one most nodes have first; a
    // preset is no own icon, and a node in the trash lends its icon no more.
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    assert!(w.own_icons().is_empty());
    let a = w.put_asset(b"\x89PNG one").expect("store");
    let b = w.put_asset(b"\x89PNG two").expect("store");
    let one = format!("asset/{a}/engraving");
    let two = format!("asset/{b}/pixel/t96/i");
    let net = create(&mut w, &root, NodeKind::Network, "Сеть");
    let n1 = create(&mut w, &root, NodeKind::Note, "1");
    let n2 = create(&mut w, &net, NodeKind::Task, "2");
    let n3 = create(&mut w, &net, NodeKind::Note, "3");
    let n4 = create(&mut w, &root, NodeKind::Note, "4");
    for (n, icon) in [(&n1, &one), (&n2, &two), (&n3, &two)] {
        set(&mut w, n, "icon", Some(Val::str(icon.clone()))).expect("own icon");
    }
    set(&mut w, &n4, "icon", Some(Val::str("game-icons/lorc/ace"))).expect("preset");
    assert_eq!(w.own_icons(), vec![two.clone(), one.clone()]);
    // The same picture in another style is another icon.
    let restyled = format!("asset/{a}/silhouette");
    set(&mut w, &n4, "icon", Some(Val::str(restyled.clone()))).expect("own icon");
    assert_eq!(
        w.own_icons(),
        vec![two.clone(), one.clone(), restyled.clone()]
    );
    // The network goes to the trash with its nodes: their icon goes from the row.
    w.apply(
        &[Op::Trash {
            ids: vec![net.clone()],
        }],
        Label::new("t.trash"),
    )
    .expect("trash");
    let mut rest = vec![one.clone(), restyled.clone()];
    rest.sort();
    assert_eq!(w.own_icons(), rest);
    w.apply(&[Op::Restore { ids: vec![net] }], Label::new("t.restore"))
        .expect("restore");
    assert_eq!(w.own_icons(), vec![two, one, restyled]);
    // Back to the kind's icon: the row forgets it.
    set(&mut w, &n1, "icon", None).expect("kind's icon");
    let icons = w.own_icons();
    assert!(!icons.iter().any(|i| i.contains("/engraving")), "{icons:?}");
}

#[test]
fn the_star_map_reads_every_live_wire() {
    let mut w = ws();
    let root = w.root();
    let folder = create(&mut w, &root, NodeKind::Network, "Арт");
    let a = create(&mut w, &root, NodeKind::Note, "Идея");
    let b = create(&mut w, &folder, NodeKind::Note, "Эскиз");
    let c = create(&mut w, &folder, NodeKind::Note, "Черновик");
    let wire = |from: &str, to: &str| Op::Connect {
        from: from.to_owned(),
        to: to.to_owned(),
    };
    w.apply(&[wire(&a, &b), wire(&b, &c)], Label::new("t.wires"))
        .expect("wires");
    let ends = |w: &Workspace<MemoryStore>| -> Vec<(String, String)> {
        w.wires().into_iter().map(|e| (e.from, e.to)).collect()
    };
    let mut all = vec![(a.clone(), b.clone()), (b.clone(), c.clone())];
    all.sort();
    assert_eq!(ends(&w), all, "across networks, from every network");
    w.apply(
        &[Op::Trash {
            ids: vec![c.clone()],
        }],
        Label::new("t.trash"),
    )
    .expect("trash");
    assert_eq!(
        ends(&w),
        vec![(a.clone(), b.clone())],
        "a wire of a node in the trash stays hidden"
    );
}

#[test]
fn a_kind_changes_between_task_project_and_folder_only() {
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let task = create(&mut w, &root, NodeKind::Task, "Боёвка");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let set_kind = |id: &str, kind: NodeKind| Op::SetKind {
        id: id.to_owned(),
        kind,
    };
    // A task becomes a project: one dives into it now (05 §4.2).
    w.apply(&[set_kind(&task, NodeKind::Project)], Label::new("t.kind"))
        .expect("task → project");
    create(&mut w, &task, NodeKind::Task, "Внутри");
    assert!(w.network_view(&task).is_ok());
    // A project with something inside stays a project.
    assert!(
        w.apply(&[set_kind(&task, NodeKind::Task)], Label::new("t"))
            .is_err()
    );
    // A project becomes a folder: its task fields go in the same step.
    set(&mut w, &task, "status", Some(Val::str("doing"))).expect("status");
    w.apply(&[set_kind(&task, NodeKind::Network)], Label::new("t.kind"))
        .expect("project → folder");
    let d = w.node_details(&task).expect("details");
    assert_eq!(d.kind, NodeKind::Network);
    assert_eq!(d.attrs.status, None);
    // Undo brings the project and its status back.
    w.undo().expect("undo");
    let d = w.node_details(&task).expect("details");
    assert_eq!(d.kind, NodeKind::Project);
    assert_eq!(d.attrs.status.as_deref(), Some("doing"));
    // Other kinds and the root keep theirs.
    assert!(
        w.apply(&[set_kind(&note, NodeKind::Task)], Label::new("t"))
            .is_err()
    );
    assert!(
        w.apply(&[set_kind(&root, NodeKind::Project)], Label::new("t"))
            .is_err()
    );
}

#[test]
fn a_network_keeps_its_wire_style_one_step_of_undo() {
    use crate::WireStyle;
    let mut w = ws();
    let root = w.root();
    assert_eq!(
        w.network_view(&root).expect("view").wire_style,
        None,
        "a network draws Bézier wires until it is told otherwise (06 §6.2)"
    );
    let folder = create(&mut w, &root, NodeKind::Network, "Папка");
    let style = |w: &mut Workspace<MemoryStore>, net: &str, s: Option<WireStyle>| {
        w.apply(
            &[Op::SetWireStyle {
                net: net.to_owned(),
                style: s,
            }],
            Label::new("t.style"),
        )
    };
    style(&mut w, &root, Some(WireStyle::Straight)).expect("straight");
    assert_eq!(
        w.network_view(&root).expect("view").wire_style,
        Some(WireStyle::Straight)
    );
    assert_eq!(
        w.network_view(&folder).expect("view").wire_style,
        None,
        "the style is the network's own (05 §9.2): the folder inside keeps its"
    );
    style(&mut w, &root, Some(WireStyle::Kinetic)).expect("kinetic");
    w.undo().expect("undo");
    assert_eq!(
        w.network_view(&root).expect("view").wire_style,
        Some(WireStyle::Straight),
        "a change of style is one step of undo"
    );
    style(&mut w, &root, None).expect("clear");
    assert_eq!(w.network_view(&root).expect("view").wire_style, None);
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    assert!(
        style(&mut w, &note, Some(WireStyle::Bezier)).is_err(),
        "only a folder or a project has a network to style"
    );
    style(&mut w, &folder, Some(WireStyle::Kinetic)).expect("kinetic");
    let mut again = Workspace::open(w.into_store()).expect("open");
    assert_eq!(
        again.network_view(&folder).expect("view").wire_style,
        Some(WireStyle::Kinetic),
        "the style is written with its network's document"
    );
}

#[test]
fn a_link_preview_is_the_systems_step_and_names_only_an_unnamed_link() {
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let url = "https://www.example.org/mill?x=1";
    let link = create(&mut w, &root, NodeKind::Asset, "www.example.org");
    set(&mut w, &link, "url", Some(Val::str(url))).expect("link");
    let steps = w.history();
    assert_eq!(w.link_of(&link).expect("link of"), Some(url.to_owned()));
    let picture = b"\x89PNG preview".to_vec();
    assert!(
        w.apply_preview(&link, url, Some("  Старая   мельница\n"), Some(&picture))
            .expect("preview")
    );
    let d = w.node_details(&link).expect("details");
    assert_eq!(
        d.name, "Старая мельница",
        "a link named by its host takes the page's title"
    );
    let sha = d.attrs.preview.expect("a preview");
    assert_eq!(w.asset(&sha).expect("asset"), Some(picture.clone()));
    assert_eq!(
        w.history(),
        steps,
        "the preview is derived: no step of the user's undo (05 §11)"
    );
    assert!(
        !w.apply_preview(&link, url, Some("Старая мельница"), Some(&picture))
            .expect("again"),
        "the same preview again changes nothing"
    );

    // A name the user gave stays.
    w.apply(
        &[Op::Rename {
            id: link.clone(),
            name: "Референс".to_owned(),
        }],
        Label::new("t.rename"),
    )
    .expect("rename");
    w.apply_preview(&link, url, Some("Другой заголовок"), None)
        .expect("title only");
    assert_eq!(w.node_details(&link).expect("details").name, "Референс");

    // A preview late for a link changed meanwhile is dropped; a new link drops the old preview.
    let other = "https://example.com/";
    set(&mut w, &link, "url", Some(Val::str(other))).expect("another link");
    assert_eq!(w.node_details(&link).expect("details").attrs.preview, None);
    assert!(
        !w.apply_preview(&link, url, Some("Поздно"), Some(&picture))
            .expect("late")
    );
    w.undo().expect("undo");
    assert_eq!(
        w.node_details(&link).expect("details").attrs.preview,
        Some(sha),
        "undo of the new link brings its preview back"
    );

    // Only a link asset has a preview.
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    assert!(!w.apply_preview(&note, url, Some("x"), None).expect("note"));
    assert!(set(&mut w, &note, "preview", Some(Val::str("0".repeat(64)))).is_err());
    let bare = create(&mut w, &root, NodeKind::Asset, "");
    set(&mut w, &bare, "url", Some(Val::str("http://[::1]:8080/a"))).expect("v6");
    w.apply_preview(&bare, "http://[::1]:8080/a", Some("Локально"), None)
        .expect("v6 preview");
    assert_eq!(w.node_details(&bare).expect("details").name, "Локально");
}

fn flag(
    w: &mut Workspace<MemoryStore>,
    id: &str,
    flag: crate::Flag,
    on: bool,
) -> crate::workspace::Result<crate::Changeset> {
    w.apply(
        &[Op::SetFlag {
            id: id.to_owned(),
            flag,
            on,
        }],
        Label::new("t.flag"),
    )
}

#[test]
fn a_flag_is_set_and_cleared_in_one_step_each() {
    use crate::Flag;
    let mut w = ws();
    let root = w.root();
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let flags = |w: &mut Workspace<MemoryStore>| {
        let root = w.root();
        let v = w.network_view(&root).expect("view");
        v.nodes[0].attrs.flags.clone()
    };
    flag(&mut w, &note, Flag::Template, true).expect("template");
    flag(&mut w, &note, Flag::Key, true).expect("key");
    assert_eq!(
        flags(&mut w),
        vec![Flag::Key, Flag::Template],
        "flags come in the order of 05 §7"
    );
    let tree = w.tree();
    let item = tree.iter().find(|i| i.id == note).expect("in the tree");
    assert_eq!(
        item.flags,
        vec![Flag::Key, Flag::Template],
        "the tree carries them for the Tab menu's templates (06 §5.2)"
    );
    w.undo().expect("undo");
    assert_eq!(
        flags(&mut w),
        vec![Flag::Template],
        "each switch is one step (06 §8)"
    );
    flag(&mut w, &note, Flag::Template, false).expect("off");
    assert!(flags(&mut w).is_empty());
    flag(&mut w, &note, Flag::HideAi, true).expect("the model holds every bit from the MVP");
    w.apply(
        &[Op::Trash {
            ids: vec![note.clone()],
        }],
        Label::new("t.trash"),
    )
    .expect("trash");
    assert!(
        flag(&mut w, &note, Flag::Key, true).is_err(),
        "a node in the trash takes no flags"
    );
    w.undo().expect("restore");
    let mut again = Workspace::open(w.into_store()).expect("open");
    assert_eq!(flags(&mut again), vec![Flag::HideAi], "flags are stored");
}

#[test]
fn a_paused_task_stays_out_of_roll_ups() {
    // ADR-0014: «Приостановлено» does what the flag «Пауза» did (05 §7).
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let project = create(&mut w, &root, NodeKind::Project, "Срез");
    let a = create(&mut w, &project, NodeKind::Task, "Боёвка");
    let b = create(&mut w, &project, NodeKind::Task, "Анимации");
    let art = create(&mut w, &project, NodeKind::Project, "Арт");
    create(&mut w, &art, NodeKind::Task, "Свет");
    let far = create(&mut w, &root, NodeKind::Task, "Снаружи");
    w.apply(
        &[Op::Connect {
            from: a.clone(),
            to: far.clone(),
        }],
        Label::new("t.wire"),
    )
    .expect("wire");
    set(&mut w, &a, "status", Some(Val::str("done"))).expect("done");
    let fold = |w: &Workspace<MemoryStore>| {
        let f = w
            .node_details(&project)
            .expect("details")
            .fold
            .expect("fold");
        (f.done, f.total)
    };
    let rows = |w: &Workspace<MemoryStore>| -> Vec<String> {
        let d = w.node_details(&project).expect("details");
        d.subtasks.iter().map(|r| r.name.clone()).collect()
    };
    let paused = Some(Val::str(crate::workspace::PAUSED));
    assert_eq!(fold(&w), (1, 5));
    set(&mut w, &b, "status", paused.clone()).expect("pause a task");
    assert_eq!(fold(&w), (1, 4), "a paused task is not counted (05 §7)");
    assert_eq!(rows(&w), vec!["Боёвка", "Арт"], "nor shown in the preview");
    set(&mut w, &art, "status", paused.clone()).expect("pause a project");
    assert_eq!(
        fold(&w),
        (1, 2),
        "a paused project and what is inside neither"
    );
    set(&mut w, &far, "status", paused).expect("pause a subtask");
    assert_eq!(fold(&w), (1, 1), "a paused subtask by a wire neither");
    let own = w.node_details(&art).expect("details").fold.expect("fold");
    assert_eq!(
        (own.done, own.total),
        (0, 1),
        "a paused project still rolls up its own tasks"
    );
    w.undo().expect("undo");
    assert_eq!(fold(&w), (1, 2));
}

#[test]
fn the_old_pause_flag_reads_as_paused_on_a_task_not_finished() {
    // ADR-0014: the bit `pause` of the versions before is not rewritten.
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let doing = create(&mut w, &root, NodeKind::Task, "Мультиплеер");
    let done = create(&mut w, &root, NodeKind::Task, "Готовое");
    let project = create(&mut w, &root, NodeKind::Project, "Порт");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    set(&mut w, &doing, "status", Some(Val::str("doing"))).expect("doing");
    set(&mut w, &done, "status", Some(Val::str("done"))).expect("done");
    for id in [&doing, &done, &project, &note] {
        w.set_raw(
            id,
            "flag",
            &format!("{id}|{}", strata_model::PAUSE_BIT),
            Some(Val::Int(1)),
        )
        .expect("the old bit");
    }
    let status = |w: &Workspace<MemoryStore>, id: &str| -> Option<String> {
        w.node_details(id).expect("details").attrs.status
    };
    assert_eq!(status(&w, &doing).as_deref(), Some("paused"));
    assert_eq!(
        status(&w, &project).as_deref(),
        Some("paused"),
        "no status: open, so paused"
    );
    assert_eq!(
        status(&w, &done).as_deref(),
        Some("done"),
        "a finished one stays finished"
    );
    assert_eq!(status(&w, &note), None, "on a note the bit means nothing");
    // No flag «Пауза» is shown any more, and none can be set (the op has no such flag).
    assert!(
        w.node_details(&doing)
            .expect("details")
            .attrs
            .flags
            .is_empty()
    );
    assert!(
        serde_json::from_value::<Op>(serde_json::json!({
            "op": "setFlag", "id": doing, "flag": "pause", "on": true
        }))
        .is_err()
    );
    // A status written takes the bit away: «В работе» is no longer paused.
    set(&mut w, &doing, "status", Some(Val::str("doing"))).expect("doing again");
    assert_eq!(status(&w, &doing).as_deref(), Some("doing"));
    assert!(w.raw(&doing, "flag", &format!("{doing}|pause")).is_none());
    w.undo().expect("undo");
    assert_eq!(
        status(&w, &doing).as_deref(),
        Some("paused"),
        "undo brings the bit back"
    );
}

#[test]
fn a_locked_node_keeps_its_name_fields_and_content() {
    use crate::Flag;
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let task = create(&mut w, &root, NodeKind::Task, "Сдать");
    let other = create(&mut w, &root, NodeKind::Note, "Рядом");
    w.apply(
        &[Op::AddPerson {
            id: Some("p1".to_owned()),
            name: "Аня".to_owned(),
            color: None,
        }],
        Label::new("t.person"),
    )
    .expect("person");
    flag(&mut w, &task, Flag::Lock, true).expect("lock");
    let refused =
        |w: &mut Workspace<MemoryStore>, op: Op| w.apply(&[op], Label::new("t.x")).is_err();
    let id = task.clone();
    assert!(refused(
        &mut w,
        Op::Rename {
            id: id.clone(),
            name: "Иначе".to_owned(),
        }
    ));
    assert!(set(&mut w, &task, "status", Some(Val::str("done"))).is_err());
    assert!(refused(
        &mut w,
        Op::Assign {
            id: id.clone(),
            person: "p1".to_owned(),
            on: true,
        }
    ));
    assert!(refused(
        &mut w,
        Op::SetKind {
            id: id.clone(),
            kind: NodeKind::Project,
        }
    ));
    assert!(refused(
        &mut w,
        Op::Trash {
            ids: vec![id.clone()]
        }
    ));
    let ed = Editor::open(&mut w, &task);
    let t = ed.doc.get_text("text");
    t.insert(0, "текст").expect("type");
    ed.doc.commit();
    let update = ed
        .doc
        .export(loro::ExportMode::updates(&ed.sent))
        .expect("export");
    assert!(
        w.doc_push(&format!("content/{task}"), &update).is_err(),
        "nor its content"
    );
    // It moves, its wires change, and the lock comes off from the menu.
    w.apply(
        &[
            Op::Move {
                net: root.clone(),
                id: id.clone(),
                x: 300.0,
                y: 40.0,
            },
            Op::Connect {
                from: other.clone(),
                to: id.clone(),
            },
        ],
        Label::new("t.move"),
    )
    .expect("a locked node moves and takes wires (05 §7)");
    flag(&mut w, &task, Flag::Lock, false).expect("unlock");
    w.apply(
        &[Op::Rename {
            id,
            name: "Иначе".to_owned(),
        }],
        Label::new("t.rename"),
    )
    .expect("an unlocked node is renamed");

    // The system keeps the lock too: a locked link takes no preview.
    let url = "https://example.org/";
    let link = create(&mut w, &root, NodeKind::Asset, "example.org");
    set(&mut w, &link, "url", Some(Val::str(url))).expect("link");
    flag(&mut w, &link, Flag::Lock, true).expect("lock the link");
    assert!(
        !w.apply_preview(&link, url, Some("Заголовок"), None)
            .expect("preview")
    );
    assert_eq!(w.node_details(&link).expect("details").name, "example.org");
}

#[test]
fn a_template_is_copied_with_everything_inside() {
    use crate::value::Val;
    use crate::{Flag, WireStyle};
    let mut w = ws();
    let root = w.root();
    w.apply(
        &[Op::AddPerson {
            id: Some("p1".to_owned()),
            name: "Аня".to_owned(),
            color: None,
        }],
        Label::new("t.person"),
    )
    .expect("person");
    let goal = create(&mut w, &root, NodeKind::Note, "Цель");
    let bug = create(&mut w, &root, NodeKind::Project, "Баг");
    set(&mut w, &bug, "color", Some(Val::Int(3))).expect("colour");
    set(&mut w, &bug, "priority", Some(Val::str("high"))).expect("priority");
    let repro = create(&mut w, &bug, NodeKind::Task, "Повторить");
    set(&mut w, &repro, "status", Some(Val::str("todo"))).expect("status");
    w.apply(
        &[
            Op::Assign {
                id: repro.clone(),
                person: "p1".to_owned(),
                on: true,
            },
            Op::Move {
                net: bug.clone(),
                id: repro.clone(),
                x: 120.0,
                y: -40.0,
            },
            Op::SetWireStyle {
                net: bug.clone(),
                style: Some(WireStyle::Straight),
            },
        ],
        Label::new("t.fields"),
    )
    .expect("fields");
    let steps = create(&mut w, &bug, NodeKind::Note, "Шаги");
    let mut ed = Editor::open(&mut w, &steps);
    assert!(ed.type_text(&mut w, &steps, "1. Открыть [[Цель]]"));
    let deep = create(&mut w, &bug, NodeKind::Network, "Логи");
    create(&mut w, &deep, NodeKind::Asset, "лог.txt");
    w.apply(
        &[
            Op::Connect {
                from: repro.clone(),
                to: steps.clone(),
            },
            // A wire out of the template is not between copies: it stays behind.
            Op::Connect {
                from: repro.clone(),
                to: goal.clone(),
            },
        ],
        Label::new("t.wires"),
    )
    .expect("wires");
    flag(&mut w, &bug, Flag::Template, true).expect("template");
    flag(&mut w, &bug, Flag::Key, true).expect("key");
    let wires_before = w.wires().len();
    let label = Label::new("t.copy");
    let copy = w
        .copy_node(
            &bug,
            &root,
            (500.0, 60.0),
            std::slice::from_ref(&goal),
            label.clone(),
        )
        .expect("copy");
    assert_ne!(copy, bug);
    assert_eq!(
        w.history().undo,
        Some(label),
        "the copy is one step of undo"
    );

    let d = w.node_details(&copy).expect("details");
    assert_eq!(d.name, "Баг");
    assert_eq!(d.kind, NodeKind::Project);
    assert_eq!(d.attrs.color, Some(3));
    assert_eq!(d.attrs.priority.as_deref(), Some("high"));
    assert_eq!(
        d.attrs.flags,
        vec![Flag::Key],
        "the copy keeps its flags but is no template (05 §7)"
    );
    let v = w.network_view(&root).expect("root");
    let placed = v.nodes.iter().find(|n| n.id == copy).expect("placed");
    assert_eq!((placed.x, placed.y), (500.0, 60.0));
    let inside = w.network_view(&copy).expect("inside");
    assert_eq!(inside.wire_style, Some(WireStyle::Straight));
    let mut here: Vec<&str> = inside.nodes.iter().map(|n| n.name.as_str()).collect();
    here.sort();
    assert_eq!(here, vec!["Логи", "Повторить", "Шаги"]);
    let task = inside
        .nodes
        .iter()
        .find(|n| n.name == "Повторить")
        .expect("task");
    assert_ne!(task.id, repro, "a new node, not an appearance (05 §5)");
    assert_eq!((task.x, task.y), (120.0, -40.0), "positions come along");
    assert_eq!(task.attrs.status.as_deref(), Some("todo"));
    assert_eq!(task.attrs.assignees, vec!["p1".to_owned()]);
    let note = inside
        .nodes
        .iter()
        .find(|n| n.name == "Шаги")
        .expect("note");
    let logs = inside
        .nodes
        .iter()
        .find(|n| n.name == "Логи")
        .expect("folder");
    let logs = logs.id.clone();
    assert_eq!(names(&mut w, &logs), vec!["лог.txt"], "deep");
    assert_eq!(
        Editor::open(&mut w, &note.id)
            .doc
            .get_text("text")
            .to_string(),
        "1. Открыть [[Цель]]",
        "the content document comes along"
    );
    let wires = w.wires();
    let has = |a: &str, b: &str| wires.iter().any(|e| e.from == a && e.to == b);
    assert!(has(&task.id, &note.id), "a wire between copies is copied");
    assert!(!has(&task.id, &goal), "a wire out of the copy is not");
    assert!(
        has(&note.id, &goal),
        "the copied note's link wires it by its text"
    );
    assert!(has(&goal, &copy), "an input wires into the copy (06 §5.1)");
    assert_eq!(wires.len(), wires_before + 3);
    assert_eq!(
        w.node_details(&bug).expect("source").attrs.flags,
        vec![Flag::Key, Flag::Template],
        "the template stays as it was"
    );

    w.undo().expect("undo");
    assert!(w.node_details(&copy).is_err(), "undo takes the copy away");
    assert!(
        w.copy_node(&bug, &note.id, (0.0, 0.0), &[], Label::new("t.copy"))
            .is_err(),
        "a copy goes into a live folder or project only"
    );
}

#[test]
fn people_take_the_palette_in_the_order_they_come() {
    let mut w = ws();
    let before = w.people().len();
    let add = |name: &str, color: Option<i64>| Op::AddPerson {
        id: None,
        name: name.to_owned(),
        color,
    };
    w.apply(
        &[add("Аня", None), add("Борис", None)],
        Label::new("t.people"),
    )
    .expect("two at once");
    w.apply(&[add("Вера", Some(6))], Label::new("t.person"))
        .expect("one with her colour");
    for name in ["Глеб", "Дина", "Егор", "Женя", "Зоя", "Ира"] {
        w.apply(&[add(name, None)], Label::new("t.person"))
            .expect("one more");
    }
    let mut people = w.people();
    people.sort_by(|a, b| a.name.cmp(&b.name));
    let colours: Vec<(String, i64)> = people.into_iter().map(|p| (p.name, p.color)).collect();
    let next = |k: i64| (before as i64 + k).rem_euclid(8);
    assert_eq!(
        colours,
        vec![
            ("Аня".to_owned(), next(0)),
            ("Борис".to_owned(), next(1)),
            ("Вера".to_owned(), 6),
            ("Глеб".to_owned(), next(3)),
            ("Дина".to_owned(), next(4)),
            ("Егор".to_owned(), next(5)),
            ("Женя".to_owned(), next(6)),
            ("Зоя".to_owned(), next(7)),
            ("Ира".to_owned(), next(8)),
        ],
        "07 §2.2: in order, the ninth the first's again; a chosen colour stays"
    );
}

fn rename(w: &mut Workspace<MemoryStore>, id: &str, name: &str) {
    w.apply(
        &[Op::Rename {
            id: id.to_owned(),
            name: name.to_owned(),
        }],
        Label::new("t.rename"),
    )
    .expect("rename");
}

/// `(from, to)` of the text wires and `(from, name)` of the ghosts in `net`.
#[allow(clippy::type_complexity)]
fn links(
    w: &mut Workspace<MemoryStore>,
    net: &str,
) -> (Vec<(String, String)>, Vec<(String, String)>) {
    let v = w.network_view(net).expect("view");
    (
        v.edges
            .into_iter()
            .filter(|e| e.text)
            .map(|e| (e.from, e.to))
            .collect(),
        v.ghosts.into_iter().map(|g| (g.from, g.name)).collect(),
    )
}

#[test]
fn a_link_to_no_node_is_a_ghost_until_a_node_answers_it() {
    // 05 §8.5: the wire of `[[X]]` with no node X leads to a ghost; its key
    // is `h(from ‖ "?" ‖ linkKey(X))` (10 §2.5); a node named X resolves it.
    let mut w = ws();
    let root = w.root();
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let mut ed = Editor::open(&mut w, &note);
    assert!(ed.type_text(&mut w, &note, "Позже: [[Идея Й]], ещё раз [[идея й]]"));
    let v = w.network_view(&root).expect("view");
    assert!(v.edges.is_empty());
    assert_eq!(v.ghosts.len(), 1, "one ghost for one link key");
    let g = &v.ghosts[0];
    let from = NodeId::parse(&note).expect("id");
    assert_eq!(
        (g.from.as_str(), g.name.as_str(), g.edge.clone()),
        (
            note.as_str(),
            "Идея Й",
            strata_model::EdgeKey::to_ghost(from, &strata_markdown::link_key("Идея Й")).to_text()
        )
    );

    // The name as the text spells it now.
    assert!(ed.type_text(&mut w, &note, "Позже: [[идея й]]"));
    assert_eq!(
        links(&mut w, &root).1,
        vec![(note.clone(), "идея й".to_owned())]
    );

    // A node with the name, in another case and in NFD as macOS gives it.
    let idea = create(&mut w, &root, NodeKind::Note, "ИДЕЯ \u{438}\u{306}");
    assert_eq!(
        links(&mut w, &root),
        (vec![(note.clone(), idea.clone())], vec![]),
        "the ghost resolved into a wire with the origin text"
    );
    assert_eq!(
        w.history().undo,
        Some(Label::new("t.create")),
        "resolving is the system's: the step is the creation alone"
    );

    // Undo takes the node away and the ghost comes back; redo resolves again.
    w.undo().expect("undo").expect("a step");
    assert_eq!(
        links(&mut w, &root),
        (vec![], vec![(note.clone(), "идея й".to_owned())])
    );
    w.redo().expect("redo").expect("a step");
    assert_eq!(
        links(&mut w, &root),
        (vec![(note.clone(), idea.clone())], vec![])
    );

    // A link gone from the text takes its wire or its ghost with it.
    assert!(ed.type_text(&mut w, &note, "[[Нигде]]"));
    assert_eq!(
        links(&mut w, &root),
        (vec![], vec![(note.clone(), "Нигде".to_owned())])
    );
    assert!(ed.type_text(&mut w, &note, "Пусто"));
    assert_eq!(links(&mut w, &root), (vec![], vec![]));
}

#[test]
fn a_wire_keeps_its_node_while_the_node_answers_its_link() {
    // 13 §3.5, sticking: a new node with the name takes no link over; a
    // node that no longer answers gives its link to another answer, or to
    // a ghost.
    let mut w = ws();
    let root = w.root();
    let goal = create(&mut w, &root, NodeKind::Task, "Цель");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let mut ed = Editor::open(&mut w, &note);
    assert!(ed.type_text(&mut w, &note, "[[Цель]]"));
    let other = create(&mut w, &root, NodeKind::Note, "цель");
    assert_eq!(links(&mut w, &root).0, vec![(note.clone(), goal.clone())]);
    // Typing again keeps it too.
    assert!(!ed.type_text(&mut w, &note, "[[Цель]]"));

    // Renamed, the node keeps its link: the text follows (13 §6.5).
    rename(&mut w, &goal, "Главная цель");
    assert_eq!(text_of(&mut w, &note), "[[Главная цель]]");
    assert_eq!(links(&mut w, &root).0, vec![(note.clone(), goal.clone())]);
    // The old name typed again is the other node's now.
    assert!(ed.type_text(&mut w, &note, "[[Цель]]"));
    assert_eq!(
        links(&mut w, &root),
        (vec![(note.clone(), other.clone())], vec![])
    );
    // A name no link can carry (13 §3.4) leaves the link a ghost.
    rename(&mut w, &other, "Средство | цель");
    assert_eq!(
        links(&mut w, &root),
        (vec![], vec![(note.clone(), "Цель".to_owned())])
    );
    // Undo of the rename: the node answers again.
    w.undo().expect("undo").expect("a step");
    assert_eq!(links(&mut w, &root), (vec![(note.clone(), other)], vec![]));
}

#[test]
fn a_name_of_several_nodes_goes_to_the_nearest_and_a_path_names_its_node() {
    // 13 §3.5: a path from the root, then from the note's folder; else the
    // nearest by the tree, then the shorter path, then the older.
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Network, "Проекты");
    let b = create(&mut w, &root, NodeKind::Network, "Архив");
    let far = create(&mut w, &root, NodeKind::Note, "План");
    let near = create(&mut w, &a, NodeKind::Note, "План");
    let old = create(&mut w, &b, NodeKind::Note, "План");
    let note = create(&mut w, &a, NodeKind::Note, "Заметка");
    let mut ed = Editor::open(&mut w, &note);
    assert!(ed.type_text(&mut w, &note, "[[План]]"));
    assert_eq!(links(&mut w, &a).0, vec![(note.clone(), near.clone())]);

    // A path from the root.
    assert!(ed.type_text(&mut w, &note, "[[Архив/План.md]]"));
    let v = w.network_view(&a).expect("view");
    assert!(
        v.edges.is_empty() && v.ghosts.is_empty(),
        "the wire leads out of this network"
    );
    let d = w.node_details(&note).expect("details");
    assert_eq!(
        d.outputs.iter().map(|l| l.id.clone()).collect::<Vec<_>>(),
        vec![old.clone()]
    );

    // The tail of a path, and a path no node answers.
    let other = create(&mut w, &root, NodeKind::Network, "Прочее");
    let elsewhere = create(&mut w, &other, NodeKind::Note, "Где-то");
    let mut ed2 = Editor::open(&mut w, &elsewhere);
    assert!(ed2.type_text(&mut w, &elsewhere, "[[проекты/план]] и [[Нет/План]]"));
    let out = |w: &mut Workspace<MemoryStore>, n: &str| -> Vec<String> {
        let d = w.node_details(n).expect("details");
        d.outputs.into_iter().map(|l| l.id).collect()
    };
    assert_eq!(out(&mut w, &elsewhere), vec![near.clone()]);
    assert_eq!(
        links(&mut w, &other).1,
        vec![(elsewhere.clone(), "Нет/План".to_owned())],
        "a path no node answers is a ghost"
    );
    assert!(ed.type_text(&mut w, &note, "[[Корень/План]]"));
    assert_eq!(
        links(&mut w, &a).1,
        vec![(note.clone(), "Корень/План".to_owned())],
        "the root's name is no part of a path (05 §9.3)"
    );

    // No folder nearer: the shorter path; the same length: the older. A
    // note with a wire to an answer keeps it (sticking), so fresh notes.
    let third = create(&mut w, &other, NodeKind::Note, "Третья");
    let mut ed3 = Editor::open(&mut w, &third);
    assert!(ed3.type_text(&mut w, &third, "[[План]]"));
    assert_eq!(out(&mut w, &third), vec![far.clone()]);
    rename(&mut w, &far, "Бывший план");
    let fourth = create(&mut w, &other, NodeKind::Note, "Четвёртая");
    let mut ed4 = Editor::open(&mut w, &fourth);
    assert!(ed4.type_text(&mut w, &fourth, "[[План]]"));
    assert_eq!(
        out(&mut w, &fourth),
        vec![near.clone()],
        "made before the one in «Архив»"
    );
    assert!(ed2.type_text(&mut w, &elsewhere, "[[План]]"));
    assert_eq!(out(&mut w, &elsewhere), vec![near], "its wire sticks");
    let _ = old;
}

#[test]
fn a_wire_to_a_node_in_the_trash_stays_and_a_new_link_to_it_is_a_ghost() {
    // 05 §14 rule 6: while an end is in the trash, the wire is hidden, not
    // gone. A link to a name only the trash holds is a ghost; «Вернуть»
    // resolves it.
    let mut w = ws();
    let root = w.root();
    let goal = create(&mut w, &root, NodeKind::Task, "Цель");
    let a = create(&mut w, &root, NodeKind::Note, "А");
    let b = create(&mut w, &root, NodeKind::Note, "Б");
    let mut ea = Editor::open(&mut w, &a);
    let mut eb = Editor::open(&mut w, &b);
    assert!(ea.type_text(&mut w, &a, "[[Цель]]"));
    w.apply(
        &[Op::Trash {
            ids: vec![goal.clone()],
        }],
        Label::new("t.trash"),
    )
    .expect("trash");
    assert!(
        !ea.type_text(&mut w, &a, "[[Цель]] "),
        "the wire stays, hidden"
    );
    assert!(eb.type_text(&mut w, &b, "[[Цель]]"));
    assert_eq!(
        links(&mut w, &root),
        (vec![], vec![(b.clone(), "Цель".to_owned())])
    );
    w.apply(
        &[Op::Restore {
            ids: vec![goal.clone()],
        }],
        Label::new("t.restore"),
    )
    .expect("restore");
    assert_eq!(
        links(&mut w, &root),
        (vec![(a.clone(), goal.clone()), (b.clone(), goal)], vec![])
    );
}

#[test]
fn a_note_linking_itself_has_no_wire_and_no_ghost() {
    // 05 §8.2 rule 2: no wire from a node to itself.
    let mut w = ws();
    let root = w.root();
    let note = create(&mut w, &root, NodeKind::Note, "Сама");
    let mut ed = Editor::open(&mut w, &note);
    assert!(!ed.type_text(&mut w, &note, "См. [[сама]]"));
    assert_eq!(links(&mut w, &root), (vec![], vec![]));
}

fn text_of(w: &mut Workspace<MemoryStore>, note: &str) -> String {
    Editor::open(w, note).doc.get_text("text").to_string()
}

#[test]
fn a_rename_rewrites_the_links_that_named_the_node() {
    // 13 §6.5, ☑ Q-10-9: `[[Старое]]` → `[[Новое]]` in every text whose
    // link named the node; anchors, aliases, a path's networks and `.md`
    // stay; the wire stays too. Undo renames back, and the texts follow.
    let mut w = ws();
    let root = w.root();
    let folder = create(&mut w, &root, NodeKind::Network, "Проекты");
    let goal = create(&mut w, &folder, NodeKind::Task, "Цель");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let mut ed = Editor::open(&mut w, &note);
    let text = "См. [[Цель]], ![[цель#План|план]] и [[Проекты/Цель.md]]; [[Нет такой]]";
    assert!(ed.type_text(&mut w, &note, text));
    let seen = w.edited(0).seq;

    rename(&mut w, &goal, "Миссия");
    let rewritten = "См. [[Миссия]], ![[Миссия#План|план]] и [[Проекты/Миссия.md]]; [[Нет такой]]";
    assert_eq!(text_of(&mut w, &note), rewritten);
    let d = w.node_details(&note).expect("details");
    assert_eq!(
        d.outputs.iter().map(|l| l.id.clone()).collect::<Vec<_>>(),
        vec![goal.clone()]
    );
    assert_eq!(
        links(&mut w, &root).1,
        vec![(note.clone(), "Нет такой".to_owned())]
    );
    assert_eq!(
        w.history().undo,
        Some(Label::new("t.rename")),
        "the rewrite is no step"
    );

    // The open editor catches up from the core (15 §3.4).
    let edited = w.edited(seen);
    assert_eq!(edited.docs, Some(vec![format!("content/{note}")]));
    let update = w
        .doc_updates(&format!("content/{note}"), &ed.doc.oplog_vv().encode())
        .expect("updates");
    ed.doc.import(&update).expect("import");
    assert_eq!(ed.doc.get_text("text").to_string(), rewritten);
    let none = w
        .doc_updates(&format!("content/{note}"), &ed.doc.oplog_vv().encode())
        .expect("updates");
    assert!(none.is_empty(), "nothing new is no bytes at all");
    assert_eq!(w.edited(edited.seq).docs, Some(vec![]));

    w.undo().expect("undo").expect("a step");
    assert_eq!(
        text_of(&mut w, &note),
        "См. [[Цель]], ![[Цель#План|план]] и [[Проекты/Цель.md]]; [[Нет такой]]"
    );

    // A name that breaks links is not written into them: the link is a ghost.
    rename(&mut w, &goal, "Цель | вторая");
    assert_eq!(
        text_of(&mut w, &note),
        "См. [[Цель]], ![[Цель#План|план]] и [[Проекты/Цель.md]]; [[Нет такой]]"
    );
    assert!(
        links(&mut w, &root)
            .1
            .contains(&(note.clone(), "Цель".to_owned()))
    );
}

#[test]
fn a_rename_leaves_the_links_of_another_node_with_the_name() {
    // 13 §3.5: the link named the nearest «План»; renaming the other one
    // changes nothing in the text.
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Network, "А");
    let b = create(&mut w, &root, NodeKind::Network, "Б");
    let near = create(&mut w, &a, NodeKind::Note, "План");
    let far = create(&mut w, &b, NodeKind::Note, "План");
    let note = create(&mut w, &a, NodeKind::Note, "Заметка");
    let mut ed = Editor::open(&mut w, &note);
    assert!(ed.type_text(&mut w, &note, "[[План]]"));
    rename(&mut w, &far, "Другой");
    assert_eq!(text_of(&mut w, &note), "[[План]]");
    rename(&mut w, &near, "Главный");
    assert_eq!(text_of(&mut w, &note), "[[Главный]]");
}

#[test]
fn naming_a_node_just_made_rewrites_no_link() {
    // 06 §5.5: the name typed right after creating is the rest of the step;
    // a ghost the placeholder name resolved goes back to being a ghost.
    let mut w = ws();
    let root = w.root();
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let mut ed = Editor::open(&mut w, &note);
    assert!(ed.type_text(&mut w, &note, "[[Задача]]"));
    let task = create(&mut w, &root, NodeKind::Task, "Задача");
    assert_eq!(links(&mut w, &root).0, vec![(note.clone(), task.clone())]);
    w.amend(
        &[Op::Rename {
            id: task.clone(),
            name: "Купить хлеб".to_owned(),
        }],
        Label::new("t.named"),
    )
    .expect("amend");
    assert_eq!(text_of(&mut w, &note), "[[Задача]]");
    assert_eq!(
        links(&mut w, &root),
        (vec![], vec![(note, "Задача".to_owned())])
    );
}

#[test]
fn editors_learn_what_the_core_edited_while_it_keeps_it() {
    // 15 §3.4: an editor asks with the number it last saw; one too old to
    // be answered reads every open document again.
    let mut w = ws();
    let root = w.root();
    let goal = create(&mut w, &root, NodeKind::Task, "Ц0");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let mut ed = Editor::open(&mut w, &note);
    assert!(ed.type_text(&mut w, &note, "[[Ц0]]"));
    assert_eq!(
        w.edited(0),
        crate::workspace::Edited {
            seq: 0,
            docs: Some(vec![])
        }
    );
    for i in 1..=300 {
        rename(&mut w, &goal, &format!("Ц{i}"));
    }
    let now = w.edited(0);
    assert_eq!((now.seq, now.docs), (300, None), "older than what is kept");
    assert_eq!(w.edited(299).docs, Some(vec![format!("content/{note}")]));
    assert_eq!(text_of(&mut w, &note), "[[Ц300]]");
}

fn connect(w: &mut Workspace<MemoryStore>, from: &str, to: &str) {
    w.apply(
        &[Op::Connect {
            from: from.to_owned(),
            to: to.to_owned(),
        }],
        Label::new("t.wire"),
    )
    .expect("connect");
}

#[test]
fn wires_that_leave_a_network_are_counted_and_rolled_up_to_its_bubbles() {
    // 05 §8.3: «↗N» counts a node's wires whose other end is not placed in
    // the network; a wire into a network placed here is drawn to its bubble
    // as a roll-up wire with a count (06 §13.3) — only a view.
    let mut w = ws();
    let root = w.root();
    let net = create(&mut w, &root, NodeKind::Network, "Сеть");
    let away = create(&mut w, &root, NodeKind::Network, "В стороне");
    let a = create(&mut w, &net, NodeKind::Note, "А");
    let inner = create(&mut w, &net, NodeKind::Network, "Внутри");
    let b = create(&mut w, &inner, NodeKind::Note, "Б");
    let deep = create(&mut w, &inner, NodeKind::Network, "Глубже");
    let c = create(&mut w, &deep, NodeKind::Note, "В");
    let far = create(&mut w, &away, NodeKind::Note, "Далеко");
    connect(&mut w, &a, &b);
    connect(&mut w, &c, &a);
    connect(&mut w, &far, &a);
    connect(&mut w, &a, &inner);
    let v = w.network_view(&net).expect("view");
    let ext = |id: &str| v.nodes.iter().find(|n| n.id == id).map(|n| n.external);
    assert_eq!(
        ext(&a),
        Some(3),
        "Б, В and «Далеко» lie elsewhere; «Внутри» is here"
    );
    assert_eq!(ext(&inner), Some(0));
    let rolled: Vec<(String, String, u32)> = v
        .rollups
        .iter()
        .map(|r| (r.a.clone(), r.b.clone(), r.count))
        .collect();
    // А → Б and В → А, both ways, as one roll-up between А and «Внутри».
    let (x, y) = if a < inner {
        (&a, &inner)
    } else {
        (&inner, &a)
    };
    assert_eq!(
        rolled,
        vec![(x.clone(), y.clone(), 2)],
        "«Далеко» is inside no network placed here"
    );
    assert_eq!(v.edges.len(), 1, "the real wire А → «Внутри» stays a wire");

    // The list behind «↗3» (06 §14): inputs first, each with its path.
    let list = w.external_wires(&net, &a).expect("external");
    let rows: Vec<(&str, bool, Vec<&str>)> = list
        .iter()
        .map(|e| {
            let path = e.path.iter().map(|(_, n)| n.as_str()).collect();
            (e.name.as_str(), e.incoming, path)
        })
        .collect();
    assert_eq!(
        rows,
        vec![
            ("В", true, vec!["Корень", "Сеть", "Внутри", "Глубже"]),
            ("Далеко", true, vec!["Корень", "В стороне"]),
            ("Б", false, vec!["Корень", "Сеть", "Внутри"]),
        ]
    );
    assert!(list.iter().all(|e| e.manual && !e.text));
    assert!(
        w.external_wires(&net, &far).is_err(),
        "«Далеко» is not placed in «Сеть»"
    );

    // An end in the trash counts for nothing.
    w.apply(&[Op::Trash { ids: vec![far] }], Label::new("t.trash"))
        .expect("trash");
    let v = w.network_view(&net).expect("view");
    assert_eq!(
        v.nodes.iter().find(|n| n.id == a).map(|n| n.external),
        Some(2)
    );
    let names: Vec<String> = w
        .external_wires(&net, &a)
        .expect("external")
        .into_iter()
        .map(|e| e.name)
        .collect();
    assert_eq!(names, ["В", "Б"]);
}

// ── Placements (05 §5, ADR-0002) ─────────────────────────────────────

/// A clock that moves a millisecond with every step: «the oldest placement».
fn ticking() -> i64 {
    use std::sync::atomic::{AtomicI64, Ordering};
    static T: AtomicI64 = AtomicI64::new(1_760_000_000_000);
    T.fetch_add(1, Ordering::Relaxed)
}

fn op(w: &mut Workspace<MemoryStore>, op: Op) -> crate::workspace::Result<crate::Changeset> {
    w.apply(&[op], Label::new("t.place"))
}

fn place(
    w: &mut Workspace<MemoryStore>,
    id: &str,
    net: &str,
) -> crate::workspace::Result<crate::Changeset> {
    op(
        w,
        Op::Place {
            id: id.to_owned(),
            net: net.to_owned(),
            x: 5.0,
            y: 6.0,
        },
    )
}

fn shown(w: &mut Workspace<MemoryStore>, net: &str, id: &str) -> Option<(bool, u32)> {
    w.network_view(net)
        .expect("view")
        .nodes
        .into_iter()
        .find(|n| n.id == id)
        .map(|n| (n.appearance, n.places))
}

fn primary(w: &Workspace<MemoryStore>, id: &str) -> Option<String> {
    w.node_details(id).expect("node").parent
}

#[test]
fn a_node_appears_in_several_networks_with_one_primary() {
    let mut w = ws();
    w.set_clock(ticking);
    let root = w.root();
    let game = create(&mut w, &root, NodeKind::Network, "Игра");
    let film = create(&mut w, &root, NodeKind::Network, "Фильм");
    let refs = create(&mut w, &game, NodeKind::Note, "Референсы");
    place(&mut w, &refs, &film).expect("«Разместить здесь»");
    // One node, two placements: the primary at home, an appearance with «×2».
    assert_eq!(shown(&mut w, &game, &refs), Some((false, 2)));
    assert_eq!(shown(&mut w, &film, &refs), Some((true, 2)));
    assert_eq!(primary(&w, &refs), Some(game.clone()));
    let places = w.node_details(&refs).expect("node").places;
    let nets: Vec<(&str, bool)> = places.iter().map(|p| (p.net.as_str(), p.primary)).collect();
    assert_eq!(nets, [(game.as_str(), true), (film.as_str(), false)]);
    assert_eq!(
        places[1]
            .path
            .iter()
            .map(|(_, n)| n.as_str())
            .collect::<Vec<_>>(),
        ["Корень", "Фильм"]
    );
    // Rule 3: once in a network.
    assert!(place(&mut w, &refs, &film).is_err());
    assert!(place(&mut w, &refs, &game).is_err());
    // The tree keeps the node once, under its primary network.
    let items: Vec<_> = w.tree().into_iter().filter(|i| i.id == refs).collect();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].parent.as_deref(), Some(game.as_str()));
}

#[test]
fn networks_nest_without_cycles() {
    // Rule 4: not a network in itself or in a network inside it.
    let mut w = ws();
    let root = w.root();
    let outer = create(&mut w, &root, NodeKind::Network, "Внешняя");
    let inner = create(&mut w, &outer, NodeKind::Project, "Внутренняя");
    let deep = create(&mut w, &inner, NodeKind::Network, "Глубокая");
    assert!(place(&mut w, &outer, &outer).is_err());
    assert!(place(&mut w, &outer, &inner).is_err());
    assert!(place(&mut w, &outer, &deep).is_err(), "inside at any depth");
    assert!(
        place(&mut w, &root, &outer).is_err(),
        "the root lies nowhere"
    );
    // An appearance makes a way down too: «Глубокая» in «Соседняя» puts
    // «Соседняя» out of reach of «Глубокая».
    let side = create(&mut w, &root, NodeKind::Network, "Соседняя");
    place(&mut w, &deep, &side).expect("an appearance");
    place(&mut w, &inner, &side).expect("a project in a folder beside");
    assert!(place(&mut w, &side, &deep).is_err());
    // A note takes no part in cycles.
    let note = create(&mut w, &deep, NodeKind::Note, "Заметка");
    place(&mut w, &note, &outer).expect("a note anywhere");
}

#[test]
fn a_placement_goes_and_the_primary_falls_to_the_oldest_left() {
    let mut w = ws();
    w.set_clock(ticking);
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Network, "А");
    let b = create(&mut w, &root, NodeKind::Network, "Б");
    let c = create(&mut w, &root, NodeKind::Network, "В");
    let n = create(&mut w, &a, NodeKind::Note, "Нода");
    place(&mut w, &n, &c).expect("in В first");
    place(&mut w, &n, &b).expect("in Б then");
    // «Убрать отсюда» an appearance: the primary stays.
    let unplace = |net: &str| Op::Unplace {
        id: n.clone(),
        net: net.to_owned(),
    };
    op(&mut w, unplace(&b)).expect("out of Б");
    assert_eq!(shown(&mut w, &b, &n), None);
    assert_eq!(primary(&w, &n), Some(a.clone()));
    assert_eq!(shown(&mut w, &a, &n), Some((false, 2)));
    // Out of its primary: the oldest placement left is the primary now.
    place(&mut w, &n, &b).expect("in Б again, younger than В");
    op(&mut w, unplace(&a)).expect("out of А");
    assert_eq!(primary(&w, &n), Some(c.clone()));
    assert_eq!(shown(&mut w, &c, &n), Some((false, 2)));
    assert!(
        op(&mut w, unplace(&a)).is_err(),
        "not placed there any more"
    );
    // Undo brings the placement and the primary back.
    w.undo().expect("undo");
    assert_eq!(primary(&w, &n), Some(a.clone()));
    assert_eq!(shown(&mut w, &a, &n), Some((false, 3)));
}

#[test]
fn undoing_a_wire_drawn_by_hand_keeps_it_while_a_text_links_it() {
    // 10 §2.3: a wire lives while it has an origin. Drawn by hand, then
    // linked from the note's text, it stays when the drawing is undone —
    // the text's wire now (05 §14 rule 7). Found by the property tests of
    // 05 §14 (NFR-124): the undo took the wire, the link stayed.
    let mut w = ws();
    let root = w.root();
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let task = create(&mut w, &root, NodeKind::Task, "Задача");
    op(
        &mut w,
        Op::Connect {
            from: note.clone(),
            to: task.clone(),
        },
    )
    .expect("by hand");
    let mut ed = Editor::open(&mut w, &note);
    assert!(ed.type_text(&mut w, &note, "См. [[Задача]]"));
    w.undo().expect("undo the drawing");
    let edges = |w: &mut Workspace<MemoryStore>| -> Vec<(bool, bool)> {
        w.network_view(&root)
            .expect("view")
            .edges
            .into_iter()
            .map(|e| (e.text, e.manual))
            .collect()
    };
    assert_eq!(
        edges(&mut w),
        vec![(true, false)],
        "the text's wire, not a hand's"
    );
    // Redo draws it by hand again; the link gone from the text, the hand's stays.
    w.redo().expect("redo");
    assert_eq!(edges(&mut w), vec![(true, true)]);
    assert!(ed.type_text(&mut w, &note, "Без ссылок"));
    assert_eq!(edges(&mut w), vec![(false, true)]);
}

#[test]
fn a_node_back_from_the_trash_lies_in_no_task() {
    // 05 §14 rule 3, §4.2: a project became a task while what lay in it was
    // in the trash. Back, that node lies in no task: the placement there
    // goes, the primary falls to the oldest left, or the node comes to the
    // root. Found by the property tests of 05 §14 (NFR-124).
    let mut w = ws();
    let root = w.root();
    let folder = create(&mut w, &root, NodeKind::Network, "Папка");
    let project = create(&mut w, &root, NodeKind::Project, "Проект");
    let alone = create(&mut w, &project, NodeKind::Note, "Одна");
    let shared = create(&mut w, &project, NodeKind::Note, "Общая");
    op(
        &mut w,
        Op::Place {
            id: shared.clone(),
            net: folder.clone(),
            x: 0.0,
            y: 0.0,
        },
    )
    .expect("also in the folder");
    op(
        &mut w,
        Op::Trash {
            ids: vec![alone.clone(), shared.clone()],
        },
    )
    .expect("both to the trash");
    op(
        &mut w,
        Op::SetKind {
            id: project.clone(),
            kind: NodeKind::Task,
        },
    )
    .expect("nothing inside: a task now");
    op(
        &mut w,
        Op::Restore {
            ids: vec![alone.clone()],
        },
    )
    .expect("both back, one batch");
    let item = |w: &Workspace<MemoryStore>, id: &str| {
        w.tree().into_iter().find(|i| i.id == id).expect("alive")
    };
    let one = item(&w, &alone);
    assert_eq!((one.parent, one.appears), (Some(root.clone()), vec![]));
    let two = item(&w, &shared);
    assert_eq!((two.parent, two.appears), (Some(folder.clone()), vec![]));
}

#[test]
fn a_node_whose_networks_are_gone_comes_back_to_the_root() {
    // 05 §11, 10 §10.3: a restore puts a node back where it lay; when none
    // of its networks is alive — the folder went to the trash in a step of
    // its own — it comes back to the root, its primary there, on its spot.
    // Found by the property tests of 05 §14 (NFR-124): the node was alive
    // and in no live network.
    let mut w = ws();
    let root = w.root();
    let folder = create(&mut w, &root, NodeKind::Network, "Папка");
    let n = create(&mut w, &folder, NodeKind::Note, "Заметка");
    let task = create(&mut w, &root, NodeKind::Task, "Задача");
    op(
        &mut w,
        Op::Connect {
            from: n.clone(),
            to: task.clone(),
        },
    )
    .expect("a wire");
    op(
        &mut w,
        Op::Unplace {
            id: n.clone(),
            net: folder.clone(),
        },
    )
    .expect("the note to the trash");
    op(
        &mut w,
        Op::Unplace {
            id: folder.clone(),
            net: root.clone(),
        },
    )
    .expect("the folder to the trash, a step of its own");
    op(
        &mut w,
        Op::Restore {
            ids: vec![n.clone()],
        },
    )
    .expect("restore the note");
    let item = |w: &Workspace<MemoryStore>, id: &str| w.tree().into_iter().find(|i| i.id == id);
    assert_eq!(item(&w, &n).and_then(|i| i.parent), Some(root.clone()));
    assert!(item(&w, &folder).is_none(), "the folder stays in the trash");
    assert_eq!(
        shown(&mut w, &root, &n).map(|(appearance, _)| appearance),
        Some(false)
    );
    assert_eq!(w.wires().len(), 1, "its wire shows again");
    // The folder back too: the note lies in both, the root its primary.
    op(
        &mut w,
        Op::Restore {
            ids: vec![folder.clone()],
        },
    )
    .expect("restore the folder");
    let back = item(&w, &n).expect("alive");
    assert_eq!(back.parent, Some(root.clone()));
    assert_eq!(back.appears, vec![folder.clone()]);
    // Undo takes both restores back: the note is in the trash again.
    w.undo().expect("undo the folder");
    w.undo().expect("undo the note");
    assert!(item(&w, &n).is_none());
    assert!(w.trash().iter().any(|t| t.id == n));
}

#[test]
fn the_last_placement_out_sends_the_node_to_the_trash_and_back_there() {
    let mut w = ws();
    let root = w.root();
    let folder = create(&mut w, &root, NodeKind::Network, "Папка");
    let n = create(&mut w, &folder, NodeKind::Task, "Задача");
    op(
        &mut w,
        Op::Unplace {
            id: n.clone(),
            net: folder.clone(),
        },
    )
    .expect("the last placement");
    assert_eq!(shown(&mut w, &folder, &n), None);
    assert_eq!(
        w.trash().into_iter().map(|t| t.id).collect::<Vec<_>>(),
        std::slice::from_ref(&n)
    );
    op(
        &mut w,
        Op::Restore {
            ids: vec![n.clone()],
        },
    )
    .expect("restore");
    assert_eq!(shown(&mut w, &folder, &n), Some((false, 1)));
    // A locked node does not go by its last placement (05 §7).
    flag(&mut w, &n, crate::Flag::Lock, true).expect("lock");
    assert!(
        op(
            &mut w,
            Op::Unplace {
                id: n.clone(),
                net: folder.clone()
            }
        )
        .is_err()
    );
}

#[test]
fn make_primary_changes_the_path_not_the_node() {
    let mut w = ws();
    let root = w.root();
    let game = create(&mut w, &root, NodeKind::Network, "Игра");
    let film = create(&mut w, &root, NodeKind::Network, "Фильм");
    let refs = create(&mut w, &game, NodeKind::Network, "Референсы");
    let inside = create(&mut w, &refs, NodeKind::Note, "Палитра");
    place(&mut w, &refs, &film).expect("appear in Фильм");
    let path = |w: &mut Workspace<MemoryStore>| -> Vec<String> {
        w.network_view(&refs)
            .expect("view")
            .path
            .into_iter()
            .map(|(_, n)| n)
            .collect()
    };
    assert_eq!(path(&mut w), ["Корень", "Игра", "Референсы"]);
    op(
        &mut w,
        Op::SetPrimary {
            id: refs.clone(),
            net: film.clone(),
        },
    )
    .expect("«Сделать основным»");
    assert_eq!(primary(&w, &refs), Some(film.clone()));
    assert_eq!(path(&mut w), ["Корень", "Фильм", "Референсы"]);
    assert_eq!(shown(&mut w, &game, &refs), Some((true, 2)));
    assert_eq!(
        shown(&mut w, &refs, &inside),
        Some((false, 1)),
        "the content stays"
    );
    // Only where it lies.
    let away = create(&mut w, &root, NodeKind::Network, "В стороне");
    assert!(
        op(
            &mut w,
            Op::SetPrimary {
                id: refs.clone(),
                net: away.clone()
            }
        )
        .is_err()
    );
    w.undo().expect("undo");
    w.undo().expect("undo");
    assert_eq!(primary(&w, &refs), Some(game.clone()));
}

#[test]
fn relocate_moves_the_placement_and_keeps_the_primary() {
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Network, "А");
    let b = create(&mut w, &root, NodeKind::Network, "Б");
    let n = create(&mut w, &a, NodeKind::Note, "Нода");
    let relocate = |from: &str, to: &str| Op::Relocate {
        id: n.clone(),
        from: from.to_owned(),
        to: to.to_owned(),
        x: 7.0,
        y: 8.0,
    };
    op(&mut w, relocate(&a, &b)).expect("«Перенести»");
    assert_eq!(shown(&mut w, &a, &n), None);
    assert_eq!(shown(&mut w, &b, &n), Some((false, 1)));
    assert_eq!(primary(&w, &n), Some(b.clone()));
    let at = w.network_view(&b).expect("view").nodes;
    assert_eq!((at[0].x, at[0].y), (7.0, 8.0));
    // Where it lies already: the moved placement goes, the one there stays put.
    place(&mut w, &n, &a).expect("an appearance in А");
    op(
        &mut w,
        Op::Move {
            net: a.clone(),
            id: n.clone(),
            x: 100.0,
            y: 200.0,
        },
    )
    .expect("move it there");
    op(&mut w, relocate(&b, &a)).expect("relocate onto itself");
    assert_eq!(shown(&mut w, &b, &n), None);
    assert_eq!(
        shown(&mut w, &a, &n),
        Some((false, 1)),
        "the primary went with it"
    );
    let at = w.network_view(&a).expect("view").nodes;
    assert_eq!((at[0].x, at[0].y), (100.0, 200.0));
    // No cycle by relocating either.
    let inner = create(&mut w, &a, NodeKind::Network, "Внутри");
    assert!(
        op(
            &mut w,
            Op::Relocate {
                id: a.clone(),
                from: root.clone(),
                to: inner.clone(),
                x: 0.0,
                y: 0.0
            }
        )
        .is_err()
    );
}

#[test]
fn wrap_into_a_network_is_one_step() {
    // 05 §4.2 «Обернуть в сеть»: a new network, the placements move inside.
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Note, "А");
    let b = create(&mut w, &root, NodeKind::Note, "Б");
    let net = NodeId::new().to_text();
    let mv = |id: &str| Op::Relocate {
        id: id.to_owned(),
        from: root.clone(),
        to: net.clone(),
        x: 0.0,
        y: 0.0,
    };
    w.apply(
        &[
            Op::CreateNode {
                id: Some(net.clone()),
                kind: NodeKind::Network,
                name: "Сеть".to_owned(),
                net: root.clone(),
                x: 0.0,
                y: 0.0,
            },
            mv(&a),
            mv(&b),
        ],
        Label::new("t.wrap"),
    )
    .expect("wrap");
    assert_eq!(names(&mut w, &root), ["Сеть"]);
    assert_eq!(names(&mut w, &net), ["А", "Б"]);
    assert_eq!(primary(&w, &a), Some(net.clone()));
    w.undo().expect("one step");
    assert_eq!(names(&mut w, &root), ["А", "Б"]);
}

#[test]
fn a_network_says_what_it_may_not_hold_before_a_gesture_lands() {
    // 06 §12.1: «⊘» over a network that would lie in itself (rule 4), and
    // what is placed there already (rule 3), asked before the drop.
    let mut w = ws();
    let root = w.root();
    let outer = create(&mut w, &root, NodeKind::Network, "Внешняя");
    let inner = create(&mut w, &outer, NodeKind::Project, "Внутренняя");
    let side = create(&mut w, &root, NodeKind::Network, "Соседняя");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let ids = [outer.clone(), side.clone(), note.clone()];
    let p = w.placeable(&inner, &ids).expect("placeable");
    assert_eq!(
        p.cycle,
        std::slice::from_ref(&outer),
        "a network in one inside it"
    );
    assert!(p.here.is_empty());
    let p = w.placeable(&side, &ids).expect("placeable");
    assert_eq!(p.cycle, std::slice::from_ref(&side), "a network in itself");
    // An appearance makes a way down: «Соседняя» inside «Внутренняя».
    place(&mut w, &side, &inner).expect("an appearance");
    let p = w.placeable(&side, &ids).expect("placeable");
    assert_eq!(p.cycle, [outer.clone(), side.clone()]);
    let p = w.placeable(&root, &ids).expect("placeable");
    assert_eq!(p.here, ids, "all of them lie in the root");
    assert!(p.cycle.is_empty());
    assert!(w.placeable(&note, &ids).is_err(), "a note holds nothing");
    // A node gone since the gesture began counts nowhere.
    w.apply(
        &[Op::Trash {
            ids: vec![note.clone()],
        }],
        Label::new("t"),
    )
    .expect("trash");
    let p = w.placeable(&root, &ids).expect("placeable");
    assert_eq!(p.here, [outer, side]);
}

#[test]
fn copies_of_several_nodes_are_one_step() {
    // 05 §5 «Копировать», 06 §12.1 `Ctrl+C` → `Ctrl+V`: each copy where it
    // is asked for, the hand-drawn wire between them copied too.
    let mut w = ws();
    let root = w.root();
    let net = create(&mut w, &root, NodeKind::Network, "Сеть");
    let a = create(&mut w, &root, NodeKind::Task, "А");
    let b = create(&mut w, &root, NodeKind::Note, "Б");
    let inside = create(&mut w, &net, NodeKind::Note, "Внутри");
    w.apply(
        &[Op::Connect {
            from: a.clone(),
            to: b.clone(),
        }],
        Label::new("t"),
    )
    .expect("wire");
    let ids = w
        .copy_nodes(
            &[at(&a, 10.0, 20.0), at(&b, 30.0, 40.0), at(&net, 0.0, 0.0)],
            &net,
            &[],
            Label::new("t.copy"),
        )
        .expect("copy");
    assert_eq!(ids.len(), 3);
    assert_eq!(names(&mut w, &net), ["А", "Б", "Внутри", "Сеть"]);
    let v = w.network_view(&net).expect("view");
    let at = |id: &str| v.nodes.iter().find(|n| n.id == id).map(|n| (n.x, n.y));
    assert_eq!(at(&ids[0]), Some((10.0, 20.0)));
    assert_eq!(at(&ids[1]), Some((30.0, 40.0)));
    assert!(
        v.edges.iter().any(|e| e.from == ids[0] && e.to == ids[1]),
        "the wire between the copies"
    );
    // The folder's copy took what is inside it, as a copy.
    let copied = w.network_view(&ids[2]).expect("view").nodes;
    assert_eq!(copied.len(), 1);
    assert_eq!(copied[0].name, "Внутри");
    assert_ne!(copied[0].id, inside);
    w.undo().expect("one step");
    assert_eq!(names(&mut w, &net), ["Внутри"]);
    assert_eq!(names(&mut w, &root), ["А", "Б", "Сеть"]);
}

#[test]
fn a_network_in_the_trash_takes_what_lives_only_inside_it() {
    // 05 §5, ☑ Q-05-6: what lives nowhere else goes with it; a node placed
    // elsewhere too only loses its placement inside.
    let mut w = ws();
    w.set_clock(ticking);
    let root = w.root();
    let sprint = create(&mut w, &root, NodeKind::Project, "Спринт");
    let inner = create(&mut w, &sprint, NodeKind::Network, "Внутри");
    let only = create(&mut w, &inner, NodeKind::Task, "Только здесь");
    let shared = create(&mut w, &sprint, NodeKind::Note, "Общая");
    let archive = create(&mut w, &root, NodeKind::Network, "Архив");
    place(&mut w, &shared, &archive).expect("also in Архив");
    // Wires that hide with what goes (06 §12.3): two touch it, one does not.
    let other = create(&mut w, &root, NodeKind::Note, "Снаружи");
    for (from, to) in [(&only, &other), (&sprint, &archive), (&other, &archive)] {
        op(
            &mut w,
            Op::Connect {
                from: from.clone(),
                to: to.clone(),
            },
        )
        .expect("a wire");
    }
    // The dialog's preview (06 §12.3) takes nothing.
    let p = w
        .trash_preview(std::slice::from_ref(&sprint))
        .expect("preview");
    assert_eq!(p.wires, 2);
    let mut gone: Vec<&str> = p.trashed.iter().map(|l| l.name.as_str()).collect();
    gone.sort_unstable();
    assert_eq!(gone, ["Внутри", "Спринт", "Только здесь"]);
    let stays: Vec<(&str, Vec<&str>)> = p
        .staying
        .iter()
        .map(|s| {
            let path = s.path.iter().map(|(_, n)| n.as_str()).collect();
            (s.node.name.as_str(), path)
        })
        .collect();
    assert_eq!(stays, [("Общая", vec!["Корень", "Архив"])]);
    assert!(w.trash().is_empty());
    op(
        &mut w,
        Op::Trash {
            ids: vec![sprint.clone()],
        },
    )
    .expect("trash the sprint");
    // One item in the trash: the rest comes back with it.
    assert_eq!(
        w.trash().into_iter().map(|t| t.name).collect::<Vec<_>>(),
        ["Спринт"]
    );
    let live: Vec<String> = w.tree().into_iter().map(|i| i.name).collect();
    assert!(!live.contains(&"Только здесь".to_owned()));
    assert!(!live.contains(&"Внутри".to_owned()));
    // The shared node stays in Архив, its primary now.
    assert_eq!(primary(&w, &shared), Some(archive.clone()));
    assert_eq!(shown(&mut w, &archive, &shared), Some((false, 1)));
    // Back from the trash: the whole batch, the shared one stays where it is.
    op(
        &mut w,
        Op::Restore {
            ids: vec![sprint.clone()],
        },
    )
    .expect("restore");
    assert_eq!(names(&mut w, &inner), ["Только здесь"]);
    assert_eq!(shown(&mut w, &sprint, &shared), None);
    // Undo gives everything back as it was.
    w.undo().expect("undo the restore");
    w.undo().expect("undo the trash");
    assert_eq!(shown(&mut w, &sprint, &shared), Some((false, 2)));
    assert_eq!(primary(&w, &shared), Some(sprint.clone()));
    // A locked node inside keeps the network out of the trash (05 §7).
    flag(&mut w, &only, crate::Flag::Lock, true).expect("lock");
    assert!(
        op(
            &mut w,
            Op::Trash {
                ids: vec![sprint.clone()]
            }
        )
        .is_err()
    );
}

#[test]
fn a_template_copies_its_appearances_as_appearances() {
    // 05 §5: a network copied deep — what lives inside is copied, an
    // appearance stays an appearance of the same node; one that would make
    // a cycle is left out.
    let mut w = ws();
    let root = w.root();
    let tpl = create(&mut w, &root, NodeKind::Project, "Шаблон");
    let own = create(&mut w, &tpl, NodeKind::Task, "Своя");
    let lib = create(&mut w, &root, NodeKind::Network, "Библиотека");
    let guide = create(&mut w, &lib, NodeKind::Note, "Гайд");
    place(&mut w, &guide, &tpl).expect("an appearance in the template");
    connect(&mut w, &guide, &own);
    let copy = w
        .copy_node(&tpl, &root, (300.0, 0.0), &[], Label::new("t.copy"))
        .expect("copy");
    let v = w.network_view(&copy).expect("view");
    let inside: Vec<(String, bool)> = v
        .nodes
        .iter()
        .map(|n| (n.name.clone(), n.appearance))
        .collect();
    assert!(
        inside.contains(&("Гайд".to_owned(), true)),
        "the same node: {inside:?}"
    );
    assert!(inside.contains(&("Своя".to_owned(), false)));
    assert!(v.nodes.iter().any(|n| n.id == guide));
    assert_eq!(v.edges.len(), 1, "its wire to the copy comes too");
    // The library placed inside the template would be a cycle in a copy put in the library.
    place(&mut w, &lib, &tpl).expect("the library in the template");
    let inner = w
        .copy_node(&tpl, &lib, (0.0, 0.0), &[], Label::new("t.copy"))
        .expect("a copy in the library");
    let names: Vec<String> = w
        .network_view(&inner)
        .expect("view")
        .nodes
        .into_iter()
        .map(|n| n.name)
        .collect();
    assert!(!names.contains(&"Библиотека".to_owned()), "{names:?}");
}

#[test]
fn markdown_links_are_wires_and_a_rename_rewrites_them_encoded() {
    // 13 §2.5: `[текст](Папка/X%20Y.md)` is a link as `[[Папка/X Y]]`; a
    // rename writes the new name encoded, `<…>` keeps its spaces (13 §6.5).
    let mut w = ws();
    let root = w.root();
    let folder = create(&mut w, &root, NodeKind::Network, "Папка");
    let plan = create(&mut w, &folder, NodeKind::Note, "Мой план");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let mut ed = Editor::open(&mut w, &note);
    let text = "[план](Папка/Мой%20план.md#Цели) и [то же](<Мой план.md>), [сайт](https://x.org)";
    assert!(ed.type_text(&mut w, &note, text));
    let outputs = |w: &Workspace<MemoryStore>| {
        w.node_details(&note)
            .expect("details")
            .outputs
            .into_iter()
            .map(|l| l.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(outputs(&w), vec![plan.clone()]);
    rename(&mut w, &plan, "Новый план");
    assert_eq!(
        text_of(&mut w, &note),
        "[план](Папка/Новый%20план.md#Цели) и [то же](<Новый план.md>), [сайт](https://x.org)"
    );
    assert_eq!(outputs(&w), vec![plan]);
}

#[test]
fn links_to_a_canvas_and_a_drawing_name_their_network_and_board() {
    // 13 §2.5: `[[X.canvas]]` → the network X, `[[X.excalidraw]]` → the board X.
    let mut w = ws();
    let root = w.root();
    let net = create(&mut w, &root, NodeKind::Network, "План");
    let board = create(&mut w, &root, NodeKind::Board, "План");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    let mut ed = Editor::open(&mut w, &note);
    assert!(ed.type_text(&mut w, &note, "[[План.canvas]] и [[План.excalidraw.md]]"));
    let mut outputs: Vec<String> = w
        .node_details(&note)
        .expect("details")
        .outputs
        .into_iter()
        .map(|l| l.id)
        .collect();
    outputs.sort();
    let mut want = vec![net, board];
    want.sort();
    assert_eq!(outputs, want);
}

fn size_in(w: &mut Workspace<MemoryStore>, net: &str, id: &str) -> Option<String> {
    w.network_view(net)
        .expect("view")
        .nodes
        .into_iter()
        .find(|n| n.id == id)
        .and_then(|n| n.size)
}

/// A node to copy to (x, y), its size by the rules.
fn at(id: &str, x: f64, y: f64) -> CopyAt {
    CopyAt {
        id: id.to_owned(),
        x,
        y,
        ..CopyAt::default()
    }
}

fn set_size(
    w: &mut Workspace<MemoryStore>,
    id: &str,
    net: &str,
    size: Option<&str>,
) -> crate::workspace::Result<crate::Changeset> {
    op(
        w,
        Op::SetSize {
            id: id.to_owned(),
            net: net.to_owned(),
            size: size.map(str::to_owned),
        },
    )
}

#[test]
fn a_bubbles_size_is_its_placements_own() {
    // 05 §9.2, 06 §4.2: big in one project, small in another; by hand it is
    // s, m, l or xl, and none — by the rules again.
    let mut w = ws();
    let root = w.root();
    let game = create(&mut w, &root, NodeKind::Project, "Игра");
    let film = create(&mut w, &root, NodeKind::Project, "Фильм");
    let refs = create(&mut w, &game, NodeKind::Note, "Референсы");
    place(&mut w, &refs, &film).expect("an appearance");
    set_size(&mut w, &refs, &game, Some("xl")).expect("XL in Игра");
    assert_eq!(size_in(&mut w, &game, &refs).as_deref(), Some("xl"));
    assert_eq!(size_in(&mut w, &film, &refs), None, "its own in Фильм");
    // What is no size, and where it lies not, are refused.
    assert!(set_size(&mut w, &refs, &game, Some("xxl")).is_err());
    assert!(set_size(&mut w, &refs, &root, Some("s")).is_err());
    // One step of undo each; none — by the rules.
    w.undo().expect("undo");
    assert_eq!(size_in(&mut w, &game, &refs), None);
    w.redo().expect("redo");
    set_size(&mut w, &refs, &game, None).expect("by the rules");
    assert_eq!(size_in(&mut w, &game, &refs), None);
}

#[test]
fn a_size_goes_with_its_placement_and_a_new_one_starts_by_the_rules() {
    // 06 §4.2, 05 §5: «Перенести» moves the placement, its size with it; a
    // placement made anew does not take a size left from an old one.
    let mut w = ws();
    let root = w.root();
    let game = create(&mut w, &root, NodeKind::Project, "Игра");
    let archive = create(&mut w, &root, NodeKind::Network, "Архив");
    let sketch = create(&mut w, &game, NodeKind::Note, "Эскиз");
    set_size(&mut w, &sketch, &game, Some("l")).expect("L");
    op(
        &mut w,
        Op::Relocate {
            id: sketch.clone(),
            from: game.clone(),
            to: archive.clone(),
            x: 1.0,
            y: 2.0,
        },
    )
    .expect("moved");
    assert_eq!(size_in(&mut w, &archive, &sketch).as_deref(), Some("l"));
    // Back in Игра as an appearance: by the rules there.
    place(&mut w, &sketch, &game).expect("an appearance");
    assert_eq!(size_in(&mut w, &game, &sketch), None);
    // Moved where it lies already (05 §5): the one there keeps its own size.
    set_size(&mut w, &sketch, &game, Some("xl")).expect("XL in Игра");
    op(
        &mut w,
        Op::Relocate {
            id: sketch.clone(),
            from: game.clone(),
            to: archive.clone(),
            x: 5.0,
            y: 6.0,
        },
    )
    .expect("moved onto itself");
    assert_eq!(size_in(&mut w, &archive, &sketch).as_deref(), Some("l"));
    assert!(w.network_view(&game).expect("view").nodes.is_empty());
}

#[test]
fn a_copy_keeps_the_sizes_it_was_copied_with() {
    // 06 §4.2, §12.1: the copy looks as what it was copied from — the size
    // its bubble had there, and inside a copied project each its own there.
    let mut w = ws();
    let root = w.root();
    let game = create(&mut w, &root, NodeKind::Project, "Игра");
    let sketch = create(&mut w, &game, NodeKind::Note, "Эскиз");
    let shared = create(&mut w, &root, NodeKind::Note, "Общее");
    place(&mut w, &shared, &game).expect("an appearance");
    set_size(&mut w, &game, &root, Some("xl")).expect("XL");
    set_size(&mut w, &sketch, &game, Some("l")).expect("L");
    set_size(&mut w, &shared, &game, Some("m")).expect("M");
    let top = CopyAt {
        size: Some("xl".to_owned()),
        ..at(&game, 300.0, 0.0)
    };
    let ids = w
        .copy_nodes(
            &[top, at(&sketch, 0.0, 300.0)],
            &root,
            &[],
            Label::new("t.copy"),
        )
        .expect("copied");
    let [copy, alone] = [&ids[0], &ids[1]];
    assert_eq!(size_in(&mut w, &root, copy).as_deref(), Some("xl"));
    assert_eq!(
        size_in(&mut w, &root, alone),
        None,
        "by the rules: from gave none"
    );
    let inside = w.network_view(copy).expect("view").nodes;
    let size_of = |name: &str| {
        inside
            .iter()
            .find(|n| n.name == name)
            .and_then(|n| n.size.clone())
    };
    assert_eq!(size_of("Эскиз").as_deref(), Some("l"));
    assert_eq!(
        size_of("Общее").as_deref(),
        Some("m"),
        "an appearance keeps its size too"
    );
    // A size that is none is refused before anything is made.
    let bad = CopyAt {
        size: Some("huge".to_owned()),
        ..at(&sketch, 0.0, 0.0)
    };
    let before = names(&mut w, &root);
    assert!(
        w.copy_nodes(&[bad], &root, &[], Label::new("t.copy"))
            .is_err()
    );
    assert_eq!(names(&mut w, &root), before);
}

#[test]
fn a_copy_takes_the_id_the_canvas_gave_it() {
    // 06 §12.1: an `Alt`+drag copy is moved on the canvas before the core
    // answers; the core's copy — content, fields, all inside — takes its id.
    use crate::value::Val;
    let mut w = ws();
    let root = w.root();
    let task = create(&mut w, &root, NodeKind::Task, "Баг");
    op(
        &mut w,
        Op::SetAttr {
            id: task.clone(),
            key: "status".to_owned(),
            value: Some(Val::str("doing")),
        },
    )
    .expect("status");
    let id = NodeId::new().to_text();
    let given = CopyAt {
        copy: Some(id.clone()),
        ..at(&task, 100.0, 0.0)
    };
    let ids = w
        .copy_nodes(
            std::slice::from_ref(&given),
            &root,
            &[],
            Label::new("t.copy"),
        )
        .expect("copied");
    assert_eq!(ids, std::slice::from_ref(&id));
    let details = w.node_details(&id).expect("details");
    assert_eq!(details.attrs.status.as_deref(), Some("doing"));
    // An id taken already is refused: the canvas reads the network again.
    assert!(
        w.copy_nodes(&[given], &root, &[], Label::new("t.copy"))
            .is_err()
    );
    w.undo().expect("undo");
    assert!(
        w.network_view(&root)
            .expect("view")
            .nodes
            .iter()
            .all(|n| n.id != id)
    );
}

#[test]
fn a_background_is_the_workspaces_or_a_networks_own() {
    // 05 §3, §9.2, 07 §7.4: the root's background is the workspace's; a
    // network without its own shows it, one with its own shows that; null
    // takes it away. Each one step of undo.
    let mut w = ws();
    let root = w.root();
    let folder = create(&mut w, &root, NodeKind::Network, "Папка");
    let set = |w: &mut Workspace<MemoryStore>, net: &str, background: Option<Background>| {
        op(
            w,
            Op::SetBackground {
                net: net.to_owned(),
                background,
            },
        )
    };
    assert_eq!(w.network_view(&root).expect("view").background, None);
    set(&mut w, &root, Some(Background::preset("dusk"))).expect("the workspace's");
    let v = w.network_view(&folder).expect("view");
    assert_eq!(v.background, None);
    assert_eq!(v.workspace_background, Some(Background::preset("dusk")));
    assert_eq!(
        w.network_view(&root).expect("view").workspace_background,
        None
    );
    set(&mut w, &folder, Some(Background::preset("dust"))).expect("its own");
    let own = |w: &mut Workspace<MemoryStore>| w.network_view(&folder).expect("view").background;
    assert_eq!(own(&mut w), Some(Background::preset("dust")));
    set(&mut w, &folder, None).expect("taken away");
    assert_eq!(own(&mut w), None);
    w.undo().expect("undo");
    assert_eq!(own(&mut w), Some(Background::preset("dust")));
    // Refused: a preset unknown, a number out of its range, a picture not
    // stored, a node with no canvas.
    let mut odd = Background::preset("fog");
    odd.source = "preset:sunset".to_owned();
    assert!(set(&mut w, &root, Some(odd)).is_err());
    let mut bright = Background::preset("fog");
    bright.max_l = 0.5;
    assert!(set(&mut w, &root, Some(bright)).is_err());
    let mut lost = Background::preset("fog");
    lost.source = format!("asset:{}", "a".repeat(64));
    assert!(set(&mut w, &root, Some(lost)).is_err());
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    assert!(set(&mut w, &note, Some(Background::preset("fog"))).is_err());
    // One's own picture: the original stored first (05 §12).
    let sha = w.put_asset(b"a picture").expect("stored");
    let mut photo = Background::preset("fog");
    photo.source = format!("asset:{sha}");
    photo.desaturate = 0.5;
    set(&mut w, &root, Some(photo.clone())).expect("one's own picture");
    assert_eq!(w.network_view(&root).expect("view").background, Some(photo));
    // The dots over it (07 §7.2) are kept with it: none, and clear.
    for dots in [0.0, 0.8] {
        let dotted = Background {
            dots,
            ..Background::preset("dusk")
        };
        set(&mut w, &folder, Some(dotted.clone())).expect("dots");
        assert_eq!(own(&mut w), Some(dotted));
    }
}

#[test]
fn a_background_comes_as_json_with_the_pipelines_defaults() {
    // The UI's call (api.rs): what is left out takes 07 §7.1's defaults.
    let op: Op = serde_json::from_str(
        r#"{"op":"setBackground","net":"n","background":{"source":"preset:depth"}}"#,
    )
    .expect("the call");
    assert_eq!(
        op,
        Op::SetBackground {
            net: "n".to_owned(),
            background: Some(Background::preset("depth")),
        }
    );
    // The dots that move with the canvas (07 §7.2): a background stored
    // before them has them at the default; their opacity is 0–1.
    let Op::SetBackground {
        background: Some(b),
        ..
    } = op
    else {
        unreachable!()
    };
    assert_eq!(b.dots, 0.4);
    assert!(b.invalid().is_none());
    let none = Background {
        dots: 0.0,
        ..b.clone()
    };
    assert!(none.invalid().is_none());
    let loud = Background { dots: 1.5, ..b };
    assert_eq!(
        loud.invalid().as_deref(),
        Some("background dots 1.5: not within 0–1")
    );
}

// ── The trash's term (05 §11, 10 §10.3–10.4) ──────────────────────────

/// A clock the purge's test sets by hand: days pass at once.
static PURGE_NOW: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

fn purge_clock() -> i64 {
    PURGE_NOW.load(std::sync::atomic::Ordering::Relaxed)
}

#[test]
fn the_trash_lets_go_after_its_term_for_good() {
    // 05 §11, 10 §10.4: a node in the trash longer than 30 days goes for
    // good — its keys, its wires either way, its layout and its documents;
    // a node placed elsewhere too keeps its life; the id is not made again.
    use std::sync::atomic::Ordering;
    const DAY: i64 = 86_400_000;
    let t0 = 1_760_000_000_000;
    PURGE_NOW.store(t0, Ordering::Relaxed);
    let mut w = ws();
    w.set_clock(purge_clock);
    let root = w.root();
    let net = create(&mut w, &root, NodeKind::Network, "Сеть");
    let inside = create(&mut w, &net, NodeKind::Note, "Внутри");
    let shared = create(&mut w, &root, NodeKind::Task, "Общая");
    place(&mut w, &shared, &net).expect("an appearance in the network");
    let note = create(&mut w, &root, NodeKind::Note, "Заметка");
    for to in [&inside, &shared] {
        op(
            &mut w,
            Op::Connect {
                from: note.clone(),
                to: to.clone(),
            },
        )
        .expect("a wire");
    }
    Editor::open(&mut w, &inside).type_text(&mut w, &inside, "Текст внутри");
    // A live text links what will go: its link is a ghost once that is gone (05 §8.5).
    let reader = create(&mut w, &root, NodeKind::Note, "Читатель");
    Editor::open(&mut w, &reader).type_text(&mut w, &reader, "См. [[Внутри]]");
    // The network goes to the trash with the note inside; the shared task stays.
    op(
        &mut w,
        Op::Trash {
            ids: vec![net.clone()],
        },
    )
    .expect("trash the network");
    PURGE_NOW.store(t0 + 10 * DAY, Ordering::Relaxed);
    op(
        &mut w,
        Op::Trash {
            ids: vec![note.clone()],
        },
    )
    .expect("trash the note");
    // 29 days: nothing goes; the link holds its hidden wire.
    PURGE_NOW.store(t0 + 29 * DAY, Ordering::Relaxed);
    assert!(w.purge_expired().expect("purge").is_empty());
    assert!(links(&mut w, &root).1.is_empty());
    // 31 days: the network and what went with it go; the note, 21 days in the trash, stays.
    PURGE_NOW.store(t0 + 31 * DAY, Ordering::Relaxed);
    let mut gone = w.purge_expired().expect("purge");
    gone.sort();
    let mut expect = vec![net.clone(), inside.clone()];
    expect.sort();
    assert_eq!(gone, expect);
    assert_eq!(
        links(&mut w, &root).1,
        vec![(reader.clone(), "Внутри".to_owned())]
    );
    let trash: Vec<String> = w.trash().into_iter().map(|t| t.id).collect();
    assert_eq!(trash, vec![note.clone()]);
    let tree = w.tree();
    assert!(!tree.iter().any(|i| i.id == net || i.id == inside));
    let s = tree
        .iter()
        .find(|i| i.id == shared)
        .expect("the shared task lives");
    assert_eq!(s.parent.as_deref(), Some(root.as_str()));
    assert!(s.appears.is_empty(), "{:?}", s.appears);
    // Their documents and every key of theirs are gone.
    for doc in [format!("content/{inside}"), format!("net/{net}")] {
        assert!(w.store().load(&doc).expect("load").is_none(), "{doc}");
    }
    // The index as the store keeps it: its snapshot and the updates after.
    let stored = w
        .store()
        .load("index/0/0")
        .expect("load")
        .expect("the index");
    let d = loro::LoroDoc::new();
    for bytes in stored.snapshot.iter().chain(stored.updates.iter()) {
        d.import(bytes).expect("import");
    }
    let text = format!("{:?}", d.get_deep_value());
    for id in [&net, &inside] {
        let keys = text.matches(id.as_str()).count();
        // Only `sys.purged` names it now — and that lives in another document.
        assert_eq!(keys, 0, "{id} is still in the index");
    }
    assert_eq!(
        w.history().undo,
        None,
        "a purge forgets the steps before it"
    );
    // The id is not made again (05 §14 rule 1).
    let again = w.apply(
        &[Op::CreateNode {
            id: Some(inside.clone()),
            kind: NodeKind::Note,
            name: "Снова".to_owned(),
            net: root.clone(),
            x: 0.0,
            y: 0.0,
        }],
        Label::new("t"),
    );
    assert!(again.is_err());
    // The note comes back with its wire to the task; the one to what is gone is no more.
    op(
        &mut w,
        Op::Restore {
            ids: vec![note.clone()],
        },
    )
    .expect("restore");
    let wires: Vec<(String, String)> = w.wires().into_iter().map(|e| (e.from, e.to)).collect();
    assert_eq!(wires, vec![(note.clone(), shared.clone())]);
    assert!(w.purge_expired().expect("again").is_empty());
    // It holds when the workspace opens again.
    let bytes = w.into_store().to_bytes();
    let mut again = Workspace::open(MemoryStore::from_bytes(&bytes).expect("bytes")).expect("open");
    again.set_clock(purge_clock);
    assert!(again.purge_expired().expect("purge").is_empty());
    assert!(!again.tree().iter().any(|i| i.id == net || i.id == inside));
}

#[test]
fn the_trash_emptied_by_hand_lets_everything_in_it_go() {
    // 06 §12.4, 10 §10.4: «Очистить корзину» takes every node in the trash
    // at once, whatever its term, what went inside a network with it too;
    // the root and a node placed elsewhere too live on; the ids are not made
    // again. The step is the user's, outside undo and not reverted; a link
    // to what went is a ghost at once (05 §8.5).
    let mut w = ws();
    let root = w.root();
    let net = create(&mut w, &root, NodeKind::Network, "Сеть");
    let inside = create(&mut w, &net, NodeKind::Note, "Внутри");
    let shared = create(&mut w, &root, NodeKind::Task, "Общая");
    place(&mut w, &shared, &net).expect("an appearance in the network");
    let board = create(&mut w, &root, NodeKind::Board, "Доска");
    let reader = create(&mut w, &root, NodeKind::Note, "Читатель");
    Editor::open(&mut w, &inside).type_text(&mut w, &inside, "Текст внутри");
    Editor::open(&mut w, &reader).type_text(&mut w, &reader, "См. [[Внутри]] и [[Общая]]");
    for ids in [vec![net.clone()], vec![board.clone()]] {
        op(&mut w, Op::Trash { ids }).expect("to the trash");
    }
    let mut all = vec![net.clone(), inside.clone(), board.clone()];
    all.sort();
    let steps = w.store().changesets().expect("changesets").len();
    // `dry` names what would go — the note inside the network too — and writes nothing.
    assert_eq!(w.purge_trash(true).expect("dry"), all);
    assert_eq!(w.store().changesets().expect("changesets").len(), steps);
    assert_eq!(w.trash().len(), 2);
    assert!(w.history().undo.is_some());

    assert_eq!(w.purge_trash(false).expect("purge"), all);
    assert!(w.trash().is_empty());
    let mut tree: Vec<String> = w.tree().into_iter().map(|i| i.id).collect();
    tree.sort();
    let mut alive = vec![root.clone(), shared.clone(), reader.clone()];
    alive.sort();
    assert_eq!(tree, alive, "the root and the shared task live on");
    for doc in [format!("content/{inside}"), format!("net/{net}")] {
        assert!(w.store().load(&doc).expect("load").is_none(), "{doc}");
    }
    let history = w.history();
    assert_eq!((history.undo, history.redo), (None, None));
    // The link to what went is a ghost; the one to the shared task a wire still.
    assert_eq!(
        links(&mut w, &root),
        (
            vec![(reader.clone(), shared.clone())],
            vec![(reader.clone(), "Внутри".to_owned())]
        )
    );
    // «Очистка корзины» in the journal: the user's, not to be reverted.
    let journal = w.journal(None, 100).expect("journal");
    let row = journal
        .entries
        .iter()
        .find(|e| e.label.key == "core.change.purge")
        .expect("the purge's row");
    assert_eq!(row.origin, strata_model::ChangesetOrigin::User);
    assert_eq!(row.fixed.as_deref(), Some("purge"));
    assert!(w.revert_changeset(&row.id).is_err());
    // The ids are not made again (05 §14 rule 1).
    for id in &all {
        let again = w.apply(
            &[Op::CreateNode {
                id: Some(id.clone()),
                kind: NodeKind::Note,
                name: "Снова".to_owned(),
                net: root.clone(),
                x: 0.0,
                y: 0.0,
            }],
            Label::new("t"),
        );
        assert!(again.is_err(), "{id} made again");
    }
    // An empty trash writes nothing.
    let steps = w.store().changesets().expect("changesets").len();
    assert!(w.purge_trash(false).expect("again").is_empty());
    assert_eq!(w.store().changesets().expect("changesets").len(), steps);
    // It holds when the workspace opens again.
    let bytes = w.into_store().to_bytes();
    let mut again = Workspace::open(MemoryStore::from_bytes(&bytes).expect("bytes")).expect("open");
    assert!(again.trash().is_empty());
    assert!(again.purge_trash(true).expect("dry").is_empty());
    assert_eq!(again.tree().len(), 3);
}

#[test]
fn amend_and_multi_write_steps_undo_cleanly_without_phantom_skips() {
    // C1: duplicate writes to the same key in an amended step (or single step)
    // must coalesce so undo reverts cleanly to the pre-step value.
    let mut w = ws();
    let root = w.root();
    let a = create(&mut w, &root, NodeKind::Note, "Без имени");
    w.amend(
        &[Op::Rename {
            id: a.clone(),
            name: "Имя".to_owned(),
        }],
        Label::new("t.named"),
    )
    .expect("amend rename");
    let report = w.undo().expect("undo").expect("report");
    assert!(
        report.skipped.is_empty(),
        "no phantom skipped keys: {:?}",
        report.skipped
    );
    assert!(
        w.raw(&a, "name", &a).is_none(),
        "no orphaned name key left in shard"
    );

    // Move + amended move (e.g. post-shake drop) restores the original position.
    let b = create(&mut w, &root, NodeKind::Note, "B");
    w.apply(
        &[Op::Move {
            net: root.clone(),
            id: b.clone(),
            x: 50.0,
            y: 50.0,
        }],
        Label::new("t.move"),
    )
    .expect("first move");
    w.amend(
        &[Op::Move {
            net: root.clone(),
            id: b.clone(),
            x: 100.0,
            y: 100.0,
        }],
        Label::new("t.move"),
    )
    .expect("second move");
    let report = w.undo().expect("undo move").expect("report");
    assert!(report.skipped.is_empty(), "{:?}", report.skipped);
    let view = w.network_view(&root).expect("view");
    let node = view.nodes.iter().find(|n| n.id == b).expect("node b");
    assert_eq!((node.x, node.y), (10.0, 20.0));

    // Unpinned dot swept in the same step must not be resurrected by undo.
    let dot_id = NodeId::new().to_text();
    w.apply(
        &[Op::PutDot {
            net: root.clone(),
            id: dot_id.clone(),
            x: 12.0,
            y: 34.0,
            pinned: false,
        }],
        Label::new("t.dot"),
    )
    .expect("unpinned dot");
    let _ = w.undo().expect("undo dot");
    let view = w.network_view(&root).expect("view after dot undo");
    assert!(
        view.dots.iter().all(|d| d.id != dot_id),
        "swept unpinned dot must stay absent after undo"
    );
}

#[test]
fn open_rejects_invalid_shard_counts_in_sys_doc() {
    // C2: corrupt or malicious `sys.k` values must fail with Invalid, never panic or OOM.
    for bad_k in [0i64, -1, i64::MIN, 100_000] {
        let w = ws();
        let mut store = w.into_store();
        let stored = store.load("sys").expect("load").expect("sys doc");
        let sys = loro::LoroDoc::new();
        if let Some(snap) = &stored.snapshot {
            sys.import(snap).expect("import snap");
        }
        for u in &stored.updates {
            sys.import(u).expect("import update");
        }
        sys.get_map("sys").insert("k", bad_k).expect("overwrite k");
        sys.commit();
        let update = sys.export(loro::ExportMode::Snapshot).expect("export");
        store.drop_docs(&["sys".to_owned()]).expect("drop");
        store.append("sys", &update, 1).expect("append");
        let opened = Workspace::open(store);
        assert!(
            matches!(opened, Err(crate::CoreError::Invalid(_))),
            "expected Invalid for sys.k = {bad_k}"
        );
    }
}

#[test]
fn multi_op_apply_enforces_cycle_kind_and_canonical_id_invariants() {
    // C10, C11, C18: multi-op cycles, SetKind transitions, and lowercase NodeId inputs.
    let mut w = ws();
    let root = w.root();
    let a = NodeId::new().to_text();
    let b = NodeId::new().to_text();
    let proj = NodeId::new().to_text();
    let child = NodeId::new().to_text();
    w.apply(
        &[
            Op::CreateNode {
                id: Some(a.clone()),
                kind: NodeKind::Network,
                name: "A".to_owned(),
                net: root.to_ascii_lowercase(),
                x: 0.0,
                y: 0.0,
            },
            Op::CreateNode {
                id: Some(b.clone()),
                kind: NodeKind::Network,
                name: "B".to_owned(),
                net: root.clone(),
                x: 10.0,
                y: 0.0,
            },
            Op::CreateNode {
                id: Some(proj.clone()),
                kind: NodeKind::Project,
                name: "P".to_owned(),
                net: root.clone(),
                x: 20.0,
                y: 0.0,
            },
        ],
        Label::new("t.setup"),
    )
    .expect("setup");

    // C11: lowercase net id still lands canonically in root's view.
    let view = w.network_view(&root.to_ascii_lowercase()).expect("view");
    assert_eq!(view.net, root);
    assert!(view.nodes.iter().any(|n| n.id == a));

    // C10: Place(B -> A) + Place(A -> B) in one step must reject the cycle.
    let cycle = w.apply(
        &[
            Op::Place {
                id: b.clone(),
                net: a.clone(),
                x: 0.0,
                y: 0.0,
            },
            Op::Place {
                id: a.clone(),
                net: b.clone(),
                x: 0.0,
                y: 0.0,
            },
        ],
        Label::new("t.cycle"),
    );
    assert!(cycle.is_err(), "two-op mutual placement must fail");

    // C10: CreateNode inside proj + SetKind(proj, Task) in one step must reject.
    let child_in_task = w.apply(
        &[
            Op::CreateNode {
                id: Some(child.clone()),
                kind: NodeKind::Note,
                name: "C".to_owned(),
                net: proj.clone(),
                x: 0.0,
                y: 0.0,
            },
            Op::SetKind {
                id: proj.clone(),
                kind: NodeKind::Task,
            },
        ],
        Label::new("t.kind"),
    );
    assert!(
        child_in_task.is_err(),
        "project with newly created child cannot become task"
    );

    // C10: SetKind(proj, Network) + SetAttr(proj, status) in one step must reject.
    let folder_status = w.apply(
        &[
            Op::SetKind {
                id: proj.clone(),
                kind: NodeKind::Network,
            },
            Op::SetAttr {
                id: proj.clone(),
                key: "status".to_owned(),
                value: Some(crate::value::Val::str("in_progress")),
            },
        ],
        Label::new("t.folder_status"),
    );
    assert!(
        folder_status.is_err(),
        "network converted from project must not accept task status"
    );
}
