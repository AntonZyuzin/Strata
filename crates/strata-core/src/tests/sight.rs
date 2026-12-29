//! What one person sees and may change (05 §16, ADR-0018 item 3): the rules
//! on boards one by one, then random steps of several people against what
//! each of them is told — a node closed to one is in no answer to them.

use super::props::{Model, Rng, check_rules, step};
use super::{Editor, ws};
use crate::api::call;
use crate::{Changes, Label, MemoryStore, Op, Role, Session, Sight, Workspace};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use strata_model::{NodeId, NodeKind};

/// Whose a board is and whom it is open to: what the server keeps (11 §9).
struct Access {
    owner: &'static str,
    people: BTreeMap<&'static str, Role>,
    everyone: Option<Role>,
}

/// A workspace of several people; the server's part of 05 §16 is done here.
pub(super) struct Space {
    pub(super) w: Workspace<MemoryStore>,
    members: BTreeMap<&'static str, Role>,
    boards: BTreeMap<String, Access>,
    windows: BTreeMap<&'static str, Session>,
}

impl Space {
    /// Ann's space: Bob edits it, Eve looks; Gus is no member.
    pub(super) fn new() -> Self {
        Self {
            w: ws(),
            members: BTreeMap::from([
                ("ann", Role::Owner),
                ("bob", Role::Editor),
                ("eve", Role::Viewer),
            ]),
            boards: BTreeMap::new(),
            windows: BTreeMap::new(),
        }
    }

    fn role(&self, who: &str, a: &Access) -> Option<Role> {
        if a.owner == who {
            return Some(Role::Owner);
        }
        let all = a.everyone.filter(|_| self.members.contains_key(who));
        a.people.get(who).copied().max(all)
    }

    fn sight(&self, who: &str) -> Arc<Sight> {
        Arc::new(Sight {
            space: self.members.get(who).copied(),
            owned: self
                .boards
                .iter()
                .map(|(id, a)| (NodeId::parse(id).expect("an id"), self.role(who, a)))
                .collect(),
        })
    }

    /// The boards closed to someone, for the names in texts (05 §16 rule 6).
    fn say_closed(&mut self) {
        let closed: HashMap<NodeId, String> = self
            .boards
            .iter()
            .filter(|(_, a)| a.everyone.is_none())
            .map(|(id, a)| (NodeId::parse(id).expect("an id"), a.owner.to_owned()))
            .collect();
        self.w.set_closed(closed).expect("closed");
    }

    pub(super) fn act<T>(
        &mut self,
        who: &'static str,
        f: impl FnOnce(&mut Workspace<MemoryStore>) -> T,
    ) -> (T, Changes) {
        let sight = self.sight(who);
        let window = self.windows.entry(who).or_default();
        let (out, changes) = self.w.with_session(who, &sight, window, f);
        for id in &changes.made {
            self.boards.entry(id.clone()).or_insert(Access {
                owner: who,
                people: BTreeMap::new(),
                everyone: None,
            });
        }
        self.say_closed();
        (out, changes)
    }

    pub(super) fn share(&mut self, board: &str, who: &'static str, role: Option<Role>) {
        let people = &mut self.boards.get_mut(board).expect("a board").people;
        match role {
            Some(r) => people.insert(who, r),
            None => people.remove(who),
        };
        self.say_closed();
    }

    fn open_to_all(&mut self, board: &str, role: Option<Role>) {
        self.boards.get_mut(board).expect("a board").everyone = role;
        self.say_closed();
    }

    fn ask(&mut self, who: &'static str, request: &Value) -> Value {
        let text = request.to_string();
        let (out, _) = self.act(who, |w| call(w, &text));
        serde_json::from_str(&out).expect("an answer")
    }

    pub(super) fn make(
        &mut self,
        who: &'static str,
        net: &str,
        kind: NodeKind,
        name: &str,
    ) -> String {
        let id = NodeId::new().to_text();
        let op = Op::CreateNode {
            id: Some(id.clone()),
            kind,
            name: name.to_owned(),
            net: net.to_owned(),
            x: 100.0,
            y: 200.0,
        };
        self.apply(who, op).expect("made");
        id
    }

    /// The code of a refusal, or its message when it has none.
    pub(super) fn apply(&mut self, who: &'static str, op: Op) -> Result<(), String> {
        self.act(who, |w| w.apply(&[op], Label::new("t")))
            .0
            .map(drop)
            .map_err(|e| e.code().map_or_else(|| e.to_string(), str::to_owned))
    }

    fn write(&mut self, who: &'static str, note: &str, text: &str) {
        self.act(who, |w| {
            Editor::open(w, note).type_text(w, note, text);
        });
    }

    fn text(&mut self, node: &str) -> String {
        super::text_of(&mut self.w, node)
    }

    /// `(id, name)` of what `who` sees in `net`, and the ghosts' names.
    pub(super) fn view(&mut self, who: &'static str, net: &str) -> (Vec<String>, Vec<String>) {
        let v = self.ask(who, &json!({"call": "view", "net": net}));
        let list = |k: &str, f: &str| -> Vec<String> {
            v["view"][k]
                .as_array()
                .into_iter()
                .flatten()
                .map(|n| n[f].as_str().unwrap_or_default().to_owned())
                .collect()
        };
        let mut names = list("nodes", "name");
        names.sort();
        (names, list("ghosts", "name"))
    }

