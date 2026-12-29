//! Where a workspace's documents and changesets live (10 §3.2): a store
//! behind a trait. `MemoryStore` keeps them in memory (tests, the browser
//! build); the SQLite store of the workspace folder implements the same
//! trait.
//!
//! One changeset is one commit: the updates of every document it touched
//! and the changeset itself, all or nothing (10 §3.3).

use crate::changeset::{Changeset, Label};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// Where a changeset stands (10 §9.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// A long task's changeset while its parts are being written.
    InProgress,
    Applied,
    Reverted,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InProgress => "in-progress",
            Self::Applied => "applied",
            Self::Reverted => "reverted",
        }
    }

    /// As stored; `done` — what `applied` was written as before 2026-10-31.
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "in-progress" => Some(Self::InProgress),
            "applied" | "done" => Some(Self::Applied),
            "reverted" => Some(Self::Reverted),
            _ => None,
        }
    }
}

/// A changeset without its writes (10 §9.1): what «История изменений» lists
/// (06 §1.2) — a journal of thousands reads fast, an import of 10 000 notes
/// among them.
#[derive(Clone, Debug, PartialEq)]
pub struct ChangesetHead {
    pub id: String,
    pub ts: i64,
    pub origin: strata_model::ChangesetOrigin,
    pub label: Label,
    pub author: Option<String>,
    pub reverts: Option<String>,
    pub status: Status,
}

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("storage: {0}")]
    Io(String),
    /// The workspace's folder is open in another process (10 §3.6): who, as its `.lock` says.
    #[error("the workspace is open in another process ({0})")]
    Locked(String),
    /// A copy of the store that cannot be restored (10 §3.5): damaged, or of another workspace.
    #[error("the copy cannot be restored: {0}")]
    Damaged(String),
    /// The workspace's own store is damaged (NFR-76): it is not opened, a copy is offered.
    #[error("the workspace's store is damaged: {0}")]
    Corrupt(String),
}

/// A document as stored: a snapshot and the updates after it, in order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct StoredDoc {
    pub snapshot: Option<Vec<u8>>,
    pub updates: Vec<Vec<u8>>,
}

pub trait Store {
    /// A document by its id (`manifest`, `sys`, `index/0/3`, `net/<id>`, `content/<id>`).
    fn load(&self, doc_id: &str) -> Result<Option<StoredDoc>, StoreError>;
    /// The updates of one changeset and the changeset, in one transaction.
    fn commit(
        &mut self,
        changeset: &Changeset,
        updates: &[(String, Vec<u8>)],
    ) -> Result<(), StoreError>;
    /// A part of a long task's changeset (10 §3.3): its updates and its
    /// writes (`changeset.writes` — this part's only) in one transaction.
    /// The first part opens the changeset as `in-progress`; every part
    /// carries its id; it stays in progress until [`Store::close`].
    fn commit_part(
        &mut self,
        changeset: &Changeset,
        updates: &[(String, Vec<u8>)],
    ) -> Result<(), StoreError>;
    /// A long task's changeset ends: `applied` — every part is written,
    /// `reverted` — taken back after it broke off (10 §9.1, §9.3).
    fn close(&mut self, id: &str, status: Status) -> Result<(), StoreError>;
    /// Changesets a long task left `in-progress`, every part's writes in
    /// them: the app stopped in the middle (10 §3.3, NFR-71).
    fn unfinished(&self) -> Result<Vec<Changeset>, StoreError>;
    /// Every changeset, oldest first; a long one with all its parts' writes.
    fn changesets(&self) -> Result<Vec<Changeset>, StoreError>;
    /// Every changeset's head, oldest first: the journal without the writes.
    fn heads(&self) -> Result<Vec<ChangesetHead>, StoreError>;
    /// One changeset with its writes, a long one's with all its parts'.
    fn changeset(&self, id: &str) -> Result<Option<Changeset>, StoreError>;
    /// An update of a content document outside any changeset: an editor's
    /// typing (15 §3.4), which has its own undo.
    fn append(&mut self, doc_id: &str, update: &[u8], ts: i64) -> Result<(), StoreError>;
    /// Every document in the store: an archive takes them all (10 §3.5).
    fn doc_ids(&self) -> Result<Vec<String>, StoreError>;
    /// Documents gone for good with their history (10 §10.4, a node purged
    /// from the trash), in one transaction; ones not there are nothing.
    fn drop_docs(&mut self, doc_ids: &[String]) -> Result<(), StoreError>;
    /// The documents (as snapshots) and the journal of an archive, into an
    /// empty store, at once.
    fn restore(
        &mut self,
        docs: &[(String, Vec<u8>)],
        changesets: &[Changeset],
    ) -> Result<(), StoreError>;
    /// An asset (10 §11): bytes by their SHA-256, written once, never changed.
    fn put_asset(&mut self, sha: &str, bytes: &[u8]) -> Result<(), StoreError>;
    fn asset(&self, sha: &str) -> Result<Option<Vec<u8>>, StoreError>;
    /// Every asset's SHA-256: an archive takes them all.
    fn asset_ids(&self) -> Result<Vec<String>, StoreError>;
}

