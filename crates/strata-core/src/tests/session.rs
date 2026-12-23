//! Several people in one workspace (ADR-0018): undo of one's own steps
//! only, authors in the journal, what a call tells the others.

use super::{create, names, ws};
use crate::{Changeset, Label, MemoryStore, Op, Role, Session, Sight, Store, Workspace};
use std::sync::{Arc, LazyLock};
use strata_model::{NodeId, NodeKind};

/// An editor of the workspace: nobody has closed anything here.
static ALL: LazyLock<Arc<Sight>> = LazyLock::new(|| {
    Arc::new(Sight {
        space: Some(Role::Editor),
        ..Sight::default()
    })
});

fn node(w: &mut Workspace<MemoryStore>, who: &str, s: &mut Session, name: &str) -> String {
    let root = w.root();
    w.with_session(who, &ALL, s, |w| create(w, &root, NodeKind::Note, name))
        .0
}

fn rename(w: &mut Workspace<MemoryStore>, who: &str, s: &mut Session, id: &str, name: &str) {
    let op = Op::Rename {
        id: id.to_owned(),
        name: name.to_owned(),
    };
    w.with_session(who, &ALL, s, |w| w.apply(&[op], Label::new("t.rename")))
        .0
        .expect("rename");
}

#[test]
fn undo_takes_back_ones_own_step_only() {
    let mut w = ws();
    let root = w.root();
    let (mut ann, mut bob) = (Session::default(), Session::default());
    node(&mut w, "ann", &mut ann, "Аня");
    node(&mut w, "bob", &mut bob, "Боб");
    let (r, changes) = w.with_session("ann", &ALL, &mut ann, |w| w.undo());
    assert!(r.expect("undo").is_some());
    assert!(changes.graph);
    assert_eq!(names(&mut w, &root), ["Боб"]);
    // Nothing more of Ann's; Bob's step is his.
    let (r, changes) = w.with_session("ann", &ALL, &mut ann, |w| w.undo());
    assert!(r.expect("undo").is_none());
    assert!(!changes.graph);
    let (r, _) = w.with_session("ann", &ALL, &mut ann, |w| w.redo());
    assert!(r.expect("redo").is_some());
    assert_eq!(names(&mut w, &root), ["Аня", "Боб"]);
    assert_eq!(
        w.history().undo,
        None,
        "the workspace itself keeps no steps"
    );
}

#[test]
fn undo_leaves_what_someone_else_changed_since() {
    let mut w = ws();
    let (mut ann, mut bob) = (Session::default(), Session::default());
    let id = node(&mut w, "ann", &mut ann, "Один");
    rename(&mut w, "ann", &mut ann, &id, "Два");
    rename(&mut w, "bob", &mut bob, &id, "Три");
    let (r, changes) = w.with_session("ann", &ALL, &mut ann, |w| w.undo());
    let report = r.expect("undo").expect("a step");
    assert!(report.nothing, "Bob's name stays");
    assert_eq!(report.skipped.len(), 1);
    assert!(!changes.graph, "nothing is written");
    let root = w.root();
    assert_eq!(names(&mut w, &root), ["Три"]);
}

#[test]
fn undo_refuses_a_step_someone_elses_change_stands_on() {
    let mut w = ws();
    let root = w.root();
    let (mut ann, mut bob) = (Session::default(), Session::default());
    let (folder, _) = w.with_session("ann", &ALL, &mut ann, |w| {
        create(w, &root, NodeKind::Network, "Папка")
    });
    w.with_session("bob", &ALL, &mut bob, |w| {
        create(w, &folder, NodeKind::Note, "Внутри")
    });
    let (r, changes) = w.with_session("ann", &ALL, &mut ann, |w| w.undo());
    assert_eq!(
        r.expect_err("Bob's note lies in it").code(),
        Some("depends")
    );
    assert!(!changes.graph);
    assert_eq!(names(&mut w, &root), ["Папка"]);
    // The step is let go: the next undo is not stuck on it.
    let (r, _) = w.with_session("ann", &ALL, &mut ann, |w| w.undo());
    assert!(r.expect("undo").is_none());
}

/// `who` writes `text` into the document of node `id`.
fn write_in(w: &mut Workspace<MemoryStore>, who: &str, s: &mut Session, id: &str, text: &str) {
    let editor = loro::LoroDoc::new();
    editor.get_text("text").insert(0, text).expect("type");
    let update = editor
        .export(loro::ExportMode::all_updates())
        .expect("export");
    w.with_session(who, &ALL, s, |w| {
        w.doc_push(&format!("content/{id}"), &update)
    })
    .0
    .expect("push");
}

/// The undo of `who` is refused, and `name` stays where it was.
fn kept(w: &mut Workspace<MemoryStore>, who: &str, s: &mut Session, name: &str) {
    let (r, changes) = w.with_session(who, &ALL, s, |w| w.undo());
    assert_eq!(r.expect_err("someone worked in it").code(), Some("depends"));
    assert!(!changes.graph);
    let root = w.root();
    assert_eq!(names(w, &root), [name]);
}

