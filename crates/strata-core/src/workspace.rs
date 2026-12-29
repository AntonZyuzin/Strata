//! A workspace: its documents (10 §2), the domain operations on them
//! (10 §4), the changeset journal and undo (05 §11), the view of a network
//! for the canvas (10 §7.3).
//!
//! Documents follow 10 §2.3–2.4: the index shards hold node fields,
//! placements and outgoing wires as maps keyed by node, placement or wire;
//! a network's document holds positions. The core is the only writer: an
//! operation checks the invariants of 05 §14 on the state it holds, writes
//! every touched key, records its value before and after, and commits the
//! updates of every touched document with the changeset at once (10 §3.3).
//!
//! Content documents (`content/<id>`, 10 §2.4) are edited in the UI's own
//! Loro document and pushed here as updates (15 §3.4); the core stores them
//! and turns a note's `[[links]]` into its text wires.

use crate::changeset::{Changeset, KeyWrite, Label, RevertReport, TextEdit};
use crate::ops::{Background, Op, WireStyle};
use crate::store::{Store, StoreError, StoredDoc};
use crate::value::Val;
use loro::{ExportMode, LoroDoc, LoroValue, ValueOrContainer, VersionVector};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use strata_model::{
    ChangesetId, ChangesetOrigin, EdgeKey, Flag, NodeId, NodeKind, PAUSE_BIT, PlacementKey,
    WorkspaceId, now_ms, shard_of,
};

mod dots;
mod import;
mod importing;
mod journal;
mod links;
mod paths;
mod places;
mod purge;
mod reconcile;
mod refs;
mod session;
mod sight;
mod structure;
mod transfer;

pub use dots::ViewDot;
#[cfg(test)]
pub(crate) use import::TEST_BATCH;
pub use import::{ImportCounts, ImportItem, ImportOptions, ImportReport};
pub use importing::{ImportBatch, ImportProgress, ImportShadow, PlannedImport, ReadyBatch};
pub use journal::{Journal, JournalEntry, JournalKind, JournalRef, UNDO_DEPTH};
pub use links::{LinkTarget, LinkTargets};
pub use paths::{PathHit, PathMissing, PathText, Resolved, escape_segment, parse_path, path_text};
pub use purge::TRASH_DAYS;
pub use reconcile::Reconciled;
pub use session::{Changes, Session};
pub use sight::{Noticed, OWNED, OwnedNode, Role, Sight};
pub use transfer::{BoardFacts, Taken};

/// Version of the documents' layout (10 §13).
pub const SCHEMA: i64 = 1;
/// The tree of a list's items in its content document (10 §2.4).
pub const LIST_ITEMS: &str = "items";

/// Statuses of a workspace (05 §6.1), in their order; the last two are final.
/// «Приостановлено» stands beside the flow, after «В работе» (ADR-0014).
pub const STATUSES: [&str; 7] = [
    "inbox",
    "todo",
    "doing",
    PAUSED,
    "review",
    "done",
    "cancelled",
];
/// «Приостановлено» (ADR-0014): not final; out of roll-ups and their
/// checklist as the flag «Пауза» was, a project with all inside it.
pub const PAUSED: &str = "paused";
/// Priorities (05 §6.1).
pub const PRIORITIES: [&str; 4] = ["low", "medium", "high", "urgent"];
/// Colours of the people palette (07 §2.2, ☑ Q-05-8).
pub const COLORS: i64 = 8;

/// A final status: the node is finished (05 §6.3).
pub fn is_final(status: &str) -> bool {
    status == "done" || status == "cancelled"
}

/// `YYYY-MM-DD`, a real day.
fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let num = |r: std::ops::Range<usize>| s.get(r).and_then(|x| x.parse::<u32>().ok());
    match (num(0..4), num(5..7), num(8..10)) {
        (Some(y), Some(m), Some(d)) if (1..=12).contains(&m) && d >= 1 => {
            let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
            let days = [
                31,
                if leap { 29 } else { 28 },
                31,
                30,
                31,
                30,
                31,
                31,
                30,
                31,
                30,
                31,
            ];
            d <= days[(m - 1) as usize]
        }
        _ => false,
    }
}

/// A start or a deadline (05 §6.1): a day, `YYYY-MM-DD`, or a day and a time
/// of the viewer's clock, `YYYY-MM-DDTHH:MM` — as Obsidian writes a datetime.
fn is_when(s: &str) -> bool {
    match s.split_once('T') {
        None => is_date(s),
        Some((day, time)) => {
            let b = time.as_bytes();
            let num = |r: std::ops::Range<usize>| time.get(r).and_then(|x| x.parse::<u32>().ok());
            is_date(day)
                && b.len() == 5
                && b[2] == b':'
                && num(0..2).is_some_and(|h| h < 24)
                && num(3..5).is_some_and(|m| m < 60)
        }
    }
}

/// A file type such as `image/png`: two parts, no spaces, not too long.
fn is_mime(s: &str) -> bool {
    s.len() <= 127
        && s.split_once('/')
            .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty())
        && !s.chars().any(char::is_whitespace)
}

/// A link with a scheme (`https://…`, `mailto:…`), no spaces; one that would
/// run in whoever opens it (`javascript:`, `data:`) is none.
fn is_url(s: &str) -> bool {
    s.len() <= 2048
        && s.split_once(':').is_some_and(|(scheme, rest)| {
            !rest.is_empty()
                && scheme
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_alphabetic())
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
                && !["javascript", "data", "vbscript", "blob"]
                    .iter()
                    .any(|s| scheme.eq_ignore_ascii_case(s))
        })
        && !s.chars().any(char::is_whitespace)
}

/// The name a link asset gets with its link (13 §3.9): the host, the link
/// itself, or none — a name the user has not given it.
fn auto_name(name: &str, url: &str) -> bool {
    let name = name.trim();
    if name.is_empty() || name == url.trim() {
        return true;
    }
    // The host: after the scheme's `//`, up to the first `/`, `?`, `#` or `:`.
    let host = url
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(url)
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
    // An IPv6 host keeps its brackets, as the browser's `URL.hostname` does.
    let host = match host.find(']') {
        Some(end) if host.starts_with('[') => &host[..=end],
        _ => host.split(':').next().unwrap_or(""),
    };
    !host.is_empty() && name.eq_ignore_ascii_case(host)
}

/// An icon's name, `filetype-image` and the like (07 §6.1).
fn is_icon_name(s: &str) -> bool {
    (1..=40).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

/// An icon preset (05 §4.1 `IconRef`, 07 §6.3): `game-icons/<author>/<id>`.
/// The core keeps the reference, the Chrome knows the pictures: one it lacks
/// shows the kind's icon.
fn is_icon_preset(s: &str) -> bool {
    s.strip_prefix("game-icons/")
        .and_then(|rest| rest.split_once('/'))
        .is_some_and(|(author, id)| is_icon_name(author) && is_icon_name(id))
}

/// An asset's id: the SHA-256 of its bytes, in hex (10 §3.2).
fn is_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())
}

/// An asset's id of its bytes.
fn sha256(bytes: &[u8]) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The stylization modes of 07 §6.5.
const ICON_STYLES: [&str; 5] = ["engraving", "pixel", "silhouette", "photo", "as-is"];

/// One's own icon (05 §4.1 `IconRef`, 07 §6.4–6.6), one spelling per style:
/// `asset/<sha256>/<mode>[/t<threshold>][/a][/i]` — the original, the mode,
/// the threshold 0–255 when set by hand (none — Otsu's), `a` when only the
/// transparent is background (no flood from the corners), `i` when inverted.
/// The mask is a derivative, rebuilt from them (05 §12). The original's
/// SHA-256, when the value reads so.
fn uploaded_icon(s: &str) -> Option<&str> {
    let mut parts = s.strip_prefix("asset/")?.split('/');
    let sha = parts.next().filter(|sha| is_sha256(sha))?;
    if !ICON_STYLES.contains(&parts.next()?) {
        return None;
    }
    let mut next = parts.next();
    if let Some(t) = next.and_then(|p| p.strip_prefix('t')) {
        let digits = !t.is_empty() && t.bytes().all(|c| c.is_ascii_digit());
        if !digits || (t.len() > 1 && t.starts_with('0')) || t.parse::<u8>().is_err() {
            return None;
        }
        next = parts.next();
    }
    for flag in ["a", "i"] {
        if next == Some(flag) {
            next = parts.next();
        }
    }
    next.is_none().then_some(sha)
}

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("document engine: {0}")]
    Engine(String),
    /// The operation breaks the model's rules; nothing was written.
    #[error("{0}")]
    Invalid(String),
    /// A revert from the journal that would break a rule of 05 §14: a later
    /// change stands on what it takes away (10 §9.3); nothing was written.
    #[error("later changes stand on this one: {0}")]
    Depends(String),
    /// The step is not this person's to make (05 §16, 11 §5); nothing was written.
    #[error("not yours to change (11 §5)")]
    Forbidden,
    /// A folder refused as the second place for copies (10 §3.5): its code
    /// — `place-folder`, `place-workspace`, `place-inside`, `place-write`
    /// — and why; nothing was chosen.
    #[error("{1}")]
    Place(&'static str, String),
    /// Refused for a reason with a code of its own: `gone` — the node is not
    /// there, in the trash or closed to who asks, all three told alike
    /// (05 §16 rule 2); `not-archive`, `newer-archive`, `too-large` — an
    /// archive that is not taken in (10 §3.5); nothing was written.
    #[error("{1}")]
    Refused(&'static str, String),
}

impl CoreError {
    /// What the interface words in its own way: `locked` — the folder is
    /// open in another process (10 §3.6); `damaged` — a copy that cannot be
    /// restored (§3.5); `corrupt` — the workspace's own store is damaged
    /// (NFR-76); `depends` — later changes stand on the changeset a revert
    /// would take back (§9.3); `forbidden` — the person's role does not let
    /// them (11 §5); `place-…` — a folder refused as the second place for
    /// copies (§3.5).
    pub fn code(&self) -> Option<&'static str> {
        match self {
            CoreError::Store(StoreError::Locked(_)) => Some("locked"),
            CoreError::Store(StoreError::Damaged(_)) => Some("damaged"),
            CoreError::Store(StoreError::Corrupt(_)) => Some("corrupt"),
            CoreError::Depends(_) => Some("depends"),
            CoreError::Forbidden => Some("forbidden"),
            CoreError::Place(code, _) | CoreError::Refused(code, _) => Some(code),
            _ => None,
        }
    }
}

pub type Result<T> = std::result::Result<T, CoreError>;

fn engine(e: impl std::fmt::Display) -> CoreError {
    CoreError::Engine(e.to_string())
}

fn invalid(msg: impl Into<String>) -> CoreError {
    CoreError::Invalid(msg.into())
}

/// The node is not there for who asks: gone, in the trash or closed to them.
fn gone(id: impl std::fmt::Display) -> CoreError {
    CoreError::Refused(
        "gone",
        format!("node {id} does not exist or is in the trash"),
    )
}

/// The fields a node carries besides its name (05 §6.1), as the canvas and
/// the properties panel read them.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Attrs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deadline: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub assignees: Vec<String>,
    /// An asset's file: its SHA-256 (05 §4.4, 10 §11).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset: Option<String>,
    /// An asset file's type, `image/png` and the like.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    /// An asset's link instead of a file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// An asset's icon chosen by hand (07 §6.1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// A link asset's preview picture, its SHA-256 (05 §4.4, ✅ Q-13-16).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    /// Its flags (05 §7).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub flags: Vec<Flag>,
}

/// A roll-up (05 §6.4, ☑ Q-05-2, ADR-0010): over the tasks inside a folder
/// or project at any depth and their subtasks by wires, or a task's subtasks
/// by wires — each once; the finished of all, and the nearest open deadline.
/// A list's is over its items: the ticked of all, no deadline.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Fold {
    pub done: u32,
    pub total: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nearest: Option<String>,
}

/// A node as the canvas draws it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ViewNode {
    pub id: String,
    pub kind: NodeKind,
    pub name: String,
    pub x: f64,
    pub y: f64,
    #[serde(flatten)]
    pub attrs: Attrs,
    /// For folders, projects and tasks: the roll-up of their tasks; for a
    /// list, of its items.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fold: Option<Fold>,
    /// Its wires whose other end is not placed in this network: «↗N» (05 §8.3).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub external: u32,
    /// This placement is not its primary one: an appearance (05 §5).
    #[serde(default, skip_serializing_if = "is_false")]
    pub appearance: bool,
    /// The networks it is placed in, this one among them: «×N» (06 §12.2).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub places: u32,
    /// Its bubble's size here, set by hand (06 §4.2); none — by the rules.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<String>,
}

/// Bubble sizes a placement may be given by hand (06 §4.2: S 32 · M 48 · L 72 · XL 108).
const SIZES: [&str; 4] = ["s", "m", "l", "xl"];

/// A node to copy and where its copy goes (06 §12.1).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CopyAt {
    pub id: String,
    pub x: f64,
    pub y: f64,
    /// The size its bubble has by hand where it was copied (06 §4.2): the
    /// copy keeps it, as it keeps the node's colour and icon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<String>,
    /// The id the copy takes: the canvas's own for an `Alt`+drag copy, which
    /// it moves before the core answers. None — a new one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy: Option<String>,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// What a step to the trash would take (05 §5, 06 §12.3), for its dialog:
/// the nodes that go, those asked for among them, and the nodes that stay
/// elsewhere with the path of the network they stay in.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TrashPreview {
    pub trashed: Vec<Linked>,
    pub staying: Vec<Staying>,
    /// Wires between live nodes that hide with them (05 §14 rule 6): «Нода
    /// и 7 её нитей» of 06 §12.3. Ghosts are not counted.
    #[serde(default)]
    pub wires: u32,
}

/// Whether a network may take nodes (05 §5), asked before a gesture lands:
/// those it may not hold — itself or a network it lies in (rule 4) — and
/// those placed in it already (rule 3: «Перенести» merges them there,
/// «Разместить здесь» is refused).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Placeable {
    pub cycle: Vec<String>,
    pub here: Vec<String>,
}

/// A node inside a network going to the trash that is placed elsewhere too.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Staying {
    #[serde(flatten)]
    pub node: Linked,
    /// From the root to the network that will be its primary.
    pub path: Vec<(String, String)>,
}

/// One placement of a node, for «Где размещена» (06 §12.2).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub net: String,
    /// From the root to that network, both included: `[id, name]`.
    pub path: Vec<(String, String)>,
    pub primary: bool,
}

/// A wire of «↗N» (05 §8.3, 06 §14): its other end, not placed in the
/// network, which way it goes and where it comes from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ExternalWire {
    /// The node at the other end.
    pub id: String,
    pub name: String,
    pub kind: NodeKind,
    /// The wire comes into the node: `id → node`.
    pub incoming: bool,
    /// It comes (also) from a `[[link]]` in text.
    pub text: bool,
    /// It was drawn by hand or imported.
    pub manual: bool,
    /// From the root to the other end's primary network: `[id, name]`.
    pub path: Vec<(String, String)>,
}

/// A roll-up wire (05 §8.3, 06 §13.3): wires between nodes inside a network
/// placed here and the nodes outside it, drawn between the bubbles placed
/// here with their count, both ways together. Only a view: no such wire is
/// in the data.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ViewRollup {
    /// The two bubbles, `a < b`.
    pub a: String,
    pub b: String,
    pub count: u32,
}

/// A row of the checklist preview in a task's or project's panel (05 §4.3):
/// a task or project with its subtasks, a folder with the tasks inside.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TaskRow {
    pub id: String,
    pub kind: NodeKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deadline: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rows: Vec<TaskRow>,
}

/// A node at the other end of a wire, for the properties panel.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Linked {
    pub id: String,
    pub kind: NodeKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// An asset's file, type, link and icon: its icon in the panel (07 §6.1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

/// One node with everything the properties panel shows (06, «P»).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NodeDetails {
    pub id: String,
    pub kind: NodeKind,
    pub name: String,
    #[serde(flatten)]
    pub attrs: Attrs,
    /// The network of its primary placement (05 §5).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// Wires in: from a task, it is that task's subtask or material (05 §4.3).
    pub inputs: Vec<Linked>,
    /// Wires out: a task's subtasks and materials.
    pub outputs: Vec<Linked>,
    /// For folders and projects: the nodes inside.
    pub children: Vec<Linked>,
    /// For tasks and projects: the checklist preview of the hierarchy (05 §4.3).
    pub subtasks: Vec<TaskRow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fold: Option<Fold>,
    /// Where it is placed (05 §5): the primary first, then the oldest.
    #[serde(default)]
    pub places: Vec<Place>,
    /// Tags (05 §6.1), as first written; from a vault's `tags` (13 §2.4).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    /// Other names (05 §6.1), a vault's `aliases` (13 §2.4).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    /// User attributes (05 §6.2): a vault's other properties (13 §2.3), by key.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub props: Vec<Prop>,
}