/// A store in memory: the same contract, nothing on disk. The browser
/// build keeps it between sessions as bytes ([`MemoryStore::to_bytes`]).
#[derive(Debug, Default)]
pub struct MemoryStore {
    docs: BTreeMap<String, StoredDoc>,
    changesets: Vec<Changeset>,
    /// Long tasks' changesets still in progress, by id.
    open: BTreeSet<String>,
    /// Long tasks' changesets taken back after they broke off (10 §3.3).
    reverted: BTreeSet<String>,
    assets: BTreeMap<String, Vec<u8>>,
    /// Writes since the store was made or read: the browser keeps the
    /// bytes after any call that changed it ([`MemoryStore::revision`]).
    revision: u64,
}

/// [`MemoryStore`] as JSON: updates and assets in base64.
#[derive(Serialize, Deserialize)]
struct Dump {
    docs: BTreeMap<String, Vec<String>>,
    changesets: Vec<Changeset>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    open: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    reverted: BTreeSet<String>,
    #[serde(default)]
    assets: BTreeMap<String, String>,
}

impl MemoryStore {
    /// How many writes the store has taken since it was made or read: a
    /// call that leaves it as it was wrote nothing. The browser keeps the
    /// store's bytes after every call that moved it, whatever the call
    /// (10 §3.3) — a list of the calls that write would miss the next one.
    pub fn revision(&self) -> u64 {
        self.revision
    }

    /// Everything in the store, for the browser to keep (IndexedDB).
    pub fn to_bytes(&self) -> Vec<u8> {
        let dump = Dump {
            docs: self
                .docs
                .iter()
                .map(|(id, d)| {
                    let all = d.snapshot.iter().chain(&d.updates);
                    (id.clone(), all.map(|b| B64.encode(b)).collect())
                })
                .collect(),
            changesets: self.changesets.clone(),
            open: self.open.clone(),
            reverted: self.reverted.clone(),
            assets: self
                .assets
                .iter()
                .map(|(sha, b)| (sha.clone(), B64.encode(b)))
                .collect(),
        };
        serde_json::to_vec(&dump).unwrap_or_default()
    }

    /// A store back from [`MemoryStore::to_bytes`].
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, StoreError> {
        let dump: Dump =
            serde_json::from_slice(bytes).map_err(|e| StoreError::Io(e.to_string()))?;
        let mut docs = BTreeMap::new();
        for (id, updates) in dump.docs {
            let updates = updates
                .iter()
                .map(|u| B64.decode(u).map_err(|e| StoreError::Io(e.to_string())))
                .collect::<Result<_, _>>()?;
            docs.insert(
                id,
                StoredDoc {
                    snapshot: None,
                    updates,
                },
            );
        }
        let mut assets = BTreeMap::new();
        for (sha, b) in dump.assets {
            assets.insert(
                sha,
                B64.decode(b).map_err(|e| StoreError::Io(e.to_string()))?,
            );
        }
        Ok(Self {
            docs,
            changesets: dump.changesets,
            open: dump.open,
            reverted: dump.reverted,
            assets,
            revision: 0,
        })
    }
}

impl Store for MemoryStore {
    fn load(&self, doc_id: &str) -> Result<Option<StoredDoc>, StoreError> {
        Ok(self.docs.get(doc_id).cloned())
    }

    fn commit(
        &mut self,
        changeset: &Changeset,
        updates: &[(String, Vec<u8>)],
    ) -> Result<(), StoreError> {
        for (doc, bytes) in updates {
            self.docs
                .entry(doc.clone())
                .or_default()
                .updates
                .push(bytes.clone());
        }
        self.changesets.push(changeset.clone());
        self.revision += 1;
        Ok(())
    }