    /// Every answer of the core to `who`, with the call it is to.
    fn answers(&mut self, who: &'static str) -> Vec<(String, String)> {
        let tree = self.w.tree();
        let ids: Vec<&String> = tree.iter().map(|i| &i.id).collect();
        let rows = self.w.journal(None, usize::MAX).expect("journal").entries;
        let mut calls: Vec<Value> = ["workspace", "tree", "wires", "people", "ownIcons", "trash"]
            .iter()
            .map(|c| json!({"call": c}))
            .collect();
        calls.push(json!({"call": "journal", "limit": 1000}));
        calls.push(json!({"call": "edited", "since": 0}));
        calls.push(json!({"call": "purgeTrash", "dry": true}));
        for i in &tree {
            calls.push(json!({"call": "node", "id": i.id}));
            calls.push(json!({"call": "trashPreview", "ids": [i.id]}));
            if i.kind.has_canvas() {
                calls.push(json!({"call": "view", "net": i.id}));
                calls.push(json!({"call": "placeable", "net": i.id, "ids": ids}));
                calls.push(json!({"call": "resolve", "path": "*", "base": i.id}));
                for j in &tree {
                    calls.push(json!({"call": "external", "net": i.id, "id": j.id}));
                }
            }
            if i.kind == NodeKind::Note {
                for j in &tree {
                    calls.push(json!({"call": "linkTargets", "note": i.id, "link": j.name}));
                }
            }
        }
        for r in &rows {
            calls.push(json!({"call": "changesetNodes", "id": r.id}));
        }
        let mut out = Vec::new();
        for c in calls {
            let answer = self.ask(who, &c);
            // A refusal repeats the id it was asked for and nothing else.
            let own = if answer["call"] == "error" || answer.get("message").is_some() {
                let message = answer["message"].as_str().unwrap_or_default();
                let mut m = message.to_owned();
                for id in &ids {
                    if c.to_string().contains(id.as_str()) {
                        m = m.replace(id.as_str(), "…");
                    }
                }
                m
            } else {
                answer.to_string()
            };
            out.push((c.to_string(), own));
        }
        out
    }
}

/// `name` stands in `text` as a whole word: `N1` is not in `N12`, nor in an id.
fn says(text: &str, name: &str) -> bool {
    let word = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    text.match_indices(name).any(|(at, _)| {
        !word(text[..at].chars().next_back()) && !word(text[at + name.len()..].chars().next())
    })
}

#[test]
fn a_board_is_its_makers_till_they_share_it() {
    // 05 §16 rules 1 and 2.
    let mut s = Space::new();
    let root = s.w.root();
    let folder = s.make("bob", &root, NodeKind::Network, "Папка");
    let note = s.make("bob", &folder, NodeKind::Note, "Заметка");
    let board = s.make("ann", &folder, NodeKind::Board, "Тайна");
    let wire = Op::Connect {
        from: note.clone(),
        to: board.clone(),
    };
    s.apply("ann", wire).expect("a wire");
    assert_eq!(s.view("ann", &folder).0, ["Заметка", "Тайна"]);
    for who in ["bob", "eve", "gus"] {
        for (call, answer) in s.answers(who) {
            assert!(!answer.contains(&board), "{who}: {call} → {answer}");
            assert!(!answer.contains("Тайна"), "{who}: {call} → {answer}");
        }
        let doc = json!({"call": "openDoc", "doc": format!("content/{board}")});
        assert!(s.ask(who, &doc).get("message").is_some(), "{who}");
    }
    // The folder's own counts are without it too.
    let count = |s: &mut Space, who| {
        let v = s.ask(who, &json!({"call": "node", "id": folder}));
        v["node"]["children"].as_array().map(Vec::len)
    };
    assert_eq!(count(&mut s, "ann"), Some(2));
    assert_eq!(count(&mut s, "bob"), Some(1));
    // Shared with one, it is there for them and for nobody else.
    s.share(&board, "bob", Some(Role::Viewer));
    assert_eq!(s.view("bob", &folder).0, ["Заметка", "Тайна"]);
    assert_eq!(s.view("eve", &folder).0, ["Заметка"]);
    // The whole server: the members of the space, not one who is not in it.
    s.share(&board, "bob", None);
    s.open_to_all(&board, Some(Role::Viewer));
    assert_eq!(s.view("bob", &folder).0, ["Заметка", "Тайна"]);
    assert_eq!(s.view("eve", &folder).0, ["Заметка", "Тайна"]);
    assert!(s.view("gus", &folder).0.is_empty());
}

#[test]
fn a_step_on_a_board_closed_since_is_one_on_no_node() {
    // 05 §16 rule 2: an id one remembers opens nothing, and the refusal is
    // that of an id nobody ever had.
    let mut s = Space::new();
    let root = s.w.root();
    let folder = s.make("bob", &root, NodeKind::Network, "Папка");
    let note = s.make("bob", &root, NodeKind::Note, "Заметка");
    let steps = |id: &str| -> Vec<Op> {
        let (id, net) = (id.to_owned(), root.clone());
        let (x, y) = (1.0, 1.0);
        vec![
            Op::Rename {
                id: id.clone(),
                name: "Нет".to_owned(),
            },
            Op::Move {
                net: net.clone(),
                id: id.clone(),
                x,
                y,
            },
            Op::Place {
                net: folder.clone(),
                id: id.clone(),
                x,
                y,
            },
            Op::Relocate {
                id: id.clone(),
                from: net.clone(),
                to: folder.clone(),
                x,
                y,
            },
            Op::Unplace {
                net: net.clone(),
                id: id.clone(),
            },
            Op::SetSize {
                net,
                id: id.clone(),
                size: Some("L".to_owned()),
            },
            Op::Connect {
                from: note.clone(),
                to: id.clone(),
            },
            Op::Disconnect {
                from: id.clone(),
                to: note.clone(),
            },
            Op::Trash {
                ids: vec![id.clone()],
            },
            Op::Restore { ids: vec![id] },
        ]
    };
    let nobody = NodeId::new().to_text();
    let board = s.make("ann", &root, NodeKind::Board, "Тайна");
    let before =
        s.w.journal(None, usize::MAX)
            .expect("journal")
            .entries
            .len();
    for (hidden, none) in steps(&board).into_iter().zip(steps(&nobody)) {
        let what = format!("{hidden:?}");
        let refused = s.apply("bob", hidden).expect_err(&what);
        // An old link does not tell whether the board lives.
        let nothing = s.apply("bob", none).expect_err(&what);
        assert_eq!(
            (refused.as_str(), nothing.as_str()),
            ("gone", "gone"),
            "{what}"
        );
    }
    let after =
        s.w.journal(None, usize::MAX)
            .expect("journal")
            .entries
            .len();
    assert_eq!(before, after, "nothing is written");
}

#[test]
fn roles_read_back_as_written() {
    for r in Role::ALL {
        assert_eq!(Role::parse(r.as_str()), Some(r));
        assert_eq!(json!(r), json!(r.as_str()));
    }
    assert_eq!(Role::parse("admin"), None);
    assert!(Role::ALL.is_sorted());
}

