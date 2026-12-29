/**
 * The core's calls (15 §2.5, `crates/strata-core/src/api.rs` and `home.rs`)
 * as TypeScript: the same JSON goes to the desktop over Tauri IPC and to the
 * WASM build in a browser. `Core` speaks for the open workspace, `HomeBackend`
 * for the home screen (✅ Q-16-12).
 */

import type { LinkState, ServerEvent, SpaceAccess } from './connection';
import type { ChangeLabel, NodeKind, NodeSize } from './graph';

/** A node to copy and where its copy goes (06 §12.1). */
export interface CopyAt {
  id: string;
  x: number;
  y: number;
  /** The size its bubble has by hand where it was copied (06 §4.2): the copy keeps it. */
  size?: NodeSize | undefined;
  /** The id the copy takes: the canvas's own for an `Alt`+drag copy. */
  copy?: string | undefined;
}

/**
 * Statuses of a workspace (05 §6.1), in order; the last two are final.
 * «Приостановлено» stands after «В работе», not final (ADR-0014).
 */
export const STATUSES = [
  'inbox',
  'todo',
  'doing',
  'paused',
  'review',
  'done',
  'cancelled',
] as const;
export type StatusId = (typeof STATUSES)[number];
/** Priorities (05 §6.1). */
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type PriorityId = (typeof PRIORITIES)[number];

export function isFinal(status: string | undefined): boolean {
  return status === 'done' || status === 'cancelled';
}

/**
 * The fields a node carries, as the core keeps them (05 §4.2–4.4, ADR-0010):
 * the task's ones on tasks and projects, colour on all, file and link on assets.
 */
export interface NodeAttrs {
  status?: string;
  /** `YYYY-MM-DD`. */
  start?: string;
  deadline?: string;
  priority?: string;
  /** Index into the people palette (07 §2.2). */
  color?: number;
  /** Person ids (05 §10). */
  assignees?: string[];
  /** An asset's file: its SHA-256 (10 §11). */
  asset?: string;
  /** An asset file's type, `image/png` and the like. */
  mime?: string;
  /** An asset's link instead of a file. */
  url?: string;
  /** An asset's icon chosen by hand (07 §6.1). */
  icon?: string;
  /** A link asset's preview picture, its SHA-256 (05 §4.4, ✅ Q-13-16); the core sets it. */
  preview?: string;
  /** Its flags (05 §7), in their order. */
  flags?: Flag[];
}

/**
 * The flags of 05 §7: `R`, `E`; «Скрыть от AI» and «Замок» get their
 * interface with MCP. «Пауза» is the status «Приостановлено» (ADR-0014).
 */
export const FLAGS = ['key', 'template', 'hideAi', 'lock'] as const;
export type Flag = (typeof FLAGS)[number];

export type AttrKey =
  | 'status'
  | 'start'
  | 'deadline'
  | 'priority'
  | 'color'
  | 'asset'
  | 'mime'
  | 'url'
  | 'icon'
  | 'preview';

/** What an asset holds (05 §4.4): by its link, else by its file's type. */
export type AssetType = 'image' | 'video' | 'audio' | 'pdf' | 'file' | 'url' | 'empty';

export function assetType(a: Pick<NodeAttrs, 'asset' | 'mime' | 'url'>): AssetType {
  if (a.url) return 'url';
  if (!a.asset) return 'empty';
  const mime = a.mime ?? '';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf') return 'pdf';
  return 'file';
}

/**
 * A file's type by its first bytes (05 §4.4), for a file the system gave no
 * type: an asset is a picture, video or sound by its type alone, on the
 * canvas and in the panel alike.
 */
export function sniffMime(bytes: Uint8Array): string | null {
  const at = (i: number, ...b: number[]) => b.every((x, k) => bytes[i + k] === x);
  const text = (i: number, s: string) => at(i, ...[...s].map((c) => c.charCodeAt(0)));
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (text(0, 'GIF8')) return 'image/gif';
  if (text(0, 'RIFF') && text(8, 'WEBP')) return 'image/webp';
  if (text(0, 'RIFF') && text(8, 'WAVE')) return 'audio/wav';
  if (text(0, '%PDF-')) return 'application/pdf';
  if (text(4, 'ftyp')) {
    if (text(8, 'heic') || text(8, 'heix') || text(8, 'mif1')) return 'image/heic';
    return text(8, 'M4A ') ? 'audio/mp4' : 'video/mp4';
  }
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return 'video/webm';
  if (text(0, 'OggS')) return 'audio/ogg';
  if (text(0, 'ID3') || at(0, 0xff, 0xfb)) return 'audio/mpeg';
  return null;
}

const UNSAFE_SCHEME = /^(?:javascript|data|vbscript|blob):/i;
const DIGIT_SCHEME = /^(?:mailto|tel|sms|urn|geo):/i;

/**
 * A link as typed (05 §4.4): «example.com/page» gets `https://`, as a
 * browser's address bar does; one with its scheme stays as it is. A port
 * is not a scheme: «localhost:8080» is a host. Executable schemes are refused.
 */
export function linkOf(text: string): string {
  const s = text.trim();
  if (!s || UNSAFE_SCHEME.test(s)) return '';
  if (
    DIGIT_SCHEME.test(s) ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ||
    /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s)
  ) {
    return s;
  }
  return `https://${s}`;
}

/**
 * A roll-up (05 §6.4, ADR-0010): a folder's or project's tasks inside and
 * their subtasks by wires, or a task's subtasks by wires — finished of all,
 * the nearest open deadline.
 */
export interface CoreFold {
  done: number;
  total: number;
  nearest?: string;
}

