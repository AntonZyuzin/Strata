//! One board from a workspace into another (05 §17, ADR-0021): from the
//! computer to a server, or a copy of it back. It travels as an archive that
//! holds it alone — an ordinary `.strata.zip`, so one fetched in a browser
//! opens as a workspace. The core packs a board and takes it in with the same
//! code on every side: the device, the server, the browser's build.

use super::{
    COLORS, CoreError, NodeId, NodeKind, Op, Prop, Result, SIZES, Val, Workspace, Writes, engine,
    invalid, is_icon_preset, read, uploaded_icon,
};
use crate::archive::{self, Unpacked};
use crate::changeset::{Changeset, Label};
use crate::store::{MemoryStore, Store};
use loro::{ExportMode, LoroValue};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use strata_model::{ChangesetOrigin, Flag};

/// How far to the right of the last bubble in the root a board is put.
const STEP: f64 = 220.0;

/// What a window says of a board before it goes (06 §21).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardFacts {
    pub name: String,
    /// Bytes of its drawing as it goes: a server takes one so large at most (11 §8.4).
    pub size: usize,
    /// Its wires to other nodes, by hand and from `[[links]]`: they stay.
    pub wires: usize,
    /// «Замок» (05 §7): it does not go to the trash.
    pub locked: bool,
}

/// A board taken in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Taken {
    pub id: String,
    /// It was here from the same transfer before: no second one was made
    /// (05 §17 rule 3).
    pub again: bool,
}

/// A board out of its workspace, with all that goes with it (05 §17).
struct Carried {
    name: String,
    /// Its bubble's size by hand, where it lay.
    size: Option<String>,
    color: Option<i64>,
    icon: Option<String>,
    /// The original of an icon of its own (07 §6.4).
    picture: Option<Vec<u8>>,
    flags: Vec<Flag>,
    tags: Vec<String>,
    aliases: Vec<String>,
    props: Vec<Prop>,
    /// Its document as its history alone, each picture in it once.
    drawing: Vec<u8>,
}

impl<S: Store> Workspace<S> {
    /// A live board the person of the call sees.
    fn board(&self, id: &str) -> Result<NodeId> {
        let n = self.live(id)?;
        if self.kind(n) != Some(NodeKind::Board) {
            return Err(invalid(format!("node {id} is not a board")));
        }
        Ok(n)
    }

    pub fn board_facts(&mut self, id: &str) -> Result<BoardFacts> {
        let n = self.board(id)?;
        let key = n.to_text();
        let ends = |w: &&super::WireEnds| w.from == key || w.to == key;
        Ok(BoardFacts {
            name: self.name(n),
            size: self.drawing_of(&key)?.len(),
            wires: self.wires().iter().filter(ends).count(),
            locked: self.flagged(n, Flag::Lock),
        })
    }

    /// The board as `.strata.zip` bytes: a new workspace of its name with it
    /// alone in the root — no name, person or change of the one it comes from
    /// (05 §17 rule 1).
    pub fn board_archive(&mut self, id: &str) -> Result<Vec<u8>> {
        let n = self.board(id)?;
        let c = self.carried(n)?;
        let mut alone = Workspace::create(MemoryStore::default(), &c.name)?;
        alone.put_board(NodeId::new(), &c)?;
        archive::export_light(&alone)
    }

    /// The drawing of board `id` with its history, as it goes (05 §17): each
    /// picture in it once.
    fn drawing_of(&mut self, id: &str) -> Result<Vec<u8>> {
        let doc = format!("content/{id}");
        self.ensure_doc(&doc)?;
        self.docs[&doc]
            .export(ExportMode::all_updates())
            .map_err(engine)
    }