#[test]
fn a_board_nobody_registered_is_nobodys_to_see() {
    // 05 §16 rule 2: the check fails closed.
    let mut s = Space::new();
    let root = s.w.root();
    let board = s.make("ann", &root, NodeKind::Board, "Тайна");
    s.boards.clear();
    assert!(s.view("ann", &root).0.is_empty());
    let trash = Op::Trash { ids: vec![board] };
    assert!(s.apply("ann", trash).is_err());
}

#[test]
fn a_copy_is_the_copiers() {
    // 05 §16 rule 1.
    let mut s = Space::new();
    let root = s.w.root();
    let board = s.make("ann", &root, NodeKind::Board, "План");
    s.share(&board, "bob", Some(Role::Viewer));
    let copy = s.ask(
        "bob",
        &json!({"call": "copyNode", "from": board, "net": root, "x": 1, "y": 2,
                "label": {"key": "t"}}),
    );
    let copy = copy["id"].as_str().expect("copied").to_owned();
    assert_eq!(s.boards[&copy].owner, "bob");
    s.apply("bob", Op::Trash { ids: vec![copy] })
        .expect("theirs to delete");
}

#[test]
fn a_folder_is_copied_without_what_the_copier_does_not_see() {
    // 05 §16 rule 2.
    let mut s = Space::new();
    let root = s.w.root();
    let folder = s.make("bob", &root, NodeKind::Network, "Папка");
    s.make("bob", &folder, NodeKind::Note, "Заметка");
    s.make("ann", &folder, NodeKind::Board, "Тайна");
    let copy = s.ask(
        "bob",
        &json!({"call": "copyNode", "from": folder, "net": root, "x": 1, "y": 2,
                "label": {"key": "t"}}),
    );
    let copy = copy["id"].as_str().expect("copied").to_owned();
    assert_eq!(s.view("bob", &copy).0, ["Заметка"]);
    let secrets = s.w.tree().into_iter().filter(|i| i.name == "Тайна");
    assert_eq!(secrets.count(), 1, "nor is there a copy he is not told of");
}

#[test]
fn nothing_counts_a_closed_board() {
    // 05 §16 rule 2: «↗N», folded wires, inputs, what a deletion hides.
    let mut s = Space::new();
    let root = s.w.root();
    let folder = s.make("bob", &root, NodeKind::Network, "Папка");
    let outside = s.make("bob", &root, NodeKind::Note, "Снаружи");
    let inside = s.make("bob", &folder, NodeKind::Note, "Внутри");
    let board = s.make("ann", &folder, NodeKind::Board, "Тайна");
    for (from, to) in [(&outside, &board), (&board, &inside), (&board, &outside)] {
        let (from, to) = (from.clone(), to.clone());
        s.apply("ann", Op::Connect { from, to }).expect("a wire");
    }
    let counts = |s: &mut Space, who: &'static str| {
        let v = s.ask(who, &json!({"call": "view", "net": root}));
        let node = |s: &mut Space, id: &str| {
            let d = s.ask(who, &json!({"call": "node", "id": id}))["node"].clone();
            let len = |k: &str| d[k].as_array().map_or(0, Vec::len);
            (len("inputs"), len("outputs"))
        };
        let external: u64 = v["view"]["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|n| n["external"].as_u64())
            .sum();
        let rollups = v["view"]["rollups"].as_array().map_or(0, Vec::len);
        let wires = s.ask(who, &json!({"call": "wires"}));
        let hidden = s.ask(who, &json!({"call": "trashPreview", "ids": [outside]}));
        (
            (external, rollups),
            node(s, &outside),
            node(s, &inside),
            wires["wires"].as_array().map_or(0, Vec::len),
            hidden["preview"]["wires"].clone(),
        )
    };
    let hers = counts(&mut s, "ann");
    assert!(hers.0.0 > 0 && hers.0.1 > 0, "{hers:?}");
    assert_eq!((hers.1, hers.2), ((1, 1), (1, 0)));
    assert_eq!((hers.3, hers.4), (3, json!(2)));
    let his = counts(&mut s, "bob");
    assert_eq!(his, ((0, 0), (0, 0), (0, 0), 0, json!(0)));
}

#[test]
fn a_link_to_a_closed_board_is_a_ghost() {
    // 05 §16 rule 2, §8.5.
    let mut s = Space::new();
    let root = s.w.root();
    let note = s.make("ann", &root, NodeKind::Note, "Заметка");
    s.make("ann", &root, NodeKind::Board, "План");
    s.write("ann", &note, "См. [[План]] и [[Нигде]]");
    let (names, ghosts) = s.view("ann", &root);
    assert_eq!(names, ["Заметка", "План"]);
    assert_eq!(ghosts, ["Нигде"]);
    let (names, mut ghosts) = s.view("bob", &root);
    ghosts.sort();
    assert_eq!(names, ["Заметка"]);
    assert_eq!(ghosts, ["Нигде", "План"], "as the text itself says it");
}