export type CoreOp =
  | {
      op: 'createNode';
      id?: string;
      kind: NodeKind;
      name: string;
      net: string;
      x: number;
      y: number;
    }
  | { op: 'rename'; id: string; name: string }
  | { op: 'move'; net: string; id: string; x: number; y: number }
  | { op: 'connect'; from: string; to: string }
  | { op: 'disconnect'; from: string; to: string }
  /** «Разместить здесь» (05 §5): an appearance in `net`. */
  | { op: 'place'; id: string; net: string; x: number; y: number }
  /** «Убрать отсюда» (05 §5); the last placement sends the node to the trash. */
  | { op: 'unplace'; id: string; net: string }
  /** «Сделать основным» (05 §5). */
  | { op: 'setPrimary'; id: string; net: string }
  /** «Перенести» (05 §5): the placement moves; a primary stays primary. */
  | { op: 'relocate'; id: string; from: string; to: string; x: number; y: number }
  | { op: 'trash'; ids: string[] }
  | { op: 'restore'; ids: string[] }
  /** «Сделать проектом / задачей / папкой» (05 §4.2). */
  | { op: 'setKind'; id: string; kind: NodeKind }
  | { op: 'setAttr'; id: string; key: AttrKey; value: string | number | null }
  | { op: 'assign'; id: string; person: string; on: boolean }
  | { op: 'addPerson'; id?: string; name: string; color?: number }
  | { op: 'renamePerson'; id: string; name: string }
  /** A flag set or cleared (05 §7). */
  | { op: 'setFlag'; id: string; flag: Flag; on: boolean }
  /** The network's wire style (05 §9.2, 06 §6.2); null — Bézier. */
  | { op: 'setWireStyle'; net: string; style: WireShape | null }
  /** A bubble's size in network `net`, set by hand (06 §4.2); null — by the rules. */
  | { op: 'setSize'; id: string; net: string; size: NodeSize | null }
  /** The network's background (07 §7.4); the root's is the workspace's; null — none of its own. */
  | { op: 'setBackground'; net: string; background: Background | null }
  /**
   * The kind's icon of the workspace (05 §3, §4.1): what its nodes without
   * their own show; null — the built-in glyph. Not for assets.
   */
  | { op: 'setKindIcon'; kind: NodeKind; icon: string | null }
  /**
   * A dot on a wire in network `net` (05 §9.2, 06 §6.6): made, moved, pinned
   * or unpinned. An unpinned dot no wire goes through goes at the step's end.
   */
  | { op: 'putDot'; net: string; id: string; x: number; y: number; pinned: boolean }
  /** A dot taken away (06 §6.6): its wires go straight, the links stay. */
  | { op: 'removeDot'; net: string; id: string }
  /** The dots wire `from → to` goes through in `net`, in order; one source per dot (06 §6.6). */
  | { op: 'setRoute'; net: string; from: string; to: string; dots: string[] };

export type CoreRequest =
  | { call: 'workspace' }
  | { call: 'view'; net: string }
  | { call: 'apply'; ops: CoreOp[]; label: ChangeLabel; amend?: boolean }
  | {
      call: 'copyNode';
      from: string;
      net: string;
      x: number;
      y: number;
      inputs: string[];
      label: ChangeLabel;
    }
  | {
      call: 'copyNodes';
      nodes: CopyAt[];
      net: string;
      label: ChangeLabel;
    }
  | { call: 'placeable'; net: string; ids: string[] }
  | { call: 'undo' }
  | { call: 'redo' }
  | { call: 'cancel' }
  | { call: 'history' }
  | { call: 'journal'; before?: string | undefined; limit?: number | undefined }
  | { call: 'changesetNodes'; id: string }
  | { call: 'revertChangeset'; id: string }
  | { call: 'trash' }
  | { call: 'trashPreview'; ids: string[] }
  | { call: 'purgeTrash'; dry: boolean }
  | { call: 'openDoc'; doc: string }
  | { call: 'pushDoc'; doc: string; update: string }
  | { call: 'pullDoc'; doc: string; since: string }
  | { call: 'edited'; since: number }
  | { call: 'node'; id: string }
  | { call: 'tree' }
  | { call: 'wires' }
  | { call: 'external'; net: string; id: string }
  | { call: 'people' }
  | { call: 'ownIcons' }
  | { call: 'boardFacts'; id: string }
  | { call: 'boardArchive'; id: string }
  | { call: 'putAsset'; bytes: string }
  | { call: 'asset'; sha: string }
  | {
      call: 'importVault';
      name: string;
      files: { path: string; bytes: string }[];
      net?: string;
      options: ImportOptions;
    }
  | { call: 'importSynth'; notes: number; options: ImportOptions }
  | { call: 'importStep' }
  | { call: 'importCancel' }
  | { call: 'importProgress' }
  | { call: 'interrupted' }
  | { call: 'settleInterrupted'; keep: boolean }
  | { call: 'linkTargets'; note: string; link: string }
  | { call: 'pinLink'; note: string; link: string; target: string; alias?: boolean }
  | { call: 'resolve'; path: string; base: string[] };

/** A node a path names (09 §4.4), with the way the path went to it. */
export interface PathHit {
  /** From the root to the node, both included, `[id, name]`: its entry path (05 §9.3). */
  path: [string, string][];
  kind: NodeKind;
  /** Its placement in the network before it on the way is its primary one (05 §5). */
  primary: boolean;
}

/**
 * What a path names (09 §4.4): one node — go there; several — a choice
 * (09 §4.5); none — `missing` says which segment named nothing, and the
 * names nearest to it where the path had got (09 §2.3).
 */
export interface Resolved {
  found: PathHit[];
  missing?: { at: number; near: PathHit[] };
}

/** A file of a vault (13 §2): its path from the vault's folder, `/` between folders. */
export interface VaultFile {
  path: string;
  bytes: Uint8Array;
}

/** A vault picked in a browser: its folder's name and its files. */
export interface PickedVault {
  name: string;
  files: VaultFile[];
}

/**
 * The import window's choices (13 §3.2) the MVP has. The names the import
 * gives what it makes are in the UI's language at the time (13 §3.6).
 */
export interface ImportOptions {
  /** A note of `- [ ]` items only becomes a list (13 §2.2); on by default. */
  checklists?: boolean;
  /** A note with a task's fields becomes a task (13 §2.1); on by default. */
  tasks?: boolean;
  /** The network of attachments no note embeds (13 §2.6). */
  unlinked?: string;
  /** The word after a drawing's name for the note of its text (13 §2.8). */
  text?: string;
}

/** What came in (13 §3.6). */
export interface ImportCounts {
  notes: number;
  tasks: number;
  lists: number;
  boards: number;
  folders: number;
  canvases: number;
  assets: number;
  wires: number;
  ghosts: number;
  skipped: number;
}

/** The sections of the report (13 §3.6), in their order: what the core fixed first (NFR-77). */
export const IMPORT_SECTIONS = [
  'fixed',
  'ghost',
  'ambiguous',
  'unsupported',
  'renamed',
  'property',
  'canvas',
  'skipped',
] as const;
export type ImportSection = (typeof IMPORT_SECTIONS)[number];