    fn commit_part(
        &mut self,
        changeset: &Changeset,
        updates: &[(String, Vec<u8>)],
    ) -> Result<(), StoreError> {
        for (doc, bytes) in updates {
            self.docs
                .entry(doc.clone())
                .or_default()
                .updates
                .push(bytes.clone());
        }
        match self.changesets.iter_mut().find(|c| c.id == changeset.id) {
            Some(c) => c.writes.extend(changeset.writes.iter().cloned()),
            None => {
                self.changesets.push(changeset.clone());
                self.open.insert(changeset.id.clone());
            }
        }
        self.revision += 1;
        Ok(())
    }

    fn close(&mut self, id: &str, status: Status) -> Result<(), StoreError> {
        match status {
            Status::InProgress => {
                self.reverted.remove(id);
                self.open.insert(id.to_owned());
            }
            Status::Applied => {
                self.open.remove(id);
                self.reverted.remove(id);
            }
            Status::Reverted => {
                self.open.remove(id);
                self.reverted.insert(id.to_owned());
            }
        }
        self.revision += 1;
        Ok(())
    }

    fn unfinished(&self) -> Result<Vec<Changeset>, StoreError> {
        Ok(self
            .changesets
            .iter()
            .filter(|c| self.open.contains(&c.id))
            .cloned()
            .collect())
    }

    fn changesets(&self) -> Result<Vec<Changeset>, StoreError> {
        Ok(self.changesets.clone())
    }

    fn heads(&self) -> Result<Vec<ChangesetHead>, StoreError> {
        Ok(self
            .changesets
            .iter()
            .map(|c| ChangesetHead {
                id: c.id.clone(),
                ts: c.ts,
                origin: c.origin.clone(),
                label: c.label.clone(),
                author: c.author.clone(),
                reverts: c.reverts.clone(),
                status: if self.open.contains(&c.id) {
                    Status::InProgress
                } else if self.reverted.contains(&c.id) {
                    Status::Reverted
                } else {
                    Status::Applied
                },
            })
            .collect())
    }

    fn changeset(&self, id: &str) -> Result<Option<Changeset>, StoreError> {
        Ok(self.changesets.iter().find(|c| c.id == id).cloned())
    }

    fn append(&mut self, doc_id: &str, update: &[u8], _ts: i64) -> Result<(), StoreError> {
        self.docs
            .entry(doc_id.to_owned())
            .or_default()
            .updates
            .push(update.to_vec());
        self.revision += 1;
        Ok(())
    }

    fn doc_ids(&self) -> Result<Vec<String>, StoreError> {
        Ok(self.docs.keys().cloned().collect())
    }

    fn drop_docs(&mut self, doc_ids: &[String]) -> Result<(), StoreError> {
        for id in doc_ids {
            self.docs.remove(id);
        }
        self.revision += 1;
        Ok(())
    }

    fn restore(
        &mut self,
        docs: &[(String, Vec<u8>)],
        changesets: &[Changeset],
    ) -> Result<(), StoreError> {
        for (id, snapshot) in docs {
            self.docs.insert(
                id.clone(),
                StoredDoc {
                    snapshot: Some(snapshot.clone()),
                    updates: Vec::new(),
                },
            );
        }
        self.changesets.extend(changesets.iter().cloned());
        self.revision += 1;
        Ok(())
    }

    fn put_asset(&mut self, sha: &str, bytes: &[u8]) -> Result<(), StoreError> {
        if sha.len() != 64
            || !sha
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(StoreError::Io(format!("bad asset sha {sha}")));
        }
        let actual = {
            use sha2::Digest;
            let mut h = sha2::Sha256::new();
            h.update(bytes);
            h.finalize()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        };
        if actual != sha {
            return Err(StoreError::Io(format!(
                "asset {sha} does not match content hash {actual}"
            )));
        }
        // Written once, never changed (10 §11): the same bytes again write nothing.
        if !self.assets.contains_key(sha) {
            self.assets.insert(sha.to_owned(), bytes.to_vec());
            self.revision += 1;
        }
        Ok(())
    }

    fn asset(&self, sha: &str) -> Result<Option<Vec<u8>>, StoreError> {
        Ok(self.assets.get(sha).cloned())
    }

    fn asset_ids(&self) -> Result<Vec<String>, StoreError> {
        Ok(self.assets.keys().cloned().collect())
    }
}
