//! Strata core (15 §2.2).
//!
//! Domain operations, invariants, the CRDT documents, the changeset journal
//! and undo live here (15 §1.4 principle 1): the desktop shell, the CLI, the
//! browser build and later MCP and the server call the same code.
//!
//! - [`workspace`]: documents of 10 §2, operations of 10 §4, changesets and
//!   undo of 05 §11, the network view of 10 §7.3;
//! - [`ops`]: the operations the UI sends; [`api`]: every call as JSON, the
//!   same for the desktop shell and the browser build;
//! - [`store`]: where documents and changesets live; [`sqlite`]: the
//!   workspace folder and its `store.sqlite` (10 §3.1–3.3); [`folder`]: its
//!   `.lock` and daily backups (10 §3.5–3.6); [`backups`]: which copies of a
//!   store are made and kept, the folder's and the browser's alike;
//!   [`doctor`]: `strata doctor` and `strata backup verify` (11 §4.1);
//! - [`home`]: the workspaces of this device for the home screen (✅ Q-16-12);
//! - [`archive`]: `.strata.zip`, a workspace as one file (10 §3.5);
//! - `preview`: a link's preview fetched from its page (ADR-0012), native only;
//! - [`vault`]: a vault of Obsidian as files, its config, JSON Canvas and
//!   Excalidraw drawings; [`Workspace::import_vault`] takes it in (13 §2–3);
//!   [`synth`]: V-10k, the vault the import is measured on (14 §1.3).

pub mod api;
pub mod archive;
pub mod backups;
pub mod changeset;
#[cfg(feature = "sqlite")]
pub mod doctor;
#[cfg(feature = "sqlite")]
pub mod folder;
#[cfg(feature = "sqlite")]
pub mod home;
pub mod ops;
#[cfg(feature = "net")]
pub mod preview;
#[cfg(feature = "sqlite")]
pub mod second;
#[cfg(feature = "sqlite")]
pub mod sqlite;
pub mod store;
pub mod synth;
pub mod value;
pub mod vault;
pub mod workspace;

pub use changeset::{Changeset, KeyWrite, Label, RevertReport, TextEdit};
pub use ops::{BACKGROUND_PRESETS, Background, Op, WireStyle};
pub use store::{ChangesetHead, MemoryStore, Status, Store, StoreError, StoredDoc};
pub use strata_model as model;
pub use strata_model::Flag;
pub use workspace::{
    Attrs, BoardFacts, Changes, CopyAt, CoreError, Edited, ExternalWire, Fold, History,
    ImportBatch, ImportCounts, ImportItem, ImportOptions, ImportProgress, ImportReport,
    ImportShadow, Journal, JournalEntry, JournalKind, JournalRef, LinkTarget, LinkTargets, Linked,
    NetworkView, NodeDetails, Noticed, OWNED, OwnedNode, PathHit, PathMissing, PathText, Person,
    Place, Placeable, PlannedImport, Prop, ReadyBatch, Resolved, Role, Session, Sight, Staying,
    Taken, TrashItem, TrashPreview, TreeItem, ViewDot, ViewEdge, ViewGhost, ViewNode, WireEnds,
    Workspace, escape_segment, parse_path, path_text,
};

/// Version of the core, shared by every binary built from this workspace.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Short description of the build, shown by `strata --version` and the desktop "About".
pub fn build_info() -> String {
    format!(
        "strata-core {VERSION} ({}-{})",
        std::env::consts::OS,
        std::env::consts::ARCH
    )
}

#[cfg(test)]
mod tests;