/** A line of the report: `code` is the message `import.item.<code>` of `@strata/i18n`. */
export interface ImportItem {
  section: ImportSection;
  severity: 'info' | 'warn' | 'error';
  /** The file in the vault. */
  path: string;
  /** The node it leads to. */
  node?: string;
  code: string;
  detail?: string;
  /** A link's target as written, for the row's actions: a ghost's or an ambiguous link's name. */
  link?: string;
  /** The node the row's action binds the link to: the alias's owner, the node it went to. */
  target?: string;
}

/** The nodes a link may name (13 §3.5), the nearest first, and the one its wire holds. */
export interface LinkTargets {
  targets: { id: string; path: string }[];
  chosen?: string;
}

/** The report of an import (13 §3.6). */
export interface ImportReport {
  /** The network the vault came into. */
  net: string;
  counts: ImportCounts;
  items: ImportItem[];
}

/** What an import has written (13 §3.3): «Импорт: 1 840 из 3 200». */
export interface ImportProgress {
  /** Files of the vault written so far. */
  done: number;
  /** Files the import brings; 0 while it is being planned. */
  total: number;
  /** The report, once the last batch is in. */
  report?: ImportReport;
}

/** A step of an import running in the background (13 §3.3). */
export type ImportEvent =
  | { type: 'progress'; workspace: string; progress: ImportProgress }
  /** The vault did not come in; its workspace is gone. */
  | { type: 'failed'; workspace: string; message: string }
  /** The import was cancelled; its workspace is gone. */
  | { type: 'cancelled'; workspace: string };

/**
 * An import going on in the background (13 §3.3): its workspace is open
 * while the batches land. A listener hears the last step at once, then
 * every step after it.
 */
export interface ImportJob {
  readonly workspace: string;
  watch(listener: (e: ImportEvent) => void): () => void;
  /** The import stops; its workspace goes with it. */
  cancel(): Promise<void>;
}

/**
 * An import job's listeners and its last step: the shell or the loop that
 * runs the batches tells it each one.
 */
export function importJob(
  workspace: string,
  cancel: () => Promise<void>,
): ImportJob & { tell(e: ImportEvent): void } {
  const listeners = new Set<(e: ImportEvent) => void>();
  let last: ImportEvent | null = null;
  return {
    workspace,
    cancel,
    tell(e) {
      last = e;
      // A listener that throws is the screen's bug: the batches go on, and
      // the other listeners hear of the step too.
      for (const l of [...listeners]) {
        try {
          l(e);
        } catch (err) {
          console.error(err);
        }
      }
    },
    watch(listener) {
      listeners.add(listener);
      if (last) listener(last);
      return () => listeners.delete(listener);
    },
  };
}

export interface ViewNode extends NodeAttrs {
  id: string;
  kind: NodeKind;
  name: string;
  x: number;
  y: number;
  /** For folders, projects and tasks: the roll-up of their tasks. */
  fold?: CoreFold;
  /** Its wires whose other end is not placed in this network: «↗N» (05 §8.3). */
  external?: number;
  /** This placement is not its primary one: an appearance (05 §5). */
  appearance?: boolean;
  /** Its bubble's size here, set by hand (06 §4.2). */
  size?: NodeSize;
  /** The networks it is placed in, this one among them: «×N» (06 §12.2). */
  places?: number;
}

/** A row of the checklist preview of a task's or project's hierarchy (05 §4.3). */
export interface TaskRow {
  id: string;
  kind: NodeKind;
  name: string;
  status?: string;
  deadline?: string;
  rows?: TaskRow[];
}

/** A node at the other end of a wire, or inside a network. */
export interface Linked {
  id: string;
  kind: NodeKind;
  name: string;
  status?: string;
  /** An asset's file, type, link and icon: its icon in the panel. */
  asset?: string;
  mime?: string;
  url?: string;
  icon?: string;
}

/** One node with everything the properties panel shows. */
export interface NodeDetails extends NodeAttrs {
  id: string;
  kind: NodeKind;
  name: string;
  /** The folder or project of its primary placement. */
  parent?: string;
  /** Wires in: from a task, it is that task's subtask or material. */
  inputs: Linked[];
  /** Wires out: a task's subtasks and materials (05 §4.3). */
  outputs: Linked[];
  /** For folders and projects: the nodes inside. */
  children: Linked[];
  /** For tasks and projects: the checklist preview of the hierarchy. */
  subtasks: TaskRow[];
  fold?: CoreFold;
  /** Where it is placed (05 §5): the primary first, then the oldest. */
  places: Place[];
  /** Tags (05 §6.1): a vault's `tags` (13 §2.4). */
  tags?: string[];
  /** Other names (05 §6.1): a vault's `aliases`. */
  aliases?: string[];
  /** User attributes (05 §6.2): a vault's other properties (13 §2.3). */
  props?: { key: string; value: unknown }[];
}

/** What does not go with a board, and what may keep it from going (05 §17, 06 §21). */
export interface BoardFacts {
  name: string;
  /** Bytes of its drawing, pictures in it. */
  size: number;
  /** Wires to other nodes: they stay. */
  wires: number;
  /** It is locked (05 §7): not one to go to the trash. */
  locked: boolean;
}

/**
 * What a step to the trash would take (05 §5, 06 §12.3), for its dialog:
 * the nodes that go, and those inside that stay elsewhere, with the path of
 * the network they stay in.
 */
export interface TrashPreview {
  trashed: Linked[];
  staying: (Linked & { path: [string, string][] })[];
  /** Wires between live nodes that hide with them (06 §12.3). */
  wires: number;
}

/**
 * What a network may take (05 §5), asked before a drop or a paste lands
 * (06 §12.1): `cycle` — it may not hold them (rule 4, «⊘»); `here` — they
 * lie in it already (rule 3: «Перенести» merges, an appearance is refused).
 */
export interface Placeable {
  cycle: string[];
  here: string[];
}

/** One placement of a node, for «Где размещена» (06 §12.2). */
export interface Place {
  net: string;
  /** From the root to that network, both included: `[id, name]`. */
  path: [string, string][];
  primary: boolean;
}

