//! What one person sees and may change in a workspace of several (05 §16,
//! ADR-0018 item 3). The server puts a person's [`Sight`] beside their call.
//! A node closed to them is to that call what a node in the trash is to
//! everyone: not in the network, its wires hidden, in no count, no path and
//! no row of the journal. A step is checked by the keys it is about to
//! write, before it writes them. On a device there is no sight: one person,
//! and everything is theirs.
//!
//! What the core does by itself — text wires, links rewritten after a
//! rename — goes by the facts, not by anyone's sight, or the graph would
//! depend on who typed last. The one thing it minds is that the name of a
//! closed node does not get into texts others read ([`Workspace::set_closed`]).

use super::{
    Changeset, CoreError, KeyWrite, NodeId, NodeKind, Op, Result, Store, Val, Workspace, gone,
};
use crate::workspace::session::Changes;
use loro::LoroValue;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};

/// A role in a workspace or on a node of one's own (11 §5), the lesser first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Viewer,
    Commenter,
    Editor,
    Owner,
}

impl Role {
    pub const ALL: [Role; 4] = [Role::Viewer, Role::Commenter, Role::Editor, Role::Owner];

    pub const fn as_str(self) -> &'static str {
        match self {
            Role::Viewer => "viewer",
            Role::Commenter => "commenter",
            Role::Editor => "editor",
            Role::Owner => "owner",
        }
    }

    pub fn parse(s: &str) -> Option<Role> {
        Role::ALL.into_iter().find(|r| r.as_str() == s)
    }
}

/// The kinds whose nodes have an owner and are closed till they share them
/// (05 §16): the rest are open to every member (❓ Q-11-15).
pub const OWNED: [NodeKind; 1] = [NodeKind::Board];

/// One person's roles in a workspace.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Sight {
    /// In the workspace itself; none — they were only let in to some nodes.
    pub space: Option<Role>,
    /// On every node that has an owner, also one in the trash or gone for
    /// good: the journal still tells of it. None — closed to them.
    pub owned: HashMap<NodeId, Option<Role>>,
}

/// A node that has an owner, for the server to keep whose it is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnedNode {
    pub id: String,
    pub name: String,
    pub trashed: bool,
}

/// What a call changed as one person sees it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Noticed {
    pub graph: bool,
    pub docs: Vec<String>,
}

impl Op {
    /// The nodes the operation names, all but one it makes.
    fn nodes(&self) -> Vec<&str> {
        match self {
            Op::CreateNode { net, .. }
            | Op::SetWireStyle { net, .. }
            | Op::SetBackground { net, .. }
            | Op::PutDot { net, .. }
            | Op::RemoveDot { net, .. } => vec![net],
            Op::Rename { id, .. }
            | Op::SetKind { id, .. }
            | Op::SetAttr { id, .. }
            | Op::Assign { id, .. }
            | Op::SetFlag { id, .. } => vec![id],
            Op::Move { net, id, .. }
            | Op::Place { net, id, .. }
            | Op::Unplace { net, id }
            | Op::SetPrimary { net, id }
            | Op::SetSize { net, id, .. } => vec![net, id],
            Op::Connect { from, to } | Op::Disconnect { from, to } => vec![from, to],
            Op::Relocate { id, from, to, .. } => vec![id, from, to],
            Op::SetRoute { net, from, to, .. } => vec![net, from, to],
            Op::Trash { ids } | Op::Restore { ids } => ids.iter().map(String::as_str).collect(),
            Op::AddPerson { .. } | Op::RenamePerson { .. } | Op::SetKindIcon { .. } => Vec::new(),
        }
    }
}

impl<S: Store> Workspace<S> {
    /// The role `sight` gives on node `n`.
    fn role_by(&self, sight: &Sight, n: NodeId) -> Option<Role> {
        match sight.owned.get(&n) {
            Some(role) => *role,
            // Whose it is is not known: nobody's to see (05 §16 rule 2).
            None if self.kind(n).is_some_and(|k| OWNED.contains(&k)) => None,
            None => sight.space,
        }
    }