/// A user attribute (05 §6.2) and its value.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Prop {
    pub key: String,
    pub value: Val,
}

/// A wire's ends, for the 3D view's whole space (08 §10).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireEnds {
    pub from: String,
    pub to: String,
}

/// A node in the «Слои» panel: every live node under its primary network.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TreeItem {
    pub id: String,
    pub name: String,
    pub kind: NodeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// A task's or project's deadline: its state's dot in «Ноды» (07 §4.6, Q-07-22).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deadline: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// An asset's file, type, link and icon: its icon in the tree (07 §6.1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Its colour (05 §4.1): the rim of its bubble, the frame of its icon in
    /// «Ноды» (owner 2026-11-15: the panel's icons were not tied to the canvas).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<i64>,
    /// Its flags (05 §7): templates are offered in the Tab menu.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub flags: Vec<Flag>,
    /// The networks it also appears in, its primary aside, the oldest
    /// placement first (05 §5): the path bar's `▾` lists a network under
    /// each network it lies in (09 §4.3).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub appears: Vec<String>,
}

/// A person of the workspace (05 §10).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Person {
    pub id: String,
    pub name: String,
    pub color: i64,
}

/// A wire between two nodes of the network.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ViewEdge {
    pub from: String,
    pub to: String,
    /// It comes (also) from a `[[link]]` in text.
    pub text: bool,
    /// It was drawn by hand or imported.
    pub manual: bool,
    /// The dots it goes through in this network, in order (05 §9.2).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dots: Vec<String>,
}

/// A ghost (05 §8.5): the wire of a note's `[[X]]` to no node.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ViewGhost {
    /// The wire's key, `h(from ‖ "?" ‖ linkKey(X))` (10 §2.5).
    pub edge: String,
    pub from: String,
    /// `X` as the text spells it.
    pub name: String,
}

/// One network for the canvas (10 §7.3): its nodes, the wires between them,
/// the way from the root.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NetworkView {
    pub net: String,
    pub name: String,
    /// From the root to this network, both included: `[id, name]`.
    pub path: Vec<(String, String)>,
    pub nodes: Vec<ViewNode>,
    pub edges: Vec<ViewEdge>,
    /// `[[Links]]` of the notes here to no node (05 §8.5).
    #[serde(default)]
    pub ghosts: Vec<ViewGhost>,
    /// Roll-up wires to and from the networks placed here (06 §13.3).
    #[serde(default)]
    pub rollups: Vec<ViewRollup>,
    /// The dots of the network's wires (05 §9.2, 06 §6.6): those a wire
    /// shown here goes through, and the pinned ones.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dots: Vec<ViewDot>,
    /// The network's wire style (05 §9.2); none — Bézier.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wire_style: Option<WireStyle>,
    /// The network's own background (05 §9.2, 07 §7.4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<Background>,
    /// The workspace's, the root's, which a network without its own shows;
    /// none on the root itself, and none set — «Туман».
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_background: Option<Background>,
    /// The kinds' icons of the workspace (05 §3 `kindIcons`, §4.1): kind →
    /// the icon its nodes without their own show.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub kind_icons: BTreeMap<String, String>,
}

/// A node in the trash.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TrashItem {
    pub id: String,
    pub kind: NodeKind,
    pub name: String,
    pub trashed_at: i64,
    /// The changeset that put it there: nodes trashed together come back together.
    pub batch: String,
}

/// The undo and redo steps the UI shows.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct History {
    pub undo: Option<Label>,
    pub redo: Option<Label>,
}

pub struct Workspace<S: Store> {
    store: S,
    docs: HashMap<String, LoroDoc>,
    k: u32,
    id: String,
    root: NodeId,
    clock: fn() -> i64,
    undo: Vec<Changeset>,
    redo: Vec<Changeset>,
    /// Content documents the core itself changed — the links rewritten after
    /// a rename (13 §6.5) — by a growing number, for open editors to read
    /// them again (15 §3.4). The last `EDITS_KEPT` only.
    edits: Vec<(u64, String)>,
    edit_seq: u64,
    /// The import being written batch by batch (13 §3.3): until it ends the
    /// workspace takes no other change, so the import stays one changeset.
    job: Option<Box<importing::Job>>,
    /// A long task's changeset the app left in progress (10 §3.3, NFR-71):
    /// it waits for «Откатить» or «Оставить».
    interrupted: Option<Changeset>,
    /// The call under way, where several people write (ADR-0018).
    live: session::Live,
    /// Nodes closed to someone in the workspace, each with its owner (05 §16):
    /// their names stay out of texts others read. Empty on a device.
    closed: HashMap<NodeId, String>,
}

/// Edits of content documents kept for editors to catch up with.
const EDITS_KEPT: usize = 256;

/// What the core changed in content documents since an editor last asked.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Edited {
    /// The number to ask with next time.
    pub seq: u64,
    /// The documents; none when the question is older than what is kept:
    /// every open document is to be read again.
    pub docs: Option<Vec<String>>,
}

impl<S: Store> std::fmt::Debug for Workspace<S> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Workspace")
            .field("id", &self.id)
            .field("root", &self.root.to_text())
            .field("k", &self.k)
            .finish_non_exhaustive()
    }
}

/// Key writes planned before a changeset: document, map, key, the new value.
type Writes = Vec<(String, String, String, Option<Val>)>;

/// The writes of one operation in progress.
struct Tx<'a> {
    docs: &'a mut HashMap<String, LoroDoc>,
    before: HashMap<String, VersionVector>,
    writes: Vec<KeyWrite>,
    texts: Vec<TextEdit>,
}

fn read(doc: &LoroDoc, map: &str, key: &str) -> Option<Val> {
    match doc.get_map(map).get(key)? {
        ValueOrContainer::Value(v) => Val::from_loro(&v),
        ValueOrContainer::Container(_) => None,
    }
}

/// A background as a network's document keeps it (05 §3, 07 §7.1).
fn background_val(b: &Background) -> Val {
    Val::map([
        ("source", Val::str(b.source.clone())),
        ("blur", Val::Float(b.blur)),
        ("desaturate", Val::Float(b.desaturate)),
        ("maxL", Val::Float(b.max_l)),
        ("vignette", Val::Float(b.vignette)),
        ("grain", Val::Float(b.grain)),
        ("fog", Val::Float(b.fog)),
        ("animated", Val::Bool(b.animated)),
        ("dots", Val::Float(b.dots)),
    ])
}

/// [`background_val`] read back; a value it cannot read is no background.
fn background_of(v: &Val) -> Option<Background> {
    let mut b = Background::preset("fog");
    b.source = v.get("source")?.as_str()?.to_owned();
    let num = |key: &str, fallback: f64| v.get(key).and_then(Val::as_f64).unwrap_or(fallback);
    b.blur = num("blur", b.blur);
    b.desaturate = num("desaturate", b.desaturate);
    b.max_l = num("maxL", b.max_l);
    b.vignette = num("vignette", b.vignette);
    b.grain = num("grain", b.grain);
    b.fog = num("fog", b.fog);
    b.animated = matches!(v.get("animated"), Some(Val::Bool(true)));
    // Kept before the dots (07 §7.2): the default ones.
    b.dots = num("dots", b.dots);
    Some(b)
}

impl Tx<'_> {
    /// Replaces `before` at byte `at` of a content document's text with
    /// `after`, as one of the operation's text edits; false — and nothing
    /// changes — when `before` is not there (someone edited it since).
    fn splice(&mut self, doc: &str, at: usize, before: &str, after: &str) -> Result<bool> {
        let d = self
            .docs
            .get(doc)
            .ok_or_else(|| engine(format!("document {doc} is not loaded")))?;
        let t = d.get_text("text");
        let text = t.to_string();
        if text.get(at..at + before.len()) != Some(before) {
            return Ok(false);
        }
        self.before
            .entry(doc.to_owned())
            .or_insert_with(|| d.oplog_vv());
        t.delete_utf8(at, before.len()).map_err(engine)?;
        t.insert_utf8(at, after).map_err(engine)?;
        self.texts.push(TextEdit {
            doc: doc.to_owned(),
            at,
            before: before.to_owned(),
            after: after.to_owned(),
        });
        Ok(true)
    }

    /// Takes another document's history into a content document: it is
    /// written with the changeset, all of it or none (05 §17 rule 2).
    fn bring(&mut self, doc: &str, history: &[u8]) -> Result<()> {
        let d = self
            .docs
            .get(doc)
            .ok_or_else(|| engine(format!("document {doc} is not loaded")))?;
        self.before
            .entry(doc.to_owned())
            .or_insert_with(|| d.oplog_vv());
        d.import(history).map_err(engine)?;
        Ok(())
    }

    fn set(&mut self, doc: &str, map: &str, key: &str, value: Option<Val>) -> Result<()> {
        let d = self
            .docs
            .get(doc)
            .ok_or_else(|| engine(format!("document {doc} is not loaded")))?;
        self.before
            .entry(doc.to_owned())
            .or_insert_with(|| d.oplog_vv());
        let before = read(d, map, key);
        if before == value {
            return Ok(());
        }
        let m = d.get_map(map);
        match &value {
            Some(v) => m.insert(key, LoroValue::from(v.clone())).map_err(engine)?,
            None => m.delete(key).map_err(engine)?,
        }
        self.writes.push(KeyWrite {
            doc: doc.to_owned(),
            map: map.to_owned(),
            key: key.to_owned(),
            before,
            after: value,
        });
        Ok(())
    }
}

impl<S: Store> Workspace<S> {
    /// A new workspace in an empty store: its manifest and the root network (05 §3).
    pub fn create(store: S, root_name: &str) -> Result<Self> {
        Self::create_as(store, &WorkspaceId::new(), root_name)
    }

    /// [`Self::create`] under an id someone has chosen already: a workspace
    /// made on a server with the board it is for (05 §17, ADR-0021 item 4).
    pub fn create_as(store: S, id: &WorkspaceId, root_name: &str) -> Result<Self> {
        let mut ws = Self {
            store,
            docs: HashMap::new(),
            k: 1,
            id: id.to_text(),
            root: NodeId::new(),
            clock: now_ms,
            undo: Vec::new(),
            redo: Vec::new(),
            edits: Vec::new(),
            edit_seq: 0,
            job: None,
            interrupted: None,
            live: session::Live::default(),
            closed: HashMap::new(),
        };
        for doc in ["manifest", "sys"] {
            ws.docs.insert(doc.to_owned(), LoroDoc::new());
        }
        ws.load_index()?;
        let root = ws.root.to_text();
        let ts = (ws.clock)();
        let id = ws.id.clone();
        let index = ws.index_doc(ws.root);
        ws.write(
            ChangesetOrigin::System,
            Label::new("core.change.create"),
            |tx| {
                tx.set("manifest", "ws", "id", Some(Val::str(id)))?;
                tx.set("manifest", "ws", "root", Some(Val::str(root.clone())))?;
                tx.set("sys", "sys", "schema", Some(Val::Int(SCHEMA)))?;
                tx.set("sys", "sys", "k", Some(Val::Int(1)))?;
                tx.set(&index, "kind", &root, Some(Val::str("network")))?;
                tx.set(&index, "name", &root, Some(Val::str(root_name)))?;
                tx.set(&index, "createdAt", &root, Some(Val::Int(ts)))?;
                Ok(())
            },
        )?;
        Ok(ws)
    }

    /// A workspace from its store.
    pub fn open(store: S) -> Result<Self> {
        let mut docs = HashMap::new();
        for doc in ["manifest", "sys"] {
            let d =
                load(&store, doc)?.ok_or_else(|| invalid(format!("no {doc}: not a workspace")))?;
            docs.insert(doc.to_owned(), d);
        }
        let id = read(&docs["manifest"], "ws", "id")
            .and_then(|v| v.as_str().map(str::to_owned))
            .ok_or_else(|| invalid("the manifest has no workspace id"))?;
        let root = read(&docs["manifest"], "ws", "root")
            .and_then(|v| v.as_str().map(str::to_owned))
            .ok_or_else(|| invalid("the manifest has no root network"))?;
        let raw_k = read(&docs["sys"], "sys", "k")
            .and_then(|v| v.as_i64())
            .unwrap_or(1);
        // Reject corrupt or malicious shard counts before allocating index docs (10 §2.2).
        const MAX_SHARDS: u32 = 4096;
        let k = u32::try_from(raw_k)
            .ok()
            .filter(|&k| (1..=MAX_SHARDS).contains(&k))
            .ok_or_else(|| invalid(format!("invalid shard count {raw_k}")))?;
        let mut ws = Self {
            store,
            docs,
            k,
            id,
            root: NodeId::parse(&root).map_err(|e| invalid(e.to_string()))?,
            clock: now_ms,
            undo: Vec::new(),
            redo: Vec::new(),
            edits: Vec::new(),
            edit_seq: 0,
            job: None,
            interrupted: None,
            live: session::Live::default(),
            closed: HashMap::new(),
        };
        ws.load_index()?;
        ws.interrupted = ws.store.unfinished()?.into_iter().next();
        Ok(ws)
    }

    /// A copy of the documents in memory with nothing behind it — a store
    /// in memory, no undo: an import is planned there off the workspace's
    /// lock and written here in batches (13 §3.3). Documents not loaded yet
    /// are read from the store first.
    pub(super) fn shadow(&mut self, docs: &[String]) -> Result<Workspace<crate::MemoryStore>> {
        for d in docs {
            self.ensure_doc(d)?;
        }
        let mut copies = HashMap::new();
        for (id, d) in &self.docs {
            if !id.starts_with("content/") {
                copies.insert(id.clone(), d.fork());
            }
        }
        Ok(Workspace {
            store: crate::MemoryStore::default(),
            docs: copies,
            k: self.k,
            id: self.id.clone(),
            root: self.root,
            clock: self.clock,
            undo: Vec::new(),
            redo: Vec::new(),
            edits: Vec::new(),
            edit_seq: 0,
            job: None,
            interrupted: None,
            live: session::Live::default(),
            closed: HashMap::new(),
        })
    }