/** A node in the «Слои» panel, under its primary network; the root has no parent. */
export interface TreeItem {
  id: string;
  name: string;
  kind: NodeKind;
  status?: string;
  /** A task's or project's deadline (Q-07-22: its state's dot in «Ноды»). */
  deadline?: string;
  parent?: string;
  /** An asset's file, type, link and icon: its icon in the tree. */
  asset?: string;
  mime?: string;
  url?: string;
  icon?: string;
  /** Its colour (05 §4.1): the rim of its bubble, the frame of its icon in «Ноды». */
  color?: number;
  /** Its flags: templates are offered in the search window (06 §5.2). */
  flags?: Flag[];
  /**
   * The networks it also appears in, its primary aside (05 §5): the path
   * bar's `▾` lists it under each network it lies in (09 §4.3).
   */
  appears?: string[];
}

/** A wire's two ends. */
export interface WireEnds {
  from: string;
  to: string;
}

/** A person of the workspace (05 §10). */
export interface Person {
  id: string;
  name: string;
  color: number;
}

export interface ViewEdge {
  from: string;
  to: string;
  /** It comes (also) from a `[[link]]` in text. */
  text: boolean;
  /** Drawn by hand or imported. */
  manual: boolean;
  /** The dots it goes through in this network, in order (05 §9.2); none — straight. */
  dots?: string[];
}

/** A dot of a network (05 §9.2, 06 §6.6): a point its wires' routes go through. */
export interface ViewDot {
  id: string;
  x: number;
  y: number;
  /** Stays when no wire goes through it. */
  pinned: boolean;
}

/** How a network draws its wires (06 §6.2): a segment, an S-curve, an S-curve that follows the hand. */
export type WireShape = 'straight' | 'bezier' | 'kinetic';

/**
 * What the core changed in content documents after edit `seq` (15 §3.4):
 * the links a rename rewrote (13 §6.5). `docs` null — the question was
 * older than what the core keeps: every open document is to be read again.
 */
export interface Edited {
  seq: number;
  docs: string[] | null;
}

/** A ghost (05 §8.5): the wire of a note's `[[X]]` to no node. */
export interface ViewGhost {
  /** The wire's key, `h(from ‖ "?" ‖ linkKey(X))` (10 §2.5). */
  edge: string;
  from: string;
  /** `X` as the text spells it. */
  name: string;
}

/**
 * A roll-up wire (05 §8.3, 06 §13.3): the wires between two bubbles placed
 * here that run inside a network, both ways together. Only a view.
 */
export interface ViewRollup {
  a: string;
  b: string;
  count: number;
}

/** A wire of «↗N» (06 §14): its other end, not placed in the network. */
export interface ExternalWire {
  id: string;
  name: string;
  kind: NodeKind;
  /** It comes into the node: `id → node`. */
  incoming: boolean;
  /** It comes (also) from a `[[link]]` in text. */
  text: boolean;
  /** It was drawn by hand or imported. */
  manual: boolean;
  /** From the root to the other end's primary network: `[id, name]`. */
  path: [string, string][];
}

/** One network for the canvas (10 §7.3). */
export interface NetworkView {
  net: string;
  name: string;
  /** From the root to this network: `[id, name]`. */
  path: [string, string][];
  nodes: ViewNode[];
  edges: ViewEdge[];
  /** `[[Links]]` of the notes here to no node (05 §8.5). */
  ghosts: ViewGhost[];
  /** Roll-up wires to and from the networks placed here (06 §13.3). */
  rollups: ViewRollup[];
  /** The dots of its wires: those a wire here goes through, and the pinned ones (05 §9.2). */
  dots?: ViewDot[];
  /** The network's wire style; none — Bézier. */
  wire_style?: WireShape;
  /** The network's own background (05 §9.2, 07 §7.4). */
  background?: Background | undefined;
  /** The workspace's, which a network without its own shows; none on the root. */
  workspace_background?: Background | undefined;
  /** The kinds' icons of the workspace (05 §3, §4.1): kind → what its nodes without their own show. */
  kind_icons?: Partial<Record<NodeKind, string>> | undefined;
}

/**
 * A background (05 §3, 07 §7.1): `preset:<id>` or `asset:<sha256>` — one's
 * own picture, its original kept — and the pipeline's normalised numbers.
 */
export interface Background {
  source: string;
  /** The blur's radius at 960 px, 4–16. */
  blur: number;
  /** The share of colour taken away, 0–1. */
  desaturate: number;
  /** The ceiling of the luminance's 95th percentile, up to 0.10. */
  maxL: number;
  /** The edges' brightness under the vignette, 0–1. */
  vignette: number;
  /** The grain, 0–1. */
  grain: number;
  /** The fog, 0–1; 0 — none. */
  fog: number;
  animated: boolean;
  /** The dots that move with the canvas, 0–1: their opacity; 0 — none (07 §7.2). */
  dots: number;
}

export interface History {
  undo: ChangeLabel | null;
  redo: ChangeLabel | null;
}

export interface TrashItem {
  id: string;
  kind: NodeKind;
  name: string;
  trashed_at: number;
  batch: string;
}

/** Who made a changeset (05 §11, 10 §9.1). */
export type ChangesetOrigin =
  | { type: 'user' | 'ai' | 'import' | 'system' }
  | { type: 'mcp'; client: string };

/** What a row of «История изменений» is: a step, its undo, a redo, or a revert from the window. */
export type JournalKind = 'step' | 'undo' | 'redo' | 'revert';

/** Another changeset a row names. */
export interface JournalRef {
  id: string;
  ts: number;
  label: ChangeLabel;
}

/**
 * Why a changeset cannot be reverted (06 §1.2): a long task under way, taken
 * back already, a purge, the core's own following of texts and pages, the
 * workspace's own making.
 */
export type JournalFixed = 'in-progress' | 'reverted' | 'purge' | 'derived' | 'workspace';

/** A row of «История изменений» (06 §1.2, 10 §9.3). */
export interface JournalEntry {
  id: string;
  ts: number;
  origin: ChangesetOrigin;
  /** Whose it is, on a server: the person of the workspace. */
  author?: string;
  label: ChangeLabel;
  kind: JournalKind;
  reverts?: JournalRef;
  /** The revert that stands over it: it is taken back. */
  revertedBy?: JournalRef;
  fixed?: JournalFixed;
}

