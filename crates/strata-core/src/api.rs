//! The core's calls as JSON (15 §2.5 `Backend`): one entry point for every
//! shell. The desktop passes it through a Tauri command, the browser build
//! through WASM; the UI sends the same requests to both (15 §1.4 principle 3).

use crate::changeset::{Label, RevertReport};
use crate::ops::Op;
use crate::store::Store;
use crate::vault::{Vault, VaultFile};
pub use crate::workspace::CopyAt;
use crate::workspace::{
    BoardFacts, Edited, ExternalWire, History, ImportOptions, ImportProgress, Journal, LinkTargets,
    NetworkView, NodeDetails, Person, Placeable, Resolved, TrashItem, TrashPreview, TreeItem,
    WireEnds, Workspace,
};

/// Rows of «История изменений» a page brings unless asked otherwise.
const JOURNAL_PAGE: usize = 100;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "call", rename_all = "camelCase")]
pub enum Request {
    /// The workspace's id and root network.
    Workspace,
    /// A network for the canvas.
    View {
        net: String,
    },
    /// Operations as one changeset, one step of undo; with `amend`, added
    /// to the last step (the rest of a gesture).
    Apply {
        ops: Vec<Op>,
        label: Label,
        #[serde(default)]
        amend: bool,
    },
    /// A copy of a node at (x, y) in `net`, everything inside it too: a
    /// template chosen in the Tab menu (05 §7); `inputs` wire into it. One
    /// step of undo.
    CopyNode {
        from: String,
        net: String,
        x: f64,
        y: f64,
        #[serde(default)]
        inputs: Vec<String>,
        label: Label,
    },
    /// Copies of nodes in `net`, each at its point, everything inside them
    /// too: `Ctrl+C` → `Ctrl+V` (06 §12.1). One step of undo.
    CopyNodes {
        nodes: Vec<CopyAt>,
        net: String,
        label: Label,
    },
    /// Which of `ids` network `net` may not hold, and which lie in it
    /// already (05 §5 rules 3–4): «⊘» before a drop or a paste.
    Placeable {
        net: String,
        ids: Vec<String>,
    },
    Undo,
    Redo,
    /// The last step reverted and forgotten: a gesture cancelled with Esc.
    Cancel,
    History,
    /// A page of «История изменений» (06 §1.2): the newest first, older
    /// than row `before` when given; 100 rows unless `limit` says.
    Journal {
        #[serde(default)]
        before: Option<String>,
        #[serde(default)]
        limit: Option<usize>,
    },
    /// The live nodes a changeset of the journal touched: «Показать».
    ChangesetNodes {
        id: String,
    },
    /// «Откатить» a changeset of the journal (10 §9.3): one step of undo.
    RevertChangeset {
        id: String,
    },
    Trash,
    /// What trashing `ids` would take, without taking it (06 §12.3).
    TrashPreview {
        ids: Vec<String>,
    },
    /// «Очистить корзину» (06 §12.4): every node in the trash gone for
    /// good, outside undo; `dry` — only which ones would go.
    PurgeTrash {
        #[serde(default)]
        dry: bool,
    },
    /// A content document for an editor (`content/<id>`).
    OpenDoc {
        doc: String,
    },
    /// An editor's updates of a content document, in base64.
    PushDoc {
        doc: String,
        update: String,
    },
    /// What a content document has that an editor at `since` — its Loro
    /// version vector, encoded, in base64 — has not: the core's own edits.
    PullDoc {
        doc: String,
        since: String,
    },
    /// The content documents the core changed after its edit `since`: the
    /// links a rename rewrote (13 §6.5).
    Edited {
        since: u64,
    },
    /// One node for the properties panel.
    Node {
        id: String,
    },
    /// Every network for the «Структура» tree.
    Tree,
    /// Every live wire, for the 3D view (08 §10).
    Wires,
    /// The wires of `id` in `net` to nodes not placed there: «↗N» (05 §8.3).
    External {
        net: String,
        id: String,
    },
    People,
    /// One's own icons the live nodes have (07 §6.5): «Свои» of the palette `Z`.
    OwnIcons,
    /// A picture or a file, in base64; answers its SHA-256.
    PutAsset {
        bytes: String,
    },
    Asset {
        sha: String,
    },
    /// What the window says of a board before it goes to a server or is
    /// copied from one (05 §17, 06 §21).
    BoardFacts {
        id: String,
    },
    /// A board as an archive that holds it alone, in base64 (05 §17 rule 1).
    BoardArchive {
        id: String,
    },
    /// The board of such an archive into the root, one step of undo (05 §17
    /// rule 2); `id` — the sender's choice, a new one when none.
    TakeBoard {
        zip: String,
        #[serde(default)]
        id: Option<String>,
    },
    /// A vault of Obsidian (13 §2–3) into network `net`, the root when
    /// none: its files, bytes in base64 — what a browser's folder picker
    /// gives. The import is planned; its batches follow by `importStep`
    /// (13 §3.3), and the workspace takes no other change till its end.
    ImportVault {
        name: String,
        files: Vec<VaultFile>,
        #[serde(default)]
        net: Option<String>,
        #[serde(default)]
        options: ImportOptions,
    },
    /// V-10k of `notes` notes (14 §1.3), made by the core and imported as
    /// a vault is: the benchmark's `import` scenario (14 §6, NFR-41).
    ImportSynth {
        notes: usize,
        #[serde(default)]
        options: ImportOptions,
    },
    /// The import's next batch; the last one gives the report.
    ImportStep,
    /// The import stops and is taken back whole.
    ImportCancel,
    /// Where an import stands, if one is under way.
    ImportProgress,
    /// A long task the app left in the middle (10 §3.3, NFR-71).
    Interrupted,
    /// «Оставить» (`keep`) or «Откатить» what that task wrote.
    SettleInterrupted {
        keep: bool,
    },
    /// What path `path` names (09 §4.4) from `base`, the entry path of the
    /// network one is in: ids from the root.
    Resolve {
        path: String,
        #[serde(default)]
        base: Vec<String>,
    },
    /// The nodes a link of `note` may name, the nearest first (13 §3.5).
    LinkTargets {
        note: String,
        link: String,
    },
    /// `note`'s links to `link` written as the shortest path to `target`,
    /// what was written kept as the text with `alias` (13 §3.6): one step.
    PinLink {
        note: String,
        link: String,
        target: String,
        #[serde(default)]
        alias: bool,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Response {
    Workspace {
        id: String,
        root: String,
    },
    /// Boxed: a network's view is many times the size of the other answers.
    View {
        view: Box<NetworkView>,
    },
    /// The step was taken; the undo and redo steps after it. No changeset
    /// when an amend only renamed the step.
    Applied {
        changeset: Option<String>,
        history: History,
    },
    /// The copy is made: its id, the undo and redo steps after it.
    Copied {
        id: String,
        history: History,
    },
    /// The copies are made: their ids in the order asked, the undo and redo
    /// steps after them.
    CopiedMany {
        ids: Vec<String>,
        history: History,
    },
    Placeable {
        placeable: Placeable,
    },
    /// An undo or redo: `None` when there was nothing to undo or redo.
    Reverted {
        report: Option<RevertReport>,
        history: History,
    },
    History {
        history: History,
    },
    Journal {
        journal: Journal,
    },
    ChangesetNodes {
        nodes: Vec<String>,
    },
    Trash {
        items: Vec<TrashItem>,
    },
    TrashPreview {
        preview: TrashPreview,
    },
    /// The nodes gone for good, or that would go when `dry`; the undo and
    /// redo steps after it — none after a purge (05 §11).
    Purged {
        gone: Vec<String>,
        history: History,
    },
    /// A content document as a Loro snapshot in base64.
    Doc {
        doc: String,
        snapshot: String,
    },
    /// The updates are stored; `wires` when the note's text wires changed.
    Pushed {
        wires: bool,
    },
    /// Updates of a content document for an editor, in base64; empty — none.
    Updates {
        doc: String,
        update: String,
    },
    Edited {
        edited: Edited,
    },
    Node {
        node: Box<NodeDetails>,
    },
    Tree {
        items: Vec<TreeItem>,
    },
    Wires {
        wires: Vec<WireEnds>,
    },
    External {
        wires: Vec<ExternalWire>,
    },
    People {
        people: Vec<Person>,
    },
    OwnIcons {
        icons: Vec<String>,
    },
    /// An asset: its id, and its bytes in base64 when asked for.
    Asset {
        sha: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bytes: Option<String>,
    },
    BoardFacts {
        facts: BoardFacts,
    },
    /// `.strata.zip` in base64.
    BoardArchive {
        zip: String,
    },
    /// The board is in the root as `id`; `again` — the same transfer had
    /// brought it before (05 §17 rule 3).
    Taken {
        id: String,
        again: bool,
        history: History,
    },
    /// Where the import stands (13 §3.3): none when there is none; its
    /// report (13 §3.6) once the last batch is in. The undo and redo steps.
    Importing {
        progress: Option<ImportProgress>,
        history: History,
    },
    /// The long task the app left in the middle, if any.
    Interrupted {
        label: Option<Label>,
    },
    LinkTargets {
        targets: LinkTargets,
    },
    Resolved {
        resolved: Resolved,
    },
    /// The call failed; `invalid` when the model refused it (nothing was written).
    Error {
        message: String,
        invalid: bool,
        /// What the interface words in its own way (`CoreError::code`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
    },
}

pub fn handle<S: Store>(ws: &mut Workspace<S>, request: Request) -> Response {
    let result = match request {
        Request::Workspace => Ok(Response::Workspace {
            id: ws.id().to_owned(),
            root: ws.root(),
        }),
        Request::View { net } => ws.network_view(&net).map(|view| Response::View {
            view: Box::new(view),
        }),
        Request::Apply { ops, label, amend } => {
            let done = if amend {
                ws.amend(&ops, label)
            } else {
                ws.apply(&ops, label).map(Some)
            };
            done.map(|c| Response::Applied {
                changeset: c.map(|c| c.id),
                history: ws.history(),
            })
        }
        Request::CopyNode {
            from,
            net,
            x,
            y,
            inputs,
            label,
        } => ws
            .copy_node(&from, &net, (x, y), &inputs, label)
            .map(|id| Response::Copied {
                id,
                history: ws.history(),
            }),
        Request::CopyNodes { nodes, net, label } => {
            ws.copy_nodes(&nodes, &net, &[], label)
                .map(|ids| Response::CopiedMany {
                    ids,
                    history: ws.history(),
                })
        }
        Request::Placeable { net, ids } => ws
            .placeable(&net, &ids)
            .map(|placeable| Response::Placeable { placeable }),
        Request::Undo => ws.undo().map(|report| Response::Reverted {
            report,
            history: ws.history(),
        }),
        Request::Redo => ws.redo().map(|report| Response::Reverted {
            report,
            history: ws.history(),
        }),
        Request::Journal { before, limit } => ws
            .journal(before.as_deref(), limit.unwrap_or(JOURNAL_PAGE))
            .map(|journal| Response::Journal { journal }),
        Request::ChangesetNodes { id } => ws
            .changeset_nodes(&id)
            .map(|nodes| Response::ChangesetNodes { nodes }),
        Request::RevertChangeset { id } => {
            ws.revert_changeset(&id).map(|report| Response::Reverted {
                report: Some(report),
                history: ws.history(),
            })
        }
        Request::Cancel => ws.cancel().map(|report| Response::Reverted {
            report,
            history: ws.history(),
        }),
        Request::OpenDoc { doc } => ws.doc_snapshot(&doc).map(|bytes| Response::Doc {
            doc,
            snapshot: B64.encode(bytes),
        }),
        Request::PushDoc { doc, update } => match B64.decode(update) {
            Ok(bytes) => ws
                .doc_push(&doc, &bytes)
                .map(|wires| Response::Pushed { wires }),
            Err(e) => Err(crate::CoreError::Invalid(format!("update: {e}"))),
        },
        Request::PullDoc { doc, since } => match B64.decode(since) {
            Ok(vv) => ws.doc_updates(&doc, &vv).map(|bytes| Response::Updates {
                doc,
                update: B64.encode(bytes),
            }),
            Err(e) => Err(crate::CoreError::Invalid(format!("since: {e}"))),
        },
        Request::Edited { since } => Ok(Response::Edited {
            edited: ws.edited(since),
        }),
        Request::Node { id } => ws.node_details(&id).map(|node| Response::Node {
            node: Box::new(node),
        }),
        Request::Tree => Ok(Response::Tree { items: ws.tree() }),
        Request::Wires => Ok(Response::Wires { wires: ws.wires() }),
        Request::External { net, id } => ws
            .external_wires(&net, &id)
            .map(|wires| Response::External { wires }),
        Request::People => Ok(Response::People {
            people: ws.people(),
        }),
        Request::OwnIcons => Ok(Response::OwnIcons {
            icons: ws.own_icons(),
        }),
        Request::PutAsset { bytes } => match B64.decode(bytes) {
            Ok(b) => ws
                .put_asset(&b)
                .map(|sha| Response::Asset { sha, bytes: None }),
            Err(e) => Err(crate::CoreError::Invalid(format!("bytes: {e}"))),
        },
        Request::Asset { sha } => ws.asset(&sha).and_then(|b| match b {
            Some(b) => Ok(Response::Asset {
                sha,
                bytes: Some(B64.encode(b)),
            }),
            None => Err(crate::CoreError::Invalid(format!("no asset {sha}"))),
        }),
        Request::BoardFacts { id } => ws
            .board_facts(&id)
            .map(|facts| Response::BoardFacts { facts }),
        Request::BoardArchive { id } => ws
            .board_archive(&id)
            .map(|b| Response::BoardArchive { zip: B64.encode(b) }),
        Request::TakeBoard { zip, id } => B64
            .decode(zip)
            .map_err(|e| crate::CoreError::Invalid(format!("zip: {e}")))
            .and_then(|b| crate::archive::unpack(&b))
            .and_then(|u| ws.take_board(&u, id.as_deref()))
            .map(|t| Response::Taken {
                id: t.id,
                again: t.again,
                history: ws.history(),
            }),
        Request::History => Ok(Response::History {
            history: ws.history(),
        }),
        Request::Trash => Ok(Response::Trash { items: ws.trash() }),
        Request::TrashPreview { ids } => ws
            .trash_preview(&ids)
            .map(|preview| Response::TrashPreview { preview }),
        Request::PurgeTrash { dry } => ws.purge_trash(dry).map(|gone| Response::Purged {
            gone,
            history: ws.history(),
        }),
        Request::ImportVault {
            name,
            files,
            net,
            options,
        } => begin_import(
            ws,
            net.as_deref(),
            Vault::from_files(&name, files),
            &options,
        ),
        Request::ImportSynth { notes, options } => {
            if notes == 0 {
                Err(crate::CoreError::Invalid(
                    "a synthetic vault needs notes".to_owned(),
                ))
            } else {
                let spec = crate::synth::Spec {
                    notes,
                    ..crate::synth::Spec::V10K
                };
                begin_import(ws, None, crate::synth::vault(spec), &options)
            }
        }
        Request::ImportStep => ws.import_step().map(|p| importing(ws, Some(p))),
        Request::ImportCancel => ws.import_cancel().map(|()| Response::History {
            history: ws.history(),
        }),
        Request::ImportProgress => Ok(importing(ws, ws.import_progress())),
        Request::Interrupted => Ok(Response::Interrupted {
            label: ws.interrupted(),
        }),
        Request::SettleInterrupted { keep } => {
            ws.settle_interrupted(keep).map(|()| Response::History {
                history: ws.history(),
            })
        }
        Request::Resolve { path, base } => Ok(Response::Resolved {
            resolved: ws.resolve_path(&path, &base),
        }),
        Request::LinkTargets { note, link } => ws
            .link_targets(&note, &link)
            .map(|targets| Response::LinkTargets { targets }),
        Request::PinLink {
            note,
            link,
            target,
            alias,
        } => ws
            .pin_link(&note, &link, &target, alias)
            .map(|c| Response::Applied {
                changeset: Some(c.id),
                history: ws.history(),
            }),
    };
    result.unwrap_or_else(|e| Response::Error {
        invalid: matches!(
            e,
            crate::CoreError::Invalid(_)
                | crate::CoreError::Depends(_)
                | crate::CoreError::Forbidden
                | crate::CoreError::Refused(..)
        ),
        code: e.code().map(str::to_owned),
        message: e.to_string(),
    })
}

fn importing<S: Store>(ws: &Workspace<S>, progress: Option<ImportProgress>) -> Response {
    Response::Importing {
        progress,
        history: ws.history(),
    }
}

/// An import planned into network `net` and begun: its batches follow by
/// `importStep` (13 §3.3); a vault that does not plan leaves nothing begun.
fn begin_import<S: Store>(
    ws: &mut Workspace<S>,
    net: Option<&str>,
    vault: Vault,
    options: &ImportOptions,
) -> crate::workspace::Result<Response> {
    let shadow = ws.import_start(net)?;
    match shadow.plan(vault, options) {
        Ok(p) => ws.import_begin(p).map(|p| importing(ws, Some(p))),
        Err(e) => {
            ws.import_cancel()?;
            Err(e)
        }
    }
}

/// [`handle`] on JSON: a request in, a response out; a request that does
/// not parse is an error response, not a panic.
pub fn call<S: Store>(ws: &mut Workspace<S>, json: &str) -> String {
    let response = match serde_json::from_str::<Request>(json) {
        Ok(r) => handle(ws, r),
        Err(e) => Response::Error {
            message: format!("bad request: {e}"),
            invalid: true,
            code: None,
        },
    };
    serde_json::to_string(&response).unwrap_or_else(|e| {
        format!(r#"{{"type":"error","message":"response: {e}","invalid":false}}"#)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::MemoryStore;
    use serde_json::{Value, json};

    fn ask(ws: &mut Workspace<MemoryStore>, v: Value) -> Value {
        serde_json::from_str(&call(ws, &v.to_string())).expect("json")
    }

    #[test]
    fn the_ui_speaks_json_to_the_core() {
        let mut ws = Workspace::create(MemoryStore::default(), "Root").expect("create");
        let w = ask(&mut ws, json!({ "call": "workspace" }));
        let root = w["root"].as_str().expect("root").to_owned();
        let a = strata_model::NodeId::new().to_text();
        let applied = ask(
            &mut ws,
            json!({ "call": "apply", "label": { "key": "proto.change.create", "params": { "name": "A" } },
                    "ops": [{ "op": "createNode", "id": a, "kind": "note", "name": "A", "net": root, "x": 1, "y": 2 }] }),
        );
        assert_eq!(applied["type"], "applied");
        assert_eq!(applied["history"]["undo"]["params"]["name"], "A");
        let view = ask(&mut ws, json!({ "call": "view", "net": root }));
        assert_eq!(view["view"]["nodes"][0]["name"], "A");
        assert_eq!(view["view"]["nodes"][0]["kind"], "note");
        let undone = ask(&mut ws, json!({ "call": "undo" }));
        assert_eq!(undone["type"], "reverted");
        assert_eq!(undone["history"]["redo"]["key"], "proto.change.create");
    }

    #[test]
    fn an_editor_pulls_what_the_core_edited() {
        // 15 §3.4: `edited` names the documents, `pullDoc` gives the updates
        // an editor at its version vector has not seen.
        let mut ws = Workspace::create(MemoryStore::default(), "Root").expect("create");
        let root = ws.root();
        let note = strata_model::NodeId::new().to_text();
        ask(
            &mut ws,
            json!({ "call": "apply", "label": { "key": "t" },
                    "ops": [{ "op": "createNode", "id": note, "kind": "note", "name": "A", "net": root, "x": 0, "y": 0 }] }),
        );
        let doc = format!("content/{note}");
        let edited = ask(&mut ws, json!({ "call": "edited", "since": 0 }));
        assert_eq!(edited["edited"], json!({ "seq": 0, "docs": [] }));
        let editor = loro::LoroDoc::new();
        let since = B64.encode(editor.oplog_vv().encode());
        let pulled = ask(
            &mut ws,
            json!({ "call": "pullDoc", "doc": doc, "since": since }),
        );
        assert_eq!(pulled["type"], "updates");
        let bytes = B64
            .decode(pulled["update"].as_str().expect("update"))
            .expect("base64");
        if !bytes.is_empty() {
            editor.import(&bytes).expect("import");
        }
        let bad = ask(
            &mut ws,
            json!({ "call": "pullDoc", "doc": doc, "since": "!" }),
        );
        assert_eq!(bad["invalid"], true);
    }

    #[test]
    fn a_path_is_resolved_from_the_entry_path_given() {
        // 09 §4.4: the path bar, `Ctrl+O` and MCP ask the same call.
        let mut ws = Workspace::create(MemoryStore::default(), "Root").expect("create");
        let root = ws.root();
        let net = strata_model::NodeId::new().to_text();
        ask(
            &mut ws,
            json!({ "call": "apply", "label": { "key": "t" }, "ops": [
                { "op": "createNode", "id": net, "kind": "network", "name": "Игра", "net": root, "x": 0, "y": 0 }] }),
        );
        let r = ask(
            &mut ws,
            json!({ "call": "resolve", "path": "игра", "base": [root] }),
        );
        assert_eq!(r["type"], "resolved");
        assert_eq!(
            r["resolved"],
            json!({ "found": [{
                "path": [[root, "Root"], [net, "Игра"]],
                "kind": "network",
                "primary": true,
            }] })
        );
        let r = ask(&mut ws, json!({ "call": "resolve", "path": "/Игры" }));
        assert_eq!(r["resolved"]["found"], json!([]));
        assert_eq!(r["resolved"]["missing"]["at"], 0);
        assert_eq!(r["resolved"]["missing"]["near"][0]["path"][1][1], "Игра");
    }

    #[test]
    fn a_paste_and_a_drop_ask_the_core_first() {
        // 06 §12.1: `Ctrl+C` → `Ctrl+V` copies in one step; a drop asks
        // what the network may not hold (05 §5 rules 3–4).
        let mut ws = Workspace::create(MemoryStore::default(), "Root").expect("create");
        let root = ws.root();
        let net = strata_model::NodeId::new().to_text();
        let a = strata_model::NodeId::new().to_text();
        ask(
            &mut ws,
            json!({ "call": "apply", "label": { "key": "t" }, "ops": [
                { "op": "createNode", "id": net, "kind": "network", "name": "N", "net": root, "x": 0, "y": 0 },
                { "op": "createNode", "id": a, "kind": "note", "name": "A", "net": root, "x": 0, "y": 0 }] }),
        );
        let p = ask(
            &mut ws,
            json!({ "call": "placeable", "net": net, "ids": [net, a] }),
        );
        assert_eq!(p["type"], "placeable");
        assert_eq!(p["placeable"], json!({ "cycle": [net], "here": [] }));
        let c = ask(
            &mut ws,
            json!({ "call": "copyNodes", "net": net, "label": { "key": "t.copy" },
                    "nodes": [{ "id": a, "x": 5, "y": 6 }] }),
        );
        assert_eq!(c["type"], "copiedMany");
        assert_eq!(c["history"]["undo"]["key"], "t.copy");
        let id = c["ids"][0].as_str().expect("id");
        let view = ask(&mut ws, json!({ "call": "view", "net": net }));
        assert_eq!(view["view"]["nodes"][0]["id"], id);
        assert_eq!(view["view"]["nodes"][0]["x"], 5.0);
    }

    #[test]
    fn a_vault_comes_in_through_json_batch_by_batch() {
        // 13 §3, §3.3: the browser's files, bytes in base64; the import is
        // planned, then written by `importStep`; one step of undo.
        let mut ws = Workspace::create(MemoryStore::default(), "Root").expect("create");
        let b64 = |s: &str| B64.encode(s.as_bytes());
        let started = ask(
            &mut ws,
            json!({ "call": "importVault", "name": "Vault", "options": { "unlinked": "Без ссылок" },
                    "files": [{ "path": "A.md", "bytes": b64("[[B]] [[C]]\n") },
                              { "path": "Folder/B.md", "bytes": b64("---\ntags: [x]\n---\nB\n") }] }),
        );
        assert_eq!(started["type"], "importing", "{started}");
        assert_eq!(started["progress"]["done"], 0);
        assert_eq!(started["progress"]["total"], 2);
        // While it is written, the workspace takes no other change.
        let root = ws.root();
        let refused = ask(
            &mut ws,
            json!({ "call": "apply", "label": { "key": "x" },
                    "ops": [{ "op": "createNode", "kind": "note", "name": "X", "net": root, "x": 0, "y": 0 }] }),
        );
        assert_eq!(refused["type"], "error", "{refused}");
        let mut answer = ask(&mut ws, json!({ "call": "importStep" }));
        while answer["progress"]["report"].is_null() {
            assert_eq!(answer["type"], "importing", "{answer}");
            answer = ask(&mut ws, json!({ "call": "importStep" }));
        }
        let report = &answer["progress"]["report"];
        assert_eq!(answer["progress"]["done"], 2);
        assert_eq!(report["counts"]["notes"], 2);
        assert_eq!(report["counts"]["folders"], 1);
        let codes: Vec<&str> = report["items"]
            .as_array()
            .expect("items")
            .iter()
            .filter_map(|i| i["code"].as_str())
            .collect();
        assert_eq!(codes, vec!["noConfig", "ghost"]);
        assert_eq!(answer["history"]["undo"]["key"], "core.change.import");
        let idle = ask(&mut ws, json!({ "call": "importProgress" }));
        assert!(idle["progress"].is_null(), "{idle}");
        let bad = ask(
            &mut ws,
            json!({ "call": "importVault", "name": "x", "files": [{ "path": "a", "bytes": "!" }] }),
        );
        assert_eq!(bad["type"], "error");
        // A cancelled import takes back what its batches wrote.
        let before = ws.tree().len();
        ask(
            &mut ws,
            json!({ "call": "importVault", "name": "More",
                    "files": [{ "path": "C.md", "bytes": b64("C\n") }] }),
        );
        ask(&mut ws, json!({ "call": "importStep" }));
        let cancelled = ask(&mut ws, json!({ "call": "importCancel" }));
        assert_eq!(cancelled["type"], "history", "{cancelled}");
        assert_eq!(ws.tree().len(), before);
        assert_eq!(cancelled["history"]["undo"]["key"], "core.change.import");
    }

    #[test]
    fn the_benchmark_imports_v10k_the_core_makes() {
        // 14 §6, NFR-41: the browser's `import` scenario asks the core for
        // V-10k; its batches come as a picked vault's do.
        let mut ws = Workspace::create(MemoryStore::default(), "V-10k").expect("create");
        let started = ask(
            &mut ws,
            json!({ "call": "importSynth", "notes": 30, "options": { "unlinked": "Без ссылок" } }),
        );
        assert_eq!(started["type"], "importing", "{started}");
        let mut answer = ask(&mut ws, json!({ "call": "importStep" }));
        while answer["progress"]["report"].is_null() {
            assert_eq!(answer["type"], "importing", "{answer}");
            answer = ask(&mut ws, json!({ "call": "importStep" }));
        }
        let counts = &answer["progress"]["report"]["counts"];
        let made = ["notes", "tasks", "lists"]
            .iter()
            .map(|k| counts[k].as_u64().unwrap_or(0))
            .sum::<u64>();
        // Each canvas's text card is a note too.
        let canvases = counts["canvases"].as_u64().unwrap_or(0);
        assert_eq!(made, 30 + canvases, "{counts}");
        assert_eq!(answer["history"]["undo"]["key"], "core.change.import");
        let none = ask(&mut ws, json!({ "call": "importSynth", "notes": 0 }));
        assert_eq!(none["type"], "error");
        assert_eq!(none["invalid"], true);
    }

    #[test]
    fn the_trash_is_emptied_through_json() {
        // 06 §12.4: `dry` names what would go and writes nothing; the purge
        // answers what went and the history after it — no step to undo.
        let mut ws = Workspace::create(MemoryStore::default(), "Root").expect("create");
        let root = ws.root();
        let a = strata_model::NodeId::new().to_text();
        ask(
            &mut ws,
            json!({ "call": "apply", "label": { "key": "t" }, "ops": [
                { "op": "createNode", "id": a, "kind": "note", "name": "A", "net": root, "x": 0, "y": 0 }] }),
        );
        ask(
            &mut ws,
            json!({ "call": "apply", "label": { "key": "t.trash" }, "ops": [{ "op": "trash", "ids": [a] }] }),
        );
        // While an import is written (13 §3.3) it only counts: the purge waits.
        let b64 = B64.encode("B\n".as_bytes());
        ask(
            &mut ws,
            json!({ "call": "importVault", "name": "V", "files": [{ "path": "B.md", "bytes": b64 }] }),
        );
        let dry = ask(&mut ws, json!({ "call": "purgeTrash", "dry": true }));
        assert_eq!(dry["type"], "purged", "{dry}");
        assert_eq!(dry["gone"], json!([a]));
        let refused = ask(&mut ws, json!({ "call": "purgeTrash" }));
        assert_eq!(
            (refused["type"].as_str(), refused["invalid"].as_bool()),
            (Some("error"), Some(true)),
            "{refused}"
        );
        assert_eq!(ws.trash().len(), 1);
        ask(&mut ws, json!({ "call": "importCancel" }));
        let dry = ask(&mut ws, json!({ "call": "purgeTrash", "dry": true }));
        assert_eq!(dry["history"]["undo"]["key"], "t.trash");
        let done = ask(&mut ws, json!({ "call": "purgeTrash" }));
        assert_eq!(done["gone"], json!([a]));
        assert!(done["history"]["undo"].is_null(), "{done}");
        let trash = ask(&mut ws, json!({ "call": "trash" }));
        assert_eq!(trash["items"], json!([]));
        let again = ask(&mut ws, json!({ "call": "purgeTrash", "dry": false }));
        assert_eq!(again["gone"], json!([]));
    }

    #[test]
    fn a_board_goes_out_and_comes_in_through_json() {
        // 05 §17: what the windows ask of a board, its archive, and the
        // board of an archive into a workspace, once and again.
        let mut ws = Workspace::create(MemoryStore::default(), "Root").expect("create");
        let (root, id) = (ws.root(), strata_model::NodeId::new().to_text());
        let board = json!({
            "op": "createNode", "id": id, "kind": "board", "name": "A", "net": root, "x": 1, "y": 2,
        });
        ask(
            &mut ws,
            json!({ "call": "apply", "label": { "key": "t" }, "ops": [board] }),
        );
        let facts = ask(&mut ws, json!({ "call": "boardFacts", "id": id }));
        assert_eq!(facts["type"], "boardFacts");
        assert_eq!(facts["facts"]["name"], "A");
        assert_eq!(facts["facts"]["wires"], 0);
        assert_eq!(facts["facts"]["locked"], false);
        assert!(facts["facts"]["size"].as_u64() > Some(0));
        let out = ask(&mut ws, json!({ "call": "boardArchive", "id": id }));
        assert_eq!(out["type"], "boardArchive");

        let mut other = Workspace::create(MemoryStore::default(), "Other").expect("create");
        let own = strata_model::NodeId::new().to_text();
        for again in [false, true] {
            let t = ask(
                &mut other,
                json!({ "call": "takeBoard", "zip": out["zip"], "id": own }),
            );
            assert_eq!(t["type"], "taken", "{t}");
            assert_eq!((&t["id"], &t["again"]), (&json!(own), &json!(again)));
            assert_eq!(t["history"]["undo"]["key"], "core.change.board");
        }
        let note = json!({ "call": "takeBoard", "zip": "bm8gemlw" });
        assert_eq!(ask(&mut other, note)["code"], "not-archive");
        let broken = json!({ "call": "takeBoard", "zip": "!" });
        assert_eq!(ask(&mut other, broken)["type"], "error");
    }

    #[test]
    fn errors_come_back_as_answers() {
        let mut ws = Workspace::create(MemoryStore::default(), "Root").expect("create");
        let bad = ask(&mut ws, json!({ "call": "nope" }));
        assert_eq!(bad["type"], "error");
        let refused = ask(
            &mut ws,
            json!({ "call": "apply", "label": { "key": "x" }, "ops": [{ "op": "rename", "id": "0", "name": "x" }] }),
        );
        assert_eq!(
            (refused["type"].as_str(), refused["invalid"].as_bool()),
            (Some("error"), Some(true))
        );
    }
}
