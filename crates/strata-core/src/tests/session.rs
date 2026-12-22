//! Several people in one workspace (ADR-0018): undo of one's own steps
//! only, authors in the journal, what a call tells the others.

use super::{create, names, ws};
use crate::{Label, MemoryStore, Op, Role, Session, Sight, Workspace};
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