/** A page of the journal, the newest first; `more` — older rows follow. */
export interface Journal {
  entries: JournalEntry[];
  more: boolean;
}

type CoreResponse =
  | { type: 'workspace'; id: string; root: string }
  | { type: 'view'; view: NetworkView }
  | { type: 'applied'; changeset: string | null; history: History }
  | { type: 'copied'; id: string; history: History }
  | { type: 'copiedMany'; ids: string[]; history: History }
  | { type: 'placeable'; placeable: Placeable }
  | { type: 'reverted'; report: { skipped: unknown[]; nothing?: boolean } | null; history: History }
  | { type: 'history'; history: History }
  | { type: 'journal'; journal: Journal }
  | { type: 'changesetNodes'; nodes: string[] }
  | { type: 'trash'; items: TrashItem[] }
  | { type: 'trashPreview'; preview: TrashPreview }
  | { type: 'purged'; gone: string[]; history: History }
  | { type: 'doc'; doc: string; snapshot: string }
  | { type: 'pushed'; wires: boolean }
  | { type: 'updates'; doc: string; update: string }
  | { type: 'edited'; edited: Edited }
  | { type: 'node'; node: NodeDetails }
  | { type: 'tree'; items: TreeItem[] }
  | { type: 'wires'; wires: WireEnds[] }
  | { type: 'external'; wires: ExternalWire[] }
  | { type: 'people'; people: Person[] }
  | { type: 'ownIcons'; icons: string[] }
  | { type: 'boardFacts'; facts: BoardFacts }
  | { type: 'boardArchive'; zip: string }
  | { type: 'asset'; sha: string; bytes?: string }
  | { type: 'importing'; progress: ImportProgress | null; history: History }
  | { type: 'interrupted'; label: ChangeLabel | null }
  | { type: 'linkTargets'; targets: LinkTargets }
  | { type: 'resolved'; resolved: Resolved }
  | { type: 'error'; message: string; invalid: boolean };

/** A call the core refused (`invalid`: the model's rules, nothing written) or failed. */
export class CoreError extends Error {
  constructor(
    message: string,
    readonly invalid: boolean,
    /**
     * What the interface words in its own way: `locked` — the folder is open
     * in another process (10 §3.6); `damaged` — a copy that cannot be restored
     * (§3.5); `depends` — later changes stand on the changeset to revert (§9.3).
     */
    readonly code?: string,
  ) {
    super(message);
    this.name = 'CoreError';
  }
}

/** Where JSON calls go: Tauri's `invoke` or the WASM core. */
export type Transport = (request: string) => Promise<string>;

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export function fromBase64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function ask<T extends { type: string }>(send: Transport, request: unknown): Promise<T> {
  const answer = JSON.parse(await send(JSON.stringify(request))) as
    | T
    | { type: 'error'; message: string; invalid: boolean; code?: string };
  if (answer.type === 'error') {
    const e = answer as { message: string; invalid: boolean; code?: string };
    throw new CoreError(e.message, e.invalid, e.code);
  }
  return answer as T;
}

function expect<K extends CoreResponse['type']>(
  r: CoreResponse,
  type: K,
): Extract<CoreResponse, { type: K }> {
  if (r.type !== type) throw new CoreError(`expected ${type}, got ${r.type}`, false);
  return r as Extract<CoreResponse, { type: K }>;
}

/** The open workspace (15 §2.5 `Backend`, the part milestone 1A needs). */
export class Core {
  constructor(private readonly send: Transport) {}

  private call(request: CoreRequest): Promise<CoreResponse> {
    return ask<CoreResponse>(this.send, request);
  }

  async workspace(): Promise<{ id: string; root: string }> {
    const r = expect(await this.call({ call: 'workspace' }), 'workspace');
    return { id: r.id, root: r.root };
  }

  async view(net: string): Promise<NetworkView> {
    return expect(await this.call({ call: 'view', net }), 'view').view;
  }

  /** Operations as one step of undo; `amend` adds them to the last step. */
  async apply(ops: CoreOp[], label: ChangeLabel, amend = false): Promise<History> {
    return expect(await this.call({ call: 'apply', ops, label, amend }), 'applied').history;
  }

  /**
   * A copy of a node at (x, y) in `net`, everything inside it too: a template
   * chosen in the search window (05 §7); `inputs` wire into it. One step of undo;
   * the copy's id back.
   */
  async copyNode(
    from: string,
    at: { net: string; x: number; y: number },
    inputs: string[],
    label: ChangeLabel,
  ): Promise<{ id: string; history: History }> {
    const { net, x, y } = at;
    const request: CoreRequest = { call: 'copyNode', from, net, x, y, inputs, label };
    const r = expect(await this.call(request), 'copied');
    return { id: r.id, history: r.history };
  }

  /**
   * Copies of nodes in `net`, each at its point, everything inside them too:
   * `Ctrl+C` → `Ctrl+V`, `Ctrl+D`, `Alt`+drag (06 §12.1). One step of undo;
   * the copies' ids back.
   */
  async copyNodes(
    nodes: CopyAt[],
    net: string,
    label: ChangeLabel,
  ): Promise<{ ids: string[]; history: History }> {
    const r = expect(await this.call({ call: 'copyNodes', nodes, net, label }), 'copiedMany');
    return { ids: r.ids, history: r.history };
  }

  /** What network `net` may not hold of `ids`, and what lies in it already (05 §5). */
  async placeable(net: string, ids: string[]): Promise<Placeable> {
    return expect(await this.call({ call: 'placeable', net, ids }), 'placeable').placeable;
  }

  async undo(): Promise<History> {
    return expect(await this.call({ call: 'undo' }), 'reverted').history;
  }

  async redo(): Promise<History> {
    return expect(await this.call({ call: 'redo' }), 'reverted').history;
  }

  async cancel(): Promise<History> {
    return expect(await this.call({ call: 'cancel' }), 'reverted').history;
  }

  async history(): Promise<History> {
    return expect(await this.call({ call: 'history' }), 'history').history;
  }

  /** A page of «История изменений» (06 §1.2): the newest first, older than row `before`. */
  async journal(before?: string, limit?: number): Promise<Journal> {
    return expect(await this.call({ call: 'journal', before, limit }), 'journal').journal;
  }