#[test]
fn a_board_is_written_by_the_role_on_it() {
    // 05 §16 rule 4, the table of 11 §5.
    let mut s = Space::new();
    let root = s.w.root();
    let board = s.make("ann", &root, NodeKind::Board, "План");
    let other = s.make("ann", &root, NodeKind::Note, "Заметка");
    let folder = s.make("ann", &root, NodeKind::Network, "Папка");
    let rename = |name: &str| Op::Rename {
        id: board.clone(),
        name: name.to_owned(),
    };
    let color = Op::SetAttr {
        id: board.clone(),
        key: "color".to_owned(),
        value: Some(crate::value::Val::Int(3)),
    };
    let draw = |s: &mut Space, who: &'static str| {
        s.act(who, |w| {
            let doc = loro::LoroDoc::new();
            doc.get_map("elements")
                .insert(who, loro::LoroValue::from("a line"))
                .expect("draw");
            let update = doc.export(loro::ExportMode::all_updates()).expect("export");
            w.doc_push(&format!("content/{board}"), &update)
                .map(drop)
                .map_err(|e| e.code().unwrap_or("gone"))
        })
        .0
    };
    let trash = Op::Trash {
        ids: vec![board.clone()],
    };
    let movement = Op::Move {
        net: root.clone(),
        id: board.clone(),
        x: 5.0,
        y: 5.0,
    };
    let wire = Op::Connect {
        from: other.clone(),
        to: board.clone(),
    };
    let elsewhere = Op::Place {
        net: folder.clone(),
        id: board.clone(),
        x: 0.0,
        y: 0.0,
    };
    let forbidden = Err("forbidden".to_owned());
    for role in [Role::Viewer, Role::Commenter] {
        s.share(&board, "bob", Some(role));
        assert_eq!(s.apply("bob", rename("Нет")), forbidden);
        assert_eq!(s.apply("bob", color.clone()), forbidden);
        assert_eq!(draw(&mut s, "bob"), Err("forbidden"));
        assert_eq!(s.apply("bob", trash.clone()), forbidden);
        // An editor of the space keeps its canvas: also with a board there.
        s.apply("bob", movement.clone()).expect("moved");
        s.apply("bob", wire.clone()).expect("wired");
    }
    s.share(&board, "bob", Some(Role::Editor));
    s.apply("bob", rename("Наш план")).expect("renamed");
    s.apply("bob", color.clone()).expect("coloured");
    draw(&mut s, "bob").expect("drawn");
    s.apply("bob", elsewhere).expect("placed");
    assert_eq!(s.apply("bob", trash.clone()), forbidden);
    // Out of its last place is the trash too.
    let out = |net: &String| Op::Unplace {
        net: net.clone(),
        id: board.clone(),
    };
    s.apply("bob", out(&folder)).expect("one place of two");
    assert_eq!(s.apply("bob", out(&root)), forbidden);
    // An editor of the board who only looks at the space.
    s.share(&board, "eve", Some(Role::Editor));
    s.apply("eve", rename("План")).expect("renamed");
    draw(&mut s, "eve").expect("drawn");
    assert_eq!(s.apply("eve", movement.clone()), forbidden);
    assert_eq!(s.apply("eve", wire.clone()), forbidden);
    let note = Op::Rename {
        id: other.clone(),
        name: "Нет".to_owned(),
    };
    assert_eq!(s.apply("eve", note), forbidden);
    // The owner does all of it, and the board comes back for them only.
    s.apply("ann", trash).expect("in the trash");
    let back = Op::Restore {
        ids: vec![board.clone()],
    };
    assert_eq!(s.apply("bob", back.clone()), forbidden);
    assert_eq!(s.ask("bob", &json!({"call": "trash"}))["items"], json!([]));
    s.apply("ann", back).expect("restored");
    assert_eq!(s.view("eve", &root).0, ["Заметка", "Папка", "План"]);
}

#[test]
fn in_the_trash_is_what_one_may_bring_back() {
    // 05 §16 rule 9: an editor of the space — what has no owner, the owner of
    // a board — the board, one who only looks — nothing of others'.
    let mut s = Space::new();
    let root = s.w.root();
    let note = s.make("ann", &root, NodeKind::Note, "Заметка");
    let board = s.make("ann", &root, NodeKind::Board, "План");
    s.share(&board, "bob", Some(Role::Editor));
    s.share(&board, "eve", Some(Role::Editor));
    s.apply("ann", Op::Trash { ids: vec![note] })
        .expect("in the trash");
    s.apply("ann", Op::Trash { ids: vec![board] })
        .expect("in the trash");
    for (who, theirs) in [
        ("ann", &["Заметка", "План"][..]),
        ("bob", &["Заметка"]),
        ("eve", &[]),
    ] {
        let trash = s.ask(who, &json!({"call": "trash"}));
        let items = trash["items"].as_array().expect("a list");
        let mut names: Vec<_> = items.iter().filter_map(|i| i["name"].as_str()).collect();
        names.sort_unstable();
        assert_eq!(names, theirs, "{who}");
    }
}

#[test]
fn an_undo_is_checked_as_the_step_was() {
    // 11 §5: the right went, the step of undo is no way around it.
    let mut s = Space::new();
    let root = s.w.root();
    let board = s.make("ann", &root, NodeKind::Board, "План");
    s.share(&board, "bob", Some(Role::Editor));
    let rename = Op::Rename {
        id: board.clone(),
        name: "Другой".to_owned(),
    };
    s.apply("bob", rename).expect("renamed");
    s.share(&board, "bob", Some(Role::Viewer));
    let undone = s.ask("bob", &json!({"call": "undo"}));
    assert_eq!(undone["code"], "forbidden");
    assert_eq!(s.view("ann", &root).0, ["Другой"]);
}

#[test]
fn a_folder_in_the_trash_leaves_anothers_board_where_it_lay() {
    // 05 §16 rule 5.
    let mut s = Space::new();
    let root = s.w.root();
    let outer = s.make("bob", &root, NodeKind::Network, "Внешняя");
    let inner = s.make("bob", &outer, NodeKind::Network, "Внутренняя");
    s.make("bob", &inner, NodeKind::Note, "Заметка");
    let hers = s.make("ann", &inner, NodeKind::Board, "Анина");
    let own = s.make("bob", &inner, NodeKind::Board, "Бобова");
    // What Bob is told before the step says nothing of Ann's board.
    let preview = s.ask("bob", &json!({"call": "trashPreview", "ids": [outer]}));
    assert!(!preview.to_string().contains("Анина"), "{preview}");
    s.apply(
        "bob",
        Op::Trash {
            ids: vec![outer.clone()],
        },
    )
    .expect("in the trash");
    let v = s.ask("ann", &json!({"call": "view", "net": root}));
    let nodes = v["view"]["nodes"].as_array().expect("nodes");
    assert_eq!(nodes.len(), 1, "{nodes:?}");
    assert_eq!(nodes[0]["id"], json!(hers));
    assert_eq!(
        (&nodes[0]["x"], &nodes[0]["y"]),
        (&json!(100.0), &json!(200.0))
    );
    assert!(s.view("bob", &root).0.is_empty());
    // An undo takes both back as they were.
    s.act("bob", |w| w.undo()).0.expect("undone");
    assert_eq!(s.view("ann", &inner).0, ["Анина", "Заметка"]);
    assert_eq!(s.view("bob", &inner).0, ["Бобова", "Заметка"]);
    assert!(!s.view("ann", &root).0.contains(&"Анина".to_owned()));
    // What an undo leaves as it is, because Ann moved it since, is not told
    // of: it is her board.
    let again = Op::Trash {
        ids: vec![outer.clone()],
    };
    s.apply("bob", again).expect("in the trash");
    let away = Op::Move {
        net: root.clone(),
        id: hers.clone(),
        x: 7.0,
        y: 7.0,
    };
    s.apply("ann", away).expect("moved");
    let undone = s.ask("bob", &json!({"call": "undo"}));
    assert_eq!(undone["report"]["skipped"], json!([]), "{undone}");
    assert!(!undone.to_string().contains(&hers), "{undone}");
    // The owner's own go with the folder; another's restore of it leaves
    // them in the owner's trash.
    s.apply(
        "ann",
        Op::Trash {
            ids: vec![inner.clone()],
        },
    )
    .expect("in the trash");
    s.apply(
        "bob",
        Op::Restore {
            ids: vec![inner.clone()],
        },
    )
    .expect("restored");
    assert_eq!(s.view("ann", &inner).0, ["Заметка"]);
    let trash = s.ask("ann", &json!({"call": "trash"}));
    assert_eq!(trash["items"][0]["id"], json!(hers), "{trash}");
    let boards = s.view("bob", &outer).0;
    assert_eq!(
        boards,
        ["Бобова", "Внутренняя"],
        "Bob's was left behind: {own}"
    );
}