    /// The role of the call's person on `n`; none — `n` is not there for them.
    pub(super) fn role_on(&self, n: NodeId) -> Option<Role> {
        match self.live.sight() {
            Some(s) => self.role_by(s, n),
            None => Some(Role::Owner),
        }
    }

    pub(super) fn sees(&self, n: NodeId) -> bool {
        self.role_on(n).is_some()
    }

    /// Alive and there for the person of the call: what every answer goes by.
    pub(super) fn seen(&self, n: NodeId) -> bool {
        self.alive(n) && self.sees(n)
    }

    /// `n` has an owner, and it is not the person of the call: no step of
    /// theirs takes it to the trash (05 §16 rule 5).
    pub(super) fn anothers(&self, n: NodeId) -> bool {
        self.live.sight().is_some_and(|s| {
            let owned =
                s.owned.contains_key(&n) || self.kind(n).is_some_and(|k| OWNED.contains(&k));
            owned && self.role_by(s, n) != Some(Role::Owner)
        })
    }

    /// `n` is the person's to bring back from the trash (05 §16 rules 4, 9).
    pub(super) fn brings_back(&self, n: NodeId) -> bool {
        self.live
            .sight()
            .is_none_or(|s| self.may(s, n, Role::Owner))
    }

    /// From the root to network `n`, both included, `[id, name]`; for one who
    /// does not see a network on the way — from below it.
    pub(super) fn way(&self, n: NodeId) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = std::iter::once(n)
            .chain(self.ancestors(n))
            .take_while(|&a| self.sees(a))
            .map(|a| (a.to_text(), self.name(a)))
            .collect();
        out.reverse();
        out
    }

    /// Every network's placed nodes and every wire's ends, those the person
    /// of the call sees.
    pub(super) fn shown(&self) -> (HashMap<NodeId, Vec<NodeId>>, HashMap<NodeId, Vec<NodeId>>) {
        let (mut children, mut wires) = (self.children(), self.wires_out());
        if self.live.sight().is_some() {
            for map in [&mut children, &mut wires] {
                map.retain(|&n, _| self.sees(n));
                for list in map.values_mut() {
                    list.retain(|&m| self.sees(m));
                }
            }
        }
        (children, wires)
    }

    /// Refuses a step that names what the person does not see, in the words
    /// of a node that is not there — before the step's own checks, whose
    /// words would tell the two apart.
    pub(super) fn knows(&self, ops: &[Op]) -> Result<()> {
        if self.live.sight().is_none() {
            return Ok(());
        }
        // One that never was is told as a closed one is (05 §16 rule 2).
        let made: HashSet<NodeId> = ops
            .iter()
            .filter_map(|op| match op {
                Op::CreateNode { id: Some(id), .. } => NodeId::parse(id).ok(),
                _ => None,
            })
            .collect();
        for id in ops.iter().flat_map(Op::nodes) {
            let there = |n: NodeId| made.contains(&n) || (self.kind(n).is_some() && self.sees(n));
            if NodeId::parse(id).is_ok_and(|n| !there(n)) {
                return Err(gone(id));
            }
        }
        Ok(())
    }

    /// Refuses a step whose writes — `(document, map, key)` — are not the
    /// person's to make (11 §5): a node's own fields are its editor's, its
    /// life its owner's; what belongs to the network — places, wires, dots,
    /// the nodes with no owner — an editor's of the workspace. A place of a
    /// closed board may be written: a folder that goes leaves it behind
    /// (05 §16 rule 5), and an undo takes that back.
    pub(super) fn permitted<'w>(
        &self,
        writes: impl Iterator<Item = (&'w str, &'w str, &'w str)> + Clone,
    ) -> Result<()> {
        let Some(sight) = self.live.sight() else {
            return Ok(());
        };
        let network = sight.space >= Some(Role::Editor);
        // The nodes the step itself makes.
        let made: HashSet<&str> = writes
            .clone()
            .filter(|(doc, map, _)| doc.starts_with("index/") && *map == "kind")
            .map(|(_, _, key)| key)
            .filter(|key| {
                NodeId::parse(key)
                    .is_ok_and(|n| self.kind(n).is_none() && !sight.owned.contains_key(&n))
            })
            .collect();
        for (doc, map, key) in writes {
            let node = key.split('|').next().unwrap_or_default();
            let least = match map {
                _ if !doc.starts_with("index/") => None,
                "placement" | "primaryNet" | "edge" | "edgeOrigin" | "edgeLabel" => None,
                "kind" | "createdAt" | "trashedAt" | "trashBatch" => Some(Role::Owner),
                _ => Some(Role::Editor),
            };
            let may = match (least, NodeId::parse(node)) {
                (Some(least), Ok(n)) if !made.contains(node) => self.may(sight, n, least),
                _ => network,
            };
            if !may {
                return Err(CoreError::Forbidden);
            }
        }
        Ok(())
    }

    /// The person's role on `n` is `least` or more; a node with no owner is
    /// an editor's of the workspace.
    fn may(&self, sight: &Sight, n: NodeId, least: Role) -> bool {
        let owned =
            sight.owned.contains_key(&n) || self.kind(n).is_some_and(|k| OWNED.contains(&k));
        let least = if owned { least } else { Role::Editor };
        self.role_by(sight, n) >= Some(least)
    }

    /// The content of `n` is the person's to write.
    pub(super) fn writes_in(&self, n: NodeId) -> Result<()> {
        match self.live.sight() {
            Some(s) if !self.may(s, n, Role::Editor) => Err(CoreError::Forbidden),
            _ => Ok(()),
        }
    }

    // --- closed nodes and the texts others read

    /// The nodes closed to someone in the workspace, each with its owner:
    /// the server says it on opening and when it changes. A link to a node
    /// closed just now goes to an open one of the name, if there is one
    /// (05 §16 rule 6).
    pub fn set_closed(&mut self, closed: HashMap<NodeId, String>) -> Result<()> {
        let newly: HashSet<NodeId> = closed
            .keys()
            .filter(|n| !self.closed.contains_key(n))
            .copied()
            .collect();
        self.closed = closed;
        if !newly.is_empty() {
            let texts = self.texts_into(&newly);
            self.relink(&texts)?;
        }
        Ok(())
    }

    /// Whoever reads `text` may know of `n`: it is closed to nobody, or the
    /// text is a closed node's of the same owner (05 §16 rule 6).
    pub(super) fn told_in(&self, text: NodeId, n: NodeId) -> bool {
        match self.closed.get(&n) {
            None => true,
            Some(owner) => self.closed.get(&text) == Some(owner),
        }
    }

    // --- for the server

    /// The nodes that have an owner, those in the trash among them.
    pub fn owned_nodes(&self) -> Vec<OwnedNode> {
        let mut out = Vec::new();
        for shard in self.index_shards() {
            let LoroValue::Map(kinds) = shard.get_map("kind").get_value() else {
                continue;
            };
            for id in kinds.keys() {
                let Ok(n) = NodeId::parse(id) else { continue };
                if self.kind(n).is_some_and(|k| OWNED.contains(&k)) {
                    out.push(OwnedNode {
                        id: id.clone(),
                        name: self.name(n),
                        trashed: self.field(n, "trashedAt").is_some(),
                    });
                }
            }
        }
        out.sort_by(|a, b| a.id.cmp(&b.id));
        out
    }

    /// The nodes with an owner that are gone for good and the journal still
    /// names: in a workspace that comes to the server whole they are to be
    /// somebody's too, or its history would tell everyone of them.
    pub fn owned_gone(&self) -> Result<Vec<String>> {
        let owned = |v: &Option<Val>| {
            v.as_ref()
                .and_then(Val::as_str)
                .is_some_and(|k| OWNED.iter().any(|o| o.as_str() == k))
        };
        let mut out = BTreeSet::new();
        for h in self.store.heads()? {
            let Some(cs) = self.store.changeset(&h.id)? else {
                continue;
            };
            out.extend(
                cs.writes
                    .into_iter()
                    .filter(|w| w.map == "kind" && (owned(&w.before) || owned(&w.after)))
                    .map(|w| w.key)
                    .filter(|k| NodeId::parse(k).is_ok_and(|n| self.kind(n).is_none())),
            );
        }
        Ok(out.into_iter().collect())
    }

    /// Who made each of `nodes`, by the authors in the journal: the server
    /// asks it of the nodes it does not know the owners of.
    pub fn makers(&self, nodes: &HashSet<String>) -> Result<HashMap<String, String>> {
        let mut out = HashMap::new();
        if nodes.is_empty() {
            return Ok(out);
        }
        let heads = self.store.heads()?;
        for h in heads.iter().rev().filter(|h| h.author.is_some()) {
            let Some(cs) = self.store.changeset(&h.id)? else {
                continue;
            };
            for w in cs
                .writes
                .iter()
                .filter(|w| w.map == "kind" && w.before.is_none() && nodes.contains(&w.key))
            {
                if let Some(author) = &cs.author {
                    out.insert(w.key.clone(), author.clone());
                }
            }
            if out.len() == nodes.len() {
                break;
            }
        }
        Ok(out)
    }

    /// What of `changes` a person of `sight` may be told: a write about a
    /// node closed to them is none of it, whatever network it was in.
    pub fn noticed(&self, changes: &Changes, sight: &Sight) -> Noticed {
        let sees = |id: &String| NodeId::parse(id).is_ok_and(|n| self.role_by(sight, n).is_some());
        Noticed {
            graph: changes.touched.iter().any(|ids| ids.iter().all(sees)),
            docs: changes
                .docs
                .iter()
                .filter(|d| {
                    d.strip_prefix("content/")
                        .is_some_and(|id| sees(&id.to_owned()))
                })
                .cloned()
                .collect(),
        }
    }

    /// The nodes each write and text of `cs` is about, once each set.
    pub(super) fn touches(&self, cs: &Changeset) -> BTreeSet<Vec<String>> {
        let ends = self.ends_in(cs);
        let texts = cs
            .texts
            .iter()
            .filter_map(|e| e.doc.strip_prefix("content/"))
            .map(|id| vec![id.to_owned()]);
        cs.writes
            .iter()
            .map(|w| super::journal::ids_of(w, &ends))
            .chain(texts)
            .collect()
    }

    /// How much of `cs` the person of the call sees: all, some or none of it.
    pub(super) fn sees_of(&self, cs: &Changeset) -> Part {
        let touches = self.touches(cs);
        let seen = touches
            .iter()
            .filter(|ids| {
                ids.iter()
                    .all(|id| NodeId::parse(id).is_ok_and(|n| self.sees(n)))
            })
            .count();
        match seen {
            _ if seen == touches.len() => Part::All,
            0 => Part::None,
            _ => Part::Some,
        }
    }

    /// The skipped writes of a revert the person may know of.
    pub(super) fn known(&self, skipped: Vec<KeyWrite>) -> Vec<KeyWrite> {
        if self.live.sight().is_none() {
            return skipped;
        }
        skipped
            .into_iter()
            .filter(|w| {
                super::journal::ids_of(w, &|doc, wire| self.wire_ends(doc, wire))
                    .iter()
                    .all(|id| NodeId::parse(id).is_ok_and(|n| self.sees(n)))
            })
            .collect()
    }

    /// The asset's bytes, when something the person sees has it: an icon of
    /// a closed board is as closed as the board. A board's own pictures are
    /// in its document (ADR-0006), so an asset nothing names is no secret of
    /// one: it is a member's to read.
    pub(super) fn asset_seen(&self, sha: &str) -> bool {
        let Some(sight) = self.live.sight() else {
            return true;
        };
        let mut named = false;
        for shard in self.index_shards() {
            let LoroValue::Map(attrs) = shard.get_map("attr").get_value() else {
                continue;
            };
            for (key, v) in attrs.iter() {
                let has =
                    Val::from_loro(v).is_some_and(|v| v.as_str().is_some_and(|s| s.contains(sha)));
                if !has {
                    continue;
                }
                named = true;
                let node = key.split('|').next().unwrap_or_default();
                if NodeId::parse(node).is_ok_and(|n| self.sees(n)) {
                    return true;
                }
            }
        }
        !named && sight.space.is_some()
    }
}

/// How much of a changeset one sees.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Part {
    All,
    Some,
    None,
}