  /** The live nodes a changeset touched, in its order: «Показать». */
  async changesetNodes(id: string): Promise<string[]> {
    return expect(await this.call({ call: 'changesetNodes', id }), 'changesetNodes').nodes;
  }

  /**
   * «Откатить» (10 §9.3): one step of undo; how many of its changes were
   * changed since and stay. A later change that stands on it refuses it, `depends`.
   */
  async revertChangeset(
    id: string,
  ): Promise<{ skipped: number; nothing: boolean; history: History }> {
    const r = expect(await this.call({ call: 'revertChangeset', id }), 'reverted');
    return {
      skipped: r.report?.skipped.length ?? 0,
      nothing: r.report?.nothing ?? false,
      history: r.history,
    };
  }

  async trash(): Promise<TrashItem[]> {
    return expect(await this.call({ call: 'trash' }), 'trash').items;
  }

  /** What trashing `ids` would take, without taking it (06 §12.3). */
  async trashPreview(ids: string[]): Promise<TrashPreview> {
    return expect(await this.call({ call: 'trashPreview', ids }), 'trashPreview').preview;
  }

  /**
   * «Очистить корзину» (06 §12.4): every node in the trash gone for good —
   * their ids, what went inside a network among them — outside undo, which
   * it empties (05 §11). `dry` — only which would go: nothing is written.
   */
  async purgeTrash(dry = false): Promise<{ gone: string[]; history: History }> {
    const r = expect(await this.call({ call: 'purgeTrash', dry }), 'purged');
    return { gone: r.gone, history: r.history };
  }

  /** A content document's snapshot for an editor (`content/<id>`). */
  async openDoc(doc: string): Promise<Uint8Array> {
    return fromBase64(expect(await this.call({ call: 'openDoc', doc }), 'doc').snapshot);
  }

  async node(id: string): Promise<NodeDetails> {
    return expect(await this.call({ call: 'node', id }), 'node').node;
  }

  async tree(): Promise<TreeItem[]> {
    return expect(await this.call({ call: 'tree' }), 'tree').items;
  }

  /** Every live wire of the workspace, for the 3D view (08 §10). */
  async wires(): Promise<WireEnds[]> {
    return expect(await this.call({ call: 'wires' }), 'wires').wires;
  }

  /** The wires of `id` in `net` to nodes not placed there: the list behind «↗N» (06 §14). */
  async external(net: string, id: string): Promise<ExternalWire[]> {
    return expect(await this.call({ call: 'external', net, id }), 'external').wires;
  }

  async people(): Promise<Person[]> {
    return expect(await this.call({ call: 'people' }), 'people').people;
  }

  /** One's own icons the live nodes have, the most used first: «Свои» of the palette `Z` (07 §6.5). */
  async ownIcons(): Promise<string[]> {
    return expect(await this.call({ call: 'ownIcons' }), 'ownIcons').icons;
  }

  /** What one is told of a board before it goes somewhere else (05 §17). */
  async boardFacts(id: string): Promise<BoardFacts> {
    return expect(await this.call({ call: 'boardFacts', id }), 'boardFacts').facts;
  }

  /** The board alone as a `.strata.zip` (05 §17 rule 1); of a server's — `ServerApi`. */
  async boardArchive(id: string): Promise<Uint8Array> {
    return fromBase64(expect(await this.call({ call: 'boardArchive', id }), 'boardArchive').zip);
  }

  /** A picture or a file into the workspace; its SHA-256 back. */
  async putAsset(bytes: Uint8Array): Promise<string> {
    return expect(await this.call({ call: 'putAsset', bytes: toBase64(bytes) }), 'asset').sha;
  }

  async asset(sha: string): Promise<Uint8Array> {
    const r = expect(await this.call({ call: 'asset', sha }), 'asset');
    return fromBase64(r.bytes ?? '');
  }

  /** What a content document has that an editor at version `since` has not. */
  async pullDoc(doc: string, since: Uint8Array): Promise<Uint8Array> {
    const r = await this.call({ call: 'pullDoc', doc, since: toBase64(since) });
    return fromBase64(expect(r, 'updates').update);
  }

  /** The content documents the core changed after its edit `since`. */
  async edited(since: number): Promise<Edited> {
    return expect(await this.call({ call: 'edited', since }), 'edited').edited;
  }

  /** An editor's updates; true when the note's text wires changed. */
  async pushDoc(doc: string, update: Uint8Array): Promise<boolean> {
    const r = await this.call({ call: 'pushDoc', doc, update: toBase64(update) });
    return expect(r, 'pushed').wires;
  }

  /**
   * A vault of Obsidian into network `net`, the root when none (13 §2–3):
   * planned at once; its batches follow by [`Core.importStep`] (13 §3.3),
   * and the workspace takes no other change till its end.
   */
  async importVault(
    vault: PickedVault,
    options: ImportOptions,
    net?: string,
  ): Promise<ImportProgress> {
    const files = vault.files.map((f) => ({ path: f.path, bytes: toBase64(f.bytes) }));
    const request: CoreRequest = net
      ? { call: 'importVault', name: vault.name, files, options, net }
      : { call: 'importVault', name: vault.name, files, options };
    return progressOf(expect(await this.call(request), 'importing'));
  }

  /** The import's next batch; the last one brings the report and its step of undo. */
  async importStep(): Promise<{ progress: ImportProgress; history: History }> {
    const r = expect(await this.call({ call: 'importStep' }), 'importing');
    return { progress: progressOf(r), history: r.history };
  }

  /** The import stops and is taken back whole. */
  async importCancel(): Promise<History> {
    return expect(await this.call({ call: 'importCancel' }), 'history').history;
  }

  /** Where an import stands; null when none is under way. */
  async importProgress(): Promise<ImportProgress | null> {
    return expect(await this.call({ call: 'importProgress' }), 'importing').progress;
  }

  /** A long task the app left in the middle (10 §3.3, NFR-71): its label, or null. */
  async interrupted(): Promise<ChangeLabel | null> {
    return expect(await this.call({ call: 'interrupted' }), 'interrupted').label;
  }

  /** «Оставить» (`keep`) or «Откатить» what that task wrote. */
  async settleInterrupted(keep: boolean): Promise<History> {
    return expect(await this.call({ call: 'settleInterrupted', keep }), 'history').history;
  }

