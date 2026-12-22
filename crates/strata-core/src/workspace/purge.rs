//! Nodes in the trash gone for good (05 §11, 10 §10.3–10.4): by the trash's
//! term — a node in it longer than 30 days goes when the core of a local
//! workspace, the leading one, opens it — and by «Очистить корзину» (06
//! §12.4), the whole trash at once. Their keys go from the index: their
//! fields, their placements and the placements inside them, their wires
//! either way; their layout goes from the networks they lay in; their own
//! documents — the content and, for a network, the layout — go with their
//! history. Their ids go into `sys.purged` and are never made again (05 §14
//! rule 1). The files of their assets stay in `assets/` till the collection
//! of 10 §11.4. One changeset outside undo — the system's by the term, the
//! user's by the button; no step of undo reaches back past it.

use super::{ChangesetOrigin, Label, NodeId, Result, Store, Val, Workspace, read};
use loro::LoroValue;
use std::collections::{BTreeSet, HashSet};

/// Days a node stays in the trash before it goes for good (05 §11).
pub const TRASH_DAYS: i64 = 30;
const DAY_MS: i64 = 86_400_000;

impl<S: Store> Workspace<S> {
    /// The nodes in the trash longer than its term, gone for good (10
    /// §10.4): their ids. Nothing expired — nothing written.
    pub fn purge_expired(&mut self) -> Result<Vec<String>> {
        let cut = (self.clock)() - TRASH_DAYS * DAY_MS;
        let mut gone: Vec<NodeId> = Vec::new();
        for shard in self.index_shards() {
            let LoroValue::Map(m) = shard.get_map("trashedAt").get_value() else {
                continue;
            };
            for (id, v) in m.iter() {
                let at = Val::from_loro(v).and_then(|v| v.as_i64());
                if let (Some(at), Ok(n)) = (at, NodeId::parse(id))
                    && at <= cut
                    && n != self.root
                {
                    gone.push(n);
                }
            }
        }
        if gone.is_empty() {
            return Ok(Vec::new());
        }
        gone.sort();
        self.purge(&gone, ChangesetOrigin::System)?;
        Ok(gone.iter().map(NodeId::to_text).collect())
    }

    /// «Очистить корзину» (06 §12.4): every node in the trash, whatever its
    /// term, gone for good now — their ids, what went inside a network
    /// among them. `dry` — the ids only, what the dialog counts: nothing is
    /// written; an empty trash writes nothing either. Another's board stays
    /// in it for its owner (11 §5).
    pub fn purge_trash(&mut self, dry: bool) -> Result<Vec<String>> {
        let mut gone: Vec<NodeId> = Vec::new();
        for shard in self.index_shards() {
            let LoroValue::Map(m) = shard.get_map("trashedAt").get_value() else {
                continue;
            };
            gone.extend(
                m.keys()
                    .filter_map(|id| NodeId::parse(id).ok())
                    .filter(|&n| n != self.root && !self.anothers(n)),
            );
        }
        gone.sort();
        if !dry && !gone.is_empty() {
            self.purge(&gone, ChangesetOrigin::User)?;
        }
        Ok(gone.iter().map(NodeId::to_text).collect())
    }

    /// Whether node `id` went for good (10 §10.4): its id is not to be made again.
    pub(crate) fn purged(&self, id: &str) -> bool {
        read(&self.docs["sys"], "purged", id).is_some()
    }

    /// Nodes in the trash gone for good: one changeset of `origin`'s,
    /// outside undo; the steps of undo before it go, as they would bring
    /// back keys of what is gone. The live notes and boards whose
    /// `[[links]]` led to them follow their texts again: such a link is a
    /// ghost now (05 §8.5).
    fn purge(&mut self, gone: &[NodeId], origin: ChangesetOrigin) -> Result<()> {
        self.writable()?;
        let ids: HashSet<String> = gone.iter().map(|n| n.to_text()).collect();
        // The networks whose layout holds them, their wires either way, and
        // the live texts whose links wire into them.
        let mut nets: BTreeSet<String> = BTreeSet::new();
        let mut wires: HashSet<String> = HashSet::new();
        let mut linking: BTreeSet<NodeId> = BTreeSet::new();
        for shard in self.index_shards() {
            if let LoroValue::Map(m) = shard.get_map("placement").get_value() {
                for key in m.keys() {
                    if let Some((net, node)) = key.split_once('/')
                        && ids.contains(node)
                        && !ids.contains(net)
                    {
                        nets.insert(net.to_owned());
                    }
                }
            }
            if let LoroValue::Map(m) = shard.get_map("edge").get_value() {
                for (key, v) in m.iter() {
                    let v = Val::from_loro(v);
                    let end = |k: &str| v.as_ref().and_then(|v| v.get(k)).and_then(Val::as_str);
                    let goes = |k: &str| end(k).is_some_and(|id| ids.contains(id));
                    if !goes("from") && !goes("to") {
                        continue;
                    }
                    wires.insert(key.clone());
                    if goes("to")
                        && !goes("from")
                        && read(shard, "edgeOrigin", &format!("{key}|text")).is_some()
                        && let Some(from) = end("from").and_then(|s| NodeId::parse(s).ok())
                        && self.alive(from)
                    {
                        linking.insert(from);
                    }
                }
            }
        }
        for net in &nets {
            self.ensure_doc(&format!("net/{net}"))?;
        }
        // A key is theirs: their id, `id|…` (fields, flags, assignees),
        // `net/id` and `id/node` (placements), a wire of theirs and its `wire|…`.
        let theirs = |key: &str| {
            let head = key.split_once('|').map_or(key, |(h, _)| h);
            if ids.contains(head) || wires.contains(head) {
                return true;
            }
            key.split_once('/')
                .is_some_and(|(net, node)| ids.contains(net) || ids.contains(node))
        };
        let mut docs: Vec<String> = (0..self.k).map(|k| format!("index/0/{k}")).collect();
        docs.extend(nets.iter().map(|net| format!("net/{net}")));
        let mut deletes: Vec<(String, String, String)> = Vec::new();
        for doc in &docs {
            let Some(d) = self.docs.get(doc) else {
                continue;
            };
            let LoroValue::Map(root) = d.get_deep_value() else {
                continue;
            };
            for (map, entries) in root.iter() {
                let LoroValue::Map(entries) = entries else {
                    continue;
                };
                for key in entries.keys() {
                    if theirs(key) {
                        deletes.push((doc.clone(), map.clone(), key.clone()));
                    }
                }
            }
        }
        let now = (self.clock)();
        let mut purged: Vec<&String> = ids.iter().collect();
        purged.sort();
        self.write(origin, Label::new("core.change.purge"), |tx| {
            for (doc, map, key) in &deletes {
                tx.set(doc, map, key, None)?;
            }
            for id in &purged {
                tx.set("sys", "purged", id, Some(Val::Int(now)))?;
            }
            Ok(())
        })?;
        // Their own documents, with their history.
        let own: Vec<String> = purged
            .iter()
            .flat_map(|id| [format!("content/{id}"), format!("net/{id}")])
            .collect();
        for doc in &own {
            self.docs.remove(doc);
        }
        self.store.drop_docs(&own)?;
        self.undo.clear();
        self.redo.clear();
        self.relink(&linking)?;
        Ok(())
    }
}