    /// Changes wait while an import is being written (13 §3.3).
    fn writable(&self) -> Result<()> {
        if self.job.is_some() {
            return Err(invalid(
                "an import is being written: changes wait for its end",
            ));
        }
        Ok(())
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn root(&self) -> String {
        self.root.to_text()
    }

    /// The workspace's name: its root network's (05 §3).
    pub fn root_name(&self) -> String {
        self.name(self.root)
    }

    /// Every document of the workspace as a Loro snapshot, for an archive
    /// (10 §3.5); documents not in memory are read from the store.
    pub fn snapshots(&self) -> Result<Vec<(String, Vec<u8>)>> {
        self.documents(&ExportMode::Snapshot)
    }

    /// The same documents as their history alone, for a board on its way (05
    /// §17). A snapshot keeps the state beside the history, so every picture
    /// of a drawing twice; both are read alike.
    pub fn histories(&self) -> Result<Vec<(String, Vec<u8>)>> {
        self.documents(&ExportMode::all_updates())
    }

    fn documents(&self, mode: &ExportMode<'_>) -> Result<Vec<(String, Vec<u8>)>> {
        let mut out = Vec::new();
        for id in self.store.doc_ids()? {
            let bytes = match self.docs.get(&id) {
                Some(d) => d.export(mode.clone()).map_err(engine)?,
                None => match load(&self.store, &id)? {
                    Some(d) => d.export(mode.clone()).map_err(engine)?,
                    None => continue,
                },
            };
            out.push((id, bytes));
        }
        Ok(out)
    }

    /// A new workspace id for a copy (10 §3.6, «Сделать независимой»): the
    /// node ids stay, so links inside keep working.
    pub fn reidentify(&mut self) -> Result<String> {
        let id = WorkspaceId::new().to_text();
        let text = id.clone();
        self.write(
            ChangesetOrigin::System,
            Label::new("core.change.copy"),
            |tx| tx.set("manifest", "ws", "id", Some(Val::str(text))),
        )?;
        self.id = id.clone();
        Ok(id)
    }

    pub fn store(&self) -> &S {
        &self.store
    }

    /// The store's own settings — where its copies go (10 §3.5). Its data
    /// changes only through the workspace.
    pub fn store_mut(&mut self) -> &mut S {
        &mut self.store
    }

    /// The store back, to open the workspace again (tests, closing).
    pub fn into_store(self) -> S {
        self.store
    }

    /// A fixed clock for tests.
    pub fn set_clock(&mut self, clock: fn() -> i64) {
        self.clock = clock;
    }

    fn load_index(&mut self) -> Result<()> {
        for k in 0..self.k {
            let id = format!("index/0/{k}");
            let d = load(&self.store, &id)?.unwrap_or_default();
            self.docs.insert(id, d);
        }
        Ok(())
    }

    fn index_doc(&self, node: NodeId) -> String {
        format!("index/0/{}", shard_of(node, self.k))
    }

    fn index_shards(&self) -> impl Iterator<Item = &LoroDoc> {
        (0..self.k).filter_map(|k| self.docs.get(&format!("index/0/{k}")))
    }

    /// A network's document, loaded on first use (10 §6).
    fn ensure_doc(&mut self, doc: &str) -> Result<()> {
        if !self.docs.contains_key(doc) {
            let d = load(&self.store, doc)?.unwrap_or_default();
            self.docs.insert(doc.to_owned(), d);
        }
        Ok(())
    }

    fn field(&self, node: NodeId, map: &str) -> Option<Val> {
        read(self.docs.get(&self.index_doc(node))?, map, &node.to_text())
    }

    fn kind(&self, node: NodeId) -> Option<NodeKind> {
        structure::kind_of(self.field(node, "kind")?)
    }

    fn alive(&self, node: NodeId) -> bool {
        self.kind(node).is_some() && self.field(node, "trashedAt").is_none()
    }

    fn name(&self, node: NodeId) -> String {
        self.field(node, "name")
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default()
    }

    fn parse(&self, id: &str) -> Result<NodeId> {
        NodeId::parse(id).map_err(|e| invalid(format!("node id {id}: {e}")))
    }

    /// A live folder or project: a node with a canvas (05 §4.2).
    fn network(&self, id: &str) -> Result<NodeId> {
        let n = self.parse(id)?;
        if !self.kind(n).is_some_and(NodeKind::has_canvas) || !self.seen(n) {
            return Err(invalid(format!("{id} is not a live folder or project")));
        }
        Ok(n)
    }

    fn live(&self, id: &str) -> Result<NodeId> {
        let n = self.parse(id)?;
        if !self.seen(n) {
            return Err(gone(id));
        }
        Ok(n)
    }

    /// Networks above `net` by primary placements, up to the root (05 §9.3).
    fn ancestors(&self, net: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        let mut at = net;
        while let Some(parent) = self.primary_of(at) {
            if out.contains(&parent) || out.len() > 1000 {
                break;
            }
            out.push(parent);
            at = parent;
        }
        out
    }

    /// Runs `build` as one changeset and commits it; nothing is kept if it fails.
    fn write(
        &mut self,
        origin: ChangesetOrigin,
        label: Label,
        build: impl FnOnce(&mut Tx<'_>) -> Result<()>,
    ) -> Result<Changeset> {
        self.write_as(origin, label, None, build)
    }

    /// [`Self::write`] of a changeset that reverts changeset `reverts`
    /// (10 §9.1): the journal keeps who took what back.
    fn write_as(
        &mut self,
        origin: ChangesetOrigin,
        label: Label,
        reverts: Option<String>,
        build: impl FnOnce(&mut Tx<'_>) -> Result<()>,
    ) -> Result<Changeset> {
        self.writable()?;
        let mut tx = Tx {
            docs: &mut self.docs,
            before: HashMap::new(),
            writes: Vec::new(),
            texts: Vec::new(),
        };
        let built = build(&mut tx);
        let Tx {
            before,
            writes,
            texts,
            ..
        } = tx;
        self.finish((origin, label, reverts), before, (writes, texts), built)
    }

    /// The writes of an import in two passes, and back: the first goes into
    /// the documents in memory, for the second to see — the import finds the
    /// nodes its wires join by the rule of 13 §3.5 among the nodes it has
    /// just made. The second is only planned: nothing reads it here. A
    /// shadow plans so (13 §3.3); nothing reaches a store, and the batches
    /// read each key's value before as they write it.
    fn apply_two(
        &mut self,
        first: Writes,
        second: impl FnOnce(&Self) -> Result<Writes>,
    ) -> Result<Vec<KeyWrite>> {
        let mut tx = Tx {
            docs: &mut self.docs,
            before: HashMap::new(),
            writes: Vec::new(),
            texts: Vec::new(),
        };
        first
            .into_iter()
            .try_for_each(|(doc, map, key, value)| tx.set(&doc, &map, &key, value))?;
        let mut writes = tx.writes;
        writes.extend(
            second(self)?
                .into_iter()
                .map(|(doc, map, key, after)| KeyWrite {
                    doc,
                    map,
                    key,
                    before: None,
                    after,
                }),
        );
        Ok(writes)
    }

    /// Commits the writes of an operation as one changeset, or — when it
    /// failed — takes them back out of memory.
    fn finish(
        &mut self,
        (origin, label, reverts): (ChangesetOrigin, Label, Option<String>),
        before: HashMap<String, VersionVector>,
        (writes, texts): (Vec<KeyWrite>, Vec<TextEdit>),
        built: Result<()>,
    ) -> Result<Changeset> {
        if let Err(e) = built {
            // The documents in memory go back to the store's state (10 §3.3).
            for doc in before.keys() {
                let d = load(&self.store, doc)?.unwrap_or_default();
                self.docs.insert(doc.clone(), d);
            }
            return Err(e);
        }
        let writes = reconcile::one_a_key(writes);
        let changeset = Changeset {
            id: ChangesetId::new().to_text(),
            ts: (self.clock)(),
            origin,
            label,
            author: self.live.author(),
            reverts,
            writes,
            texts,
        };
        let mut updates = Vec::new();
        for (doc, vv) in &before {
            let d = &self.docs[doc];
            d.commit();
            let bytes = d.export(ExportMode::updates(vv)).map_err(engine)?;
            if !bytes.is_empty() {
                updates.push((doc.clone(), bytes));
            }
        }
        updates.sort();
        if let Err(e) = self.store.commit(&changeset, &updates) {
            for doc in before.keys() {
                let d = load(&self.store, doc)?.unwrap_or_default();
                self.docs.insert(doc.clone(), d);
            }
            return Err(e.into());
        }
        // Open editors read again what the core wrote into their texts (15 §3.4).
        let edited: BTreeSet<&str> = changeset.texts.iter().map(|e| e.doc.as_str()).collect();
        for doc in edited {
            self.note_edit(doc);
        }
        self.told(&changeset);
        Ok(changeset)
    }

    /// Applies the operations as one changeset, one step of undo.
    pub fn apply(&mut self, ops: &[Op], label: Label) -> Result<Changeset> {
        let changeset = self.commit_ops(ops, label)?;
        if !changeset.writes.is_empty() {
            self.step(changeset.clone());
        }
        self.links_after(&changeset, true)?;
        Ok(changeset)
    }

    /// Adds operations to the last step of undo, for a gesture that goes on
    /// after its first commit: naming a node right after creating it (06
    /// §5.5), the drop that ends a drag after a shake. The journal keeps
    /// their changeset apart; undo reverts both at once. `label` renames the
    /// step; with no operations only the label changes.
    pub fn amend(&mut self, ops: &[Op], label: Label) -> Result<Option<Changeset>> {
        let changeset = if ops.is_empty() {
            None
        } else {
            Some(self.commit_ops(ops, label.clone())?)
        };
        let written = changeset.as_ref().is_some_and(|c| !c.writes.is_empty());
        match self.undo.last_mut() {
            Some(last) => {
                if let Some(c) = &changeset {
                    last.writes.extend(c.writes.iter().cloned());
                    last.writes = reconcile::one_a_key(std::mem::take(&mut last.writes));
                }
                last.label = label;
            }
            None => {
                if let Some(c) = changeset.as_ref().filter(|_| written) {
                    self.push_undo(c.clone());
                }
            }
        }
        if written {
            self.redo.clear();
        }
        // The rest of a gesture names what it made (06 §5.5): no text named
        // it before, so nothing is rewritten.
        if let Some(c) = &changeset {
            self.links_after(c, false)?;
        }
        Ok(changeset)
    }

    /// Reverts the last step and forgets it: a gesture cancelled with Esc.
    pub fn cancel(&mut self) -> Result<Option<RevertReport>> {
        let Some(cs) = self.undo.pop() else {
            return Ok(None);
        };
        let (_, report) = self.take_step_back(&cs)?;
        Ok(Some(report))
    }

    /// Checks and writes the operations as one changeset, outside undo.
    fn commit_ops(&mut self, ops: &[Op], label: Label) -> Result<Changeset> {
        self.commit_ops_as(ChangesetOrigin::User, ops, label)
    }

    fn commit_ops_as(
        &mut self,
        origin: ChangesetOrigin,
        ops: &[Op],
        label: Label,
    ) -> Result<Changeset> {
        self.knows(ops)?;
        // Documents of the networks the operations touch, before the transaction.
        let canonical = |s: &str| {
            NodeId::parse(s)
                .map(|id| id.to_text())
                .unwrap_or_else(|_| s.to_owned())
        };
        for op in ops {
            match op {
                // Another's board a network leaves behind moves up (05 §16 rule 5).
                Op::Trash { ids } => self.ensure_homes(ids)?,
                Op::Unplace { id, .. } => self.ensure_homes(std::slice::from_ref(id))?,
                Op::SetKind {
                    id,
                    kind: NodeKind::Task,
                } => {
                    if let Ok(n) = self.parse(id) {
                        let home = self.primary_of(n).unwrap_or(self.root);
                        self.ensure_doc(&format!("net/{}", home.to_text()))?;
                    }
                }
                Op::CreateNode { net, .. }
                | Op::Move { net, .. }
                | Op::Place { net, .. }
                | Op::SetSize { net, .. }
                | Op::SetWireStyle { net, .. }
                | Op::SetBackground { net, .. }
                | Op::PutDot { net, .. }
                | Op::RemoveDot { net, .. }
                | Op::SetRoute { net, .. } => {
                    self.ensure_doc(&format!("net/{}", canonical(net)))?;
                }
                Op::Relocate { from, to, .. } => {
                    self.ensure_doc(&format!("net/{}", canonical(from)))?;
                    self.ensure_doc(&format!("net/{}", canonical(to)))?;
                }
                // A node whose networks are all gone comes back to the root (05 §11).
                Op::Restore { .. } => {
                    self.ensure_doc(&format!("net/{}", self.root.to_text()))?;
                }
                _ => {}
            }
        }
        let mut plan = self.plan(ops)?;
        self.follow_dots(&mut plan)?;
        self.permitted(
            plan.iter()
                .map(|(doc, map, key, _)| (doc.as_str(), map.as_str(), key.as_str())),
        )?;
        self.write(origin, label, |tx| {
            for (doc, map, key, value) in plan {
                tx.set(&doc, &map, &key, value)?;
            }
            Ok(())
        })
    }

    /// The documents of the networks another's boards would move to when
    /// `ids` go to the trash.
    fn ensure_homes(&mut self, ids: &[String]) -> Result<()> {
        if self.live.sight().is_none() {
            return Ok(());
        }
        let roots: Vec<NodeId> = ids.iter().filter_map(|id| self.live(id).ok()).collect();
        // What it cannot take is said by the plan.
        let Ok(c) = self.cascade(&roots) else {
            return Ok(());
        };
        for (_, home, _) in c.moved {
            self.ensure_doc(&format!("net/{}", home.to_text()))?;
        }
        Ok(())
    }

    /// The key writes of `ops`, checked against the model's rules first.
    fn plan(&self, ops: &[Op]) -> Result<Writes> {
        let ts = (self.clock)();
        let batch = ChangesetId::new().to_text();
        let mut out = Vec::new();
        let mut put = |doc: &str, map: &str, key: &str, v: Option<Val>| {
            out.push((doc.to_owned(), map.to_owned(), key.to_owned(), v));
        };
        // Nodes made earlier in this list count as existing for the ops after them.
        let mut made: HashMap<NodeId, NodeKind> = HashMap::new();
        // People added earlier in this list, for the next one's colour and
        // for the assignments after them.
        let mut people_added = 0i64;
        let mut people_made: HashSet<String> = HashSet::new();
        let exists =
            |n: NodeId, made: &HashMap<NodeId, NodeKind>| made.contains_key(&n) || self.alive(n);
        // Placements as the ops so far leave them (05 §5).
        let mut ov = places::Overlay::default();
        // Dots, routes and wires as the ops so far leave them (05 §9.2).
        let mut dov = dots::DotOverlay::default();
        let at_xy = |x: f64, y: f64| Some(Val::List(vec![Val::Float(x), Val::Float(y)]));
        for op in ops {
            match op {
                Op::CreateNode {
                    id,
                    kind,
                    name,
                    net,
                    x,
                    y,
                } => {
                    // A folder or project made earlier in this list takes nodes too.
                    let parent = match self.parse(net) {
                        Ok(p) if made.get(&p).is_some_and(|k| k.has_canvas()) => p,
                        _ => self.network(net)?,
                    };
                    let node = match id {
                        Some(id) => self.parse(id)?,
                        None => NodeId::new(),
                    };
                    if self.kind(node).is_some() || made.contains_key(&node) {
                        return Err(invalid(format!("node {} already exists", node.to_text())));
                    }
                    // An id gone for good is not made again (05 §14 rule 1, 10 §10.4).
                    if self.purged(&node.to_text()) {
                        return Err(invalid(format!("node {} was purged", node.to_text())));
                    }
                    made.insert(node, *kind);
                    let key = node.to_text();
                    let index = self.index_doc(node);
                    let kind_text = serde_json::to_value(kind)
                        .ok()
                        .and_then(|v| v.as_str().map(str::to_owned))
                        .unwrap_or_default();
                    let parent_key = parent.to_text();
                    put(&index, "kind", &key, Some(Val::str(kind_text)));
                    put(&index, "name", &key, Some(Val::str(name.trim())));
                    put(&index, "createdAt", &key, Some(Val::Int(ts)));
                    put(
                        &index,
                        "primaryNet",
                        &key,
                        Some(Val::str(parent_key.clone())),
                    );
                    put(
                        &index,
                        "placement",
                        &PlacementKey::new(parent, node).to_text(),
                        Some(Val::map([("at", Val::Int(ts))])),
                    );
                    put(&format!("net/{parent_key}"), "pos", &key, at_xy(*x, *y));
                    ov.placed.insert((parent, node), Some(ts));
                    ov.primary.insert(node, parent);
                    if kind.has_canvas() {
                        ov.made_in.insert(node, parent);
                    }
                }
                Op::Place { id, net, x, y } => {
                    let n = self.parse(id)?;
                    if !exists(n, &made) {
                        return Err(gone(id));
                    }
                    let target = match self.parse(net) {
                        Ok(p) if made.get(&p).is_some_and(|k| k.has_canvas()) => p,
                        _ => self.network(net)?,
                    };
                    if self.placed_now(&ov, target, n).is_some() {
                        return Err(invalid(format!(
                            "node {id} lies in {net} already (05 §5 rule 3)"
                        )));
                    }
                    self.may_hold(target, n, &ov, &made)?;
                    let target_key = target.to_text();
                    put(
                        &self.index_doc(n),
                        "placement",
                        &PlacementKey::new(target, n).to_text(),
                        Some(Val::map([("at", Val::Int(ts))])),
                    );
                    put(
                        &format!("net/{target_key}"),
                        "pos",
                        &n.to_text(),
                        at_xy(*x, *y),
                    );
                    // A new placement: its size by the rules, not one left from an old one.
                    put(&format!("net/{target_key}"), "size", &n.to_text(), None);
                    ov.placed.insert((target, n), Some(ts));
                }
                Op::Unplace { id, net } => {
                    let n = self.live(id)?;
                    let from = self.parse(net)?;
                    if self.placed_now(&ov, from, n).is_none() {
                        return Err(invalid(format!("node {id} is not placed in {net}")));
                    }
                    let was_primary = self.primary_now(&ov, n) == Some(from);
                    let rest: Vec<NodeId> = self
                        .places_now(&ov, n)
                        .into_iter()
                        .map(|(p, _)| p)
                        .filter(|&p| p != from)
                        .collect();
                    let index = self.index_doc(n);
                    let key = n.to_text();
                    match rest.first() {
                        // The last placement: the node goes to the trash from
                        // where it lies, and comes back there (05 §5).
                        None => {
                            let c = self.cascade(&[n])?;
                            self.put_cascade(&mut put, &c, ts, &batch);
                        }
                        Some(&oldest) => {
                            put(
                                &index,
                                "placement",
                                &PlacementKey::new(from, n).to_text(),
                                None,
                            );
                            ov.placed.insert((from, n), None);
                            if was_primary {
                                put(&index, "primaryNet", &key, Some(Val::str(oldest.to_text())));
                                ov.primary.insert(n, oldest);
                            }
                        }
                    }
                }
                Op::SetPrimary { id, net } => {
                    let n = self.live(id)?;
                    let p = self.parse(net)?;
                    if self.placed_now(&ov, p, n).is_none() {
                        return Err(invalid(format!("node {id} is not placed in {net}")));
                    }
                    put(
                        &self.index_doc(n),
                        "primaryNet",
                        &n.to_text(),
                        Some(Val::str(p.to_text())),
                    );
                    ov.primary.insert(n, p);
                }
                Op::Relocate { id, from, to, x, y } => {
                    let n = self.live(id)?;
                    let src = self.parse(from)?;
                    let Some(since) = self.placed_now(&ov, src, n) else {
                        return Err(invalid(format!("node {id} is not placed in {from}")));
                    };
                    let target = match self.parse(to) {
                        Ok(p) if made.get(&p).is_some_and(|k| k.has_canvas()) => p,
                        _ => self.network(to)?,
                    };
                    let src_key = src.to_text();
                    let target_key = target.to_text();
                    if target == src {
                        put(
                            &format!("net/{target_key}"),
                            "pos",
                            &n.to_text(),
                            at_xy(*x, *y),
                        );
                        continue;
                    }
                    self.may_hold(target, n, &ov, &made)?;
                    let was_primary = self.primary_now(&ov, n) == Some(src);
                    let there = self.placed_now(&ov, target, n).is_some();
                    let index = self.index_doc(n);
                    put(
                        &index,
                        "placement",
                        &PlacementKey::new(src, n).to_text(),
                        None,
                    );
                    ov.placed.insert((src, n), None);
                    // A size set by hand goes with the placement (06 §4.2).
                    let size = self
                        .docs
                        .get(&format!("net/{src_key}"))
                        .and_then(|d| read(d, "size", &n.to_text()));
                    if size.is_some() {
                        put(&format!("net/{src_key}"), "size", &n.to_text(), None);
                        if !there {
                            put(&format!("net/{target_key}"), "size", &n.to_text(), size);
                        }
                    }
                    // Already there (05 §5): the one there keeps its place.
                    if !there {
                        // The same placement, moved: it keeps its age (10 §8.5).
                        put(
                            &index,
                            "placement",
                            &PlacementKey::new(target, n).to_text(),
                            Some(Val::map([("at", Val::Int(since))])),
                        );
                        put(
                            &format!("net/{target_key}"),
                            "pos",
                            &n.to_text(),
                            at_xy(*x, *y),
                        );
                        ov.placed.insert((target, n), Some(since));
                    }
                    if was_primary {
                        put(
                            &index,
                            "primaryNet",
                            &n.to_text(),
                            Some(Val::str(target.to_text())),
                        );
                        ov.primary.insert(n, target);
                    }
                }
                Op::SetKind { id, kind } => {
                    let n = self.parse(id)?;
                    if !exists(n, &made) {
                        return Err(gone(id));
                    }
                    self.unlocked(n)?;
                    let from = made.get(&n).copied().or_else(|| self.kind(n));
                    let pair = matches!(
                        (from, *kind),
                        (Some(NodeKind::Task), NodeKind::Project)
                            | (Some(NodeKind::Project), NodeKind::Task)
                            | (Some(NodeKind::Network), NodeKind::Project)
                            | (Some(NodeKind::Project), NodeKind::Network)
                    );
                    if !pair || n == self.root {
                        return Err(invalid(
                            "a kind changes between task and project, folder and project only (05 §4.2)",
                        ));
                    }
                    if *kind == NodeKind::Task {
                        // Include placements added/removed earlier in this step, and treat
                        // another user's closed boards as invisible (lifting them to the
                        // parent network just like `Op::Trash`, 05 §16 rule 5).
                        let mut children_in: Vec<NodeId> = self
                            .children()
                            .remove(&n)
                            .unwrap_or_default()
                            .into_iter()
                            .filter(|&c| self.placed_now(&ov, n, c).is_some())
                            .collect();
                        for (&(net, child), at) in &ov.placed {
                            if net == n && at.is_some() && !children_in.contains(&child) {
                                children_in.push(child);
                            }
                        }
                        children_in.retain(|&c| self.alive(c) || made.contains_key(&c));
                        children_in.sort();
                        let mut hidden = Vec::new();
                        for c in children_in {
                            if self.seen(c) || made.contains_key(&c) {
                                return Err(invalid(
                                    "a project becomes a task only when nothing is inside it (05 §4.2)",
                                ));
                            }
                            hidden.push(c);
                        }
                        if !hidden.is_empty() {
                            let home = self.primary_now(&ov, n).unwrap_or(self.root);
                            let home_layout = format!("net/{}", home.to_text());
                            let at = self
                                .docs
                                .get(&home_layout)
                                .and_then(|d| read(d, "pos", &n.to_text()));
                            let axis = |k: usize| match &at {
                                Some(Val::List(xy)) => {
                                    xy.get(k).and_then(Val::as_f64).unwrap_or(0.0)
                                }
                                _ => 0.0,
                            };
                            let step = |k: usize| f64::from(u32::try_from(k).unwrap_or(0)) * 160.0;
                            let mut moved = 0usize;
                            for c in hidden {
                                let c_index = self.index_doc(c);
                                let c_key = c.to_text();
                                let was_primary = self.primary_now(&ov, c) == Some(n);
                                put(
                                    &c_index,
                                    "placement",
                                    &PlacementKey::new(n, c).to_text(),
                                    None,
                                );
                                ov.placed.insert((n, c), None);
                                let left = self
                                    .places_now(&ov, c)
                                    .into_iter()
                                    .find(|&(p, _)| self.alive(p) || ov.made_in.contains_key(&p))
                                    .map(|(p, _)| p);
                                if let Some(p) = left {
                                    if was_primary {
                                        put(
                                            &c_index,
                                            "primaryNet",
                                            &c_key,
                                            Some(Val::str(p.to_text())),
                                        );
                                        ov.primary.insert(c, p);
                                    }
                                } else {
                                    put(
                                        &c_index,
                                        "placement",
                                        &PlacementKey::new(home, c).to_text(),
                                        Some(Val::map([("at", Val::Int(ts))])),
                                    );
                                    put(
                                        &c_index,
                                        "primaryNet",
                                        &c_key,
                                        Some(Val::str(home.to_text())),
                                    );
                                    put(
                                        &home_layout,
                                        "pos",
                                        &c_key,
                                        Some(Val::List(vec![
                                            Val::Float(axis(0) + step(moved % 4)),
                                            Val::Float(axis(1) + step(moved / 4)),
                                        ])),
                                    );
                                    ov.placed.insert((home, c), Some(ts));
                                    ov.primary.insert(c, home);
                                    moved += 1;
                                }
                            }
                        }
                    }
                    let key = n.to_text();
                    let index = self.index_doc(n);
                    // A folder has no task fields (ADR-0010): they go with the step.
                    if *kind == NodeKind::Network {
                        for field in ["status", "priority", "start", "deadline"] {
                            if self.field(n, field).is_some() {
                                put(&index, field, &key, None);
                            }
                        }
                        for person in self.attrs(n).assignees {
                            put(&index, "set", &format!("{key}|assignees|{person}"), None);
                        }
                    }
                    let kind_text = serde_json::to_value(kind)
                        .ok()
                        .and_then(|v| v.as_str().map(str::to_owned))
                        .unwrap_or_default();
                    // Written at once: the ops after this one read the new kind.
                    put(&index, "kind", &key, Some(Val::str(kind_text)));
                    made.insert(n, *kind);
                    if !kind.has_canvas() {
                        ov.made_in.remove(&n);
                    }
                }
                Op::Rename { id, name } => {
                    let n = self.parse(id)?;
                    if !exists(n, &made) {
                        return Err(gone(id));
                    }
                    self.unlocked(n)?;
                    put(
                        &self.index_doc(n),
                        "name",
                        &n.to_text(),
                        Some(Val::str(name.trim())),
                    );
                }
                Op::Move { net, id, x, y } => {
                    let parent = match self.parse(net) {
                        Ok(p) if made.get(&p).is_some_and(|k| k.has_canvas()) => p,
                        _ => self.network(net)?,
                    };
                    let n = self.parse(id)?;
                    if self.placed_now(&ov, parent, n).is_none() {
                        return Err(invalid(format!("node {id} is not placed in {net}")));
                    }
                    put(
                        &format!("net/{}", parent.to_text()),
                        "pos",
                        &n.to_text(),
                        Some(Val::List(vec![Val::Float(*x), Val::Float(*y)])),
                    );
                }
                Op::Connect { from, to } => {
                    let (a, b) = (self.parse(from)?, self.parse(to)?);
                    if a == b {
                        return Err(invalid("a wire needs two different nodes (05 §8.2)"));
                    }
                    for n in [a, b] {
                        if !exists(n, &made) {
                            return Err(gone(n.to_text()));
                        }
                    }
                    let edge = EdgeKey::between(a, b).to_text();
                    let index = self.index_doc(a);
                    dov.gone.remove(&edge);
                    dov.made.insert(edge.clone(), (a, b));
                    put(
                        &index,
                        "edge",
                        &edge,
                        Some(Val::map([
                            ("from", Val::str(a.to_text())),
                            ("to", Val::str(b.to_text())),
                        ])),
                    );
                    put(
                        &index,
                        "edgeOrigin",
                        &format!("{edge}|manual"),
                        Some(Val::map([("at", Val::Int(ts))])),
                    );
                }
                Op::Disconnect { from, to } => {
                    let (a, b) = (self.parse(from)?, self.parse(to)?);
                    let edge = EdgeKey::between(a, b).to_text();
                    let index = self.index_doc(a);
                    let doc = &self.docs[&index];
                    if read(doc, "edge", &edge).is_none() {
                        return Err(invalid("there is no such wire"));
                    }
                    put(&index, "edgeOrigin", &format!("{edge}|manual"), None);
                    put(&index, "edgeOrigin", &format!("{edge}|import"), None);
                    // The wire lives while it has an origin (10 §2.3).
                    if read(doc, "edgeOrigin", &format!("{edge}|text")).is_none() {
                        put(&index, "edge", &edge, None);
                        dov.made.remove(&edge);
                        dov.gone.insert(edge);
                    }
                }
                Op::Trash { ids } => {
                    let roots = ids
                        .iter()
                        .map(|id| self.live(id))
                        .collect::<Result<Vec<_>>>()?;
                    let c = self.cascade(&roots)?;
                    self.put_cascade(&mut put, &c, ts, &batch);
                }
                Op::Restore { ids } => {
                    let mut back: Vec<NodeId> = Vec::new();
                    for id in ids {
                        let n = self.parse(id)?;
                        if self.field(n, "trashedAt").is_none() {
                            return Err(invalid(format!("node {id} is not in the trash")));
                        }
                        // What went in the same step comes back with it (05 §5);
                        // another's board waits for its owner (05 §16 rule 4).
                        for m in self.trashed_with(n) {
                            if !back.contains(&m) && (m == n || !self.anothers(m)) {
                                back.push(m);
                            }
                        }
                    }
                    let root = self.root;
                    // What comes back yields to what lives (05 §14 rule 5):
                    // a placement the restore would bring back and that
                    // closes a cycle — a node left the trash on its own and
                    // took in the network around it since — stays out.
                    let cut = self.restore_cuts(&back);
                    for &(net, child) in &cut {
                        let key = PlacementKey::new(net, child).to_text();
                        put(&self.index_doc(child), "placement", &key, None);
                    }
                    for &m in &back {
                        let index = self.index_doc(m);
                        let key = m.to_text();
                        put(&index, "trashedAt", &key, None);
                        put(&index, "trashBatch", &key, None);
                        if m == root {
                            continue;
                        }
                        // A placement in what is no network now — a project
                        // made a task while this node was in the trash — goes
                        // (05 §14 rule 3); the primary falls to the oldest
                        // placement left (10 §8.5).
                        let canvas = |net: NodeId| self.kind(net).is_some_and(NodeKind::has_canvas);
                        let mut nets = self.placements_any(m);
                        let primary = self
                            .field(m, "primaryNet")
                            .and_then(|v| v.as_str().and_then(|s| NodeId::parse(s).ok()));
                        for &net in nets.iter().filter(|&&net| !canvas(net)) {
                            put(
                                &index,
                                "placement",
                                &PlacementKey::new(net, m).to_text(),
                                None,
                            );
                        }
                        let live = |net: &NodeId| {
                            self.alive(*net) || back.contains(net) || ov.made_in.contains_key(net)
                        };
                        let kept = |net: NodeId| canvas(net) && !cut.contains(&(net, m));
                        let kept_live = |net: NodeId| kept(net) && live(&net);
                        nets.retain(|&net| kept(net));
                        // Its networks all gone — in the trash and not coming
                        // back with it, or purged: it comes back to the root,
                        // which is its primary then (05 §11, 10 §10.3).
                        let lies = nets.iter().any(live);
                        if lies && primary.is_some_and(|p| !kept_live(p)) {
                            let oldest = self
                                .placements_of(m)
                                .into_iter()
                                .map(|(net, _)| net)
                                .find(|&net| kept_live(net))
                                .or_else(|| nets.iter().copied().find(live));
                            if let Some(oldest) = oldest {
                                put(&index, "primaryNet", &key, Some(Val::str(oldest.to_text())));
                            }
                        }
                        if !lies {
                            put(
                                &index,
                                "placement",
                                &PlacementKey::new(root, m).to_text(),
                                Some(Val::map([("at", Val::Int(ts))])),
                            );
                            let (x, y) = self.last_spot(m);
                            put(&format!("net/{}", root.to_text()), "pos", &key, at_xy(x, y));
                            put(&index, "primaryNet", &key, Some(Val::str(root.to_text())));
                            ov.placed.insert((root, m), Some(ts));
                        }
                    }
                }
                Op::SetAttr { id, key, value } => {
                    let n = self.parse(id)?;
                    if !exists(n, &made) {
                        return Err(gone(id));
                    }
                    self.unlocked(n)?;
                    let kind = made.get(&n).copied().or_else(|| self.kind(n));
                    let task = kind.is_some_and(NodeKind::is_task);
                    let asset = kind == Some(NodeKind::Asset);
                    // Each kind its own fields (05 §4.2–4.4, ADR-0010); one left
                    // on a node of another kind from before can still be cleared.
                    let clear = value.is_none();
                    let fits = match key.as_str() {
                        "status" | "priority" | "start" | "deadline" => task || clear,
                        "color" | "icon" => true,
                        "asset" | "mime" | "url" | "preview" => asset || clear,
                        _ => false,
                    };
                    if !fits {
                        return Err(invalid(format!(
                            "attribute {key}: not a field of this kind of node"
                        )));
                    }
                    let bad = || invalid(format!("attribute {key}: not a value it takes"));
                    let ok = match (key.as_str(), value) {
                        (_, None) => true,
                        ("status", Some(Val::Str(v))) => STATUSES.contains(&v.as_str()),
                        ("priority", Some(Val::Str(v))) => PRIORITIES.contains(&v.as_str()),
                        ("start" | "deadline", Some(Val::Str(v))) => is_when(v),
                        ("color", Some(Val::Int(v))) => (0..COLORS).contains(v),
                        ("asset" | "preview", Some(Val::Str(v))) => {
                            is_sha256(v) && self.asset_seen(v)
                        }
                        ("mime", Some(Val::Str(v))) => is_mime(v),
                        ("url", Some(Val::Str(v))) => is_url(v),
                        // A preset on any node; an asset also a Chrome icon by name (05 §4.4);
                        // one's own picture, stylized, whose original is stored (07 §6.5–6.6).
                        ("icon", Some(Val::Str(v))) => {
                            is_icon_preset(v)
                                || (asset && is_icon_name(v))
                                || match uploaded_icon(v) {
                                    Some(sha) => {
                                        self.asset_seen(sha) && self.store.asset(sha)?.is_some()
                                    }
                                    None => false,
                                }
                        }
                        _ => false,
                    };
                    if !ok {
                        return Err(bad());
                    }
                    let index = self.index_doc(n);
                    // A preview shows its link (05 §4.4): another link takes it away.
                    if key == "url"
                        && self.attrs(n).url.as_deref() != value.as_ref().and_then(Val::as_str)
                    {
                        put(&index, "attr", &format!("{}|preview", n.to_text()), None);
                    }
                    // A status written takes the old flag «Пауза» away: from
                    // now on the status says it (ADR-0014).
                    if key == "status" {
                        put(
                            &index,
                            "flag",
                            &format!("{}|{PAUSE_BIT}", n.to_text()),
                            None,
                        );
                    }
                    match key.as_str() {
                        "status" | "priority" | "start" | "deadline" | "color" => {
                            put(&index, key, &n.to_text(), value.clone());
                        }
                        _ => {
                            put(
                                &index,
                                "attr",
                                &format!("{}|{key}", n.to_text()),
                                value.clone(),
                            );
                        }
                    }
                }
                Op::Assign { id, person, on } => {
                    let n = self.parse(id)?;
                    if !exists(n, &made) {
                        return Err(gone(id));
                    }
                    self.unlocked(n)?;
                    let kind = made.get(&n).copied().or_else(|| self.kind(n));
                    // Taking a person off stays open to any kind, as clearing a field.
                    if *on && !kind.is_some_and(NodeKind::is_task) {
                        return Err(invalid(
                            "assignees are a field of tasks and projects (05 §4.3)",
                        ));
                    }
                    if *on
                        && !people_made.contains(person)
                        && read(&self.docs["manifest"], "people", person).is_none()
                    {
                        return Err(invalid(format!("no person {person} in this workspace")));
                    }
                    let key = format!("{}|assignees|{person}", n.to_text());
                    put(&self.index_doc(n), "set", &key, on.then_some(Val::Int(1)));
                }
                Op::AddPerson { id, name, color } => {
                    let name = name.trim();
                    if name.is_empty() {
                        return Err(invalid("a person needs a name"));
                    }
                    let pid = id.clone().unwrap_or_else(|| NodeId::new().to_text());
                    if read(&self.docs["manifest"], "people", &pid).is_some() {
                        return Err(invalid(format!("person {pid} already exists")));
                    }
                    // With no colour asked, the next of the palette in the order
                    // people come (07 §2.2 «Раздача цветов»), those of this list too.
                    let known = match self.docs["manifest"].get_map("people").get_value() {
                        LoroValue::Map(m) => m.len() as i64,
                        _ => 0,
                    };
                    let c = color.unwrap_or(known + people_added).rem_euclid(COLORS);
                    people_added += 1;
                    people_made.insert(pid.clone());
                    put(
                        "manifest",
                        "people",
                        &pid,
                        Some(Val::map([("name", Val::str(name)), ("color", Val::Int(c))])),
                    );
                }
                Op::RenamePerson { id, name } => {
                    let Some(Val::Map(mut p)) = read(&self.docs["manifest"], "people", id) else {
                        return Err(invalid(format!("no person {id} in this workspace")));
                    };
                    p.insert("name".to_owned(), Val::str(name.trim()));
                    put("manifest", "people", id, Some(Val::Map(p)));
                }
                Op::SetFlag { id, flag, on } => {
                    let n = self.parse(id)?;
                    if !exists(n, &made) {
                        return Err(gone(id));
                    }
                    put(
                        &self.index_doc(n),
                        "flag",
                        &format!("{}|{}", n.to_text(), flag.as_str()),
                        on.then_some(Val::Int(1)),
                    );
                }
                Op::SetSize { id, net, size } => {
                    let parent = match self.parse(net) {
                        Ok(p) if made.get(&p).is_some_and(|k| k.has_canvas()) => p,
                        _ => self.network(net)?,
                    };
                    let n = self.parse(id)?;
                    if self.placed_now(&ov, parent, n).is_none() {
                        return Err(invalid(format!("node {id} is not placed in {net}")));
                    }
                    if size.as_deref().is_some_and(|s| !SIZES.contains(&s)) {
                        return Err(invalid("a bubble's size is s, m, l or xl (06 §4.2)"));
                    }
                    put(
                        &format!("net/{}", parent.to_text()),
                        "size",
                        &n.to_text(),
                        size.as_deref().map(Val::str),
                    );
                }
                Op::SetWireStyle { net, style } => {
                    // A setting of the network's own document (05 §9.2).
                    let parent = match self.parse(net) {
                        Ok(p) if made.get(&p).is_some_and(|k| k.has_canvas()) => p,
                        _ => self.network(net)?,
                    };
                    put(
                        &format!("net/{}", parent.to_text()),
                        "settings",
                        "wireStyle",
                        style.map(|s| Val::str(s.as_str())),
                    );
                }
                Op::SetBackground { net, background } => {
                    // A setting of the network's own document (05 §9.2); the
                    // root's is the workspace's (05 §3).
                    let parent = match self.parse(net) {
                        Ok(p) if made.get(&p).is_some_and(|k| k.has_canvas()) => p,
                        _ => self.network(net)?,
                    };
                    if let Some(b) = background {
                        if let Some(why) = b.invalid() {
                            return Err(invalid(why));
                        }
                        // An uploaded picture: its original is in the store (05 §12).
                        if let Some(sha) = b.asset()
                            && (!self.asset_seen(sha) || self.store.asset(sha)?.is_none())
                        {
                            return Err(invalid(format!("background picture {sha}: not stored")));
                        }
                    }
                    put(
                        &format!("net/{}", parent.to_text()),
                        "settings",
                        "background",
                        background.as_ref().map(background_val),
                    );
                }
                Op::SetKindIcon { kind, icon } => {
                    // A setting of the workspace (05 §3); an asset's icon is its content's (05 §4.4).
                    if *kind == NodeKind::Asset {
                        return Err(invalid(
                            "an asset has no kind's icon: its icon is its content's",
                        ));
                    }
                    if let Some(v) = icon {
                        let ok = is_icon_preset(v)
                            || match uploaded_icon(v) {
                                Some(sha) => {
                                    self.asset_seen(sha) && self.store.asset(sha)?.is_some()
                                }
                                None => false,
                            };
                        if !ok {
                            return Err(invalid(format!("kind's icon {v}: not an icon it takes")));
                        }
                    }
                    put(
                        "manifest",
                        "kindIcon",
                        kind.as_str(),
                        icon.as_deref().map(Val::str),
                    );
                }
                Op::PutDot {
                    net,
                    id,
                    x,
                    y,
                    pinned,
                } => {
                    let parent = self.network(net)?;
                    self.plan_put_dot(
                        &mut dov,
                        &parent.to_text(),
                        id,
                        (*x, *y, *pinned),
                        &mut put,
                    )?;
                }
                Op::RemoveDot { net, id } => {
                    let parent = self.network(net)?;
                    self.plan_remove_dot(&mut dov, &parent.to_text(), id, &mut put)?;
                }
                Op::SetRoute {
                    net,
                    from,
                    to,
                    dots,
                } => {
                    let parent = self.network(net)?;
                    let (a, b) = (self.parse(from)?, self.parse(to)?);
                    let placed = self.placed_now(&ov, parent, a).is_some()
                        && self.placed_now(&ov, parent, b).is_some();
                    let edge = EdgeKey::between(a, b).to_text();
                    self.plan_route(
                        &mut dov,
                        &parent.to_text(),
                        (a, b),
                        &edge,
                        placed,
                        dots,
                        &mut put,
                    )?;
                }
            }
        }
        Ok(out)
    }

    fn placed(&self, net: NodeId, node: NodeId) -> bool {
        let key = PlacementKey::new(net, node).to_text();
        self.docs
            .get(&self.index_doc(node))
            .is_some_and(|d| read(d, "placement", &key).is_some())
    }

    /// Writes the old value back where a key still holds the new one (05 §11):
    /// an undo or a redo, under the step's own origin and label.
    fn revert(&mut self, cs: &Changeset) -> Result<(Changeset, RevertReport)> {
        let (plan, skipped) = self.revert_plan(cs)?;
        self.revert_with(cs, (cs.origin.clone(), cs.label.clone()), plan, skipped)
    }

    /// What reverting `cs` writes back, and what it skips (10 §9.3): a key
    /// someone changed since, a wire a text holds since, a key of a node
    /// gone for good (10 §10.4).
    fn revert_plan(&mut self, cs: &Changeset) -> Result<(Vec<KeyWrite>, Vec<KeyWrite>)> {
        for w in &cs.writes {
            self.ensure_doc(&w.doc)?;
        }
        for e in &cs.texts {
            self.ensure_doc(&e.doc)?;
        }
        let writes = reconcile::one_a_key(cs.writes.clone());
        let mut skipped = Vec::new();
        let mut plan = Vec::new();
        for w in writes.iter().rev() {
            let now = read(&self.docs[&w.doc], &w.map, &w.key);
            if now == w.after {
                plan.push(w.clone());
            } else {
                skipped.push(w.clone());
            }
        }
        // A wire lives while it has an origin (10 §2.3): a step that drew it
        // by hand goes back, but a link a text has to it since keeps it.
        let origins_gone: HashSet<(String, String)> = plan
            .iter()
            .filter(|w| w.map == "edgeOrigin" && w.before.is_none())
            .map(|w| (w.doc.clone(), w.key.clone()))
            .collect();
        plan.retain(|w| {
            if w.map != "edge" || w.before.is_some() {
                return true;
            }
            let doc = &self.docs[&w.doc];
            !links::ORIGINS.iter().any(|o| {
                let key = format!("{}|{o}", w.key);
                read(doc, "edgeOrigin", &key).is_some()
                    && !origins_gone.contains(&(w.doc.clone(), key))
            })
        });
        self.keep_purged(cs, &mut plan, &mut skipped);
        self.unmade_wires(&mut plan);
        Ok((plan, skipped))
    }

    /// A node a revert unmakes — its kind goes, as an undone creation's —
    /// takes along the wires its own text made since (05 §8.2 rule 4): a
    /// note typed into after it was made links from it, and a wire from no
    /// node breaks 05 §14 rule 6. A wire with another origin stays and the
    /// revert is refused as a later change standing on it (10 §9.3); a
    /// wire to it from another text turns into a ghost after the revert
    /// (`links_after`, 05 §8.5). The revert keeps what it takes, so the
    /// revert of it brings the wires back.
    fn unmade_wires(&self, plan: &mut Vec<KeyWrite>) {
        let unmade: HashSet<&str> = plan
            .iter()
            .filter(|w| w.doc.starts_with("index/") && w.map == "kind" && w.before.is_none())
            .map(|w| w.key.as_str())
            .collect();
        if unmade.is_empty() {
            return;
        }
        let planned: HashSet<(&str, &str, &str)> = plan
            .iter()
            .map(|w| (w.doc.as_str(), w.map.as_str(), w.key.as_str()))
            .collect();
        let mut more = Vec::new();
        for id in &unmade {
            let Ok(n) = NodeId::parse(id) else { continue };
            // A wire lives in the shard of its `from` (10 §2.3).
            let doc = self.index_doc(n);
            let Some(shard) = self.docs.get(&doc) else {
                continue;
            };
            let LoroValue::Map(edges) = shard.get_map("edge").get_value() else {
                continue;
            };
            for (edge, v) in edges.iter() {
                let from = Val::from_loro(v)
                    .and_then(|v| v.get("from").and_then(Val::as_str).map(str::to_owned));
                let text = format!("{edge}|text");
                if from.as_deref() != Some(*id) || read(shard, "edgeOrigin", &text).is_none() {
                    continue;
                }
                let others = links::ORIGINS
                    .iter()
                    .filter(|&&o| o != "text")
                    .any(|o| read(shard, "edgeOrigin", &format!("{edge}|{o}")).is_some());
                let mut keys = vec![("edgeOrigin", text.as_str())];
                if !others {
                    keys.extend([("edgeLabel", edge.as_str()), ("edge", edge.as_str())]);
                }
                for (map, key) in keys {
                    if planned.contains(&(doc.as_str(), map, key)) {
                        continue;
                    }
                    if let Some(now) = read(shard, map, key) {
                        more.push(KeyWrite {
                            doc: doc.clone(),
                            map: map.to_owned(),
                            key: key.to_owned(),
                            before: None,
                            after: Some(now),
                        });
                    }
                }
            }
        }
        plan.extend(more);
    }

    /// `plan` of reverting `cs` written as a changeset that reverts it, of
    /// the origin and label given: an undo keeps the step's own, «Откатить»
    /// in the journal is the user's whoever made the changeset (10 §9.3).
    fn revert_with(
        &mut self,
        cs: &Changeset,
        (origin, label): (ChangesetOrigin, Label),
        plan: Vec<KeyWrite>,
        skipped: Vec<KeyWrite>,
    ) -> Result<(Changeset, RevertReport)> {
        self.permitted(
            plan.iter()
                .map(|w| (w.doc.as_str(), w.map.as_str(), w.key.as_str())),
        )?;
        // Text splices (e.g. `PinLink`) must be checked against the caller's
        // current role on each target document (05 §16, 11 §5).
        for e in &cs.texts {
            let node = e
                .doc
                .strip_prefix("content/")
                .and_then(|id| NodeId::parse(id).ok())
                .ok_or_else(|| invalid(format!("{} is not a content document", e.doc)))?;
            self.writes_in(node)?;
        }
        let out = self.write_as(origin, label, Some(cs.id.clone()), |tx| {
            for w in plan {
                tx.set(&w.doc, &w.map, &w.key, w.before)?;
            }
            // Texts back in the reverse order they were edited; a span
            // someone changed since stays as it is.
            for e in cs.texts.iter().rev() {
                tx.splice(&e.doc, e.at, &e.after, &e.before)?;
            }
            Ok(())
        })?;
        Ok((
            out,
            RevertReport {
                skipped: self.known(skipped),
                nothing: false,
            },
        ))
    }

    /// Undoes the last step of this session's user (05 §11).
    pub fn undo(&mut self) -> Result<Option<RevertReport>> {
        let Some(cs) = self.undo.pop() else {
            return Ok(None);
        };
        let (back, report) = self.take_step_back(&cs)?;
        self.redo.extend(back);
        Ok(Some(report))
    }

    /// Redoes the last undone step.
    pub fn redo(&mut self) -> Result<Option<RevertReport>> {
        let Some(cs) = self.redo.pop() else {
            return Ok(None);
        };
        let (again, report) = self.take_step_back(&cs)?;
        if let Some(again) = again {
            self.push_undo(again);
        }
        Ok(Some(report))
    }

    pub fn history(&self) -> History {
        let visible =
            |c: &Changeset| self.live.sight().is_none() || self.sees_of(c) != sight::Part::None;
        History {
            undo: self
                .undo
                .last()
                .filter(|c| visible(c))
                .map(|c| c.label.clone()),
            redo: self
                .redo
                .last()
                .filter(|c| visible(c))
                .map(|c| c.label.clone()),
        }
    }

    /// The node of a content document `content/<id>` (10 §2.4): a note's
    /// text, a board's scene, a list's items; for a task, project, folder or
    /// asset — its description (05 §4.2, ADR-0010).
    fn content_node(&self, doc: &str) -> Result<NodeId> {
        let id = doc
            .strip_prefix("content/")
            .ok_or_else(|| invalid(format!("{doc} is not a content document")))?;
        self.live(id)
    }

    /// A content document as one snapshot for an editor in the UI (15 §3.4);
    /// a node that was never opened gets an empty document.
    pub fn doc_snapshot(&mut self, doc: &str) -> Result<Vec<u8>> {
        self.content_node(doc)?;
        self.ensure_doc(doc)?;
        self.docs[doc].export(ExportMode::Snapshot).map_err(engine)
    }

    /// Updates of a content document from an editor (15 §3.4): stored as
    /// they come, outside undo — the editor keeps its own. A note's links
    /// then become its text wires, and a board's (13 §2.8); the answer says
    /// whether they changed.
    pub fn doc_push(&mut self, doc: &str, update: &[u8]) -> Result<bool> {
        self.writable()?;
        let node = self.content_node(doc)?;
        self.writes_in(node)?;
        self.unlocked(node)?;
        if !self.push_into(doc, node, update)? {
            return Ok(false);
        }
        if links::links_from(self.kind(node)) {
            return self.relink(&BTreeSet::from([node])).map(|c| c.is_some());
        }
        Ok(false)
    }

    /// Stores what `update` has that content document `doc` of `node` has
    /// not; whether there was anything.
    fn push_into(&mut self, doc: &str, node: NodeId, update: &[u8]) -> Result<bool> {
        self.ensure_doc(doc)?;
        let d = &self.docs[doc];
        let vv = d.oplog_vv();
        d.import(update).map_err(engine)?;
        // Nothing new — the same update again after a lost answer (ADR-0018):
        // no record of only an update's header.
        if d.oplog_vv() == vv {
            return Ok(false);
        }
        let fresh = d.export(ExportMode::updates(&vv)).map_err(engine)?;
        if let Err(e) = self.store.append(doc, &fresh, now_ms()) {
            // Memory goes back to what the store holds (10 §3.3).
            let d = load(&self.store, doc)?.unwrap_or_default();
            self.docs.insert(doc.to_owned(), d);
            return Err(e.into());
        }
        self.live.edited(doc);
        self.live.wrote_in(&node.to_text());
        Ok(true)
    }

    /// What a content document has that an editor at `since` (an encoded
    /// Loro version vector) has not: the core's own edits (13 §6.5).
    pub fn doc_updates(&mut self, doc: &str, since: &[u8]) -> Result<Vec<u8>> {
        self.content_node(doc)?;
        self.ensure_doc(doc)?;
        let vv = VersionVector::decode(since).map_err(engine)?;
        let d = &self.docs[doc];
        // Nothing new: no bytes, not an update with only its header.
        if vv.includes_vv(&d.oplog_vv()) {
            return Ok(Vec::new());
        }
        d.export(ExportMode::updates(&vv)).map_err(engine)
    }

    /// The content documents the core changed after edit `since` (15 §3.4).
    pub fn edited(&self, since: u64) -> Edited {
        let oldest = self.edits.first().map_or(self.edit_seq + 1, |(n, _)| *n);
        let docs = (since + 1 >= oldest || since >= self.edit_seq).then(|| {
            let set: BTreeSet<&String> = self
                .edits
                .iter()
                .filter(|(n, _)| *n > since)
                .map(|(_, d)| d)
                .filter(|d| self.content_node(d).is_ok())
                .collect();
            set.into_iter().cloned().collect()
        });
        Edited {
            seq: self.edit_seq,
            docs,
        }
    }

    /// Notes that the core changed a content document: editors read it again.
    fn note_edit(&mut self, doc: &str) {
        self.live.edited(doc);
        self.edit_seq += 1;
        self.edits.push((self.edit_seq, doc.to_owned()));
        if self.edits.len() > EDITS_KEPT {
            self.edits.drain(..self.edits.len() - EDITS_KEPT);
        }
    }

    fn text_field(&self, node: NodeId, map: &str) -> Option<String> {
        self.field(node, map)
            .and_then(|v| v.as_str().map(str::to_owned))
    }

    /// The fields of 05 §6.1 a node carries.
    fn attrs(&self, node: NodeId) -> Attrs {
        let key = node.to_text();
        let index = self.docs.get(&self.index_doc(node));
        let attr = |name: &str| {
            index
                .and_then(|d| read(d, "attr", &format!("{key}|{name}")))
                .and_then(|v| v.as_str().map(str::to_owned))
        };
        let mut assignees = Vec::new();
        if let Some(LoroValue::Map(set)) = index.map(|d| d.get_map("set").get_value()) {
            let prefix = format!("{key}|assignees|");
            assignees = set
                .keys()
                .filter_map(|k| k.strip_prefix(&prefix).map(str::to_owned))
                .collect();
            assignees.sort();
        }
        Attrs {
            status: self.status_of(node),
            start: self.text_field(node, "start"),
            deadline: self.text_field(node, "deadline"),
            priority: self.text_field(node, "priority"),
            color: self.field(node, "color").and_then(|v| v.as_i64()),
            assignees,
            asset: attr("asset"),
            mime: attr("mime"),
            url: attr("url"),
            icon: attr("icon"),
            preview: attr("preview"),
            flags: self.flags(node),
        }
    }

    /// The node's flags (05 §7), in their order.
    fn flags(&self, node: NodeId) -> Vec<Flag> {
        let Some(index) = self.docs.get(&self.index_doc(node)) else {
            return Vec::new();
        };
        let key = node.to_text();
        Flag::ALL
            .into_iter()
            .filter(|f| read(index, "flag", &format!("{key}|{}", f.as_str())).is_some())
            .collect()
    }

    /// «Замок» (05 §7): a locked node keeps its name, fields and content and
    /// stays out of the trash; it moves and its wires change.
    fn unlocked(&self, node: NodeId) -> Result<()> {
        if self.flagged(node, Flag::Lock) {
            return Err(invalid(format!(
                "node {} is locked (05 §7)",
                node.to_text()
            )));
        }
        Ok(())
    }

    fn flagged(&self, node: NodeId, flag: Flag) -> bool {
        self.bit(node, flag.as_str())
    }

    /// Whether the `flag` map holds `name` for `node` (10 §2.3).
    fn bit(&self, node: NodeId, name: &str) -> bool {
        self.docs.get(&self.index_doc(node)).is_some_and(|index| {
            read(index, "flag", &format!("{}|{name}", node.to_text())).is_some()
        })
    }

    /// A node's status as it reads (05 §4.3): the one stored, but a task or
    /// project with the flag «Пауза» of the versions before ADR-0014 and no
    /// final status reads «Приостановлено»; the bit means nothing on other
    /// kinds, and a status written takes it away.
    fn status_of(&self, node: NodeId) -> Option<String> {
        let stored = self.text_field(node, "status");
        let pausable = self.kind(node).is_some_and(NodeKind::is_task)
            && stored.as_deref().is_none_or(|s| !is_final(s));
        if pausable && self.bit(node, PAUSE_BIT) {
            return Some(PAUSED.to_owned());
        }
        stored
    }

    /// «Приостановлено» (ADR-0014): out of roll-ups and their checklist.
    fn paused(&self, node: NodeId) -> bool {
        self.status_of(node).as_deref() == Some(PAUSED)
    }

    /// Every network's placed nodes: `net → nodes`, from the placements.
    fn children(&self) -> HashMap<NodeId, Vec<NodeId>> {
        let mut out: HashMap<NodeId, Vec<NodeId>> = HashMap::new();
        for shard in self.index_shards() {
            let LoroValue::Map(m) = shard.get_map("placement").get_value() else {
                continue;
            };
            for key in m.keys() {
                let Some((net, node)) = key.split_once('/') else {
                    continue;
                };
                if let (Ok(net), Ok(node)) = (NodeId::parse(net), NodeId::parse(node)) {
                    out.entry(net).or_default().push(node);
                }
            }
        }
        out
    }

    /// Every wire's ends, `from → [to]` in creation order of `to` (05 §8).
    fn wires_out(&self) -> HashMap<NodeId, Vec<NodeId>> {
        let mut out: HashMap<NodeId, Vec<NodeId>> = HashMap::new();
        for shard in self.index_shards() {
            let LoroValue::Map(all) = shard.get_map("edge").get_value() else {
                continue;
            };
            for v in all.values() {
                let Some(v) = Val::from_loro(v) else { continue };
                let end = |k: &str| {
                    v.get(k)
                        .and_then(Val::as_str)
                        .and_then(|s| NodeId::parse(s).ok())
                };
                if let (Some(from), Some(to)) = (end("from"), end("to")) {
                    out.entry(from).or_default().push(to);
                }
            }
        }
        for list in out.values_mut() {
            list.sort();
        }
        out
    }

    /// A live task or project.
    fn is_task(&self, n: NodeId) -> bool {
        self.alive(n) && self.kind(n).is_some_and(NodeKind::is_task)
    }

    /// The roll-up of a node (05 §4.3, §6.4, ADR-0010): for a folder or
    /// project, the tasks and projects inside at any depth; for a task or
    /// project, also the subtasks it wires to, and theirs. Each once, cycles
    /// included; the node itself is not counted. A task with no status is open.
    fn fold(
        &self,
        node: NodeId,
        children: &HashMap<NodeId, Vec<NodeId>>,
        wires: &HashMap<NodeId, Vec<NodeId>>,
    ) -> Fold {
        let mut seen = BTreeSet::from([node]);
        let mut tasks: Vec<NodeId> = Vec::new();
        if self.kind(node).is_some_and(NodeKind::has_canvas) {
            let mut stack = vec![node];
            while let Some(at) = stack.pop() {
                for &n in children.get(&at).map(Vec::as_slice).unwrap_or(&[]) {
                    // A paused task or project stays out of roll-ups, and what
                    // is inside it (05 §6.4, ADR-0014).
                    if !self.alive(n) || self.paused(n) || !seen.insert(n) {
                        continue;
                    }
                    let kind = self.kind(n);
                    if kind.is_some_and(NodeKind::is_task) {
                        tasks.push(n);
                    }
                    if kind.is_some_and(NodeKind::has_canvas) {
                        stack.push(n);
                    }
                }
            }
        }
        let mut stack = tasks.clone();
        if self.kind(node).is_some_and(NodeKind::is_task) {
            stack.push(node);
        }
        while let Some(at) = stack.pop() {
            for &n in wires.get(&at).map(Vec::as_slice).unwrap_or(&[]) {
                if self.is_task(n) && !self.paused(n) && seen.insert(n) {
                    tasks.push(n);
                    stack.push(n);
                }
            }
        }
        let mut fold = Fold::default();
        for n in tasks {
            fold.total += 1;
            match self.status_of(n) {
                Some(status) if is_final(&status) => fold.done += 1,
                _ => {
                    if let Some(d) = self.text_field(n, "deadline")
                        && fold.nearest.as_ref().is_none_or(|x| d < *x)
                    {
                        fold.nearest = Some(d);
                    }
                }
            }
        }
        fold
    }

    /// A list's roll-up (05 §6.4): its ticked items of all, at any depth,
    /// from the tree of its content document (10 §2.4), in memory or stored.
    fn list_fold(&self, node: NodeId) -> Fold {
        let doc = format!("content/{}", node.to_text());
        let stored;
        let d = match self.docs.get(&doc) {
            Some(d) => d,
            None => match load(&self.store, &doc) {
                Ok(Some(d)) => {
                    stored = d;
                    &stored
                }
                _ => return Fold::default(),
            },
        };
        let tree = d.get_tree(LIST_ITEMS);
        let mut fold = Fold::default();
        for item in tree.get_nodes(false) {
            fold.total += 1;
            let Ok(meta) = tree.get_meta(item.id) else {
                continue;
            };
            if matches!(
                meta.get("done"),
                Some(ValueOrContainer::Value(LoroValue::Bool(true)))
            ) {
                fold.done += 1;
                continue;
            }
            // An open item's deadline of the Tasks plugin (13 §2.9.1).
            if let Some(ValueOrContainer::Container(loro::Container::Text(t))) = meta.get("text") {
                let line = format!("- [ ] {}", t.to_string());
                let due = strata_markdown::task_items(&line)
                    .into_iter()
                    .find_map(|i| i.due);
                if let Some(d) = due.filter(|d| fold.nearest.as_ref().is_none_or(|x| d < x)) {
                    fold.nearest = Some(d);
                }
            }
        }
        fold
    }

    /// The roll-up a node shows, by its kind: tasks for folders, projects
    /// and tasks; ticked items for a list; none for the rest.
    fn fold_of(
        &self,
        node: NodeId,
        kind: NodeKind,
        children: &HashMap<NodeId, Vec<NodeId>>,
        wires: &HashMap<NodeId, Vec<NodeId>>,
    ) -> Option<Fold> {
        if kind == NodeKind::Checklist {
            return Some(self.list_fold(node));
        }
        // A note's Tasks items light it as a roll-up does (☑ Q-13-10).
        if kind == NodeKind::Note {
            return self.text_field(node, "itemsDue").map(|d| Fold {
                nearest: Some(d),
                ..Fold::default()
            });
        }
        (kind.has_canvas() || kind.is_task()).then(|| self.fold(node, children, wires))
    }

    /// The checklist preview of a task's or project's hierarchy (05 §4.3):
    /// a task's subtasks by wires; inside a project, its tasks, projects and
    /// folders that are not a subtask of a task beside them. Each node once.
    fn task_rows(
        &self,
        node: NodeId,
        children: &HashMap<NodeId, Vec<NodeId>>,
        wires: &HashMap<NodeId, Vec<NodeId>>,
        seen: &mut BTreeSet<NodeId>,
        depth: u32,
    ) -> Vec<TaskRow> {
        if depth > 32 {
            return Vec::new();
        }
        let kind = self.kind(node);
        let mut ids: Vec<NodeId> = Vec::new();
        let mut looped: BTreeSet<NodeId> = BTreeSet::new();
        if kind.is_some_and(NodeKind::is_task) {
            let subtasks = wires.get(&node).map(Vec::as_slice).unwrap_or(&[]);
            ids.extend(subtasks.iter().copied().filter(|&n| self.is_task(n)));
        }
        if kind.is_some_and(NodeKind::has_canvas) {
            let inside: Vec<NodeId> = children
                .get(&node)
                .map(Vec::as_slice)
                .unwrap_or(&[])
                .iter()
                .copied()
                .filter(|&n| self.alive(n))
                .collect();
            let here: BTreeSet<NodeId> = inside.iter().copied().collect();
            // Only a task is a subtask: a folder a task wires to is a material
            // and stays a row of its own.
            let wired: BTreeSet<NodeId> = inside
                .iter()
                .filter(|&&n| self.is_task(n))
                .flat_map(|n| wires.get(n).map(Vec::as_slice).unwrap_or(&[]))
                .copied()
                .filter(|&t| here.contains(&t) && self.is_task(t))
                .collect();
            ids.extend(inside.into_iter().filter(|n| {
                let k = self.kind(*n);
                (k.is_some_and(NodeKind::is_task) || k == Some(NodeKind::Network))
                    && !wired.contains(n)
            }));
            looped = wired;
        }
        ids.sort();
        ids.dedup();
        let mut out: Vec<TaskRow> = ids
            .into_iter()
            .filter_map(|n| self.task_row(n, children, wires, seen, depth))
            .collect();
        // Subtasks no row above reached are wired in a cycle with no root
        // here: each cycle shows from its first task, in creation order.
        out.extend(
            looped
                .into_iter()
                .filter_map(|n| self.task_row(n, children, wires, seen, depth)),
        );
        out
    }

    /// A row of the preview with the rows under it; none for a node shown
    /// already, a paused task or project — the roll-up skips it (05 §4.3) — or a folder
    /// with no tasks.
    fn task_row(
        &self,
        n: NodeId,
        children: &HashMap<NodeId, Vec<NodeId>>,
        wires: &HashMap<NodeId, Vec<NodeId>>,
        seen: &mut BTreeSet<NodeId>,
        depth: u32,
    ) -> Option<TaskRow> {
        if self.paused(n) || !seen.insert(n) {
            return None;
        }
        let rows = self.task_rows(n, children, wires, seen, depth + 1);
        let kind = self.kind(n).unwrap_or(NodeKind::Task);
        // A folder shows only when it holds tasks.
        if kind == NodeKind::Network && rows.is_empty() {
            return None;
        }
        Some(TaskRow {
            id: n.to_text(),
            kind,
            name: self.name(n),
            status: self.status_of(n),
            deadline: self.text_field(n, "deadline"),
            rows,
        })
    }

    fn linked(&self, n: NodeId) -> Linked {
        let kind = self.kind(n).unwrap_or(NodeKind::Note);
        let look = if kind == NodeKind::Asset {
            self.attrs(n)
        } else {
            Attrs::default()
        };
        Linked {
            id: n.to_text(),
            kind,
            name: self.name(n),
            status: self.status_of(n),
            asset: look.asset,
            mime: look.mime,
            url: look.url,
            icon: look.icon,
        }
    }

    /// Everything the properties panel shows about a node.
    pub fn node_details(&self, id: &str) -> Result<NodeDetails> {
        let n = self.live(id)?;
        let mut inputs = Vec::new();
        let mut outputs = Vec::new();
        for shard in self.index_shards() {
            let LoroValue::Map(all) = shard.get_map("edge").get_value() else {
                continue;
            };
            for v in all.values() {
                let Some(v) = Val::from_loro(v) else { continue };
                let ends = (
                    v.get("from")
                        .and_then(Val::as_str)
                        .and_then(|s| NodeId::parse(s).ok()),
                    v.get("to")
                        .and_then(Val::as_str)
                        .and_then(|s| NodeId::parse(s).ok()),
                );
                let (Some(from), Some(to)) = ends else {
                    continue;
                };
                if to == n && self.seen(from) {
                    inputs.push(self.linked(from));
                }
                if from == n && self.seen(to) {
                    outputs.push(self.linked(to));
                }
            }
        }
        let kind = self.kind(n).unwrap_or(NodeKind::Note);
        let (all, wires) = self.shown();
        let mut children: Vec<Linked> = all
            .get(&n)
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .filter(|c| self.alive(**c))
            .map(|c| self.linked(*c))
            .collect();
        for list in [&mut inputs, &mut outputs, &mut children] {
            list.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
        }
        let subtasks = if kind.is_task() {
            self.task_rows(n, &all, &wires, &mut BTreeSet::from([n]), 0)
        } else {
            Vec::new()
        };
        Ok(NodeDetails {
            id: id.to_owned(),
            kind,
            name: self.name(n),
            attrs: self.attrs(n),
            parent: self
                .primary_of(n)
                .filter(|&p| self.sees(p))
                .map(|p| p.to_text()),
            inputs,
            outputs,
            children,
            subtasks,
            fold: self.fold_of(n, kind, &all, &wires),
            places: self.places(n),
            tags: self.set_of(n, "tags"),
            aliases: self.set_of(n, "aliases"),
            props: self.props(n),
        })
    }

    /// The values of a set attribute (05 §6.1, 10 §2.3): `set` keys
    /// `{node}|{key}|{value}`, by name.
    fn set_of(&self, node: NodeId, key: &str) -> Vec<String> {
        let Some(LoroValue::Map(set)) = self
            .docs
            .get(&self.index_doc(node))
            .map(|d| d.get_map("set").get_value())
        else {
            return Vec::new();
        };
        let prefix = format!("{}|{key}|", node.to_text());
        let mut out: Vec<String> = set
            .keys()
            .filter_map(|k| k.strip_prefix(&prefix).map(str::to_owned))
            .collect();
        out.sort_by_key(|v| v.to_lowercase());
        out
    }

    /// The user attributes of a node (05 §6.2): `prop` keys `{node}|{key}`, by key.
    fn props(&self, node: NodeId) -> Vec<Prop> {
        let Some(LoroValue::Map(all)) = self
            .docs
            .get(&self.index_doc(node))
            .map(|d| d.get_map("prop").get_value())
        else {
            return Vec::new();
        };
        let prefix = format!("{}|", node.to_text());
        let mut out: Vec<Prop> = all
            .iter()
            .filter_map(|(k, v)| {
                Some(Prop {
                    key: k.strip_prefix(&prefix)?.to_owned(),
                    value: Val::from_loro(v)?,
                })
            })
            .collect();
        out.sort_by(|a, b| a.key.cmp(&b.key));
        out
    }

    /// What trashing `ids` would take (05 §5, 06 §12.3), without taking it.
    pub fn trash_preview(&self, ids: &[String]) -> Result<TrashPreview> {
        let roots = ids
            .iter()
            .map(|id| self.live(id))
            .collect::<Result<Vec<_>>>()?;
        let c = self.cascade(&roots)?;
        let mut staying: Vec<Staying> = Vec::new();
        for &(n, _) in &c.unplaced {
            if !self.sees(n) || staying.iter().any(|s| s.node.id == n.to_text()) {
                continue;
            }
            let gone: HashSet<NodeId> = c.trashed.iter().copied().collect();
            let home = c
                .primaries
                .iter()
                .find(|(m, _)| *m == n)
                .map(|&(_, p)| p)
                .or_else(|| c.moved.iter().find(|m| m.0 == n).map(|m| m.1))
                .or_else(|| self.primary_of(n).filter(|p| !gone.contains(p)));
            let Some(home) = home else { continue };
            staying.push(Staying {
                node: self.linked(n),
                path: self.way(home),
            });
        }
        let gone: HashSet<NodeId> = c.trashed.iter().copied().collect();
        let mut wires = 0u32;
        for shard in self.index_shards() {
            shard.get_map("edge").for_each(|_, v| {
                let ValueOrContainer::Value(LoroValue::Map(ends)) = v else {
                    return;
                };
                let end = |k: &str| {
                    ends.get(k)
                        .and_then(LoroValue::as_string)
                        .and_then(|s| NodeId::parse(s).ok())
                };
                if let (Some(a), Some(b)) = (end("from"), end("to"))
                    && (gone.contains(&a) || gone.contains(&b))
                    && self.seen(a)
                    && self.seen(b)
                {
                    wires += 1;
                }
            });
        }
        Ok(TrashPreview {
            trashed: c.trashed.iter().map(|&n| self.linked(n)).collect(),
            staying,
            wires,
        })
    }

    /// Where node `n` is placed (05 §5, 06 §12.2): the primary first, then
    /// the others from the oldest, each with its path from the root.
    fn places(&self, n: NodeId) -> Vec<Place> {
        let primary = self.primary_of(n);
        let mut out: Vec<Place> = self
            .placements_of(n)
            .into_iter()
            .filter(|&(net, _)| self.sees(net))
            .map(|(net, _)| Place {
                net: net.to_text(),
                path: self.way(net),
                primary: Some(net) == primary,
            })
            .collect();
        // Stable: the rest keep the oldest first.
        out.sort_by_key(|p| !p.primary);
        out
    }

    /// A picture or a file into the workspace's assets (10 §11); its
    /// SHA-256 is its id and the value of a media node's `asset`.
    pub fn put_asset(&mut self, bytes: &[u8]) -> Result<String> {
        let sha = sha256(bytes);
        self.store.put_asset(&sha, bytes)?;
        Ok(sha)
    }

    pub fn asset(&self, sha: &str) -> Result<Option<Vec<u8>>> {
        if !self.asset_seen(sha) {
            return Ok(None);
        }
        Ok(self.store.asset(sha)?)
    }

    /// A copy of a node where a template is chosen (05 §7, `E`): a new node
    /// of its kind at (x, y) in `net`, with its name, fields, people and
    /// flags — the copy is no template — and its content document; a folder
    /// or a project copies everything inside it, deep, with the positions,
    /// the hand-drawn wires between the copies and the networks' wire style
    /// (05 §5 «Копировать»). `inputs` wire into the copy, as into a node made
    /// at the end of a wire being drawn (06 §5.1). One step of undo; the
    /// copied notes' text wires follow as the system's (05 §8.2 rule 4). The
    /// new node's id back.
    pub fn copy_node(
        &mut self,
        from: &str,
        net: &str,
        (x, y): (f64, f64),
        inputs: &[String],
        label: Label,
    ) -> Result<String> {
        let at = CopyAt {
            id: from.to_owned(),
            x,
            y,
            ..CopyAt::default()
        };
        let tops = self.copy_nodes(&[at], net, inputs, label)?;
        Ok(tops.into_iter().next().unwrap_or_default())
    }

    /// Copies of nodes, each at its point in `net`, as [`Self::copy_node`]
    /// makes one: `Ctrl+C` → `Ctrl+V`, `Ctrl+D`, `Alt`+drag (05 §5
    /// «Копировать», 06 §12.1). The hand-drawn wires between them come
    /// along; `inputs` wire into each. Bubbles keep their sizes by hand: a
    /// top one the size `from` gives, one inside a copied network its own
    /// there (06 §4.2). One step of undo; the copies' ids back, in the
    /// order of `from`.
    pub fn copy_nodes(
        &mut self,
        from: &[CopyAt],
        net: &str,
        inputs: &[String],
        label: Label,
    ) -> Result<Vec<String>> {
        let target = self.network(net)?;
        let children = self.children();
        // Source, copy, the copy's network, position and size; parents before children.
        let mut copies: Vec<(NodeId, NodeId, String, f64, f64, Option<String>)> = Vec::new();
        let mut stack = Vec::new();
        let mut sources = Vec::new();
        for at in from {
            let source = self.live(&at.id)?;
            if sources.contains(&source) {
                continue;
            }
            let top = match &at.copy {
                Some(id) => self.parse(id)?,
                None => NodeId::new(),
            };
            copies.push((source, top, net.to_owned(), at.x, at.y, at.size.clone()));
            stack.push((source, top));
            sources.push(source);
        }
        let tops: Vec<NodeId> = copies.iter().map(|c| c.1).collect();
        // Appearances inside stay appearances of the same nodes (05 §5):
        // (node, copy's network, x, y, size).
        let mut appear: Vec<(NodeId, NodeId, f64, f64, Option<String>)> = Vec::new();
        while let Some((s, d)) = stack.pop() {
            if !self.kind(s).is_some_and(NodeKind::has_canvas) {
                continue;
            }
            let doc = format!("net/{}", s.to_text());
            self.ensure_doc(&doc)?;
            for &child in children.get(&s).map(Vec::as_slice).unwrap_or(&[]) {
                // What the copier does not see is not copied (05 §16 rule 2).
                if !self.seen(child) {
                    continue;
                }
                let (px, py) = match read(&self.docs[&doc], "pos", &child.to_text()) {
                    Some(Val::List(p)) => (
                        p.first().and_then(Val::as_f64).unwrap_or(0.0),
                        p.get(1).and_then(Val::as_f64).unwrap_or(0.0),
                    ),
                    _ => (0.0, 0.0),
                };
                let size = read(&self.docs[&doc], "size", &child.to_text())
                    .and_then(|v| v.as_str().map(str::to_owned));
                // What lives here is copied; an appearance of a node elsewhere
                // appears in the copy too, unless it would lie in itself (05 §5).
                if self.primary_of(child) != Some(s) {
                    let network = self.kind(child).is_some_and(NodeKind::has_canvas);
                    let looped = network && (child == target || self.inside(target, child));
                    if !looped {
                        appear.push((child, d, px, py, size));
                    }
                    continue;
                }
                let copy = NodeId::new();
                copies.push((child, copy, d.to_text(), px, py, size));
                stack.push((child, copy));
            }
        }
        let made: HashMap<NodeId, NodeId> = copies.iter().map(|c| (c.0, c.1)).collect();
        let mut ops = Vec::new();
        for (s, d, parent, px, py, size) in &copies {
            let id = d.to_text();
            let kind = self.kind(*s).unwrap_or(NodeKind::Note);
            ops.push(Op::CreateNode {
                id: Some(id.clone()),
                kind,
                name: self.name(*s),
                net: parent.clone(),
                x: *px,
                y: *py,
            });
            if size.is_some() {
                ops.push(Op::SetSize {
                    id: id.clone(),
                    net: parent.clone(),
                    size: size.clone(),
                });
            }
            let a = self.attrs(*s);
            let text = |key: &str, v: Option<String>| {
                v.map(|v| Op::SetAttr {
                    id: id.clone(),
                    key: key.to_owned(),
                    value: Some(Val::str(v)),
                })
            };
            ops.extend(
                [
                    text("status", a.status),
                    text("start", a.start),
                    text("deadline", a.deadline),
                    text("priority", a.priority),
                    text("asset", a.asset),
                    text("mime", a.mime),
                    text("url", a.url),
                    text("icon", a.icon),
                    text("preview", a.preview),
                ]
                .into_iter()
                .flatten(),
            );
            if let Some(color) = a.color {
                ops.push(Op::SetAttr {
                    id: id.clone(),
                    key: "color".to_owned(),
                    value: Some(Val::Int(color)),
                });
            }
            for person in a.assignees {
                ops.push(Op::Assign {
                    id: id.clone(),
                    person,
                    on: true,
                });
            }
            // The copy of a template is no template; a template inside stays one.
            for flag in a
                .flags
                .into_iter()
                .filter(|f| !(sources.contains(s) && *f == Flag::Template))
            {
                ops.push(Op::SetFlag {
                    id: id.clone(),
                    flag,
                    on: true,
                });
            }
            if kind.has_canvas() {
                let style = read(
                    &self.docs[&format!("net/{}", s.to_text())],
                    "settings",
                    "wireStyle",
                )
                .and_then(|v| v.as_str().and_then(WireStyle::parse));
                if style.is_some() {
                    ops.push(Op::SetWireStyle { net: id, style });
                }
            }
        }
        for (node, copy, px, py, size) in &appear {
            ops.push(Op::Place {
                id: node.to_text(),
                net: copy.to_text(),
                x: *px,
                y: *py,
            });
            if size.is_some() {
                ops.push(Op::SetSize {
                    id: node.to_text(),
                    net: copy.to_text(),
                    size: size.clone(),
                });
            }
        }
        // An appearance is the same node in the copy: its wires to the copies come too.
        let mut ends = made.clone();
        for &(node, ..) in &appear {
            ends.insert(node, node);
        }
        // Wires drawn by hand between the copies; text wires come from the text.
        for shard in self.index_shards() {
            let LoroValue::Map(all) = shard.get_map("edge").get_value() else {
                continue;
            };
            for (key, v) in all.iter() {
                let Some(v) = Val::from_loro(v) else { continue };
                let end = |k: &str| {
                    v.get(k)
                        .and_then(Val::as_str)
                        .and_then(|s| NodeId::parse(s).ok())
                };
                let (Some(a), Some(b)) = (end("from"), end("to")) else {
                    continue;
                };
                let manual = ["manual", "import"]
                    .iter()
                    .any(|o| read(shard, "edgeOrigin", &format!("{key}|{o}")).is_some());
                let copied = made.contains_key(&a) || made.contains_key(&b);
                if let (true, true, Some(ca), Some(cb)) =
                    (manual, copied, ends.get(&a), ends.get(&b))
                {
                    ops.push(Op::Connect {
                        from: ca.to_text(),
                        to: cb.to_text(),
                    });
                }
            }
        }
        for top in &tops {
            for input in inputs {
                ops.push(Op::Connect {
                    from: input.clone(),
                    to: top.to_text(),
                });
            }
        }
        self.apply(&ops, label)?;
        // Content documents as the editors' pushes are: outside the step.
        let mut notes = BTreeSet::new();
        for (s, d, ..) in &copies {
            let Some(doc) = load(&self.store, &format!("content/{}", s.to_text()))? else {
                continue;
            };
            let bytes = doc.export(ExportMode::Snapshot).map_err(engine)?;
            let name = format!("content/{}", d.to_text());
            self.store.append(&name, &bytes, now_ms())?;
            self.docs.insert(name, doc);
            notes.insert(*d);
        }
        self.relink(&notes)?;
        Ok(tops.iter().map(NodeId::to_text).collect())
    }

    /// The link asset's URL, for its preview to be fetched (✅ Q-13-16).
    pub fn link_of(&self, id: &str) -> Result<Option<String>> {
        let n = self.live(id)?;
        if self.kind(n) != Some(NodeKind::Asset) {
            return Ok(None);
        }
        Ok(self.attrs(n).url)
    }

    /// A link's preview (05 §4.4, ✅ Q-13-16), fetched for `url`: the picture
    /// becomes an asset by its hash (10 §11) and the node's `preview`; the
    /// page's title becomes the node's name while the name is still the one
    /// it got with the link — its host, the link itself, or nothing. Derived
    /// from the link, so a step of the system, not of the user's undo (05
    /// §11). False when nothing changed, the node's link is another by now,
    /// or the node is locked (05 §7).
    pub fn apply_preview(
        &mut self,
        id: &str,
        url: &str,
        title: Option<&str>,
        picture: Option<&[u8]>,
    ) -> Result<bool> {
        let n = self.live(id)?;
        if self.kind(n) != Some(NodeKind::Asset)
            || self.attrs(n).url.as_deref() != Some(url)
            || self.flagged(n, Flag::Lock)
        {
            return Ok(false);
        }
        let mut ops = Vec::new();
        if let Some(bytes) = picture.filter(|b| !b.is_empty()) {
            let sha = self.put_asset(bytes)?;
            if self.attrs(n).preview.as_deref() != Some(sha.as_str()) {
                ops.push(Op::SetAttr {
                    id: id.to_owned(),
                    key: "preview".to_owned(),
                    value: Some(Val::str(sha)),
                });
            }
        }
        let title = title
            .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
            .map(|t| t.chars().take(200).collect::<String>())
            .filter(|t| !t.is_empty());
        let name = self.name(n);
        if let Some(title) = title.filter(|t| *t != name && auto_name(&name, url)) {
            ops.push(Op::Rename {
                id: id.to_owned(),
                name: title,
            });
        }
        if ops.is_empty() {
            return Ok(false);
        }
        let label = Label::new("core.change.preview");
        let step = self.commit_ops_as(ChangesetOrigin::System, &ops, label)?;
        // The page's title may be the name a ghost waits for (05 §8.5).
        self.links_after(&step, true)?;
        Ok(!step.writes.is_empty())
    }

    /// Every live node of the workspace under its primary network, for the
    /// «Слои» panel (owner, 2026-10-24: like Figma's layers); the root has
    /// no parent.
    /// Every wire whose ends are both alive (a wire of a node in the trash
    /// stays hidden, 05 §11): the 3D view draws the whole space (08 §10).
    pub fn wires(&self) -> Vec<WireEnds> {
        let mut out: Vec<WireEnds> = self
            .wires_out()
            .into_iter()
            .filter(|(from, _)| self.seen(*from))
            .flat_map(|(from, to)| {
                to.into_iter()
                    .filter(|t| self.seen(*t))
                    .map(move |t| WireEnds {
                        from: from.to_text(),
                        to: t.to_text(),
                    })
            })
            .collect();
        out.sort_by(|a, b| a.from.cmp(&b.from).then(a.to.cmp(&b.to)));
        out
    }

    pub fn tree(&self) -> Vec<TreeItem> {
        let mut out = Vec::new();
        // Every placement once, not a scan of a shard for each node.
        let places = self.placements_index();
        for shard in self.index_shards() {
            let LoroValue::Map(kinds) = shard.get_map("kind").get_value() else {
                continue;
            };
            for id in kinds.keys() {
                let Ok(n) = NodeId::parse(id) else { continue };
                if !self.seen(n) {
                    continue;
                }
                // A node with no placement left in a live network lies nowhere (05 §5).
                let placed = places.get(&n).map(Vec::as_slice).unwrap_or(&[]);
                let primary = self.primary_among(n, placed);
                if primary.is_none() && n != self.root {
                    continue;
                }
                let appears = placed
                    .iter()
                    .filter(|&&(net, _)| Some(net) != primary && self.sees(net))
                    .map(|(net, _)| net.to_text())
                    .collect();
                let kind = self.kind(n).unwrap_or(NodeKind::Note);
                let look = if kind == NodeKind::Asset {
                    self.attrs(n)
                } else {
                    Attrs::default()
                };
                out.push(TreeItem {
                    id: id.clone(),
                    name: self.name(n),
                    kind,
                    status: self.status_of(n),
                    deadline: self.text_field(n, "deadline"),
                    parent: primary.filter(|&p| self.sees(p)).map(|p| p.to_text()),
                    asset: look.asset,
                    mime: look.mime,
                    url: look.url,
                    icon: look.icon,
                    color: self.field(n, "color").and_then(|v| v.as_i64()),
                    flags: self.flags(n),
                    appears,
                });
            }
        }
        out.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
        out
    }

    /// The people of the workspace (05 §10), by name: a member's to read.
    pub fn people(&self) -> Vec<Person> {
        if self.live.sight().is_some_and(|s| s.space.is_none()) {
            return Vec::new();
        }
        let LoroValue::Map(m) = self.docs["manifest"].get_map("people").get_value() else {
            return Vec::new();
        };
        let mut out: Vec<Person> = m
            .iter()
            .filter_map(|(id, v)| {
                let v = Val::from_loro(v)?;
                Some(Person {
                    id: id.clone(),
                    name: v.get("name")?.as_str()?.to_owned(),
                    color: v.get("color").and_then(Val::as_i64).unwrap_or(0),
                })
            })
            .collect();
        out.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
        out
    }

    /// One's own icons the workspace's live nodes and kinds have (07 §6.5,
    /// 05 §4.1): «Свои» of the palette `Z`, each once, the one the most nodes
    /// have first, then by spelling. A node in the trash lends none.
    pub fn own_icons(&self) -> Vec<String> {
        let mut count: HashMap<String, usize> = HashMap::new();
        for shard in self.index_shards() {
            let LoroValue::Map(attrs) = shard.get_map("attr").get_value() else {
                continue;
            };
            for (key, v) in attrs.iter() {
                let Some(node) = key.strip_suffix("|icon") else {
                    continue;
                };
                let Some(icon) = Val::from_loro(v).and_then(|v| v.as_str().map(str::to_owned))
                else {
                    continue;
                };
                if uploaded_icon(&icon).is_none() {
                    continue;
                }
                if NodeId::parse(node).is_ok_and(|n| self.seen(n)) {
                    *count.entry(icon).or_default() += 1;
                }
            }
        }
        // A kind's icon is one the workspace has, too (05 §4.1).
        for icon in self.kind_icons().into_values() {
            if uploaded_icon(&icon).is_some() {
                *count.entry(icon).or_default() += 1;
            }
        }
        let mut out: Vec<(String, usize)> = count.into_iter().collect();
        out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        out.into_iter().map(|(icon, _)| icon).collect()
    }

    /// The kinds' icons of the workspace (05 §3 `kindIcons`, §4.1): kind's
    /// name → the icon its nodes without their own show.
    pub fn kind_icons(&self) -> BTreeMap<String, String> {
        let LoroValue::Map(m) = self.docs["manifest"].get_map("kindIcon").get_value() else {
            return BTreeMap::new();
        };
        m.iter()
            .filter_map(|(kind, v)| {
                let icon = Val::from_loro(v)?.as_str()?.to_owned();
                Some((kind.clone(), icon))
            })
            .collect()
    }

    /// The network as the canvas draws it (10 §7.3).
    pub fn network_view(&mut self, net: &str) -> Result<NetworkView> {
        let n = self.network(net)?;
        let net_id = n.to_text();
        let doc = format!("net/{net_id}");
        self.ensure_doc(&doc)?;
        let prefix = format!("{net_id}/");
        let mut ids = BTreeSet::new();
        for shard in self.index_shards() {
            if let LoroValue::Map(m) = shard.get_map("placement").get_value() {
                for key in m.keys() {
                    if let Some(node) = key.strip_prefix(&prefix) {
                        ids.insert(node.to_owned());
                    }
                }
            }
        }
        // Lists show their ticks (05 §6.4): their documents stay in memory.
        for id in &ids {
            if let Ok(node) = NodeId::parse(id)
                && self.alive(node)
                && self.kind(node) == Some(NodeKind::Checklist)
            {
                self.ensure_doc(&format!("content/{id}"))?;
            }
        }
        let (children, wires) = self.shown();
        let pos = &self.docs[&doc];
        let mut nodes = Vec::new();
        for id in &ids {
            let Ok(node) = NodeId::parse(id) else {
                continue;
            };
            if !self.seen(node) {
                continue;
            }
            let (x, y) = match read(pos, "pos", id) {
                Some(Val::List(p)) => (
                    p.first().and_then(Val::as_f64).unwrap_or(0.0),
                    p.get(1).and_then(Val::as_f64).unwrap_or(0.0),
                ),
                _ => (0.0, 0.0),
            };
            let kind = self.kind(node).unwrap_or(NodeKind::Note);
            let size = read(pos, "size", id).and_then(|v| v.as_str().map(str::to_owned));
            nodes.push(ViewNode {
                id: id.clone(),
                kind,
                name: self.name(node),
                x,
                y,
                attrs: self.attrs(node),
                fold: self.fold_of(node, kind, &children, &wires),
                external: 0,
                appearance: false,
                places: 0,
                size,
            });
        }
        let (external, rollups) = self.beyond(&nodes, &wires);
        let index = self.placements_index();
        for v in &mut nodes {
            v.external = external.get(v.id.as_str()).copied().unwrap_or(0);
            // An appearance and «×N» (05 §5, 06 §12.2).
            if let Ok(node) = NodeId::parse(&v.id) {
                let places = index.get(&node).map_or(0, |placed| {
                    placed.iter().filter(|&&(net, _)| self.sees(net)).count()
                });
                v.places = u32::try_from(places).unwrap_or(u32::MAX);
                v.appearance = node != self.root && self.primary_of(node) != Some(n);
            }
        }
        let shown: BTreeSet<&str> = nodes.iter().map(|v| v.id.as_str()).collect();
        let mut edges = Vec::new();
        let mut ghosts = Vec::new();
        // Notes and boards here whose text leads to a node closed to the
        // person: a ghost for them (05 §16 rule 2).
        let mut veiled: BTreeSet<NodeId> = BTreeSet::new();
        for shard in self.index_shards() {
            let LoroValue::Map(all) = shard.get_map("edge").get_value() else {
                continue;
            };
            let origins: BTreeMap<String, ()> = match shard.get_map("edgeOrigin").get_value() {
                LoroValue::Map(o) => o.keys().map(|k| (k.clone(), ())).collect(),
                _ => BTreeMap::new(),
            };
            for (key, v) in all.iter() {
                let Some(v) = Val::from_loro(v) else { continue };
                let Some(from) = v.get("from").and_then(Val::as_str) else {
                    continue;
                };
                if let Some(name) = v.get("ghost").and_then(Val::as_str) {
                    if shown.contains(from) {
                        ghosts.push(ViewGhost {
                            edge: key.clone(),
                            from: from.to_owned(),
                            name: name.to_owned(),
                        });
                    }
                    continue;
                }
                let Some(to) = v.get("to").and_then(Val::as_str) else {
                    continue;
                };
                let has = |o: &str| origins.contains_key(&format!("{key}|{o}"));
                if shown.contains(from)
                    && has("text")
                    && let (Ok(from), Ok(to)) = (NodeId::parse(from), NodeId::parse(to))
                    && self.alive(to)
                    && !self.sees(to)
                {
                    veiled.insert(from);
                    continue;
                }
                if !shown.contains(from) || !shown.contains(to) {
                    continue;
                }
                edges.push((
                    key.clone(),
                    ViewEdge {
                        from: from.to_owned(),
                        to: to.to_owned(),
                        text: has("text"),
                        manual: has("manual") || has("import"),
                        dots: Vec::new(),
                    },
                ));
            }
        }
        // The dots the shown wires go through, and the pinned ones (05 §9.2).
        let keys: HashSet<&str> = edges.iter().map(|(k, _)| k.as_str()).collect();
        let (mut routes, dots) = self.view_dots(&doc, &keys);
        let mut edges: Vec<ViewEdge> = edges
            .into_iter()
            .map(|(k, mut e)| {
                e.dots = routes.remove(&k).unwrap_or_default();
                e
            })
            .collect();
        edges.sort_by(|a, b| (&a.from, &a.to).cmp(&(&b.from, &b.to)));
        for from in veiled {
            for (key, name) in self.veiled(from)? {
                ghosts.push(ViewGhost {
                    edge: EdgeKey::to_ghost(from, &key).to_text(),
                    from: from.to_text(),
                    name,
                });
            }
        }
        ghosts.sort_by(|a, b| (&a.from, &a.name, &a.edge).cmp(&(&b.from, &b.name, &b.edge)));
        let path = self.way(n);
        let pos = &self.docs[&doc];
        let wire_style =
            read(pos, "settings", "wireStyle").and_then(|v| v.as_str().and_then(WireStyle::parse));
        let background = read(pos, "settings", "background").and_then(|v| background_of(&v));
        let workspace_background = if n == self.root {
            None
        } else {
            let root = format!("net/{}", self.root.to_text());
            self.ensure_doc(&root)?;
            read(&self.docs[&root], "settings", "background").and_then(|v| background_of(&v))
        };
        Ok(NetworkView {
            net: net_id,
            name: self.name(n),
            path,
            nodes,
            edges,
            ghosts,
            rollups,
            dots,
            wire_style,
            background,
            workspace_background,
            kind_icons: self.kind_icons(),
        })
    }

    /// The wires of node `id` in network `net` whose other end is not placed
    /// there (05 §8.3, 06 §14): inputs first, then outputs, each by name.
    /// Ends in the trash count for nothing, as in «↗N».
    pub fn external_wires(&mut self, net: &str, id: &str) -> Result<Vec<ExternalWire>> {
        let view = self.network_view(net)?;
        let node = self.live(id)?;
        let node_id = node.to_text();
        let placed: HashSet<&str> = view.nodes.iter().map(|v| v.id.as_str()).collect();
        if !placed.contains(node_id.as_str()) {
            return Err(invalid(format!("{id} is not placed in {net}")));
        }
        let mut out = Vec::new();
        for shard in self.index_shards() {
            let LoroValue::Map(all) = shard.get_map("edge").get_value() else {
                continue;
            };
            for (key, v) in all.iter() {
                let Some(v) = Val::from_loro(v) else { continue };
                let end = |k: &str| {
                    v.get(k)
                        .and_then(Val::as_str)
                        .and_then(|s| NodeId::parse(s).ok())
                };
                let (Some(from), Some(to)) = (end("from"), end("to")) else {
                    continue;
                };
                let (other, incoming) = match (from == node, to == node) {
                    (true, false) => (to, false),
                    (false, true) => (from, true),
                    _ => continue,
                };
                let other_id = other.to_text();
                if placed.contains(other_id.as_str()) || !self.seen(other) {
                    continue;
                }
                let has = |o: &str| read(shard, "edgeOrigin", &format!("{key}|{o}")).is_some();
                out.push(ExternalWire {
                    name: self.name(other),
                    kind: self.kind(other).unwrap_or(NodeKind::Note),
                    incoming,
                    text: has("text"),
                    manual: has("manual") || has("import"),
                    path: self
                        .primary_of(other)
                        .map(|p| self.way(p))
                        .unwrap_or_default(),
                    id: other_id,
                });
            }
        }
        out.sort_by(|a, b| (!a.incoming, &a.name, &a.id).cmp(&(!b.incoming, &b.name, &b.id)));
        Ok(out)
    }

    /// The wires of a network's nodes that leave it (05 §8.3): their count
    /// per node, «↗N», and the roll-up wires — a wire whose other end lies
    /// inside a network placed here is drawn to that network's bubble, the
    /// wires between the same two bubbles counted together whichever way
    /// they go (06 §13.3). Ends in the trash count for nothing.
    fn beyond(
        &self,
        nodes: &[ViewNode],
        wires: &HashMap<NodeId, Vec<NodeId>>,
    ) -> (HashMap<String, u32>, Vec<ViewRollup>) {
        let placed: HashSet<NodeId> = nodes
            .iter()
            .filter_map(|v| NodeId::parse(&v.id).ok())
            .collect();
        let mut inside: HashMap<NodeId, Option<NodeId>> = HashMap::new();
        let mut bubble = |n: NodeId| -> Option<NodeId> {
            if placed.contains(&n) {
                return Some(n);
            }
            *inside
                .entry(n)
                .or_insert_with(|| self.ancestors(n).into_iter().find(|a| placed.contains(a)))
        };
        let mut external: HashMap<String, u32> = HashMap::new();
        let mut rolled: BTreeMap<(NodeId, NodeId), u32> = BTreeMap::new();
        for (&a, tos) in wires {
            if !self.alive(a) {
                continue;
            }
            for &b in tos {
                let (here_a, here_b) = (placed.contains(&a), placed.contains(&b));
                if (here_a && here_b) || !self.alive(b) {
                    continue;
                }
                for (n, here) in [(a, here_a), (b, here_b)] {
                    if here {
                        *external.entry(n.to_text()).or_default() += 1;
                    }
                }
                if let (Some(x), Some(y)) = (bubble(a), bubble(b))
                    && x != y
                {
                    *rolled.entry((x.min(y), x.max(y))).or_default() += 1;
                }
            }
        }
        let rollups = rolled
            .into_iter()
            .map(|((a, b), count)| ViewRollup {
                a: a.to_text(),
                b: b.to_text(),
                count,
            })
            .collect();
        (external, rollups)
    }

    /// Nodes in the trash, newest first: what went inside a network in the
    /// same step is no item of its own, it comes back with the network (05 §5).
    pub fn trash(&self) -> Vec<TrashItem> {
        let batch_of = |n: NodeId| {
            self.field(n, "trashBatch")
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_default()
        };
        let mut out = Vec::new();
        for shard in self.index_shards() {
            let LoroValue::Map(m) = shard.get_map("trashedAt").get_value() else {
                continue;
            };
            for (id, at) in m.iter() {
                let Ok(n) = NodeId::parse(id) else { continue };
                // What one may bring back (05 §16 rule 9): one's own board,
                // and the rest — an editor of the workspace.
                if !self.sees(n) || !self.brings_back(n) {
                    continue;
                }
                let batch = batch_of(n);
                let home = self
                    .field(n, "primaryNet")
                    .and_then(|v| v.as_str().and_then(|s| NodeId::parse(s).ok()));
                let inside = home.is_some_and(|h| {
                    self.field(h, "trashedAt").is_some()
                        && !batch.is_empty()
                        && batch_of(h) == batch
                });
                if inside {
                    continue;
                }
                out.push(TrashItem {
                    id: id.clone(),
                    kind: self.kind(n).unwrap_or(NodeKind::Note),
                    name: self.name(n),
                    trashed_at: Val::from_loro(at).and_then(|v| v.as_i64()).unwrap_or(0),
                    batch,
                });
            }
        }
        out.sort_by(|a, b| b.trashed_at.cmp(&a.trashed_at).then(a.id.cmp(&b.id)));
        out
    }
}

fn load<S: Store>(store: &S, doc: &str) -> Result<Option<LoroDoc>> {
    let Some(StoredDoc { snapshot, updates }) = store.load(doc)? else {
        return Ok(None);
    };
    let d = LoroDoc::new();
    if let Some(s) = snapshot {
        d.import(&s).map_err(engine)?;
    }
    if !updates.is_empty() {
        d.import_batch(&updates).map_err(engine)?;
    }
    Ok(Some(d))
}