#[test]
fn undo_keeps_what_someone_else_has_worked_in() {
    // ADR-0018 п. 4: Bob's text would go with Ann's note, past the trash.
    let mut w = ws();
    let (mut ann, mut bob) = (Session::default(), Session::default());
    let id = node(&mut w, "ann", &mut ann, "С текстом");
    write_in(&mut w, "bob", &mut bob, &id, "работа Боба");
    kept(&mut w, "ann", &mut ann, "С текстом");
    let doc = w.doc_snapshot(&format!("content/{id}")).expect("read");
    let d = loro::LoroDoc::new();
    d.import(&doc).expect("import");
    assert_eq!(d.get_text("text").to_string(), "работа Боба");

    // A field of it is work as well.
    let mut w = ws();
    let (mut ann, mut bob) = (Session::default(), Session::default());
    let id = node(&mut w, "ann", &mut ann, "Аня назвала");
    rename(&mut w, "bob", &mut bob, &id, "Боб назвал");
    kept(&mut w, "ann", &mut ann, "Боб назвал");

    // So is a place of it in Bob's folder: it would go from there too, now
    // and after the workspace was opened again.
    let mut w = ws();
    let root = w.root();
    let (mut ann, mut bob) = (Session::default(), Session::default());
    let id = node(&mut w, "ann", &mut ann, "Размещённая");
    let made = w.journal(None, 1).expect("journal").entries[0].id.clone();
    let place = |w: &mut Workspace<MemoryStore>| {
        let folder = create(w, &root, NodeKind::Network, "Папка Боба");
        let (id, net) = (id.clone(), folder.clone());
        let op = Op::Place {
            net,
            id,
            x: 0.0,
            y: 0.0,
        };
        w.apply(&[op], Label::new("t.place")).expect("place");
        folder
    };
    let folder = w.with_session("bob", &ALL, &mut bob, place).0;
    let (r, _) = w.with_session("ann", &ALL, &mut ann, |w| w.undo());
    assert_eq!(r.expect_err("it lies in Bob's").code(), Some("depends"));
    let store = MemoryStore::from_bytes(&w.store().to_bytes()).expect("store");
    let mut w = Workspace::open(store).expect("open");
    let (r, _) = w.with_session("ann", &ALL, &mut Session::default(), |w| {
        w.revert_changeset(&made)
    });
    assert_eq!(r.expect_err("it lies in Bob's").code(), Some("depends"));
    assert_eq!(names(&mut w, &folder), ["Размещённая"]);

    // So is a comment on it, which the server alone knows of.
    let mut w = ws();
    let mut ann = Session::default();
    let id = node(&mut w, "ann", &mut ann, "С комментарием");
    ann.talked.insert(id);
    kept(&mut w, "ann", &mut ann, "С комментарием");
}

#[test]
fn undo_takes_back_a_node_with_ones_own_text() {
    let mut w = ws();
    let root = w.root();
    let (mut ann, mut bob) = (Session::default(), Session::default());
    let id = node(&mut w, "ann", &mut ann, "Моя");
    write_in(&mut w, "ann", &mut ann, &id, "мой текст");
    // Bob works beside it: that is not work in it.
    let other = node(&mut w, "bob", &mut bob, "Боба");
    write_in(&mut w, "bob", &mut bob, &other, "рядом");
    let (r, _) = w.with_session("ann", &ALL, &mut ann, |w| w.undo());
    assert!(!r.expect("undo").expect("a step").nothing);
    assert_eq!(names(&mut w, &root), ["Боба"]);
}

#[test]
fn a_step_of_the_journal_keeps_what_others_have_worked_in() {
    // «Откатить» (10 §9.3), and the workspace was opened again since: whose
    // the text is is not known, a name is in the journal.
    let step = |w: &Workspace<MemoryStore>, name: &str| {
        let all = w.store().changesets().expect("journal");
        let named = |cs: &&Changeset| {
            let mut after = cs.writes.iter().filter_map(|w| w.after.as_ref());
            after.any(|v| v.as_str() == Some(name))
        };
        all.iter().find(named).expect("made").id.clone()
    };
    let mut w = ws();
    let (mut ann, mut bob) = (Session::default(), Session::default());
    let text = node(&mut w, "ann", &mut ann, "Текст");
    let named = node(&mut w, "ann", &mut ann, "Имя");
    node(&mut w, "ann", &mut ann, "Пустая");
    write_in(&mut w, "bob", &mut bob, &text, "работа Боба");
    rename(&mut w, "bob", &mut bob, &named, "Имя Боба");
    let ids = ["Текст", "Имя", "Пустая"].map(|n| step(&w, n));
    let bytes = w.store().to_bytes();
    let store = MemoryStore::from_bytes(&bytes).expect("store");
    let mut w = Workspace::open(store).expect("open");
    let root = w.root();
    let mut s = Session::default();
    for id in &ids[..2] {
        let (r, _) = w.with_session("ann", &ALL, &mut s, |w| w.revert_changeset(id));
        assert_eq!(r.expect_err("Bob's work").code(), Some("depends"));
    }
    let (r, _) = w.with_session("ann", &ALL, &mut s, |w| w.revert_changeset(&ids[2]));
    assert!(!r.expect("nobody touched it").nothing);
    let mut left = names(&mut w, &root);
    left.sort();
    assert_eq!(left, ["Имя Боба", "Текст"]);
}