#[test]
fn a_closed_boards_new_name_stays_out_of_others_texts() {
    // 05 §16 rule 6, 13 §6.5.
    let mut s = Space::new();
    let root = s.w.root();
    let note = s.make("bob", &root, NodeKind::Note, "Заметка");
    let board = s.make("ann", &root, NodeKind::Board, "План");
    let hers = s.make("ann", &root, NodeKind::Board, "Черновик");
    s.write("bob", &note, "[[План]]");
    let link = [("link", loro::LoroValue::from("[[План]]"))];
    s.act("ann", |w| Editor::open(w, &hers).draw(w, &hers, "r", &link));
    let rename = |name: &str| Op::Rename {
        id: board.clone(),
        name: name.to_owned(),
    };
    s.apply("ann", rename("Увольнения")).expect("renamed");
    assert_eq!(s.text(&note), "[[План]]");
    assert_eq!(s.view("ann", &root).1, ["План"], "a ghost for all now");
    // Her own closed board is hers to read: the name goes there.
    let el = Editor::element(&mut s.w, &hers, "r");
    assert_eq!(
        el.get("link"),
        Some(&loro::LoroValue::from("[[Увольнения]]"))
    );
    // Open to all, a board is renamed in texts as any node is.
    s.write("bob", &note, "[[Увольнения]]");
    s.open_to_all(&board, Some(Role::Viewer));
    s.apply("ann", rename("Наём")).expect("renamed");
    assert_eq!(s.text(&note), "[[Наём]]");
}

#[test]
fn an_open_node_answers_a_link_before_a_closed_board() {
    // 05 §16 rule 6: nobody's text hangs on what its readers cannot see.
    let mut s = Space::new();
    let root = s.w.root();
    let note = s.make("bob", &root, NodeKind::Note, "Заметка");
    s.make("ann", &root, NodeKind::Board, "План");
    s.write("bob", &note, "[[План]]");
    assert_eq!(s.view("bob", &root).1, ["План"]);
    // Bob's click on the ghost makes the node: the link is to it.
    let made = s.make("bob", &root, NodeKind::Note, "План");
    assert!(s.view("bob", &root).1.is_empty());
    let wires = s.ask("bob", &json!({"call": "wires"}));
    assert_eq!(wires["wires"][0]["to"], json!(made), "{wires}");
    assert_eq!(wires["wires"].as_array().map(Vec::len), Some(1));
    // A board of the name open to all is as good as the note, and once it
    // is closed the link does not stay with it.
    let plan = s.make("ann", &root, NodeKind::Board, "Смета");
    s.open_to_all(&plan, Some(Role::Viewer));
    s.write("bob", &note, "[[Смета]]");
    let other = s.make("bob", &root, NodeKind::Note, "Смета");
    let to = |s: &mut Space, who| s.ask(who, &json!({"call": "wires"}))["wires"][0]["to"].clone();
    assert_eq!(to(&mut s, "bob"), json!(plan), "a link sticks (13 §3.5)");
    s.open_to_all(&plan, None);
    assert_eq!(to(&mut s, "bob"), json!(other));
}

#[test]
fn the_journal_tells_of_what_one_sees() {
    // 05 §16 rule 2, 10 §9.3.
    let mut s = Space::new();
    let root = s.w.root();
    let note = s.make("ann", &root, NodeKind::Note, "Заметка");
    let board = s.make("ann", &root, NodeKind::Board, "Тайна");
    let ops = [
        Op::Move {
            net: root.clone(),
            id: note.clone(),
            x: 1.0,
            y: 1.0,
        },
        Op::Move {
            net: root.clone(),
            id: board.clone(),
            x: 2.0,
            y: 2.0,
        },
    ];
    let mut label = Label::new("t.move");
    label.params.insert("name".to_owned(), json!("Тайна"));
    let both = s.act("ann", |w| w.apply(&ops, label)).0.expect("moved").id;
    let rows = |s: &mut Space, who| {
        let j = s.ask(who, &json!({"call": "journal"}));
        j["journal"]["entries"].as_array().cloned().expect("rows")
    };
    assert_eq!(rows(&mut s, "ann").len(), rows(&mut s, "bob").len() + 1);
    let bobs = rows(&mut s, "bob");
    assert_eq!(bobs[0]["id"], json!(both));
    assert_eq!(bobs[0]["label"]["key"], "core.change.partly");
    assert_eq!(bobs[0]["fixed"], "closed");
    let nodes = s.ask("bob", &json!({"call": "changesetNodes", "id": both}));
    assert_eq!(nodes["nodes"], json!([note]));
    let back = s.ask("bob", &json!({"call": "revertChangeset", "id": both}));
    assert_eq!(back["invalid"], true, "not his to take back: {back}");
    // A page is full of what one sees, not of what was left out.
    let page = s.ask("bob", &json!({"call": "journal", "limit": 2}));
    assert_eq!(page["journal"]["entries"].as_array().map(Vec::len), Some(2));
}