  /**
   * What `path` names (09 §4.4) from `base`, the entry path of the network
   * one is in — ids from the root; a base that no longer holds gives way to
   * the canonical path.
   */
  async resolve(path: string, base: readonly string[]): Promise<Resolved> {
    return expect(await this.call({ call: 'resolve', path, base: [...base] }), 'resolved').resolved;
  }

  /** The nodes a link of `note` may name, the nearest first (13 §3.5). */
  async linkTargets(note: string, link: string): Promise<LinkTargets> {
    return expect(await this.call({ call: 'linkTargets', note, link }), 'linkTargets').targets;
  }

  /**
   * The report's «Выбрать цель» and «Привязать» (13 §3.6): `note`'s links to
   * `link` written as the shortest path to `target`, what was written kept
   * as the text with `alias`; the text and its wire are one step of undo.
   */
  async pinLink(note: string, link: string, target: string, alias = false): Promise<History> {
    const r = await this.call({ call: 'pinLink', note, link, target, alias });
    return expect(r, 'applied').history;
  }
}

function progressOf(r: { progress: ImportProgress | null }): ImportProgress {
  if (!r.progress) throw new CoreError('no import is under way', false);
  return r.progress;
}

/** A workspace on the home screen. */
export interface WorkspaceEntry {
  id: string;
  name: string;
  /** The folder, on desktop. */
  path?: string;
  openedAt: number;
  /** The folder is gone from its place (10 §3.6). */
  missing?: boolean;
}

/** «Я» on this device (✅ Q-16-14). */
export interface Profile {
  name: string;
}

export interface HomeState {
  workspaces: WorkspaceEntry[];
  profile: Profile;
  current: string | null;
  /**
   * The second place for copies (10 §3.5, NFR-73): a folder, or null — not
   * chosen. Undefined where there is none to choose: a browser.
   */
  secondPlace?: string | null;
  /** The first start's question about it is answered (☑ Q-14-9). */
  secondOffered?: boolean;
}

export interface Opened {
  workspace: WorkspaceEntry;
  root: string;
}

/** A board that came into a workspace of this device (05 §17): where it lies, and its id there. */
export interface TakenBoard {
  workspace: WorkspaceEntry;
  board: string;
}

/** The home screen's side of the core: the workspaces of this device. */
/** A copy of a workspace's store (10 §3.5): a day's, or the store as it was before a restore. */
export interface Backup {
  /** What a restore asks for: `store-YYYYMMDD` or `replaced-<unix ms>`. */
  id: string;
  /** Unix ms: the day's midnight (UTC), or the moment of the restore. */
  at: number;
  kind: 'day' | 'replaced';
  /** A copy of the second place (10 §3.5, NFR-73), not of the workspace's folder. */
  second?: boolean;
}

/**
 * «Открыть…» found a folder of copies of the second place, not a workspace
 * (10 §3.5): the workspace's name and its copies, for a restore.
 */
export interface FolderOfCopies {
  copies: true;
  path: string;
  name: string;
  backups: Backup[];
}

export interface HomeBackend {
  /** Where the workspaces live: a folder per workspace, or this browser. */
  readonly where: 'desktop' | 'browser';
  home(): Promise<HomeState>;
  create(name: string): Promise<Opened>;
  open(id: string): Promise<Opened>;
  /**
   * «Открыть…»: a workspace folder of the user's choice (desktop); a folder
   * of copies of the second place comes back as such, for a restore.
   */
  add?(path: string): Promise<Opened | FolderOfCopies>;
  /** Back to the home screen: the tabs' workspaces stay open behind it. */
  close(): Promise<HomeState>;
  /** A tab closes: its workspace leaves memory, and its undo with it (05 §11). */
  release(id: string): Promise<HomeState>;
  rename(id: string, name: string): Promise<HomeState>;
  forget(id: string): Promise<HomeState>;
  /** To the system trash on desktop; gone for good in a browser. */
  remove(id: string): Promise<HomeState>;
  setPreview(id: string, png: Uint8Array): Promise<void>;
  preview(id: string): Promise<Uint8Array | null>;
  setProfile(profile: Profile): Promise<HomeState>;
  /** The copies of a workspace's store (10 §3.5), the newest first. */
  backups(id: string): Promise<Backup[]>;
  /**
   * «Восстановить из копии» (10 §3.5): the workspace becomes its copy
   * `backup` and opens; its tab, if it had one, starts afresh. The store as
   * it was stays as a copy of its own, `replaced`. A copy that is damaged or
   * another workspace's is refused, `damaged`, and nothing changes.
   */
  restore(id: string, backup: string, second?: boolean): Promise<Opened>;
  /**
   * «Второе место для копий» (10 §3.5, NFR-73): a folder, or null —
   * «Не сейчас», «Убрать»; either answers the first start's question.
   * Desktop only.
   */
  setSecondPlace?(path: string | null): Promise<HomeState>;
  /**
   * A workspace back from a folder of copies (10 §3.5: its own folder is
   * gone): copy `backup` and the assets as a new folder, opened.
   */
  restoreCopies?(path: string, backup: string): Promise<Opened>;
  /**
   * The workspace as `.strata.zip` (10 §3.5): on desktop into the file `to`
   * (nothing comes back), in a browser as bytes to download.
   */
  exportArchive(id: string, to?: string): Promise<Uint8Array | null>;
  /**
   * An archive as a new workspace, opened: a file path on desktop, bytes in a
   * browser. A workspace this device has comes in as a copy (10 §3.6).
   */
  importArchive(from: string | Uint8Array): Promise<Opened>;
  /**
   * A vault of Obsidian as a new workspace named after its folder, open at
   * once (13 §3, S1): a folder path on desktop, the picked files in a
   * browser. Its batches land in the background (13 §3.3), told to the
   * job; the import becomes the workspace's first step of undo.
   */
  importVault(
    from: string | PickedVault,
    options: ImportOptions,
  ): Promise<Opened & { job: ImportJob }>;
  /**
   * V-10k of `notes` notes (14 §1.3), made by the core, as a new workspace
   * «V-10k» imported in the background as a vault is: the benchmark's
   * `import` scenario measures the canvas meanwhile (14 §6, NFR-41).
   */
  importSynth(notes: number, options: ImportOptions): Promise<Opened & { job: ImportJob }>;
  /**
   * The board of an archive made for it (05 §17) into workspace `into`, or
   * into a new one called so; no tab opens or closes for it.
   */
  takeBoard(zip: Uint8Array, into: { id: string } | { name: string }): Promise<TakenBoard>;
  /** Calls for the open workspace. */
  readonly core: Core;
  /** What the open workspace hears from its server (ADR-0018); none — all are this device's. */
  readonly live?: Live;
}