    /// Takes the board of `from`, an archive made for it, into the root: one
    /// changeset, one step of undo, the drawing written with it (05 §17 rule
    /// 2). `id` is the sender's choice: the same transfer asked again finds
    /// the board it made and adds what was changed since (rule 3); an id
    /// anything else has ever had is refused, `taken`. None — a new one.
    pub fn take_board(&mut self, from: &Unpacked, id: Option<&str>) -> Result<Taken> {
        self.writable()?;
        let n = match id {
            Some(id) => self.parse(id)?,
            None => NodeId::new(),
        };
        let again = self.kind(n).is_some();
        let own = self.seen(n) && self.kind(n) == Some(NodeKind::Board) && !self.anothers(n);
        if (again && !own) || self.purged(&n.to_text()) {
            return Err(CoreError::Refused(
                "taken",
                format!("id {} is not free", n.to_text()),
            ));
        }
        let mut alone = archive::import(from, MemoryStore::default(), false)?;
        let board = alone.only_board()?;
        let c = alone.carried(board)?;
        if again {
            self.catch_up(n, &c)?;
        } else {
            self.put_board(n, &c)?;
        }
        Ok(Taken {
            id: n.to_text(),
            again,
        })
    }

    /// The board of an archive made for one: it lies in the root, and nothing
    /// else lives there or anywhere (05 §17 rule 8). Any other archive would
    /// lose the rest without a word.
    fn only_board(&self) -> Result<NodeId> {
        let mut living = Vec::new();
        for shard in self.index_shards() {
            if let LoroValue::Map(kinds) = shard.get_map("kind").get_value() {
                living.extend(kinds.keys().filter_map(|id| NodeId::parse(id).ok()));
            }
        }
        living.retain(|&n| n != self.root && self.alive(n));
        match living[..] {
            [n] if self.kind(n) == Some(NodeKind::Board) && self.placed(self.root, n) => Ok(n),
            _ => Err(CoreError::Refused(
                "not-a-board",
                "the archive does not hold one board and nothing else".to_owned(),
            )),
        }
    }

    /// All that goes with board `n`. A value the model does not take — an
    /// archive may be anyone's work — is left behind.
    fn carried(&mut self, n: NodeId) -> Result<Carried> {
        let id = n.to_text();
        let a = self.attrs(n);
        let own = a.icon.as_deref().and_then(uploaded_icon);
        let picture = match own {
            Some(sha) => self
                .store
                .asset(sha)?
                .filter(|bytes| super::sha256(bytes) == sha),
            None => None,
        };
        let icon = a
            .icon
            .filter(|icon| picture.is_some() || is_icon_preset(icon));
        let mut size = None;
        if let Some(net) = self.primary_of(n).filter(|&net| self.seen(net)) {
            let doc = format!("net/{}", net.to_text());
            self.ensure_doc(&doc)?;
            size = read(&self.docs[&doc], "size", &id)
                .and_then(|v| v.as_str().map(str::to_owned))
                .filter(|s| SIZES.contains(&s.as_str()));
        }
        Ok(Carried {
            name: self.name(n),
            size,
            color: a.color.filter(|c| (0..COLORS).contains(c)),
            icon,
            picture,
            flags: a.flags,
            tags: self.set_of(n, "tags"),
            aliases: self.set_of(n, "aliases"),
            props: self.props(n),
            drawing: self.drawing_of(&id)?,
        })
    }

    /// `c` as board `n`, a node that is not there yet: to the right of what
    /// lies in the root (05 §17 rule 2).
    fn put_board(&mut self, n: NodeId, c: &Carried) -> Result<()> {
        let (id, net) = (n.to_text(), self.root());
        let drawing = format!("content/{id}");
        self.ensure_doc(&format!("net/{net}"))?;
        self.ensure_doc(&drawing)?;
        let (x, y) = self.free_spot();
        let mut plan = self.plan(&[
            Op::CreateNode {
                id: Some(id.clone()),
                kind: NodeKind::Board,
                name: c.name.clone(),
                net: net.clone(),
                x,
                y,
            },
            Op::SetSize {
                id: id.clone(),
                net,
                size: c.size.clone(),
            },
        ])?;
        plan.extend(self.fields_of(n, c));
        self.permits(&plan)?;
        if let Some(picture) = &c.picture {
            self.put_asset(picture)?;
        }
        let step = self.write(ChangesetOrigin::User, brought(c), |tx| {
            for (doc, map, key, value) in plan {
                tx.set(&doc, &map, &key, value)?;
            }
            tx.bring(&drawing, &c.drawing)
        })?;
        // The drawing is their work, not only the node: nobody else's
        // «Откатить» takes it away (05 §16 rule 11).
        self.live.wrote_in(&id);
        self.stepped(n, step)
    }

