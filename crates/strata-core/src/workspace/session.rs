//! Several people in one workspace (ADR-0018): the server runs everyone's
//! calls on one core, one at a time. What is a person's own — the author of
//! a changeset, the steps of undo (05 §11), what they see and may change
//! ([`Sight`]) — comes with the call; what the call changed goes back to the
//! server, which tells the others.

use super::sight::{OWNED, Sight};
use super::{
    Changeset, ChangesetOrigin, CoreError, Label, NodeId, Result, RevertReport, Store, Workspace,
};
use crate::ops::Op;
use std::collections::BTreeSet;
use std::sync::Arc;

/// One window of one person: its steps of undo and redo. The server keeps
/// it between the calls; the workspace on a device has the only one inside.
#[derive(Debug, Default)]
pub struct Session {
    undo: Vec<Changeset>,
    redo: Vec<Changeset>,
    /// Changesets the workspace had when this session last called.
    seen: u64,
    /// Someone else wrote since this session's oldest step: an undo may
    /// find another's change standing on what it takes back.
    mixed: bool,
}

/// What a call changed, for the windows of the others.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Changes {
    /// A changeset was written: a network, a field, a wire, the people.
    pub graph: bool,
    /// Content documents with new edits, an editor's or the core's own.
    pub docs: BTreeSet<String>,
    /// The nodes each write was about, once each set: who is told goes by them.
    pub(super) touched: BTreeSet<Vec<String>>,
    /// Nodes with an owner that were made (05 §16): the caller's.
    pub made: Vec<String>,
}

impl Changes {
    /// The nodes the call wrote about.
    pub fn nodes(&self) -> BTreeSet<&str> {
        self.touched.iter().flatten().map(String::as_str).collect()
    }
}

/// The call under way: whose it is and what it has changed so far.
#[derive(Debug, Default)]
pub(super) struct Live {
    author: Option<String>,
    sight: Option<Arc<Sight>>,
    mixed: bool,
    /// Changesets written since the workspace was opened.
    written: u64,
    changes: Changes,
}

impl Live {
    pub(super) fn author(&self) -> Option<String> {
        self.author.clone()
    }

    pub(super) fn sight(&self) -> Option<&Sight> {
        self.sight.as_deref()
    }

    pub(super) fn wrote(&mut self, cs: &Changeset, touched: BTreeSet<Vec<String>>) {
        self.written += 1;
        self.changes.graph = true;
        self.changes.touched.extend(touched);
        self.changes
            .docs
            .extend(cs.texts.iter().map(|e| e.doc.clone()));
    }

    pub(super) fn edited(&mut self, doc: &str) {
        self.changes.docs.insert(doc.to_owned());
    }
}

impl<S: Store> Workspace<S> {
    /// Runs `f` as `author`, who sees and may change what `sight` says, with
    /// the undo of `session`; what `f` changed comes back beside its answer.
    pub fn with_session<T>(
        &mut self,
        author: &str,
        sight: &Arc<Sight>,
        session: &mut Session,
        f: impl FnOnce(&mut Self) -> T,
    ) -> (T, Changes) {
        self.turn(author, Some(Arc::clone(sight)), session, f)
    }

    /// Runs `f` as the server itself after something `author` did: a person
    /// named, links rewritten. Nothing is closed to it; it leaves no undo.
    pub fn as_server<T>(&mut self, author: &str, f: impl FnOnce(&mut Self) -> T) -> (T, Changes) {
        self.turn(author, None, &mut Session::default(), f)
    }

    fn turn<T>(
        &mut self,
        author: &str,
        sight: Option<Arc<Sight>>,
        session: &mut Session,
        f: impl FnOnce(&mut Self) -> T,
    ) -> (T, Changes) {
        session.mixed = (session.mixed || session.seen != self.live.written)
            && !(session.undo.is_empty() && session.redo.is_empty());
        self.swap(session);
        self.live.author = Some(author.to_owned());
        self.live.sight = sight;
        self.live.mixed = session.mixed;
        self.live.changes = Changes::default();
        let out = f(self);
        self.swap(session);
        session.seen = self.live.written;
        self.live.author = None;
        self.live.sight = None;
        self.live.mixed = false;
        (out, std::mem::take(&mut self.live.changes))
    }

    /// What a changeset just written tells of itself: on a device — nobody asks.
    pub(super) fn told(&mut self, cs: &Changeset) {
        let mut touched = BTreeSet::new();
        if self.live.author.is_some() {
            touched = self.touches(cs);
            let made: Vec<String> = cs
                .writes
                .iter()
                .filter(|w| w.map == "kind" && w.before.is_none())
                .filter(|w| {
                    NodeId::parse(&w.key)
                        .is_ok_and(|n| self.kind(n).is_some_and(|k| OWNED.contains(&k)))
                })
                .map(|w| w.key.clone())
                .collect();
            self.live.changes.made.extend(made);
        }
        self.live.wrote(cs, touched);
    }

    fn swap(&mut self, session: &mut Session) {
        std::mem::swap(&mut self.undo, &mut session.undo);
        std::mem::swap(&mut self.redo, &mut session.redo);
    }

    /// Takes step `cs` back. Where others write too, the same check as
    /// «Откатить» (10 §9.3): a step a later change stands on is refused,
    /// `depends`, and one with nothing left to take back writes nothing.
    pub(super) fn take_step_back(
        &mut self,
        cs: &Changeset,
    ) -> Result<(Option<Changeset>, RevertReport)> {
        if self.live.mixed {
            let (plan, skipped) = self.revert_plan(cs)?;
            if plan.is_empty() && cs.texts.is_empty() {
                return Ok((
                    None,
                    RevertReport {
                        skipped: self.known(skipped),
                        nothing: true,
                    },
                ));
            }
            self.try_revert(&plan)?;
        }
        let (back, report) = self.revert(cs)?;
        self.links_after(&back, true)?;
        Ok((Some(back), report))
    }

    /// A member of the space among its people (05 §10): the person of the
    /// account's id, named as the account is. Outside anyone's undo; true
    /// when something was written.
    pub fn follow_member(&mut self, id: &str, name: &str) -> Result<bool> {
        let op = match self.people().into_iter().find(|p| p.id == id) {
            Some(p) if p.name == name => return Ok(false),
            Some(_) => Op::RenamePerson {
                id: id.to_owned(),
                name: name.to_owned(),
            },
            None => Op::AddPerson {
                id: Some(id.to_owned()),
                name: name.to_owned(),
                color: None,
            },
        };
        self.commit_ops_as(
            ChangesetOrigin::System,
            &[op],
            Label::new("core.change.member"),
        )?;
        Ok(true)
    }

    /// Who wrote changeset `id` (ADR-0018): none on a device, where the one
    /// person is the author of all.
    pub fn author_of(&self, id: &str) -> Result<Option<String>> {
        let cs = self
            .store
            .changeset(id)?
            .ok_or_else(|| CoreError::Invalid(format!("no changeset {id} in the journal")))?;
        Ok(cs.author)
    }
}