#[test]
fn one_is_told_of_what_they_see() {
    let mut s = Space::new();
    let root = s.w.root();
    let note = s.make("ann", &root, NodeKind::Note, "Заметка");
    let board = s.make("ann", &root, NodeKind::Board, "Тайна");
    let rename = |id: &str, name: &str| Op::Rename {
        id: id.to_owned(),
        name: name.to_owned(),
    };
    let told = |s: &mut Space, op: Op, who: &'static str| {
        let (_, changes) = s.act("ann", |w| w.apply(&[op], Label::new("t")).expect("done"));
        let sight = s.sight(who);
        s.w.noticed(&changes, &sight).graph
    };
    assert!(told(&mut s, rename(&note, "Другая"), "bob"));
    assert!(!told(&mut s, rename(&board, "Другая тайна"), "bob"));
    let (_, changes) = s.act("ann", |w| {
        Editor::open(w, &board).draw(w, &board, "t", &[]);
    });
    let bob = s.sight("bob");
    assert!(s.w.noticed(&changes, &bob).docs.is_empty());
    s.share(&board, "bob", Some(Role::Viewer));
    let bob = s.sight("bob");
    assert_eq!(
        s.w.noticed(&changes, &bob).docs,
        [format!("content/{board}")]
    );
    assert!(told(&mut s, rename(&board, "Не тайна"), "bob"));
}

#[test]
fn one_let_in_to_a_board_only_sees_the_board() {
    // 11 §5: by a link, with no role in the space.
    let mut s = Space::new();
    let root = s.w.root();
    let folder = s.make("ann", &root, NodeKind::Network, "Папка");
    s.make("ann", &folder, NodeKind::Note, "Заметка");
    let board = s.make("ann", &folder, NodeKind::Board, "План");
    let place = Op::Place {
        net: root.clone(),
        id: board.clone(),
        x: 0.0,
        y: 0.0,
    };
    s.apply("ann", place).expect("in two networks");
    s.w.follow_member(&NodeId::new().to_text(), "Анна")
        .expect("a member");
    s.share(&board, "gus", Some(Role::Viewer));
    for (call, answer) in s.answers("gus") {
        // The workspace's own id and root are not asked for a board's
        // window (`strata-server`, roles).
        if call.contains("\"workspace\"") {
            continue;
        }
        for hidden in ["Папка", "Заметка", "Корень", "Анна", &folder, &root] {
            assert!(!answer.contains(hidden), "{call} → {answer}");
        }
    }
    let node = s.ask("gus", &json!({"call": "node", "id": board}));
    assert_eq!(node["node"]["name"], "План", "{node}");
    assert_eq!(node["node"]["parent"], Value::Null);
    let doc = json!({"call": "openDoc", "doc": format!("content/{board}")});
    assert!(s.ask("gus", &doc).get("snapshot").is_some());
}

#[test]
fn an_icon_is_read_by_who_sees_its_node() {
    let mut s = Space::new();
    let root = s.w.root();
    let board = s.make("ann", &root, NodeKind::Board, "Тайна");
    let put =
        |s: &mut Space, bytes: &[u8]| s.act("ann", |w| w.put_asset(bytes)).0.expect("an asset");
    let icon = put(&mut s, b"\x89PNG of a secret");
    let free = put(&mut s, b"\x89PNG of nothing");
    let op = Op::SetAttr {
        id: board.clone(),
        key: "icon".to_owned(),
        value: Some(crate::value::Val::str(format!("asset/{icon}/engraving"))),
    };
    s.apply("ann", op).expect("an icon");
    let has = |s: &mut Space, who, sha: &str| {
        let a = s.ask(who, &json!({"call": "asset", "sha": sha}));
        a.get("bytes").is_some()
    };
    assert!(has(&mut s, "ann", &icon));
    assert!(!has(&mut s, "bob", &icon));
    let row = |s: &mut Space, who| s.ask(who, &json!({"call": "ownIcons"})).to_string();
    assert!(row(&mut s, "ann").contains(&icon));
    assert!(!row(&mut s, "bob").contains(&icon));
    assert!(
        has(&mut s, "bob", &free),
        "nothing names it: no secret of one"
    );
    assert!(!has(&mut s, "gus", &free), "not a member");
    s.share(&board, "bob", Some(Role::Viewer));
    assert!(has(&mut s, "bob", &icon));
}

#[test]
fn makers_come_from_the_journal() {
    // 05 §16 rule 1 for a workspace published with its boards.
    let mut s = Space::new();
    let root = s.w.root();
    let board = s.make("bob", &root, NodeKind::Board, "План");
    let gone = s.make("ann", &root, NodeKind::Board, "Старый");
    s.apply(
        "ann",
        Op::Trash {
            ids: vec![gone.clone()],
        },
    )
    .expect("in the trash");
    let owned = s.w.owned_nodes();
    let of = |id: &str| owned.iter().find(|n| n.id == id).expect("owned").clone();
    assert_eq!(
        (of(&board).name.as_str(), of(&board).trashed),
        ("План", false)
    );
    assert!(of(&gone).trashed);
    let all = owned.iter().map(|n| n.id.clone()).collect();
    let makers = s.w.makers(&all).expect("makers");
    assert_eq!(makers[&board], "bob");
    assert_eq!(makers[&gone], "ann");
    // Gone for good, it is still in the journal: somebody's there too.
    assert_eq!(s.w.owned_gone().expect("read"), Vec::<String>::new());
    s.w.purge_trash(false).expect("purged");
    assert_eq!(s.w.owned_gone().expect("read"), [gone]);
}

/// What a person sees of the graph and of every text open to them.
fn picture(s: &mut Space, who: &'static str) -> (String, BTreeMap<String, String>) {
    let tree = s.w.tree();
    let mut graph = String::new();
    let mut ask = |s: &mut Space, c: Value| {
        let answer = s.ask(who, &c);
        if answer.get("message").is_none() {
            graph.push_str(&answer.to_string());
            graph.push('\n');
        }
    };
    for c in ["tree", "wires", "trash", "people"] {
        ask(s, json!({"call": c}));
    }
    for i in &tree {
        ask(s, json!({"call": "node", "id": i.id}));
        if i.kind.has_canvas() {
            ask(s, json!({"call": "view", "net": i.id}));
        }
    }
    let mut texts = BTreeMap::new();
    for i in tree {
        let doc = format!("content/{}", i.id);
        let open = json!({"call": "openDoc", "doc": doc});
        if s.ask(who, &open).get("snapshot").is_some() {
            let text = s.text(&i.id);
            texts.insert(doc, text);
        }
    }
    (graph, texts)
}