    /// Board `n` came with the same transfer before: what was changed since
    /// is added, and with nothing changed nothing is written (05 §17 rule 3).
    /// Its lock came with it, and does not stand in the way.
    fn catch_up(&mut self, n: NodeId, c: &Carried) -> Result<()> {
        let mut plan = self.fields_of(n, c);
        plan.retain(|(doc, map, key, value)| {
            self.docs.get(doc).and_then(|d| read(d, map, key)) != *value
        });
        self.permits(&plan)?;
        self.writes_in(n)?;
        if let Some(picture) = &c.picture {
            self.put_asset(picture)?;
        }
        let drawing = format!("content/{}", n.to_text());
        if self.push_into(&drawing, n, &c.drawing)? {
            self.note_edit(&drawing);
            self.relink(&BTreeSet::from([n]))?;
        }
        if plan.is_empty() {
            return Ok(());
        }
        let step = self.write(ChangesetOrigin::User, brought(c), |tx| {
            for (doc, map, key, value) in plan {
                tx.set(&doc, &map, &key, value)?;
            }
            Ok(())
        })?;
        self.stepped(n, step)
    }

    /// The writes are the call's person's to make (11 §5).
    fn permits(&self, plan: &Writes) -> Result<()> {
        self.permitted(
            plan.iter()
                .map(|(doc, map, key, _)| (doc.as_str(), map.as_str(), key.as_str())),
        )
    }

    /// A step of undo, and the links that follow it: the board's own text and
    /// the ghosts its name answers (05 §17 rule 7).
    fn stepped(&mut self, n: NodeId, step: Changeset) -> Result<()> {
        self.step(step.clone());
        self.links_after(&step, true)?;
        self.relink(&BTreeSet::from([n]))?;
        Ok(())
    }

    /// The fields of its own that `c` gives board `n`, and `None` for those it
    /// has not: written where they differ.
    fn fields_of(&self, n: NodeId, c: &Carried) -> Writes {
        let (index, id) = (self.index_doc(n), n.to_text());
        let mut out: Writes = Vec::new();
        let mut put = |map: &str, key: String, value: Option<Val>| {
            out.push((index.clone(), map.to_owned(), key, value));
        };
        put("name", id.clone(), Some(Val::str(c.name.trim())));
        put("color", id.clone(), c.color.map(Val::Int));
        put("attr", format!("{id}|icon"), c.icon.clone().map(Val::str));
        for flag in Flag::ALL {
            let on = c.flags.contains(&flag).then_some(Val::Int(1));
            put("flag", format!("{id}|{}", flag.as_str()), on);
        }
        for (what, list) in [("tags", &c.tags), ("aliases", &c.aliases)] {
            for gone in self.set_of(n, what).iter().filter(|v| !list.contains(v)) {
                put("set", format!("{id}|{what}|{gone}"), None);
            }
            for v in list {
                put("set", format!("{id}|{what}|{v}"), Some(Val::Int(1)));
            }
        }
        for gone in self.props(n) {
            if !c.props.iter().any(|p| p.key == gone.key) {
                put("prop", format!("{id}|{}", gone.key), None);
            }
        }
        for p in &c.props {
            put("prop", format!("{id}|{}", p.key), Some(p.value.clone()));
        }
        out
    }

    /// To the right of the last bubble in the root the person sees: what they
    /// do not see leaves no trace, not even a gap (05 §16 rule 2).
    fn free_spot(&self) -> (f64, f64) {
        let Some(net) = self.docs.get(&format!("net/{}", self.root())) else {
            return (0.0, 0.0);
        };
        let at = |n: &NodeId| match read(net, "pos", &n.to_text()) {
            Some(Val::List(p)) => Some((p.first()?.as_f64()?, p.get(1)?.as_f64()?)),
            _ => None,
        };
        self.children()
            .get(&self.root)
            .into_iter()
            .flatten()
            .filter(|&&n| self.seen(n))
            .filter_map(at)
            .max_by(|a, b| a.0.total_cmp(&b.0))
            .map_or((0.0, 0.0), |(x, y)| (x + STEP, y))
    }
}

/// «Принести доску «…»»: the step's name in the undo and the journal.
fn brought(c: &Carried) -> Label {
    let mut label = Label::new("core.change.board");
    label
        .params
        .insert("name".into(), c.name.trim().to_owned().into());
    label
}
