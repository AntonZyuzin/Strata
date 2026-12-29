//! Several people in one workspace (ADR-0018): the server runs everyone's
//! calls on one core, one at a time. What is a person's own — the author of
//! a changeset, the steps of undo (05 §11), what they see and may change
//! ([`Sight`]) — comes with the call; what the call changed goes back to the
//! server, which tells the others.

use super::journal::ids_of;
use super::sight::{OWNED, Sight};
use super::{
    Changeset, ChangesetOrigin, CoreError, KeyWrite, Label, NodeId, Result, RevertReport, Store,
    Workspace,
};
use crate::ops::Op;
use std::collections::{BTreeSet, HashMap, HashSet};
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
    /// Canvases someone else has said something on (05 §15): the comments
    /// are the server's, and it names them before a call that takes back.
    pub talked: BTreeSet<String>,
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
    /// Derived text-wire changesets (`core.change.links`): checked against a
    /// person's sight as ghost-or-wire transitions so hidden boards leak nothing (05 §16 rule 2).
    pub(super) links: Vec<Changeset>,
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
    talked: BTreeSet<String>,
    /// Who has had a hand in each node since the workspace was opened.
    hands: HashMap<String, Hands>,
}

/// Whose work is in a node, by [`worked_in`].
#[derive(Debug, Default)]
struct Hands {
    /// Since it was made: nobody wrote in it before that is not named here.
    whole: bool,
    /// The step that made it is not work in it: who took no part since is
    /// not here, its maker too.
    whose: BTreeSet<String>,
}

/// A node made: its kind written where there was none.
fn makes(w: &KeyWrite) -> bool {
    w.map == "kind" && w.before.is_none() && w.after.is_some()
}

/// The node a write is work in: a field of it, its content, a place given to
/// it in one more network. Not where it lies there and what is drawn to it:
/// a step under those is refused as it is (10 §9.3).
fn worked_in(w: &KeyWrite) -> Option<String> {
    let mut ids = ids_of(w, &|_, _| Vec::new());
    let placed = w.map == "placement" && w.before.is_none() && w.after.is_some();
    if ids.len() == 1 || placed {
        ids.pop()
    } else {
        None
    }
}

impl Live {
    pub(super) fn author(&self) -> Option<String> {
        self.author.clone()
    }

    pub(super) fn sight(&self) -> Option<&Sight> {
        self.sight.as_deref()
    }

    pub(super) fn wrote(&mut self, cs: &Changeset, touched: BTreeSet<Vec<String>>, is_links: bool) {
        self.written += 1;
        self.changes.graph = true;
        if is_links {
            self.changes.links.push(cs.clone());
        } else {
            self.changes.touched.extend(touched);
        }
        self.changes
            .docs
            .extend(cs.texts.iter().map(|e| e.doc.clone()));
    }

    pub(super) fn edited(&mut self, doc: &str) {
        self.changes.docs.insert(doc.to_owned());
    }

    /// The person of the call wrote in the node's document (15 §3.4).
    pub(super) fn wrote_in(&mut self, node: &str) {
        if let Some(author) = &self.author {
            let hands = self.hands.entry(node.to_owned()).or_default();
            hands.whose.insert(author.clone());
        }
    }

    /// The nodes `cs` works in have its author's hand in them, but for those
    /// it makes.
    fn had_a_hand(&mut self, cs: &Changeset) {
        if !own_work(cs) {
            return;
        }
        let made: HashSet<&str> = cs
            .writes
            .iter()
            .filter(|w| makes(w))
            .map(|w| w.key.as_str())
            .collect();
        for node in cs.writes.iter().filter_map(worked_in) {
            if made.contains(node.as_str()) {
                self.hands.entry(node).or_default().whole = true;
            } else {
                self.wrote_in(&node);
            }
        }
    }
}

/// A person's own work, not what the server wrote after it in their name.
fn own_work(cs: &Changeset) -> bool {
    cs.origin != ChangesetOrigin::System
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
        self.live.talked = std::mem::take(&mut session.talked);
        self.live.changes = Changes::default();
        let out = f(self);
        self.swap(session);
        session.seen = self.live.written;
        self.live.author = None;
        self.live.sight = None;
        self.live.mixed = false;
        self.live.talked.clear();
        (out, std::mem::take(&mut self.live.changes))
    }

    /// What a changeset just written tells of itself: on a device — nobody asks.
    pub(super) fn told(&mut self, cs: &Changeset) {
        let is_links = cs.origin == ChangesetOrigin::System && cs.label.key == "core.change.links";
        let mut touched = BTreeSet::new();
        if self.live.author.is_some() {
            if !is_links {
                touched = self.touches(cs);
            }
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
            self.live.had_a_hand(cs);
        }
        self.live.wrote(cs, touched, is_links);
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
        self.unmakes_only_ones_own(cs)?;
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

    /// A step that made a node is not taken back once someone else has worked
    /// in it since (05 §16 rule 11): their drawing, text, field or comment
    /// would go with it past the trash, and only whoever undid it could bring
    /// it back. To the owner, who takes back another's step, its maker is
    /// someone else as well.
    pub(super) fn unmakes_only_ones_own(&mut self, cs: &Changeset) -> Result<()> {
        let Some(me) = self.live.author() else {
            return Ok(());
        };
        if self.has_anothers_work(cs, &me)? {
            return Err(CoreError::Depends(String::from("in this workspace")));
        }
        Ok(())
    }

    /// In any of the nodes `made` made.
    fn has_anothers_work(&mut self, made: &Changeset, me: &str) -> Result<bool> {
        // Made before the workspace was opened: the journal knows, and is
        // read once for them all.
        let mut asked = HashSet::new();
        for w in made.writes.iter().filter(|w| makes(w)) {
            let node = w.key.as_str();
            let hands = self.live.hands.get(node);
            if self.live.talked.contains(node)
                || hands.is_some_and(|h| h.whose.iter().any(|a| a != me))
            {
                return Ok(true);
            }
            if hands.is_some_and(|h| h.whole) {
                continue;
            }
            // Whose the edits of its document are is written nowhere: any
            // may be another's.
            let doc = format!("content/{node}");
            self.ensure_doc(&doc)?;
            if !self.docs[&doc].oplog_vv().is_empty() {
                return Ok(true);
            }
            asked.insert(node);
        }
        if asked.is_empty() {
            return Ok(false);
        }
        let all = self.store.changesets()?;
        let since = all.iter().skip_while(|cs| cs.id != made.id).skip(1);
        Ok(since
            .filter(|cs| own_work(cs) && cs.author.as_deref() != Some(me))
            .flat_map(|cs| &cs.writes)
            .filter_map(worked_in)
            .any(|node| asked.contains(node.as_str())))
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