/** What a workspace on a server tells the screen that shows it. */
export type LiveEvent = ServerEvent;

/** The open workspace's server, for `Core`'s one more side: others change it too. */
export interface Live {
  readonly state: LinkState;
  /** One's roles there; null — a workspace of this device, all of it one's own. */
  readonly access: SpaceAccess | null;
  /** Steps not yet known to be kept. */
  readonly unsaved: number;
  /** The events of the open workspace. */
  subscribe(fn: (e: LiveEvent) => void): () => void;
}

type HomeResponse =
  | ({ type: 'home' } & HomeState)
  | ({ type: 'opened' } & Opened)
  | ({ type: 'importing' } & Opened)
  | { type: 'preview'; png: string | null }
  | { type: 'backups'; backups: Backup[]; second?: Backup[] }
  | { type: 'copies'; path: string; name: string; backups: Backup[] }
  | ({ type: 'taken' } & TakenBoard)
  | { type: 'done' };

/**
 * `HomeBackend` over the JSON of `strata_core::home` (the desktop). `listen`
 * hears the shell's `import` events (13 §3.3): the batches of an import run
 * on a thread of their own.
 */
export function jsonHome(
  home: Transport,
  core: Transport,
  listen: (handler: (e: ImportEvent) => void) => void = () => undefined,
): HomeBackend {
  const call = (request: Record<string, unknown>) => ask<HomeResponse>(home, request);
  const jobs = new Map<string, ReturnType<typeof importJob>>();
  // A step that comes before its job is known: a small vault can be in
  // before `importVault` answers. The last one is what counts.
  const early = new Map<string, ImportEvent>();
  const tell = (job: ReturnType<typeof importJob>, e: ImportEvent) => {
    if (e.type !== 'progress' || e.progress.report) jobs.delete(e.workspace);
    job.tell(e);
  };
  listen((e) => {
    const job = jobs.get(e.workspace);
    if (job) tell(job, e);
    else early.set(e.workspace, e);
  });
  const state = async (request: Record<string, unknown>): Promise<HomeState> => {
    const r = await call(request);
    if (r.type !== 'home') throw new CoreError(`expected home, got ${r.type}`, false);
    return {
      workspaces: r.workspaces,
      profile: r.profile,
      current: r.current,
      secondPlace: r.secondPlace ?? null,
      secondOffered: r.secondOffered ?? false,
    };
  };
  const opened = async (request: Record<string, unknown>): Promise<Opened> => {
    const r = await call(request);
    if (r.type !== 'opened') throw new CoreError(`expected opened, got ${r.type}`, false);
    return { workspace: r.workspace, root: r.root };
  };
  /** An import the shell runs on its thread: its workspace open, its steps told to the job. */
  const importing = async (
    request: Record<string, unknown>,
  ): Promise<Opened & { job: ImportJob }> => {
    const r = await call(request);
    if (r.type !== 'importing') throw new CoreError(`expected importing, got ${r.type}`, false);
    const id = r.workspace.id;
    const job = importJob(id, async () => {
      await call({ call: 'cancelImport', id });
    });
    jobs.set(id, job);
    const was = early.get(id);
    if (was) {
      early.delete(id);
      tell(job, was);
    }
    return { workspace: r.workspace, root: r.root, job };
  };
  return {
    where: 'desktop',
    core: new Core(core),
    home: () => state({ call: 'home' }),
    create: (name) => opened({ call: 'create', name }),
    open: (id) => opened({ call: 'open', id }),
    add: async (path) => {
      const r = await call({ call: 'add', path });
      if (r.type === 'copies') {
        return { copies: true, path: r.path, name: r.name, backups: r.backups };
      }
      if (r.type !== 'opened') throw new CoreError(`expected opened, got ${r.type}`, false);
      return { workspace: r.workspace, root: r.root };
    },
    close: () => state({ call: 'close' }),
    release: (id) => state({ call: 'release', id }),
    rename: (id, name) => state({ call: 'rename', id, name }),
    forget: (id) => state({ call: 'forget', id }),
    remove: (id) => state({ call: 'remove', id }),
    setPreview: async (id, png) => {
      await call({ call: 'setPreview', id, png: toBase64(png) });
    },
    preview: async (id) => {
      const r = await call({ call: 'preview', id });
      return r.type === 'preview' && r.png ? fromBase64(r.png) : null;
    },
    setProfile: (profile) => state({ call: 'setProfile', profile }),
    backups: async (id) => {
      const r = await call({ call: 'backups', id });
      if (r.type !== 'backups') throw new CoreError(`expected backups, got ${r.type}`, false);
      // The workspace folder's own, then the second place's (10 §3.5).
      return [...r.backups, ...(r.second ?? []).map((b) => ({ ...b, second: true }))];
    },
    restore: (id, backup, second = false) => opened({ call: 'restore', id, backup, second }),
    setSecondPlace: (path) => state({ call: 'setSecondPlace', path }),
    restoreCopies: (path, backup) => opened({ call: 'restoreCopies', path, backup }),
    exportArchive: async (id, to) => {
      if (!to) throw new CoreError('the desktop exports into a file', true);
      await call({ call: 'export', id, path: to });
      return null;
    },
    importArchive: (from) => {
      if (typeof from !== 'string') throw new CoreError('the desktop imports a file', true);
      return opened({ call: 'import', path: from });
    },
    importVault: async (from, options) => {
      if (typeof from !== 'string') throw new CoreError('the desktop reads the folder', true);
      return importing({ call: 'importVault', path: from, options });
    },
    importSynth: (notes, options) => importing({ call: 'importSynth', notes, options }),
    takeBoard: async (zip, to) => {
      const into = 'id' in to ? { into: to.id } : { name: to.name };
      const r = await call({ call: 'takeBoard', zip: toBase64(zip), ...into });
      if (r.type !== 'taken') throw new CoreError(`expected taken, got ${r.type}`, false);
      return { workspace: r.workspace, board: r.board };
    },
  };
}