#[test]
fn a_node_of_anothers_is_taken_back_till_they_have_worked_in_it() {
    // 11 §5: the owner takes back a step of Bob's; that he made the note is
    // not work in it, what he wrote after is (05 §16 rule 11).
    let mut w = ws();
    let root = w.root();
    let (mut ann, mut bob) = (Session::default(), Session::default());
    let take_back = |w: &mut Workspace<MemoryStore>| {
        let made = w.journal(None, 1).expect("journal").entries[0].id.clone();
        move |w: &mut Workspace<MemoryStore>, ann: &mut Session| {
            w.with_session("ann", &ALL, ann, |w| w.revert_changeset(&made))
                .0
        }
    };
    node(&mut w, "bob", &mut bob, "Пустая");
    let back = take_back(&mut w);
    assert!(!back(&mut w, &mut ann).expect("nobody worked in it").nothing);
    assert_eq!(names(&mut w, &root), [""; 0]);

    let id = node(&mut w, "bob", &mut bob, "С текстом");
    let back = take_back(&mut w);
    write_in(&mut w, "bob", &mut bob, &id, "работа Боба");
    let refused = back(&mut w, &mut ann).expect_err("Bob's text is in it");
    assert_eq!(refused.code(), Some("depends"));
    assert_eq!(names(&mut w, &root), ["С текстом"]);
}

#[test]
fn the_journal_names_the_author() {
    let mut w = ws();
    let mut ann = Session::default();
    node(&mut w, "ann", &mut ann, "Аня");
    let journal = w.journal(None, 10).expect("journal");
    assert_eq!(journal.entries[0].author.as_deref(), Some("ann"));
    assert_eq!(
        w.author_of(&journal.entries[0].id).expect("author"),
        Some("ann".to_owned())
    );
    assert_eq!(
        journal.entries[1].author, None,
        "the workspace's own making"
    );
}

#[test]
fn a_call_tells_which_documents_it_edited() {
    let mut w = ws();
    let mut ann = Session::default();
    let id = node(&mut w, "ann", &mut ann, "Заметка");
    let doc = format!("content/{id}");
    let editor = loro::LoroDoc::new();
    editor.get_text("text").insert(0, "текст").expect("type");
    let update = editor
        .export(loro::ExportMode::all_updates())
        .expect("export");
    let (r, changes) = w.with_session("ann", &ALL, &mut ann, |w| w.doc_push(&doc, &update));
    r.expect("push");
    assert!(changes.docs.contains(&doc));
    assert!(!changes.graph, "a text without links changes no wire");
    let (_, changes) = w.with_session("ann", &ALL, &mut ann, |w| w.doc_push(&doc, &update));
    assert!(changes.docs.is_empty(), "the same update again is nothing");
}

#[test]
fn a_rename_tells_which_texts_the_core_rewrote() {
    // 13 §6.5: an open editor of the note is to read it again.
    let mut w = ws();
    let mut ann = Session::default();
    let a = node(&mut w, "ann", &mut ann, "Старое");
    let b = node(&mut w, "ann", &mut ann, "Заметка");
    let doc = format!("content/{b}");
    let editor = loro::LoroDoc::new();
    editor
        .get_text("text")
        .insert(0, "[[Старое]]")
        .expect("type");
    let update = editor
        .export(loro::ExportMode::all_updates())
        .expect("export");
    let (r, _) = w.with_session("ann", &ALL, &mut ann, |w| w.doc_push(&doc, &update));
    assert!(r.expect("push"), "a wire from the text");
    let op = Op::Rename {
        id: a,
        name: "Новое".to_owned(),
    };
    let (r, changes) = w.with_session("ann", &ALL, &mut ann, |w| {
        w.apply(&[op], Label::new("t.rename"))
    });
    r.expect("rename");
    assert!(changes.docs.contains(&doc), "{:?}", changes.docs);
}

#[test]
fn a_member_is_a_person_named_as_the_account() {
    let mut w = ws();
    let id = NodeId::new().to_text();
    assert!(w.follow_member(&id, "Аня").expect("added"));
    assert!(!w.follow_member(&id, "Аня").expect("there already"));
    assert!(w.follow_member(&id, "Анна").expect("renamed"));
    let people = w.people();
    let p = people.iter().find(|p| p.id == id).expect("a person");
    assert_eq!(p.name, "Анна");
    assert_eq!(w.history().undo, None, "outside undo");
}