/// `[[…]]` of the texts typed so far: a name in them is no secret.
fn typed(line: &str, into: &mut BTreeSet<String>) {
    if line.starts_with("type ") {
        for part in line.split("[[").skip(1) {
            if let Some(end) = part.find("]]") {
                into.insert(part[..end].to_owned());
            }
        }
    }
}

const PEOPLE: [&str; 4] = ["ann", "bob", "eve", "gus"];

/// Scenarios of a plain `cargo test`; `STRATA_PROPS` / 50 in CI.
fn scenarios() -> u64 {
    std::env::var("STRATA_PROPS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map_or(12, |n| (n / 50).max(12))
}

/// The state of every board: its name, its text, whether it is in the trash.
fn boards(s: &mut Space) -> BTreeMap<String, (String, bool)> {
    s.w.owned_nodes()
        .into_iter()
        .map(|n| (n.id, (n.name, n.trashed)))
        .collect()
}

#[test]
fn nobody_is_told_of_a_board_closed_to_them_whatever_is_done() {
    let first: u64 = std::env::var("STRATA_PROPS_SEED")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1);
    for seed in first..first + scenarios() {
        let mut rng = Rng(seed);
        let mut s = Space::new();
        let mut m = Model::default();
        let mut known: BTreeSet<String> = BTreeSet::new();
        let mut log: Vec<String> = Vec::new();
        for _ in 0..24 {
            // Now and then an owner opens a board to someone or closes it.
            if rng.below(4) == 0 {
                let ids: Vec<String> = s.boards.keys().cloned().collect();
                if let Some(id) = rng.pick(&ids) {
                    let to = PEOPLE[1 + rng.below(3)];
                    let role = [None, Some(Role::Viewer), Some(Role::Editor)][rng.below(3)];
                    if rng.below(3) == 0 {
                        s.open_to_all(&id, role);
                    } else {
                        s.share(&id, to, role);
                    }
                    log.push(format!("{id} is {role:?} to {to} or all"));
                    // Whoever saw it knows its name: it gets another, theirs
                    // to learn only while it is open to them.
                    let owner = s.boards[&id].owner;
                    let name = m.fresh_name();
                    let done = s.apply(owner, Op::Rename { id, name });
                    log.push(format!("renamed: {done:?}"));
                }
            }
            let who = ["ann", "bob"][rng.below(2)];
            let before: Vec<_> = PEOPLE.iter().map(|p| picture(&mut s, p)).collect();
            let was = boards(&mut s);
            let (line, changes) = s.act(who, |w| step(w, &mut m, &mut rng));
            typed(&line, &mut known);
            log.push(format!("{who}: {line}"));
            let fail = |what: String, log: &[String]| -> ! {
                panic!("seed {seed}: {what}\n{}", log.join("\n"))
            };
            if line.contains("CHANGED") {
                fail("a refused step changed something".into(), &log);
            }
            if let Err(e) = check_rules(&mut s.w, &mut m, true) {
                fail(e, &log);
            }
            // Nobody's board is taken, given another name or let go by
            // someone whose board it is not.
            let now = boards(&mut s);
            for (id, (name, trashed)) in &was {
                let role = s.role(who, &s.boards[id]);
                let Some((new_name, new_trashed)) = now.get(id) else {
                    if role != Some(Role::Owner) {
                        fail(format!("{who} let {name} go for good"), &log);
                    }
                    continue;
                };
                if trashed != new_trashed && role != Some(Role::Owner) {
                    fail(format!("{who} moved {name} in or out of the trash"), &log);
                }
                if name != new_name && role < Some(Role::Editor) {
                    fail(format!("{who} renamed {name}"), &log);
                }
            }
            for (p, was) in PEOPLE.iter().zip(before) {
                let sight = s.sight(p);
                let told = s.w.noticed(&changes, &sight);
                let (graph, texts) = picture(&mut s, p);
                if graph != was.0 && !told.graph {
                    fail(format!("{p} is not told of a change they see"), &log);
                }
                for (doc, text) in &texts {
                    let edited = was.1.get(doc).is_some_and(|t| t != text);
                    if edited && !told.docs.contains(doc) {
                        fail(format!("{p} is not told of an edit of {doc}"), &log);
                    }
                }
                // No answer names a board closed to them.
                let closed: Vec<(String, String)> =
                    s.w.owned_nodes()
                        .into_iter()
                        .filter(|n| s.role(p, &s.boards[&n.id]).is_none())
                        .map(|n| (n.id, n.name))
                        .collect();
                if closed.is_empty() {
                    continue;
                }
                for (call, answer) in s.answers(p) {
                    for (id, name) in &closed {
                        if answer.contains(id.as_str())
                            || (!known.contains(name) && says(&answer, name))
                        {
                            fail(
                                format!("{p} learns of {name} {id}: {call} → {answer}"),
                                &log,
                            );
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn pin_link_undo_is_refused_after_workspace_role_is_revoked() {
    // N1: revoking workspace write permission blocks reverting `PinLink` text edits
    // even if the user remains an editor on a board; `history()` also hides
    // workspace-only undo steps when removed from the workspace.
    let mut s = Space::new();
    let root = s.w.root();
    let folder = s.make("ann", &root, NodeKind::Network, "Папка");
    let target = s.make("ann", &folder, NodeKind::Note, "Цель");
    let other = s.make("ann", &root, NodeKind::Network, "Другая");
    let _twin = s.make("ann", &other, NodeKind::Note, "Цель");
    let note = s.make("bob", &root, NodeKind::Note, "Заметка");
    let board = s.make("bob", &root, NodeKind::Board, "Доска");
    s.write("bob", &note, "См. [[Цель]]");
    s.act("bob", |w| {
        w.pin_link(&note, "Цель", &target, false).expect("pin link")
    });
    assert_eq!(s.text(&note), "См. [[Папка/Цель]]");

    // Remove Bob from the workspace entirely (only has `board`): the
    // workspace-only `PinLink` step is hidden from `history()` and cannot be undone.
    s.members.remove("bob");
    let history = s.ask("bob", &json!({"call": "history"}));
    assert_eq!(history["history"]["undo"], Value::Null, "{history}");
    let undone = s.ask("bob", &json!({"call": "undo"}));
    assert_eq!(undone["code"], "forbidden", "{undone}");
    assert_eq!(s.text(&note), "См. [[Папка/Цель]]");

    // Restore Editor to record another `PinLink`, then downgrade Bob to Viewer
    // (still Owner of `board`): `undo` must still be refused.
    s.members.insert("bob", Role::Editor);
    s.write("bob", &note, "Ещё [[Цель]]");
    s.act("bob", |w| {
        w.pin_link(&note, "Цель", &target, false).expect("pin link")
    });
    assert_eq!(s.text(&note), "Ещё [[Папка/Цель]]");
    s.members.insert("bob", Role::Viewer);
    let undone = s.ask("bob", &json!({"call": "undo"}));
    assert_eq!(undone["code"], "forbidden", "{undone}");
    assert_eq!(s.text(&note), "Ещё [[Папка/Цель]]");
    let _ = board;
}

#[test]
fn closed_board_does_not_leak_via_note_links_or_journal() {
    // N3: neither active guessing with `[[Name]]` nor passive creation/renaming
    // of a closed board may leak its existence through journal labels or `noticed`.
    let mut s = Space::new();
    let root = s.w.root();
    let note = s.make("bob", &root, NodeKind::Note, "Заметка");
    s.make("ann", &root, NodeKind::Board, "Секрет");

    let rows = |s: &mut Space, who| {
        s.ask(who, &json!({"call": "journal", "limit": 50}))["journal"]["entries"]
            .as_array()
            .cloned()
            .expect("entries")
    };

    // Active oracle: linking to an existing closed board alongside a ghost must
    // look identical in Bob's journal to linking to two nonexistent ghosts.
    s.write("bob", &note, "[[Секрет]] [[Заглушка]]");
    let after_hit = rows(&mut s, "bob");
    assert_eq!(
        after_hit[0]["label"]["key"], "core.change.links",
        "must not become core.change.partly: {}",
        after_hit[0]
    );

    // Passive leak: Bob already has a ghost `[[Дорожная]]`; Ann creates, renames,
    // and trashes a closed board with that name. Bob must receive neither live
    // `noticed.graph` events nor new journal entries.
    s.write("bob", &note, "[[Дорожная]]");
    let before_count = rows(&mut s, "bob").len();

    let board = NodeId::new().to_text();
    let (_, changes_make) = s.act("ann", |w| {
        w.apply(
            &[Op::CreateNode {
                id: Some(board.clone()),
                kind: NodeKind::Board,
                name: "Дорожная".to_owned(),
                net: root.clone(),
                x: 10.0,
                y: 20.0,
            }],
            Label::new("t.make"),
        )
        .expect("made")
    });
    let bob_sight = s.sight("bob");
    assert!(
        !s.w.noticed(&changes_make, &bob_sight).graph,
        "creating a closed board matching Bob's ghost must not notify Bob"
    );
    assert_eq!(rows(&mut s, "bob").len(), before_count);

    let (_, changes_rename) = s.act("ann", |w| {
        w.apply(
            &[Op::Rename {
                id: board.clone(),
                name: "Другое".to_owned(),
            }],
            Label::new("t.rename"),
        )
        .expect("renamed")
    });
    let bob_sight = s.sight("bob");
    assert!(
        !s.w.noticed(&changes_rename, &bob_sight).graph,
        "renaming a closed board away from Bob's ghost must not notify Bob"
    );
    assert_eq!(rows(&mut s, "bob").len(), before_count);
}

#[test]
fn closed_board_assets_purge_and_project_conversion_stay_private() {
    // N14, N15, N16: closed boards never leak via purge, asset binding, or Project -> Task.
    let mut s = Space::new();
    let root = s.w.root();
    let project = s.make("bob", &root, NodeKind::Project, "Проект");
    let secret = s.make("ann", &project, NodeKind::Board, "Секрет");
    let bob_note = s.make("bob", &root, NodeKind::Note, "Заметка");

    // N15: Ann attaches an uploaded icon to her closed board; Bob must not bind it.
    let icon = s
        .act("ann", |w| w.put_asset(b"\x89PNG secret"))
        .0
        .expect("asset");
    s.apply(
        "ann",
        Op::SetAttr {
            id: secret.clone(),
            key: "icon".to_owned(),
            value: Some(crate::value::Val::str(format!("asset/{icon}/engraving"))),
        },
    )
    .expect("ann sets icon");
    assert!(
        s.apply(
            "bob",
            Op::SetAttr {
                id: bob_note.clone(),
                key: "icon".to_owned(),
                value: Some(crate::value::Val::str(format!("asset/{icon}/engraving"))),
            },
        )
        .is_err(),
        "Bob must not steal a closed board's icon SHA"
    );

    // N16: Bob sees `project` as empty and converts it to a Task; Ann's closed board
    // lifts to `root` without revealing its existence to Bob.
    s.apply(
        "bob",
        Op::SetKind {
            id: project.clone(),
            kind: NodeKind::Task,
        },
    )
    .expect("project converts to task");
    assert!(
        s.view("ann", &root).0.contains(&"Секрет".to_owned()),
        "Ann's closed board lifted to root"
    );

    // N14: Purging Ann's trashed closed board must not appear in Bob's journal or noticed().
    let bob_before = s.ask("bob", &json!({"call": "journal", "limit": 50}))["journal"]["entries"]
        .as_array()
        .expect("entries")
        .len();
    s.apply(
        "ann",
        Op::Trash {
            ids: vec![secret.clone()],
        },
    )
    .expect("trashed");
    let (_, purge_changes) = s.act("ann", |w| w.purge_trash(false).expect("purged"));
    let bob_sight = s.sight("bob");
    assert!(
        !s.w.noticed(&purge_changes, &bob_sight).graph,
        "purging a closed board must not notify Bob"
    );
    let bob_after = s.ask("bob", &json!({"call": "journal", "limit": 50}))["journal"]["entries"]
        .as_array()
        .expect("entries")
        .len();
    assert_eq!(bob_after, bob_before);
}
