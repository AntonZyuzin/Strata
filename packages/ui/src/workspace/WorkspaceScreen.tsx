import {
  type AttrKey,
  assetType,
  type Background,
  type BoardFacts,
  type ChangeLabel,
  CoreError,
  type CoreOp,
  CoreSync,
  type ExternalWire,
  type Flag,
  fileGhost,
  flagsOf,
  followExternal,
  followFolds,
  followGhosts,
  followPreviews,
  followWires,
  type Graph,
  graphOf,
  type History,
  type HomeBackend,
  hasCanvas,
  type ImportItem,
  type ImportProgress,
  type ImportReport,
  isTask,
  type KnownServer,
  linkOf,
  mimeOfName,
  type NetworkView,
  type NodeDetails,
  type NodeKind,
  type NodeSize,
  newId,
  newNode,
  type Opened,
  type PathHit,
  type Person,
  type Placeable,
  type ServerDesk,
  sniffMime,
  type TrashItem,
  type TrashPreview,
  type TreeItem,
} from '@strata/backend';
import { textBeyond } from '@strata/board';
import {
  BACKDROP_SIDE,
  CanvasView,
  controls,
  DEFAULT_STYLE,
  type DropHow,
  Editor,
  type EditorEvents,
  generatePreset,
  type HintKey,
  type IconAuthor,
  type IconPreset,
  iconPresets,
  type MenuChoice,
  type MenuTarget,
  type OpenAs,
  type Pixels,
  processBackdrop,
  type SearchLead,
  type StyleParams,
  WIRE_SHAPES,
} from '@strata/canvas';
import { noteText } from '@strata/editor';
import { GeckoCompanion, type GeckoHandle, type GeckoNode, type GeckoRope } from '@strata/gecko';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import type { LoroDoc } from 'loro-crdt';
import {
  type CSSProperties,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { isTauri, linkPreview, pictureOf } from '../backend';
import { ContextMenu, type MenuEntry } from '../ContextMenu';
import { copyText } from '../clipboard';
import { typesInto } from '../dropGuard';
import { errorText, refusedText } from '../errors';
import { iconSrc, nodeIcon, nodeIconFile, nodeIconImages } from '../icons/Icon';
import { loadSizes, type Prefs, reading, saveSizes } from '../prefs';
import { BoardWindow } from '../proto/BoardWindow';
import { Layouter } from '../proto/layouter';
import { NameInput } from '../proto/NameInput';
import { NoteWindow } from '../proto/NoteWindow';
import { useReadable } from '../readable';
import { netItems, searchClient, visited, visits } from '../search';
import { useAnothers, useFixed, useOnlyLooks, useOwns, useServer } from '../server/context';
import type { ServerPlace } from '../server/DeviceServers';
import { followOthers, viewerLock } from '../server/follow';
import { SendBoardWindow, type SentBoard, type SentHow } from '../server/SendBoardWindow';
import { arrived } from '../server/transfer';
import { Glyph } from '../TabBar';
import { AssetWindow, type Viewable, viewable } from './AssetWindow';
import { areasOf, nextArea, windowKeys } from './areas';
import { BackgroundPalette, type BackgroundScope } from './BackgroundPalette';
import {
  backgroundDots,
  backgroundKey,
  backgroundLook,
  DOTS_DEFAULT,
  groundOf,
  paintGround,
  pictureBackground,
  pictureKey,
  plainBackdrop,
} from './backgrounds';
import { ColorPalette } from './ColorPalette';
import {
  loadDock,
  type Moded,
  type ModeStep,
  saveDock,
  stepMode,
  type WindowMode,
} from './ContentWindow';
import { changeText } from './changes';
import type { AppActions, CommandContext } from './commands';
import { DeleteDialog } from './DeleteDialog';
import { CoreDocs, REFUSED_SAID, type Refused } from './docs';
import { dueWord } from './due';
import { EmptyTrashDialog } from './EmptyTrashDialog';
import { ExternalList } from './ExternalList';
import { assetName, embedLink, freeName, NoteResolver, nameKey } from './embeds';
import { drawEmoji } from './emoji';
import { geckoEvents } from './gecko';
import { EdgeGrip, LAYERS_CH, PANEL_CH, roomMax } from './grips';
import { HelpWindow } from './HelpWindow';
import { HistoryWindow, type RevertResult, type Writers } from './HistoryWindow';
import { onMac } from './help';
import { IconPalette } from './IconPalette';
import { ImportReportWindow, type ReportActions } from './ImportReportWindow';
import { ImportStatus } from './ImportStatus';
import { InfoCard } from './InfoCard';
import { Inspector, type InspectorActions } from './Inspector';
import { InterruptedDialog } from './InterruptedDialog';
import { fixedLines, fixLine, freshReport, jobOf, reportOf, reportShown } from './imports';
import { Layers } from './Layers';
import { mapItems, pathTo, placeIn, removeOps } from './mapSteps';
import { loadMarks, markOf, type NavEntry, NavHistory } from './nav';
import { OwnIconDialog } from './OwnIconDialog';
import {
  blobOf,
  decodePicture,
  encodePng,
  MASK_SIDE,
  OWN_ICON,
  ownIconMask,
  ownIconRef,
  ownIconUrl,
  parseOwnIcon,
} from './ownIcons';
import { PathBar, type PathChildren } from './PathBar';
import {
  activePane,
  allPanes,
  besideOf,
  besidePane,
  type Camera,
  dropStep,
  newPane,
  type Pane,
  type Panes,
  usePaneField,
} from './panes';
import { pastedNote } from './pasted';
import {
  alsoIn,
  appearsIn,
  childNetworks,
  entryHolds,
  menuRows,
  type NamedPath,
  pathLabel,
  pathText,
  samePath,
} from './paths';
import { SearchWindow, searchOpening } from './SearchWindow';
import { SplitBar } from './SplitBar';
import {
  choiceOf,
  type NodeAct,
  type NodeActs,
  type SmartAsk,
  type SmartGhost,
  type SmartNode,
  type SmartRow,
  wiredFrom,
} from './smartSearch';
import { aboutOf } from './space3d/about';
import { Space3dChrome } from './space3d/Space3dChrome';
import { type Action3d, type Nav3d, Space3D, type ViewState } from './space3d/space3d';
import { WindowGuard, windowFaults } from './WindowGuard';

/**
 * A workspace on the canvas (milestone 1A, 16 §4.7): its networks from the
 * core, every gesture written by the core (15 §3.3), notes and boards in the
 * core's content documents, `Enter` into a network and `U` out of it (06
 * §1.4), the trash (05 §11). The canvas is the prototype's — Pixi outside
 * React (15 §4); React draws the Chrome over it.
 */

/** Where a window beside a bubble opens: the bubble's side, screen points. */
interface Beside {
  x: number;
  y: number;
  side: 'left' | 'right';
}

/** The content windows (06 §2.2, §13): one of each kind open at a time. */
interface WindowState {
  /** Its document none yet: the window opened at once, the core gives the text after (06 §13.1). */
  note: ({ id: string; doc: LoroDoc | null; at: Beside } & Moded) | null;
  /** As a note's: the window at once, its document after (06 §13.1). */
  board: ({ id: string; doc: LoroDoc | null } & Moded) | null;
  /**
   * An asset in its viewer (06 §13.4): the file it shows — its SHA-256 and
   * type, as its node has them — and the file's URL once loaded.
   */
  viewer:
    | ({
        id: string;
        type: Viewable;
        sha: string;
        mime: string;
        url: string | null;
        file: Blob | null;
        at: Beside;
      } & Moded)
    | null;
}

type WindowKind = keyof WindowState;
const WINDOW_KINDS: readonly WindowKind[] = ['note', 'board', 'viewer'];
const WINDOW_CLASS: Record<WindowKind, string> = {
  note: '.note-window',
  board: '.board-window',
  viewer: '.asset-window',
};
/** The content window `at` is in, if any. */
function windowAt(at: EventTarget | null): WindowKind | null {
  if (!(at instanceof Element)) return null;
  return WINDOW_KINDS.find((k) => at.closest(WINDOW_CLASS[k]) !== null) ?? null;
}
/** Opens a window; the node's window open already takes the keys. */
type OpenWindow = <K extends WindowKind>(kind: K, w: NonNullable<WindowState[K]>) => void;

interface Toast {
  id: number;
  key: string;
  params?: Record<string, string | number>;
  undo: boolean;
  /** A step of its own offered by the toast, in place of the undo. */
  action?: { label: MessageKey; run: () => void; keep?: boolean };
}

/**
 * Nodes cut or copied for `Ctrl+V` (06 §12.1): the network they lay in,
 * where each stood and its size there by hand (06 §4.2), which a copy keeps.
 */
interface Clip {
  cut: boolean;
  net: string;
  nodes: { id: string; name: string; x: number; y: number; size: NodeSize | undefined }[];
}

/** Where a node made in 3D goes (08 §6.4). */
interface MapTarget {
  net: string;
  from: string | null;
  /** The search window's line for it: `→ path · от «P»`. */
  target: string;
}

/** The steps of the 3D view that this screen writes through the core (08 §6). */
type MapCalls = Pick<Nav3d, 'create' | 'flag' | 'remove' | 'menu' | 'undo' | 'open'>;

const TOAST_MS = 6_000;
const TOAST_UNDO_MS = 10_000;
/** One's own text is at stake: it may be said to one who is away from the screen. */
const TOAST_KEEP_MS = 60_000;
/**
 * The bare canvas's menu, in `ch`: «Close the second canvas» and its
 * `Ctrl+\`, the longest item of either language (B6.1, 07 §8).
 */
const EMPTY_MENU_CH = 36;

const pair = (a: string, b: string) => `${a}\u0000${b}`;

/** The kinds' icons as one string, to tell whether a view brought others (05 §4.1). */
const kindIconsKey = (m: Partial<Record<string, string>>) =>
  JSON.stringify(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** A quick mark is set by holding its digit this long (06 §10.3). */
const MARK_HOLD_MS = 600;
const DIGITS: Partial<Record<string, number>> = {
  Digit1: 0,
  Digit2: 1,
  Digit3: 2,
  Digit4: 3,
  Digit5: 4,
};

const navKey = (ws: string) => `strata.nav.${ws}`;
const marksKey = (ws: string) => `strata.marks.${ws}`;

/** The device's own notes (05 §13): a private window may refuse them. */
function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The history and the marks are a convenience.
  }
}

let fogPixels: Pixels | null = null;

/** The «Туман» background (07 §7), made once per page: every tab shows it. */
function fog(): Pixels {
  if (!fogPixels) {
    fogPixels = generatePreset('fog', BACKDROP_SIDE / 2, Math.round((BACKDROP_SIDE / 2) * 0.625));
    processBackdrop(fogPixels);
  }
  return fogPixels;
}

/** What the app's tabs ask of an open workspace before they switch away. */
export interface WorkspaceBridge {
  /** Every step and every typed letter written by the core. */
  save(): Promise<void>;
  /**
   * Saved, and the picture for its card taken; `picture` is its write,
   * which goes on in the background.
   */
  leave(): Promise<{ picture: Promise<void> }>;
  /** Undo and redo from the app's bar (owner, 2026-10-24). */
  undo(): void;
  redo(): void;
  /** 3D and back (08 §7), as `M` does. */
  map(): void;
  /** Back and forward over the places left (09 §6.1), as `Alt+←` / `Alt+→`. */
  back(): void;
  forward(): void;
  /**
   * The canvas as it is now, for a driver that is not a person: the
   * benchmark's `import` scenario flies its camera as batches land (NFR-41).
   */
  canvas(): { view: CanvasView; editor: Editor } | null;
  /** A word of the shell's among the canvas's own, with a step to take: a board copied (06 §21.2). */
  say(
    key: MessageKey,
    params: Record<string, string | number>,
    action: MessageKey,
    run: () => void,
  ): void;
}

/** A board of this device about to go to a server (06 §21.1): what the window is told of it. */
interface Sending {
  id: string;
  name: string;
  facts: BoardFacts;
  servers: KnownServer[];
}

/** What the bar shows of the open workspace: undo and redo, 3D. */
export interface UndoState {
  canUndo: boolean;
  canRedo: boolean;
  /** The step undo would take back, for its tooltip. */
  step: string;
  /** 3D is shown, or on its way. */
  map: boolean;
  /** There is a place to go back or forward to (09 §6.1). */
  canBack: boolean;
  canForward: boolean;
}

/** How far `Ctrl+D` puts the copies from their originals (06 §12.1). */
const DUPLICATE_SHIFT = 24;

/**
 * The canvas's gestures whose keys a word by the cursor says while they
 * last (☑ Q-06-5): `Y`, `J`, a wire in hand — over a dot too, a drop into a
 * wire, the frame.
 */
const GESTURE_HINTS: ReadonlySet<HintKey> = new Set<HintKey>([
  'proto.hint.cut',
  'proto.hint.chain',
  'proto.hint.wireDrag',
  'proto.hint.wireDot',
  'proto.hint.dragInsert',
  'proto.hint.marquee',
]);

/**
 * Anything that holds the keys over the canvas (Д3): the search, a pick, a
 * dialog, the 3D view, a board's focus. The values arrive as the screen
 * holds them — `null` for a closed search or pick, a boolean for a switch —
 * so the rule reads as the component reads it.
 */
export function overlayOpenOf(state: {
  search: unknown;
  iconPick: unknown;
  colorPick: unknown;
  bgPick: unknown;
  help: boolean;
  name: unknown;
  modal: boolean;
  view3d: string;
  boardFocus: boolean;
  viewerFocus: boolean;
  noteWaits: boolean;
  covered: boolean;
}): boolean {
  return (
    state.search !== null ||
    state.iconPick !== null ||
    state.colorPick !== null ||
    state.bgPick !== null ||
    state.help ||
    state.name !== null ||
    state.modal ||
    state.view3d !== '2d' ||
    state.boardFocus ||
    state.viewerFocus ||
    state.noteWaits ||
    state.covered
  );
}

/**
 * The canvas's keys (ADR-0015): an inactive canvas is never the one the keys
 * work with, and one created between renders while an overlay is open takes
 * its leave with it, until the overlay goes (Д3).
 */
export function keepsOverlayKeys(active: boolean, overlay: boolean): boolean {
  return !active || overlay;
}

/**
 * The overlays a shown network does NOT close (Д3): `showIn` clears the
 * search opened to make a node there, the name, the external list and the
 * 3D view of the active canvas, but one opened to find (`search`), a pick, a
 * dialog or a board's focus stays over it. While one is open the canvas must
 * not take the focus.
 */
export function keepsFocusFromCanvas(state: {
  iconPick: unknown;
  colorPick: unknown;
  bgPick: unknown;
  help: boolean;
  journal: boolean;
  search: unknown;
  removal: unknown;
  emptying: unknown;
  sending: unknown;
  interrupted: unknown;
  importReport: unknown;
  ownPick: unknown;
  boardFocus: boolean;
  viewerFocus: boolean;
  noteWaits: boolean;
  covered: boolean;
}): boolean {
  return (
    state.iconPick !== null ||
    state.colorPick !== null ||
    state.bgPick !== null ||
    state.help ||
    state.journal ||
    state.search !== null ||
    state.removal !== null ||
    state.emptying !== null ||
    state.sending !== null ||
    state.interrupted !== null ||
    state.importReport !== null ||
    state.ownPick !== null ||
    state.boardFocus ||
    state.viewerFocus ||
    state.noteWaits ||
    state.covered
  );
}

export function WorkspaceScreen(props: {
  locale: Locale;
  home: HomeBackend;
  opened: Opened;
  /** How dates and times read (✅ Q-06-23). */
  prefs: Prefs;
  /** «Настройки» are in front: the canvas leaves the keys alone. */
  covered: boolean;
  /** The tab bar's steps for the commands (09 §3.5); none in the bench's host. */
  app?: AppActions | undefined;
  /** The way to one's servers, for a board to go there (06 §21.1); none — there is no such way. */
  transfer?: { desk: ServerDesk; onServer: (p: ServerPlace) => void } | undefined;
  /** A board to be opened as this workspace comes: copied into it from a server (06 §21.2). */
  aim?: string | undefined;
  onAimed?: (() => void) | undefined;
  bridge: MutableRefObject<WorkspaceBridge | null>;
  onUndoState: (s: UndoState) => void;
}) {
  const { locale, home, opened, covered, transfer } = props;
  const core = home.core;
  /** A viewer of a server's workspace (05 §16): nothing here is offered to be made. */
  const onlyLooks = useOnlyLooks();
  const owns = useOwns();
  const isFixed = useFixed();
  const isAnothers = useAnothers();
  const scope = useServer();
  const server = scope?.home;
  /** Whose the changes of the history are, and who takes them back (11 §5). */
  const writers = useMemo((): Writers | undefined => {
    if (!server) return undefined;
    const me = server.me?.id ?? null;
    return {
      me,
      people: () => server.api.everybody(),
      whyNot: (e) =>
        onlyLooks ? 'cmd.why.looks' : owns || e.author === me ? null : 'cmd.why.anothers',
    };
  }, [server, onlyLooks, owns]);
  /** An asset's bytes from the core: the backgrounds' pictures (07 §7.1). */
  const assetOf = useCallback((sha: string) => core.asset(sha), [core]);
  const host = useRef<HTMLDivElement>(null);
  /**
   * The screen's canvases (ADR-0015). The refs below are the active one's:
   * the screen's code works with the canvas the keys work with.
   */
  const panes = useRef<Panes>({ first: newPane(opened.root), second: null, active: 'first' });
  const viewRef = usePaneField(panes, 'view');
  const editor = usePaneField(panes, 'editor');
  const graph = usePaneField(panes, 'graph');
  const sync = usePaneField(panes, 'sync');
  const docs = useRef<CoreDocs | null>(null);
  const space3d = useRef<Space3D | null>(null);
  const layouter = useRef<Layouter | null>(null);
  const netRef = usePaneField(panes, 'net');
  /** The open workspace; a tab switch changes it under the same canvas. */
  const openedRef = useRef(opened);
  const cameras = usePaneField(panes, 'cameras');
  const textWires = usePaneField(panes, 'textWires');
  /** What a dragged bubble snaps to (06 §3): «Настройки» set it, every new canvas takes it. */
  const snapRef = useRef(props.prefs.snap);
  /** The info card on hover (06 §4.4): «Настройки» set it, every new canvas takes it. */
  const hoverCardRef = useRef(props.prefs.card === 'hover');
  /** The readable mode in force (07 §11.4): every new canvas takes it, the shown one follows. */
  const readable = useReadable(props.prefs.readable);
  const readableRef = useRef(readable);
  readableRef.current = readable;
  /** The dots over the background shown (07 §7.2), for the view made after the first render. */
  const dotsRef = useRef(DOTS_DEFAULT);
  /**
   * Shows a network (the current one when none is given), after what is
   * queued; `way` is the entry path to it (05 §9.3), ids from the root —
   * none, and it is the canonical path, or the one it had when it stays.
   */
  const loadRef = useRef<(net?: string, way?: readonly string[]) => Promise<void>>(async () => {});
  /** The entry path of the network on the canvas (05 §9.3): `U` goes up it, the path shows it. */
  const entryRef = usePaneField(panes, 'entry');
  const [entry, setEntry] = useState<string[]>([]);
  /** The palette's «Ввести путь»: the path becomes its field (09 §4.3). */
  const [pathAsk, setPathAsk] = useState(0);
  /** Loads and undo through the core, one after another (they replace the graph). */
  const busy = useRef<Promise<unknown>>(Promise.resolve());
  const leaving = useRef(false);
  const makeDocs = useRef<() => CoreDocs>(
    () =>
      new CoreDocs(
        core,
        () => undefined,
        () => undefined,
      ),
  );
  const toastId = useRef(0);
  const [net, setNet] = useState<NetworkView | null>(null);
  /** The icon palette `Z` (07 §6.3): for these nodes, at a page point. */
  const [iconPick, setIconPick] = useState<{ ids: string[]; x: number; y: number } | null>(null);
  /** The workspace's own icons for the palette's «Свои» (07 §6.5), asked for as it opens. */
  const [ownIcons, setOwnIcons] = useState<readonly string[]>([]);
  /** `C` (06 §2.1): the colour palette for these nodes, at a page point. */
  const [colorPick, setColorPick] = useState<{
    ids: string[];
    x: number;
    y: number;
    /** Where the focus goes back: the row of «Ноды» it was opened from; none — the canvas. */
    back?: HTMLElement | undefined;
  } | null>(null);
  /** «Фон» (07 §7.4) at the menu's place: the network on the canvas's background. */
  const [bgPick, setBgPick] = useState<{ x: number; y: number } | null>(null);
  /**
   * «Своя иконка» (07 §6.4–6.5) for these nodes: the original — a file not
   * yet stored, or the stored one's SHA-256 — decoded, and the style to start
   * from.
   */
  const [ownPick, setOwnPick] = useState<{
    ids: string[];
    original: { file: File } | { sha: string };
    /** `seq` tells one picture from the next: the dialog starts afresh with another. */
    picture: { px: Pixels; name: string; seq: number };
    style: StyleParams;
  } | null>(null);
  /** The presets with their authors, loaded when the palette first opens. */
  const [presets, setPresets] = useState<{
    authors: Record<string, IconAuthor>;
    icons: IconPreset[];
  } | null>(null);
  /**
   * The search window (✅ owner 2026-12-22, 09 §3), one for every key that
   * looks for something or makes a node. `from`, `beside` — the nodes one
   * chosen in it is wired from, as the editor says.
   */
  const [searching, setSearching] = useState<{
    lead: SearchLead;
    query: string;
    from: readonly string[];
    beside: readonly string[];
    named?: string;
    /** Each opening is a window of its own (see `searchOpening`). */
    seq: number;
    /** Opened in 3D to make a node (08 §6.4): where it goes, and the line saying so. */
    map?: MapTarget;
  } | null>(null);
  const [name, setName] = useState<{
    id: string;
    sx: number;
    sy: number;
    name: string;
    /** A node just made in 3D: its name is written by the core. */
    map?: MapTarget;
  } | null>(null);
  /** The right button's menu in 3D (08 §5.4): of a node, or of the space. */
  const [mapCtx, setMapCtx] = useState<{ x: number; y: number; id: string | null } | null>(null);
  /** The folder one is in in 3D: its path and the quick marks show under it. */
  const [mapFocus, setMapFocus] = useState<string | null>(null);
  /** What is chosen in 3D: «Ноды» shows it, as what is chosen on the canvas. */
  const [mapChosen, setMapChosen] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  /** Nodes cut or copied (06 §12.1); a cut one is half seen in its network until the paste. */
  const clipRef = useRef<Clip | null>(null);
  const [clipped, setClipped] = useState(false);
  /** «⊘ Нода уже здесь» beside the cursor (06 §12.1): its word; it follows the cursor by its ref. */
  const [cursorNote, setCursorNote] = useState<{ x: number; y: number; key: string } | null>(null);
  const noteEl = useRef<HTMLDivElement>(null);
  /**
   * Input hints (☑ Q-06-5, 2026-11-07): no status line — the Chrome has no
   * explaining lines (owner, 2026-10-24) — but while a gesture of its own
   * lasts, what its keys do is a word by the cursor; «⊘» wins over it.
   */
  const [gestureHint, setGestureHint] = useState<HintKey | null>(null);
  const hintEl = useRef<HTMLDivElement>(null);
  /** Where the pointer was last, in the page's points: where a hint first stands. */
  const pointer = useRef({ x: 0, y: 0 });
  // The gesture's word follows the pointer without a render, as «⊘» does.
  useEffect(() => {
    const at = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      const el = hintEl.current;
      if (el) {
        el.style.left = `${e.clientX}px`;
        el.style.top = `${e.clientY}px`;
      }
    };
    window.addEventListener('pointermove', at, { passive: true });
    window.addEventListener('pointerdown', at, { passive: true });
    return () => {
      window.removeEventListener('pointermove', at);
      window.removeEventListener('pointerdown', at);
    };
  }, []);
  /**
   * The core's «may this network take them» (05 §5 rules 3–4) by network and
   * nodes, asked while a drag rests on a folder; null — asked. A step clears it.
   */
  const verdicts = useRef(new Map<string, Placeable | null>());
  /** A folder just wrapped whose name is being typed: the name joins the wrap's step (06 §13.3). */
  const naming = useRef<{ id: string; n: number } | null>(null);
  /** The steps of 06 §12.1 and §13.3 that the menus and «Ноды» start; set with the canvas. */
  const moves = useRef({
    paste: (_appearance: boolean, _at: { x: number; y: number }): void => undefined,
    layers: (_ids: string[], _to: string): void => undefined,
    named: (_id: string, _n: number, _name: string): void => undefined,
  });
  // Content windows (06 §2.2): bound to their nodes, they stay through dives;
  // one of them docked right at a time, one over the canvas.
  const [note, setNote] = useState<WindowState['note']>(null);
  const [board, setBoard] = useState<WindowState['board']>(null);
  /** The panel's editors open their documents anew as this grows. */
  const [reread, setReread] = useState(0);
  const notTakenRef = useRef<(id: string, mine: LoroDoc, why: Refused) => void>(() => undefined);
  const [viewer, setViewer] = useState<WindowState['viewer']>(null);
  /** The windows as now, for answers of the core that come after a render. */
  const windowsRef = useRef<WindowState>({ note, board, viewer });
  windowsRef.current = { note, board, viewer };
  /**
   * A note's window waiting for its document (06 §13.1) and what was pasted
   * into it meanwhile. Set in the step that opens the window, before React
   * renders it, so a paste right after `Enter` finds it; the editor takes it.
   */
  const notePaste = useRef<{ id: string; text: string } | null>(null);
  /** The same for a board's window: each paste, text or pictures, goes in as it came. */
  const boardPaste = useRef<{ id: string; pastes: { text: string; files: File[] }[] } | null>(null);
  /** The dock's width on this device (06 §2.2, 05 §13); none — 40 % of the canvas. */
  const [dock, setDock] = useState<number | null>(loadDock);
  /** Sizes given by hand on this device (06 §2.1, 07 §8.2): «Ноды» and the panel in `ch`, never under their default. */
  const [sizes, setSizes] = useState(loadSizes);
  const layersCh = Math.max(LAYERS_CH, sizes.layers ?? LAYERS_CH);
  const panelCh = Math.max(PANEL_CH, sizes.panel ?? PANEL_CH);
  /**
   * A panel's inner edge (06 §2.1): dragged or moved by its arrows — 1 ch, 8 with `Shift`,
   * `Home` the default, `End` the most — while the canvas keeps `CANVAS_MIN`;
   * a double click gives the default back.
   */
  const panelEdge = (side: 'layers' | 'panel') => {
    const least = side === 'layers' ? LAYERS_CH : PANEL_CH;
    // The panel's width is kept for it while it is closed, so opening it never squeezes the canvas.
    const measure = () => {
      const screen = host.current?.closest<HTMLElement>('.workspace');
      const width = (sel: string) =>
        screen?.querySelector<HTMLElement>(sel)?.getBoundingClientRect().width ?? 0;
      const piece = screen?.querySelector<HTMLElement>(
        side === 'layers' ? '.ws-layers' : '.ws-panel-probe',
      );
      if (!screen || !piece) return null;
      const now = piece.getBoundingClientRect().width;
      const ch = Number.parseFloat(
        getComputedStyle(screen).getPropertyValue(side === 'layers' ? '--layers-w' : '--panel-w'),
      );
      const free =
        screen.getBoundingClientRect().width -
        width('.ws-layers') -
        width('.ws-panel-probe') -
        width('.window[data-mode="pinned"]');
      return { now, free, unit: ch > 0 ? now / ch : 0 };
    };
    const save = (ch: number | undefined) =>
      setSizes(saveSizes({ [side]: ch === least ? undefined : ch }));
    return (
      <EdgeGrip
        className="ws-edge"
        label={t(locale, side === 'layers' ? 'edge.layers' : 'edge.panel')}
        value={() => (side === 'layers' ? layersCh : panelCh)}
        min={least}
        max={() => {
          const m = measure();
          return m ? roomMax(m.now, m.free, m.unit, least) : least;
        }}
        grow={side === 'layers' ? 'right' : 'left'}
        unit={() => measure()?.unit ?? 0}
        step={1}
        bigStep={8}
        homeEnd
        onValue={save}
        onReset={() => save(undefined)}
      />
    );
  };
  /**
   * The window opened or worked in last: it is over the others (06 §2.2), and
   * `Ctrl+W` closes it when the focus is on the canvas.
   */
  const [front, setFront] = useState<WindowKind | null>(null);
  const frontRef = useRef(front);
  frontRef.current = front;
  useEffect(() => {
    // A press too: WebKit on a Mac gives a pressed button no focus.
    const raise = (e: Event) => {
      const kind = windowAt(e.target);
      if (kind) setFront(kind);
    };
    window.addEventListener('pointerdown', raise, true);
    window.addEventListener('focusin', raise);
    return () => {
      window.removeEventListener('pointerdown', raise, true);
      window.removeEventListener('focusin', raise);
    };
  }, []);
  /** Opens a content window, for the canvas's events made with the canvas. */
  const openWindowRef = useRef<OpenWindow>(() => undefined);
  /** A list opened: its items are in the panel, the keyboard goes there once. */
  const [listFocus, setListFocus] = useState<string | null>(null);
  /** The shortcut of an appearance clicked: «Где размещена» takes the keyboard once (06 §12.2). */
  const [placesFocus, setPlacesFocus] = useState<string | null>(null);
  const [boardFocus, setBoardFocus] = useState(false);
  const [viewerFocus, setViewerFocus] = useState(false);
  const [view3d, setView3d] = useState<ViewState>('2d');
  /** The report of the import that made this workspace (13 §3.6, S1 step 7). */
  const [importReport, setImportReport] = useState<ImportReport | null>(
    () => freshReport(opened.workspace.id) ?? null,
  );
  /** The import coming into this workspace (13 §3.3): its batches so far. */
  const [importing, setImporting] = useState<ImportProgress | null>(null);
  const importingRef = useRef(false);
  importingRef.current = importing !== null;
  /** The vault of an import the app left in the middle (10 §3.3): asked once. */
  const [interrupted, setInterrupted] = useState<string | null>(null);
  /** The report's lines fixed this session (13 §3.6). */
  const [fixed, setFixed] = useState<ReadonlySet<number>>(() => fixedLines(opened.workspace.id));
  /** A removal that asks first (06 §12.3), and the question's data. */
  const [removal, setRemoval] = useState<{
    ids: string[];
    everywhere: boolean;
    placed: NodeDetails[];
    preview: TrashPreview;
    /** From the 3D view (08 §6.7): the contextual network it leaves. */
    map?: string;
  } | null>(null);
  const askDeleteRef = useRef<(ids: string[], everywhere: boolean) => boolean>(() => false);
  /**
   * «Очистить корзину?» (06 §12.4): how many nodes the core would take, and
   * where the focus goes back when it is cancelled.
   */
  const [emptying, setEmptying] = useState<{ count: number; back?: HTMLElement } | null>(null);
  /** «Перенести на сервер» (06 §21.1): the board it is about. */
  const [sending, setSending] = useState<Sending | null>(null);
  /** Who hears «the folder one is in or the node chosen has changed» in 3D. */
  const mapChanged = useRef(new Set<() => void>());
  /** «Клавиши» (06 §17), `?`. */
  const [help, setHelp] = useState(false);
  /** «История изменений» (06 §1.2). */
  const [journal, setJournal] = useState(false);
  /** The list behind a node's «↗N» (06 §14), by the mark at (x, y); `wires` null until the core answers. */
  const [external, setExternal] = useState<{
    id: string;
    x: number;
    y: number;
    flipX: number;
    wires: ExternalWire[] | null;
    /** Other ends this network may not hold (05 §5 rule 4): «Показать здесь» is off for them. */
    cycle: ReadonlySet<string>;
  } | null>(null);
  const [trash, setTrash] = useState<TrashItem[] | null>(null);
  /** The core's undo and redo: the session's, across networks (05 §11). */
  const [history, setHistory] = useState<History>({ undo: null, redo: null });
  const [, setVersion] = useState(0);
  /**
   * What network `net` may take of `ids` (05 §5 rules 3–4), from the core
   * once per step: null until it answers, then the canvas and «Ноды» redraw.
   */
  const placeableRef = useRef((net: string, ids: readonly string[]): Placeable | null => {
    const asked = verdicts.current;
    const key = `${net}|${ids.join(',')}`;
    if (asked.has(key)) return asked.get(key) ?? null;
    asked.set(key, null);
    void (sync.current?.settled() ?? Promise.resolve())
      .then(() => core.placeable(net, [...ids]))
      .then((p) => {
        if (verdicts.current !== asked) return;
        asked.set(key, p);
        viewRef.current?.invalidate();
        setVersion((v) => v + 1);
      })
      .catch(() => asked.delete(key));
    return null;
  });
  /** The selected node, read from the core for the properties panel. */
  const [details, setDetails] = useState<NodeDetails | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  /** The info card (06 §4.4): whose, where (page px), and whether `Shift+I` keeps it. */
  const [info, setInfo] = useState<{
    id: string;
    x: number;
    y: number;
    flipX: number;
    kept: boolean;
  } | null>(null);
  const [infoDetails, setInfoDetails] = useState<NodeDetails | null>(null);
  const peopleRef = useRef<Person[]>([]);
  const [tree, setTree] = useState<TreeItem[]>([]);
  const [ctx, setCtx] = useState<{ x: number; y: number; at: MenuTarget } | null>(null);
  /** Asset → object URL for the panel; the bubbles' pictures are each canvas's (`Pane.shown`). */
  const urls = useRef(new Map<string, string>());
  /** The file behind each object URL: pdf.js reads it, the CSP lets no fetch of `blob:` (ADR-0013). */
  const blobs = useRef(new Map<string, Blob>());
  /** Object URLs being made: a second asker waits for the same one (13 §2.5). */
  const making = useRef(new Map<string, Promise<string>>());
  /** Generation counter so asset reads settling after tab switch or unmount do not leak object URLs. */
  const urlsGen = useRef(0);
  const revokeUrls = useCallback(() => {
    urlsGen.current++;
    for (const url of urls.current.values()) URL.revokeObjectURL(url);
    urls.current.clear();
    blobs.current.clear();
    making.current.clear();
  }, []);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const refreshRef = useRef<() => void>(() => undefined);
  /** Fetches the previews of these link assets (✅ Q-13-16); set with the canvas. */
  const previewRef = useRef<(ids: string[]) => Promise<void>>(async () => {});
  /** Gives a canvas — the active one by default — the masks of the own icons its nodes have; set each render. */
  const ownIconsRef = useRef<(p?: Pane) => void>(() => undefined);
  /** The pictures «Своя иконка» was opened with, counted. */
  const ownSeq = useRef(0);
  /** The kinds' icons of the workspace (05 §3, §4.1), as the last view of the core gave them. */
  const kindIconsRef = useRef<Partial<Record<NodeKind, string>>>({});
  /** Link assets already asked for a preview this session. */
  const previewed = useRef(new Set<string>());
  const eventsRef = usePaneField(panes, 'events');
  /**
   * The canvas beside `p` reads its network again after a step on `p`
   * (ADR-0015), a moment later; `now` — at once, the core has it already.
   */
  const besideRef = useRef<(p: Pane, now?: boolean) => void>(() => undefined);
  /** A canvas showed another network or the same one again: its path bar follows. */
  const [, setPanesShown] = useState(0);
  /**
   * The second canvas beside the first (ADR-0015, ☑ Q-06-27): which one is
   * active and the first one's share of the width; null — one canvas.
   */
  const [split, setSplit] = useState<{ active: 'first' | 'second'; at: number } | null>(null);
  const host2 = useRef<HTMLDivElement>(null);
  /** The second canvas's network, way and camera as it closed: `Ctrl+\` opens it there again. */
  const lastSecond = useRef<{ net: string; entry: string[]; camera: Camera | null } | null>(null);
  /** A network asked for the second canvas before it is made: «Открыть во втором холсте» (B6.1). */
  const besideAsk = useRef<{ net: string; way: string[] } | null>(null);
  /** `activate` for the canvas's own callbacks, which are made once. */
  const activateRef = useRef<(which: 'first' | 'second') => void>(() => undefined);
  /** To 3D, set below. */
  const toMapRef = useRef<() => void>(() => undefined);
  /**
   * Makes the second canvas in its element and lets it go; shows a network on
   * a canvas there and makes it active (B6.1). Set with the first.
   */
  const splitRef = useRef<{
    open: (el: HTMLDivElement) => Promise<void>;
    close: () => void;
    show: (which: 'first' | 'second', net: string, way: string[]) => Promise<void>;
  }>({
    open: async () => undefined,
    close: () => undefined,
    show: async () => undefined,
  });
  /** Where one has been, and the quick marks, on this device (09 §6.1–6.2). */
  const navRef = useRef(NavHistory.load(readLocal(navKey(opened.workspace.id))));
  const [marks, setMarks] = useState(() => loadMarks(readLocal(marksKey(opened.workspace.id))));
  const [navState, setNavState] = useState({
    back: navRef.current.canBack,
    forward: navRef.current.canForward,
  });
  /** The screen now as an entry of the history; a step that goes somewhere leaves it. */
  const hereRef = useRef<() => NavEntry>(() => ({ mode: '2d', net: opened.root, at: 0 }));
  const leaveRef = useRef<() => void>(() => undefined);
  /** To an entry: its view, network, camera and selection. */
  const walkRef = useRef<(e: NavEntry) => Promise<void>>(async () => {});
  /** The history on this device and in the bar after it changed. */
  const saveNav = () => {
    writeLocal(navKey(openedRef.current.workspace.id), navRef.current.save());
    setNavState({ back: navRef.current.canBack, forward: navRef.current.canForward });
  };
  /** The history's own step is going on: it leaves no entry. */
  const walking = useRef(false);
  /** A place in 2D to show once 3D is gone. */
  const pending = useRef<NavEntry | null>(null);
  /** A place in 3D to fly to once it is shown. */
  const pending3d = useRef<NavEntry | null>(null);
  const view3dRef = useRef<ViewState>('2d');
  /** The minimap (06 §10.3): open or closed for every network of the session. */
  const [minimap, setMinimap] = useState(false);
  const minimapRef = useRef(false);
  const placeRef = useRef<(e: NavEntry) => Promise<void>>(async () => {});
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const prefsRef = useRef(props.prefs);
  prefsRef.current = props.prefs;
  /** A network loads under 3D for the way back (08 §7): the view stays till it is there. */
  const keepMap = useRef(false);
  /** Steps in 3D changed the core: the canvas reads its network again before 2D. */
  const canvasStale = useRef(false);
  /** The 3D view's steps written by the core, as this render has them. */
  const mapCalls = useRef<MapCalls | null>(null);
  /** The companion on the canvas (07 §10.4): it reacts to the user's steps. */
  const gecko = useRef<GeckoHandle>(null);
  const geckoHost = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Screen-space node surfaces follow the camera and in-progress node drags (07 §10.4).
    const update = () => {
      if (covered || document.hidden || view3d !== '2d') return;
      const view = viewRef.current;
      const host = geckoHost.current;
      if (!view || !host || !view.width || !view.height) return;
      const bounds = host.getBoundingClientRect();
      const canvas = view.canvas.getBoundingClientRect();
      const surfaces: GeckoNode[] = [];
      for (const [id, node] of view.eachNode()) {
        const point = view.camera.toScreen(node.x, node.y);
        const x = canvas.left - bounds.left + point.x * (canvas.width / view.width);
        const y = canvas.top - bounds.top + point.y * (canvas.height / view.height);
        const radius = node.r * view.camera.zoom * (canvas.width / view.width);
        if (
          x + radius < 0 ||
          y + radius < 0 ||
          x - radius > bounds.width ||
          y - radius > bounds.height
        )
          continue;
        // Nodes are hexagons (ADR-0011): the gecko walks their sides.
        surfaces.push({ id, x, y, radius, hexagon: true });
      }
      gecko.current?.setNodes(surfaces);
      const ropes: GeckoRope[] = [];
      const currentGraph = graph.current;
      if (currentGraph) {
        const sx = canvas.width / view.width;
        const sy = canvas.height / view.height;
        const toHost = (wx: number, wy: number) => {
          const pt = view.camera.toScreen(wx, wy);
          return {
            x: canvas.left - bounds.left + pt.x * sx,
            y: canvas.top - bounds.top + pt.y * sy,
          };
        };
        const straight = currentGraph.wireShape === 'straight';
        const endAt = (id: string, dot: boolean) => {
          if (dot) {
            const d = view.dotAt(id);
            return d ? { x: d.x, y: d.y, r: 0, dot: true } : null;
          }
          const n = view.nodeAt(id);
          return n ? { x: n.x, y: n.y, r: n.r, dot: false } : null;
        };
        for (const [from, to] of currentGraph.edges()) {
          const dots = currentGraph.route(from, to);
          const chain: { id: string; dot: boolean }[] = [
            { id: from, dot: false },
            ...dots.map((id) => ({ id, dot: true })),
            { id: to, dot: false },
          ];
          for (let i = 0; i + 1 < chain.length; i++) {
            const aRef = chain[i];
            const bRef = chain[i + 1];
            if (!aRef || !bRef) continue;
            const a = endAt(aRef.id, aRef.dot);
            const b = endAt(bRef.id, bRef.dot);
            if (!a || !b) continue;
            const c = controls({
              ax: a.x,
              ay: a.y,
              bx: b.x,
              by: b.y,
              ra: a.r,
              rb: b.r,
              straight,
              dotA: a.dot,
              dotB: b.dot,
            });
            const start = toHost(c[0], c[1]);
            const c1 = toHost(c[2], c[3]);
            const c2 = toHost(c[4], c[5]);
            const end = toHost(c[6], c[7]);
            const minX = Math.min(start.x, c1.x, c2.x, end.x);
            const maxX = Math.max(start.x, c1.x, c2.x, end.x);
            const minY = Math.min(start.y, c1.y, c2.y, end.y);
            const maxY = Math.max(start.y, c1.y, c2.y, end.y);
            if (maxX < 0 || maxY < 0 || minX > bounds.width || minY > bounds.height) continue;
            ropes.push({ id: `${from}->${to}:${i}`, start, c1, c2, end, sag: 0 });
          }
        }
      }
      gecko.current?.setRopes(ropes);
    };
    update();
    const timer = window.setInterval(update, 100);
    return () => window.clearInterval(timer);
  }, [covered, view3d]);

  const label = (l: ChangeLabel | null) => (l ? changeText(locale, l) : t(locale, 'proto.noSteps'));

  const toast = useCallback(
    (
      key: string,
      params?: Record<string, string | number>,
      undo = false,
      action?: Toast['action'],
    ) => {
      const id = ++toastId.current;
      setToasts((ts) => [
        ...ts.slice(-2),
        { id, key, undo, ...(params ? { params } : {}), ...(action ? { action } : {}) },
      ]);
      setTimeout(
        () => setToasts((ts) => ts.filter((x) => x.id !== id)),
        action?.keep ? TOAST_KEEP_MS : undo || action ? TOAST_UNDO_MS : TOAST_MS,
      );
    },
    [],
  );

  const refreshTrash = useCallback(() => {
    void (sync.current?.settled() ?? Promise.resolve())
      .then(() => core.trash())
      .then(setTrash)
      .catch(() => undefined);
  }, [core]);

  /** The hidden input of a ghost's file (13 §2.5) and what waits for its pick. */
  const ghostInput = useRef<HTMLInputElement>(null);
  const ghostPicked = useRef<((file: File) => void) | null>(null);
  /**
   * The system's file picker, opened at once — in the click that asks for
   * it, as WebKit and WKWebView open it only in a gesture of the user (13
   * §2.5). The promise settles with the file picked; a cancelled pick
   * leaves it waiting, and nothing changes: no step, no toast.
   */
  const pickFile = (accept: string) =>
    new Promise<File>((resolve) => {
      const input = ghostInput.current;
      if (!input) return;
      ghostPicked.current = resolve;
      input.accept = accept;
      input.value = '';
      input.click();
    });
  /** A file as an asset's attributes (05 §4.4): its bytes in the store, its type. */
  const fileAttrs = async (file: File): Promise<[AttrKey, string][]> => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha = await core.putAsset(bytes);
    const mime = file.type || sniffMime(bytes) || mimeOfName(file.name);
    const attrs: [AttrKey, string][] = [['asset', sha]];
    if (mime) attrs.push(['mime', mime]);
    return attrs;
  };

  // One canvas per opened workspace; its callbacks read refs.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the canvas is set up once
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    panes.current.first.host = el;
    let cancelled = false;
    let view: CanvasView | null = null;
    let trashTimer: ReturnType<typeof setTimeout> | null = null;
    let detailsTimer: ReturnType<typeof setTimeout> | null = null;

    const refused = (e: unknown) => {
      if (cancelled) return;
      // Changes wait while an import is written (13 §3.3).
      if (importingRef.current) toast('import.busy');
      else toast('ws.said', { message: refusedText(localeRef.current, e) });
      void loadRef.current();
    };

    /**
     * What canvas `p`'s editor tells the Chrome (ADR-0015): its points are of
     * its own element `hostEl`, which sits right of «Ноды».
     */
    const eventsFor = (pane: Pane, hostEl: HTMLDivElement): EditorEvents => ({
      // The editor speaks in points of the canvas, which sits right of «Слои»:
      // a palette is fixed to the page, the name field lies in this screen.
      // `Z` (07 §6.3): the palette at the cursor; the presets load once.
      icons: (e) => {
        const r = hostEl.getBoundingClientRect();
        setIconPick({ ids: e.ids, x: e.sx + r.left, y: e.sy + r.top });
        void iconPresets().then(setPresets, refused);
        void core.ownIcons().then(setOwnIcons, refused);
      },
      // `C` (06 §2.1): the colour palette at the cursor.
      colors: (e) => {
        const r = hostEl.getBoundingClientRect();
        setColorPick({ ids: e.ids, x: e.sx + r.left, y: e.sy + r.top });
      },
      // The info card (06 §4.4): a held or hovered one gives way to none;
      // a kept one stays till its ×, and `Shift+I` moves it.
      infoCard: (e) => {
        if (!e) {
          setInfo((i) => (i?.kept ? i : null));
          return;
        }
        const r = hostEl.getBoundingClientRect();
        const card = {
          id: e.id,
          x: e.sx + r.left,
          y: e.sy + r.top,
          flipX: e.flipSx + r.left,
          kept: e.how === 'kept',
        };
        setInfo((i) => (i?.kept && !card.kept ? i : card));
      },
      search: (e) => setSearching({ ...e, seq: searchOpening() }),
      // A node chosen with nothing to wire it from (☑ Q-06-26).
      go: (id, way) => goToRef.current(id, false, way),
      nameInput: (e) =>
        setName(e ? { ...e, sx: e.sx + hostEl.offsetLeft, sy: e.sy + hostEl.offsetTop } : null),
      toast: (e) => toast(e.key, e.params, e.key !== 'proto.toast.exists'),
      // No explaining lines on screen: a gesture's keys by the cursor while
      // it lasts; what lies under the cursor is in tooltips and «Клавиши».
      hint: (k) => setGestureHint(GESTURE_HINTS.has(k) ? k : null),
      change: () => {
        // A step may have moved what a network holds: its verdicts are asked again.
        verdicts.current = new Map();
        setVersion((v) => v + 1);
        if (trashTimer) clearTimeout(trashTimer);
        trashTimer = setTimeout(refreshTrash, 300);
        if (detailsTimer) clearTimeout(detailsTimer);
        detailsTimer = setTimeout(() => refreshRef.current(), 120);
      },
      contextMenu: (e) => {
        // A wire's and a dot's menus only change them (05 §16).
        if (graph.current?.locked && (e.at.t === 'wire' || e.at.t === 'dot')) return;
        const r = pane.view?.canvas.getBoundingClientRect();
        setCtx({ x: e.sx + (r?.left ?? 0), y: e.sy + (r?.top ?? 0), at: e.at });
      },
      // «Разместить здесь» (05 §5): the core places it, the network is read again.
      place: (e) => {
        void queue(async () => {
          await sync.current?.settled();
          const name = treeRef.current.find((i) => i.id === e.id)?.name ?? '';
          const net = netRef.current;
          await core.apply(
            [
              { op: 'place', id: e.id, net, x: e.x, y: e.y },
              ...e.inputs.map((from): CoreOp => ({ op: 'connect', from, to: e.id })),
            ],
            { key: 'ws.change.place', params: { name } },
          );
          await show(net);
          editor.current?.reveal(e.id);
        }).catch(refused);
      },
      // Removing asks first when it would take more than one would see (06 §12.3).
      deleting: (e) => askDeleteRef.current(e.ids, e.everywhere),
      // `Ctrl+X` / `Ctrl+C` (06 §12.1): the nodes and where they stood; a cut is half seen.
      clip: (e) => {
        const g = graph.current;
        if (!g) return;
        const nodes = e.ids.flatMap((id) => {
          const n = g.nodes.get(id);
          return n && !n.ghostOf
            ? [{ id, name: n.name, x: n.x, y: n.y, size: n.size ?? undefined }]
            : [];
        });
        if (nodes.length === 0) return;
        clipRef.current = { cut: e.cut, net: netRef.current, nodes };
        setClipped(true);
        pane.view?.setCut(e.cut ? nodes.map((n) => n.id) : []);
      },
      paste: (e) => {
        if (!clipRef.current) return false;
        void pasteNodes(e.appearance, e);
        return true;
      },
      duplicate: (ids) => void duplicateNodes(ids),
      // `Esc` takes a cut back in the network it was made in (☑ Q-06-17).
      uncut: () => {
        const c = clipRef.current;
        if (!c?.cut || c.net !== netRef.current) return;
        clipRef.current = null;
        setClipped(false);
        pane.view?.setCut([]);
      },
      wrap: (e) => void wrap(e),
      into: (e) => void dropInto(e),
      // Dropped on the other canvas (ADR-0015).
      out: (e) => void dropOut(pane, e),
      // The word comes and goes with a render; it follows the cursor without
      // one. Until it is drawn each move goes into its state: the moves made
      // before that render would leave it where the drag first crossed.
      cursorNote: (e) => {
        if (!e) {
          setCursorNote(null);
          return;
        }
        const r = hostEl.getBoundingClientRect();
        const x = e.sx + r.left;
        const y = e.sy + r.top;
        const shown = noteEl.current;
        if (shown) {
          shown.style.left = `${x}px`;
          shown.style.top = `${y}px`;
        }
        setCursorNote((c) => (shown && c?.key === e.key ? c : { x, y, key: e.key }));
      },
      // «↗N» (06 §14): the list opens beside the mark at once, its top level
      // with it, clear of the label under the bubble; the rows come from the core.
      external: (e) => {
        const r = hostEl.getBoundingClientRect();
        const net = netRef.current;
        const v = pane.view;
        const n = v?.nodeAt(e.id);
        const left = v && n ? v.camera.toScreen(n.x - n.r, n.y).x : e.sx;
        const at = {
          id: e.id,
          x: e.sx + r.left + 16,
          y: e.sy + r.top - 12,
          flipX: left + r.left - 16,
        };
        setExternal({ ...at, wires: null, cycle: new Set() });
        void (sync.current?.settled() ?? Promise.resolve())
          .then(async () => {
            const wires = await core.external(net, e.id);
            const { cycle } = await core.placeable(
              net,
              wires.map((w) => w.id),
            );
            setExternal((x) =>
              x?.id === e.id && netRef.current === net ? { ...x, wires, cycle: new Set(cycle) } : x,
            );
          })
          .catch(refused);
      },
      // The shortcut of an appearance (06 §12.2): the node is chosen, its
      // panel shows «Где размещена».
      places: (e) => setPlacesFocus(e.id),
      // A file's ghost (13 §2.5, 06 §14): the picker opens in the click; the
      // file picked becomes the asset in the ghost's place, one step of undo.
      ghostFile: (e) => {
        void pickFile(e.accept)
          .then(fileAttrs)
          .then((attrs) => {
            if (!pane.editor?.materializeGhost(e.from, e.name, attrs)) {
              toast('ws.refused', { message: e.name });
            }
          })
          .catch(refused);
      },
      // The 3D view is the first canvas's view (ADR-0015): one canvas first.
      map: () => toMapRef.current(),
      minimap: (open) => {
        minimapRef.current = open;
        setMinimap(open);
      },
      up: () => void up(),
      historyEmpty: (which) => {
        // Steps of other networks, or of this one before it was read again:
        // the core reverts them, and the network is read again.
        void queue(async () => {
          await sync.current?.settled();
          const h = which === 'undo' ? await core.undo() : await core.redo();
          setHistory(h);
          await show(netRef.current);
        }).catch(refused);
      },
      // A template's copy is the core's (05 §7): everything inside comes too,
      // one step of undo; the network is read again with it.
      template: (e) => {
        void queue(async () => {
          await sync.current?.settled();
          const label = { key: 'proto.change.template', params: { name: e.name } };
          const at = { net: netRef.current, x: e.x, y: e.y };
          const { id } = await core.copyNode(e.id, at, e.inputs, label);
          await show(netRef.current);
          editor.current?.reveal(id);
        }).catch(refused);
      },
      layout: (ids) => {
        const g = graph.current;
        const v = pane.view;
        if (!g || !v) return;
        // Ghosts stand by their notes (06 §14): `L` moves the notes.
        const chosen = ids ?? [...g.nodes.values()].filter((n) => !n.ghostOf).map((n) => n.id);
        layouter.current ??= new Layouter();
        layouter.current
          .layout(g, v, chosen, 'layered', (a, b) => textWires.current.has(pair(a, b)))
          .then((pos) => {
            if (!pos || cancelled || graph.current !== g) return;
            const laid = g.transaction(
              { key: 'proto.change.layout', params: { n: chosen.length } },
              (tx) => {
                chosen.forEach((id, i) => {
                  tx.move(id, pos[i * 2] ?? 0, pos[i * 2 + 1] ?? 0);
                });
              },
            );
            if (laid) toast('proto.toast.layout', { n: chosen.length });
          })
          .catch((e: unknown) => console.error('layout', e));
      },
      // `A` + drag (06 §9.1): the branch by `L`'s rule, the bubble grabbed staying put.
      arrange: (e) => {
        const g = graph.current;
        const v = pane.view;
        if (!g || !v) return;
        layouter.current ??= new Layouter();
        layouter.current
          .arrange(g, v, e.ids, e.anchor, 'layered', (a, b) => textWires.current.has(pair(a, b)))
          .then((pos) => {
            if (pos && !cancelled && graph.current === g) editor.current?.arranged(e.ticket, pos);
          })
          .catch((err: unknown) => console.error('layout', err));
      },
      open: (id, as = 'float') => {
        const v = pane.view;
        const n = graph.current?.nodes.get(id);
        const p = v?.nodeAt(id);
        const d = docs.current;
        if (!v || !n || !p || !d) return;
        const mode = { mode: as, was: as === 'full' ? 'float' : as } as const;
        if (n.kind === 'network' || n.kind === 'project') {
          leaveRef.current();
          // One step further on the way one came (05 §9.3).
          void loadRef.current(id, [...entryRef.current, id]);
          return;
        }
        if (n.kind === 'board') {
          openBoardRef.current(d, id, mode, refused);
          return;
        }
        // A task is its panel (ADR-0010): it is already open; so is an
        // asset with nothing to view large (a file, a link).
        const type = n.kind === 'asset' ? assetType(n.attrs) : null;
        if (n.kind === 'task' || (type !== null && !viewable(type))) return;
        // So is a list (owner, 2026-10-24): the keyboard goes to its new item.
        if (n.kind === 'checklist') {
          setListFocus(id);
          return;
        }
        // Beside the bubble, on the side with more room (06 §13.1): the canvas
        // runs under the properties panel, which takes its right edge.
        const s = v.camera.toScreen(p.x, p.y);
        const r = p.r * v.camera.zoom;
        const panel = hostEl.parentElement?.querySelector<HTMLElement>('.ws-inspector');
        const room = v.width - (panel?.offsetWidth ?? 0);
        const side = s.x < room / 2 ? 'right' : 'left';
        // In this screen's points: the canvas starts right of «Слои».
        const x = hostEl.offsetLeft + (side === 'right' ? s.x + r + 24 : s.x - r - 24);
        const y = hostEl.offsetTop + Math.max(8, Math.min(s.y - 120, v.height - 320));
        const at = { side, x, y } as const;
        if (type !== null && viewable(type)) {
          // A file to view (assetType); the viewer reads it once open.
          const sha = n.attrs.asset;
          if (sha) {
            const file = { sha, mime: n.attrs.mime ?? '', url: null, file: null };
            openWindowRef.current('viewer', { id, type, ...file, at, ...mode });
          }
          return;
        }
        openNoteRef.current(d, id, at, mode, refused);
      },
    });

    /**
     * The 3D view works in the whole space from the core (08 §6, §10): its
     * steps are the core's; a network it goes back into loads under it first.
     */
    const mapNav: Nav3d = {
      locale: () => localeRef.current,
      selected: () => {
        const chosen = panes.current.first.editor?.selected ?? [];
        const [id] = chosen;
        // A ghost is nowhere but on its canvas (05 §8.5).
        return chosen.length === 1 && id && !graph.current?.nodes.get(id)?.ghostOf ? id : null;
      },
      space: async () => {
        await sync.current?.settled();
        const [items, wires] = await Promise.all([core.tree(), core.wires()]);
        return { items: mapItems(items), wires };
      },
      network: () => netRef.current,
      change: () => {
        for (const fn of mapChanged.current) fn();
        setMapFocus(space3d.current?.focusId() ?? null);
        setMapChosen(space3d.current?.selectedId() ?? null);
      },
      load: async (net, node, camera) => {
        keepMap.current = true;
        try {
          if (camera) cameras.current.set(net, camera);
          if (net !== netRef.current || canvasStale.current) {
            canvasStale.current = false;
            await loadRef.current(net);
          } else if (camera && viewRef.current) {
            const c = viewRef.current.camera;
            c.x = camera.x;
            c.y = camera.y;
            c.zoom = camera.zoom;
          }
          if (node) editor.current?.focusNode(node);
        } finally {
          keepMap.current = false;
        }
      },
      leave: () => leaveRef.current(),
      open: (id, at) => mapCalls.current?.open(id, at) ?? false,
      create: (at) => mapCalls.current?.create(at),
      flag: (ids, flag) => mapCalls.current?.flag(ids, flag),
      remove: (id, net, everywhere) => mapCalls.current?.remove(id, net, everywhere),
      menu: (x, y, id) => mapCalls.current?.menu(x, y, id),
      undo: (redo) => mapCalls.current?.undo(redo),
      toast: (key) => toast(key),
    };

    /** Where the screen is: the view, the network or cluster, the camera, the selection. */
    hereRef.current = () => {
      const v = viewRef.current;
      const three = view3dRef.current !== '2d';
      const selection = editor.current?.selected ?? [];
      // A 3D place keeps its camera too: a quick mark flies back to it (09 §6.2).
      const camera3d = three ? space3d.current?.cameraNow() : null;
      return {
        mode: three ? '3d' : '2d',
        net: three ? (space3d.current?.focusId() ?? netRef.current) : netRef.current,
        ...(three ? {} : { way: [...entryRef.current] }),
        ...(v && !three ? { camera: { x: v.camera.x, y: v.camera.y, zoom: v.camera.zoom } } : {}),
        ...(camera3d ? { camera3d } : {}),
        ...(three
          ? { selection: [space3d.current?.selectedId() ?? []].flat() }
          : selection.length > 0
            ? { selection }
            : {}),
        at: Date.now(),
      };
    };
    leaveRef.current = () => {
      if (walking.current) return;
      navRef.current.leave(hereRef.current());
      saveNav();
    };
    /** A 2D entry: its network with its camera, its selection. */
    const place = async (e: NavEntry) => {
      if (e.net !== netRef.current) {
        if (e.camera) cameras.current.set(e.net, e.camera);
        await loadRef.current(e.net, e.way);
      } else if (e.camera) {
        viewRef.current?.flyTo(e.camera);
      }
      editor.current?.selectNodes(e.selection ?? []);
    };
    placeRef.current = place;
    walkRef.current = async (e: NavEntry) => {
      walking.current = true;
      try {
        const now = view3dRef.current;
        if (e.mode === '2d') {
          // From 3D: the canvas comes back straight in the place's network
          // and camera (08 §7); its selection once it is there.
          if (now === '3d') {
            const { camera: _, ...rest } = e;
            pending.current = rest;
            space3d.current?.leaveTo(e.net, e.camera);
            return;
          }
          if (now === '2d') await place(e);
          return;
        }
        // A place in 3D: from 3D, a flight to its camera; from the canvas,
        // the way there first (09 §6.2).
        if (now === '3d') {
          space3d.current?.goPlace(e.net, e.camera3d, e.selection?.[0]);
          return;
        }
        if (now !== '2d') return;
        if (e.net !== netRef.current) await loadRef.current(e.net);
        pending3d.current = e;
        space3d.current?.toggle();
      } finally {
        walking.current = false;
      }
    };

    // `U` (06 §10.1): up the entry path, not the canonical one (05 §9.3);
    // the bubble one came out of in view, the selection left alone.
    const up = async () => {
      const way = entryRef.current;
      const parent = way.at(-2);
      const from = way.at(-1);
      if (!parent || !from) return;
      leaveRef.current();
      await loadRef.current(parent, way.slice(0, -1));
      if (netRef.current === parent) editor.current?.bringIntoView(from);
    };

    /** A viewer of a server's workspace changes nothing (05 §16); set by `followOthers`. */
    let lock: (() => void) | null = null;

    /** The graph's text wires and ghosts as the core has them, outside undo (05 §8.2, §8.5). */
    const followLinks = (p: Pane, g: Graph, nv: NetworkView) => {
      p.textWires = new Set(nv.edges.filter((e) => e.text).map((e) => pair(e.from, e.to)));
      followWires(g, nv);
      followGhosts(g, nv, p.view?.iconFor('note') ?? 0);
      // A wire to a node elsewhere, by hand or from text: «↗N» and the roll-ups (05 §8.3).
      followExternal(g, nv);
    };

    /** Shows network `id`: a fresh graph from the core, the camera it had. */
    const queue = <T,>(f: () => Promise<T>): Promise<T> => {
      const p = busy.current.then(f);
      busy.current = p.catch(() => undefined);
      return p;
    };

    /**
     * How much of a canvas's right edge is covered: the properties panel
     * while one node is chosen (review 2026-10-24), a window docked right
     * (06 §2.2). Framing keeps clear of it; the canvas on the left of two is
     * covered only where they reach over it (ADR-0015).
     */
    const coveredOf = (hostEl: HTMLDivElement): number => {
      const screen = hostEl.closest<HTMLElement>('.workspace');
      if (!screen) return 0;
      const panel =
        editor.current?.selection.size === 1
          ? (screen.querySelector<HTMLElement>('.ws-panel-probe')?.offsetWidth ?? 0)
          : 0;
      const docked =
        screen.querySelector<HTMLElement>('.window[data-mode="pinned"]')?.offsetWidth ?? 0;
      const edge = screen.getBoundingClientRect().right - panel - docked;
      return Math.max(0, hostEl.getBoundingClientRect().right - edge);
    };

    let besideTimer: ReturnType<typeof setTimeout> | null = null;
    besideRef.current = (p, now = false) => {
      if (besideTimer) clearTimeout(besideTimer);
      const run = () => {
        besideTimer = null;
        const q = besidePane(panes.current, p);
        if (!q || cancelled) return;
        void (p.sync?.settled() ?? Promise.resolve())
          .then(() => queue(() => showIn(q, q.net, q.entry, true)))
          .catch(refused);
      };
      if (now) run();
      else besideTimer = setTimeout(run, 150);
    };

    /**
     * Shows network `id` on canvas `p` (ADR-0015): a fresh graph from the
     * core, the camera it had there. `quiet` — the canvas beside the active
     * one read again after a step there: its selection stays, the Chrome is
     * left alone.
     */
    const showIn = async (p: Pane, id: string, way?: readonly string[], quiet = false) => {
      const v = p.view;
      const hostEl = p.host;
      if (!v || !hostEl || cancelled) return;
      const was = p.net;
      if (p.graph) p.cameras.set(was, { x: v.camera.x, y: v.camera.y, zoom: v.camera.zoom });
      const kept = quiet && id === was ? (p.editor?.selected ?? []) : [];
      await p.sync?.settled();
      await docs.current?.flush();
      const [nv, h, ppl, items] = await Promise.all([
        core.view(id),
        core.history(),
        core.people(),
        core.tree(),
      ]);
      if (cancelled) return;
      const active = activePane(panes.current) === p;
      setHistory(h);
      peopleRef.current = ppl;
      setPeople(ppl);
      setTree(items);
      v.clearPictures();
      p.shown.clear();
      // Content windows are bound to their nodes, not to the network: they
      // stay through a dive (06 §2.2).
      p.editor?.destroy();
      p.sync?.destroy();
      // The 3D view is the first canvas's (ADR-0015). It stays over a network
      // it asked for (08 §7) and over the same one read again — a step of
      // someone else's, an import; another network opened on the canvas ends it.
      const first = p === panes.current.first;
      const g = graphOf(
        nv,
        (k) => v.iconFor(k),
        (pid) => peopleRef.current.find((x) => x.id === pid)?.color ?? 0,
      );
      p.graph = g;
      g.locked = lock;
      kindIconsRef.current = nv.kind_icons ?? {};
      v.setKindDefaults(kindIconsRef.current);
      ownIconsRef.current(p);
      g.subscribe((e) => {
        for (const event of geckoEvents(e)) gecko.current?.react(event);
        // One's own icon chosen, undone or redone: its mask (07 §6.6).
        ownIconsRef.current(p);
        if (e.type === 'look') return;
        // A link given by the user: its preview follows (✅ Q-13-16).
        if ((e.type === 'apply' || e.type === 'redo') && e.changeset.source === 'user') {
          const links = e.changeset.ops.flatMap((op) =>
            op.t === 'attr' && op.key === 'url' && op.value ? [op.id] : [],
          );
          if (links.length > 0) void previewRef.current(links);
        }
        // A step here: the canvas beside reads its network again (ADR-0015).
        if (e.changeset.source === 'user') besideRef.current(p);
      });
      p.textWires = new Set(nv.edges.filter((e) => e.text).map((e) => pair(e.from, e.to)));
      p.events ??= eventsFor(p, hostEl);
      const ed = new Editor(v, g, p.events);
      // Scissors leave wires from text alone (06 §6.7).
      ed.textWire = (a, b) => p.textWires.has(pair(a, b));
      // A drag resting on a folder asks the core whether it may go in (06 §12.1).
      ed.placeable = (to, ids) => placeableRef.current(to, ids);
      // A drag over the other canvas goes into its network (ADR-0015).
      ed.elsewhere = (x, y) => {
        const q = besidePane(panes.current, p);
        const r = q?.host?.getBoundingClientRect();
        return q && r && x >= r.left && x < r.right && y >= r.top && y < r.bottom ? q.net : null;
      };
      verdicts.current = new Map();
      if (!quiet) {
        setCursorNote(null);
        setGestureHint(null);
      }
      // What was cut here stays half seen until the paste or `Esc` (☑ Q-06-17).
      const c = clipRef.current;
      v.setCut(c?.cut && c.net === id ? c.nodes.map((n) => n.id) : []);
      // What covers the canvas's right edge: framing keeps clear of it.
      ed.coveredRight = () => coveredOf(hostEl);
      ed.snap = snapRef.current;
      ed.hoverCard = hoverCardRef.current;
      ed.minimap.open = minimapRef.current;
      // The keys are the active canvas's (ADR-0015); an overlay open when it
      // arrives keeps its keys until it goes (Д3). A shown active canvas has
      // its name, external list and 3D view cleared below, so only the
      // overlays it keeps can hold the keys; a quiet pane keeps them all.
      if (keepsOverlayKeys(active, quiet ? overlayOpenRef.current : keepFocusRef.current))
        ed.setOverlayOpen(true);
      p.editor = ed;
      // A step waits for the windows' edits: one that takes a window's node
      // to the trash finds its text written (06 §2.2).
      p.sync = new CoreSync(core, g, id, refused, setHistory, () =>
        docs.current ? docs.current.flush() : Promise.resolve(),
      );
      if (first) {
        space3d.current ??= new Space3D(hostEl, v, setView3d, mapNav);
        if (!keepMap.current && id !== was) space3d.current.close();
      }
      p.net = id;
      // The way one came (05 §9.3): given, kept while one stays, else the canonical path.
      const keptWay = id === was && p.entry.at(-1) === id ? p.entry : null;
      const nextWay =
        way && way.at(-1) === id ? [...way] : (keptWay ?? nv.path.map(([pid]) => pid));
      p.entry = nextWay;
      p.info = nv;
      // The active canvas's ground follows `net` below; another's is its
      // network's, painted here (07 §7.4, ADR-0015).
      if (!active) paintGround(p, groundOf(nv), readableRef.current, assetOf);
      if (active) {
        setEntry(nextWay);
        // A network entered is a visit of this device's (09 §6.4): the ranking and `▾` read them.
        if (id !== was) visited(openedRef.current.workspace.id, id);
        setNet(nv);
      }
      if (active && !quiet) {
        // A search opened to make a node here goes with the network; one
        // opened to find stays, over what the canvas shows now (Д3).
        setSearching((s) => (s && s.lead !== 'create' ? { ...s } : null));
        setName(null);
        setExternal(null);
        setInfo(null);
      }
      // A flight under way belongs to the network left (a paste framed there).
      v.stopFlight();
      const cam = p.cameras.get(id);
      if (cam) {
        v.camera.x = cam.x;
        v.camera.y = cam.y;
        v.camera.zoom = cam.zoom;
        v.invalidate();
      } else {
        ed.fitAll();
      }
      if (kept.length > 0) ed.selectNodes(kept);
      if (active && !quiet) {
        // Focus stays on the open overlay's control, never on a canvas it
        // covers (Д3). The name, external list and 3D view are cleared
        // above, so only an overlay a shown network keeps can hold the focus.
        if (!keepFocusRef.current) v.canvas.focus();
        setDetails(null);
      }
      refreshTrash();
      setPanesShown((n) => n + 1);
      void pictures(p);
    };
    /**
     * Shows network `id` on the active canvas. The same network read again
     * after a step of the core's: the canvas beside reads its own too.
     */
    const show = async (id: string, way?: readonly string[]) => {
      const p = activePane(panes.current);
      const again = id === p.net && p.graph !== null;
      await showIn(p, id, way);
      if (again) besideRef.current(p, true);
    };

    /** A node's or network's name, from the tree or the canvas. */
    const nameOf = (id: string) =>
      treeRef.current.find((i) => i.id === id)?.name ?? graph.current?.nodes.get(id)?.name ?? '';

    /** Where nodes going into `net` stand (06 §12.1): right of what lies there, as they stood. */
    const spotsIn = async (net: string, nodes: readonly { x: number; y: number }[]) => {
      const there = (await core.view(net)).nodes;
      const x0 = there.length > 0 ? Math.max(...there.map((n) => n.x)) + 200 : 0;
      const y0 = there.length > 0 ? Math.min(...there.map((n) => n.y)) : 0;
      const minX = Math.min(...nodes.map((n) => n.x));
      const minY = Math.min(...nodes.map((n) => n.y));
      return nodes.map((n) => ({ x: x0 + n.x - minX, y: y0 + n.y - minY }));
    };

    /** Folders that would lie in themselves (05 §5 rule 4) stay where they are; the toast names them. */
    const looped = (nodes: readonly { name: string }[]) => {
      if (nodes.length > 0) toast('ws.toast.cycle', { names: nodes.map((n) => n.name).join(', ') });
    };

    /** «Перенести» onto where a node lies already (05 §5): the one there stays, the toast says so. */
    const wasHere = (n: number) => {
      if (n > 0) toast(n === 1 ? 'ws.toast.wasHere' : 'ws.toast.wereHere', { n });
    };

    /** Nodes a step took out of `net` are no longer cut there. */
    const leftClip = (net: string, ids: readonly string[]) => {
      const c = clipRef.current;
      if (!c?.cut || c.net !== net) return;
      const nodes = c.nodes.filter((n) => !ids.includes(n.id));
      clipRef.current = nodes.length > 0 ? { ...c, nodes } : null;
      setClipped(nodes.length > 0);
      if (netRef.current === net) viewRef.current?.setCut(nodes.map((n) => n.id));
    };

    /**
     * `Ctrl+D` (06 §12.1): copies of the nodes, with all inside them, beside
     * them, shifted by 24 — as `Ctrl+C` then `Ctrl+V` would make them. One step.
     */
    const duplicateNodes = (ids: string[]) =>
      queue(async () => {
        const g = graph.current;
        if (!g) return;
        await sync.current?.settled();
        const net = netRef.current;
        const nodes = ids.flatMap((id) => {
          const n = g.nodes.get(id);
          return n && !n.ghostOf
            ? [
                {
                  id,
                  x: n.x + DUPLICATE_SHIFT,
                  y: n.y + DUPLICATE_SHIFT,
                  size: n.size ?? undefined,
                },
              ]
            : [];
        });
        if (nodes.length === 0) return;
        const { ids: made } = await core.copyNodes(nodes, net, {
          key: 'proto.change.copy',
          params: { n: nodes.length },
        });
        await show(net);
        editor.current?.selectNodes(made);
      });

    /**
     * `Ctrl+V` and `Ctrl+Shift+V` (06 §12.1) of what was cut or copied, at
     * (x, y) as the nodes stood: a cut — «Перенести», a copy — the nodes with
     * all inside them, an appearance — «Разместить здесь» (05 §5). One step.
     */
    const pasteNodes = (appearance: boolean, at: { x: number; y: number }) =>
      queue(async () => {
        const c = clipRef.current;
        if (!c) return;
        await sync.current?.settled();
        const net = netRef.current;
        const cx = c.nodes.reduce((a, n) => a + n.x, 0) / c.nodes.length;
        const cy = c.nodes.reduce((a, n) => a + n.y, 0) / c.nodes.length;
        const nodes = c.nodes.map((n) => ({ ...n, x: at.x + n.x - cx, y: at.y + n.y - cy }));
        const ids = nodes.map((n) => n.id);
        if (!c.cut && !appearance) {
          const { ids: made } = await core.copyNodes(
            nodes.map(({ id, x, y, size }) => ({ id, x, y, size })),
            net,
            { key: 'proto.change.copy', params: { n: nodes.length } },
          );
          await show(net);
          editor.current?.selectNodes(made);
          return;
        }
        const [from, here] = await Promise.all([
          c.cut ? core.placeable(c.net, ids) : Promise.resolve(null),
          core.placeable(net, ids),
        ]);
        // A cut node that left its network since (moved, in the trash) stays out of it.
        const live = nodes.filter((n) => !from || from.here.includes(n.id));
        looped(live.filter((n) => here.cycle.includes(n.id)));
        const fit = live.filter((n) => !here.cycle.includes(n.id));
        const to = nameOf(net);
        if (appearance) {
          // Where the node lies already it cannot appear (05 §5 rule 3): it is framed.
          const already = fit.filter((n) => here.here.includes(n.id));
          const go = fit.filter((n) => !here.here.includes(n.id));
          if (already.length > 0) toast('canvas.isHere');
          if (go.length > 0) {
            await core.apply(
              go.map((n): CoreOp => ({ op: 'place', id: n.id, net, x: n.x, y: n.y })),
              { key: 'ws.change.placeIn', params: { n: go.length, to } },
            );
            await show(net);
          }
          editor.current?.flyTo([...go, ...already].map((n) => n.id));
          return;
        }
        if (fit.length > 0) {
          await core.apply(
            fit.map(
              (n): CoreOp => ({ op: 'relocate', id: n.id, from: c.net, to: net, x: n.x, y: n.y }),
            ),
            { key: 'ws.change.relocate', params: { n: fit.length, to } },
          );
        }
        // The cut is done: what could not go stays whole where it was.
        clipRef.current = null;
        setClipped(false);
        viewRef.current?.setCut([]);
        if (c.net !== net) wasHere(fit.filter((n) => here.here.includes(n.id)).length);
        await show(net);
        editor.current?.selectNodes(fit.map((n) => n.id));
      }).catch(refused);

    /**
     * A drag let go on a folder's or project's bubble after 500 ms (06 §12.1):
     * the nodes go inside — moved, the copies just made, or as appearances.
     * One step of undo with what the gesture wrote before (`amend`).
     */
    const dropInto = (e: { ids: string[]; into: string; how: DropHow; amend: boolean }) =>
      queue(async () => {
        await sync.current?.settled();
        const net = netRef.current;
        const g = graph.current;
        const nodes = e.ids.flatMap((id) => {
          const n = g?.nodes.get(id);
          return n ? [{ id, name: n.name, x: n.x, y: n.y }] : [];
        });
        const p = await core.placeable(e.into, e.ids);
        looped(nodes.filter((n) => p.cycle.includes(n.id)));
        const go = nodes.filter(
          (n) => !p.cycle.includes(n.id) && !(e.how === 'appear' && p.here.includes(n.id)),
        );
        if (go.length > 0) {
          const spots = await spotsIn(e.into, go);
          const to = nameOf(e.into);
          const ops = go.map((n, i): CoreOp => {
            const { x, y } = spots[i] ?? { x: 0, y: 0 };
            return e.how === 'appear'
              ? { op: 'place', id: n.id, net: e.into, x, y }
              : { op: 'relocate', id: n.id, from: net, to: e.into, x, y };
          });
          const params = { n: go.length, to };
          const label =
            e.how === 'appear'
              ? { key: 'ws.change.placeIn', params }
              : e.how === 'copy'
                ? { key: 'proto.change.copy', params }
                : { key: 'ws.change.relocate', params };
          await core.apply(ops, label, e.amend);
          if (e.how !== 'appear') {
            wasHere(go.filter((n) => p.here.includes(n.id)).length);
            leftClip(
              net,
              go.map((n) => n.id),
            );
          }
        }
        await show(net);
        editor.current?.selectNodes(e.how === 'appear' ? go.map((n) => n.id) : [e.into]);
      }).catch(refused);

    /**
     * Bubbles of canvas `from` dropped on the other one (ADR-0015): moved
     * into its network (05 §5, «Перенести»), placed there as appearances, or
     * the gesture's copies moved there — where they were dropped, as they
     * stood to each other; one step. Both canvases read their networks
     * again; the other one becomes active, the bubbles chosen there.
     */
    const dropOut = (
      from: Pane,
      e: {
        ids: string[];
        net: string;
        how: DropHow;
        amend: boolean;
        clientX: number;
        clientY: number;
      },
    ) =>
      queue(async () => {
        await from.sync?.settled();
        const to = besidePane(panes.current, from);
        if (!to?.view || !to.host || to.net !== e.net) return;
        const g = from.graph;
        const nodes = e.ids.flatMap((id) => {
          const n = g?.nodes.get(id);
          return n ? [{ id, name: n.name, x: n.x, y: n.y }] : [];
        });
        const p = await core.placeable(e.net, e.ids);
        looped(nodes.filter((n) => p.cycle.includes(n.id)));
        const go = nodes.filter(
          (n) => !p.cycle.includes(n.id) && !(e.how === 'appear' && p.here.includes(n.id)),
        );
        if (go.length > 0) {
          const r = to.host.getBoundingClientRect();
          const at = to.view.camera.toWorld(e.clientX - r.left, e.clientY - r.top);
          const cx = go.reduce((sum, n) => sum + n.x, 0) / go.length;
          const cy = go.reduce((sum, n) => sum + n.y, 0) / go.length;
          const ops = go.map((n): CoreOp => {
            const x = at.x + n.x - cx;
            const y = at.y + n.y - cy;
            return e.how === 'appear'
              ? { op: 'place', id: n.id, net: e.net, x, y }
              : { op: 'relocate', id: n.id, from: from.net, to: e.net, x, y };
          });
          // Into the network both canvases show: a move to where they were dropped (B6.1).
          const step = dropStep(e.how, from.net, e.net);
          await core.apply(
            ops,
            { key: step.key, params: { n: go.length, to: nameOf(e.net) } },
            e.amend,
          );
          if (step.sayHere) wasHere(go.filter((n) => p.here.includes(n.id)).length);
          if (step.left) {
            leftClip(
              from.net,
              go.map((n) => n.id),
            );
          }
        }
        await showIn(from, from.net, from.entry, true);
        await showIn(to, to.net, to.entry, true);
        activateRef.current(to === panes.current.first ? 'first' : 'second');
        to.editor?.selectNodes(go.map((n) => n.id));
        // Clear of the panel that opens for them.
        const last = go.at(-1);
        if (last) to.editor?.bringIntoView(last.id);
        to.view.canvas.focus();
      }).catch(refused);

    /**
     * «Обернуть в папку» (06 §13.3, 05 §4.2): a folder at the nodes' middle,
     * their placements inside as they stood, wires as they were; one step. One
     * node names it; for several the name is typed next, into the same step.
     */
    const wrap = (e: { ids: string[]; x: number; y: number }) =>
      queue(async () => {
        await sync.current?.settled();
        const net = netRef.current;
        const nodes = e.ids.flatMap((id) => graph.current?.nodes.get(id) ?? []);
        if (nodes.length === 0) return;
        const id = newId();
        const one = nodes.length === 1 ? nodes[0] : undefined;
        const name = one?.name || t(localeRef.current, 'kind.network');
        await core.apply(
          [
            { op: 'createNode', id, kind: 'network', name, net, x: e.x, y: e.y },
            ...nodes.map(
              (n): CoreOp => ({
                op: 'relocate',
                id: n.id,
                from: net,
                to: id,
                x: n.x - e.x,
                y: n.y - e.y,
              }),
            ),
          ],
          { key: 'ws.change.wrap', params: { n: nodes.length, name } },
        );
        leftClip(
          net,
          nodes.map((n) => n.id),
        );
        await show(net);
        editor.current?.reveal(id);
        if (!one) {
          naming.current = { id, n: nodes.length };
          editor.current?.rename(id);
        }
      }).catch(refused);

    moves.current = {
      paste: (appearance, at) => void pasteNodes(appearance, at),
      // Rows of «Ноды» dropped on a folder or project (05 §5 «Перенести»): their
      // primary placements move there, as they stood on the canvas; one step.
      layers: (ids, to) =>
        void queue(async () => {
          await sync.current?.settled();
          const g = graph.current;
          const here = netRef.current;
          const items = ids
            .flatMap((id) => treeRef.current.find((i) => i.id === id) ?? [])
            .filter((i) => i.parent !== undefined && i.parent !== to);
          if (items.length === 0) return;
          const p = await core.placeable(
            to,
            items.map((i) => i.id),
          );
          looped(items.filter((i) => p.cycle.includes(i.id)));
          const go = items.filter((i) => !p.cycle.includes(i.id));
          if (go.length === 0) return;
          const spots = await spotsIn(
            to,
            go.map((i, k) => {
              const n = i.parent === here ? g?.nodes.get(i.id) : undefined;
              return n ? { x: n.x, y: n.y } : { x: k * 140, y: 0 };
            }),
          );
          await core.apply(
            go.map(
              (i, k): CoreOp => ({
                op: 'relocate',
                id: i.id,
                from: i.parent ?? '',
                to,
                x: spots[k]?.x ?? 0,
                y: spots[k]?.y ?? 0,
              }),
            ),
            { key: 'ws.change.relocate', params: { n: go.length, to: nameOf(to) } },
          );
          wasHere(go.filter((i) => p.here.includes(i.id)).length);
          for (const i of go) leftClip(i.parent ?? '', [i.id]);
          await show(here);
        }).catch(refused),
      // The wrapped folder's name joins the wrap's step (06 §13.3).
      named: (id, n, name) =>
        void queue(async () => {
          await sync.current?.settled();
          await core.apply(
            [{ op: 'rename', id, name }],
            { key: 'ws.change.wrap', params: { n, name } },
            true,
          );
          await show(netRef.current);
          editor.current?.reveal(id);
        }).catch(refused),
    };

    /**
     * Previews of links (05 §4.4, ✅ Q-13-16, ADR-0012): the core fetches each
     * page on desktop, then the canvas, the pictures and the panel read the
     * node again. A link with no preview to be had stays as it is: best effort,
     * no toast; each node is asked once a session.
     */
    previewRef.current = async (ids: string[]) => {
      await sync.current?.settled();
      const g = graph.current;
      const asked = previewed.current;
      for (const id of ids) {
        asked.add(id);
        const changed = await linkPreview(id).catch(() => false);
        if (!changed || cancelled || graph.current !== g || !g) continue;
        const nv = await core.view(netRef.current);
        if (cancelled || graph.current !== g || nv.net !== netRef.current) return;
        followPreviews(g, nv);
        void pictures();
        refreshRef.current();
      }
    };

    /** Pictures of photo assets and link previews into a canvas's bubbles (owner, 2026-10-24). */
    const pictures = async (p: Pane = activePane(panes.current)) => {
      const v = p.view;
      const g = p.graph;
      if (!v || !g) return;
      for (const n of g.nodes.values()) {
        // A picture by its type, as the panel and «Ноды» read it; a file shows its icon.
        const type = assetType(n.attrs);
        const sha = type === 'image' ? n.attrs.asset : type === 'url' ? n.attrs.preview : undefined;
        if (p.shown.get(n.id) === sha) continue;
        if (!sha) {
          p.shown.delete(n.id);
          v.setPicture(n.id, null);
          continue;
        }
        p.shown.set(n.id, sha);
        try {
          const bytes = await core.asset(sha);
          const bmp = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
          if (p.graph === g) v.setPicture(n.id, bmp);
        } catch {
          // Not a picture the browser can draw: the bubble keeps its icon.
        }
      }
    };

    /**
     * The last panel request: an answer to an older one, or one for a node no
     * longer the only one selected, is dropped. In the desktop a large file
     * read over IPC could hold an answer back until after a click elsewhere,
     * and the panel came back with nothing selected (owner, 2026-10-24).
     */
    let asked = 0;
    /** The selected node from the core, for the panel; the pictures follow too. */
    refreshRef.current = () => {
      void pictures();
      // The core's own edits of open texts: links a rename rewrote (13 §6.5).
      void (sync.current?.settled() ?? Promise.resolve()).then(() => docs.current?.follow());
      void (sync.current?.settled() ?? Promise.resolve())
        .then(() => core.tree())
        .then((items) => {
          if (!cancelled) setTree(items);
        })
        .catch(() => undefined);
      // Progress arcs that a tick, a subtask or a wire changed (05 §6.4);
      // the text wires and ghosts that a name changed (05 §8.5): a new node
      // with the name resolves its ghosts, a renamed one may leave one.
      const g = graph.current;
      const at = g?.version;
      void (sync.current?.settled() ?? Promise.resolve())
        .then(() => core.view(netRef.current))
        .then((nv) => {
          if (cancelled || graph.current !== g || !g || nv.net !== netRef.current) return;
          // The canvas keeps the network as read now: made active again, it
          // shows no ground of before (ADR-0015).
          activePane(panes.current).info = nv;
          // The background a step or its undo changed (07 §7.4).
          setNet((n) =>
            n?.net === nv.net &&
            (backgroundKey(n.background ?? null) !== backgroundKey(nv.background ?? null) ||
              backgroundKey(n.workspace_background ?? null) !==
                backgroundKey(nv.workspace_background ?? null))
              ? { ...n, background: nv.background, workspace_background: nv.workspace_background }
              : n,
          );
          // The kinds' icons a step or its undo changed (05 §4.1).
          const kinds = nv.kind_icons ?? {};
          if (kindIconsKey(kinds) !== kindIconsKey(kindIconsRef.current)) {
            kindIconsRef.current = kinds;
            // The workspace's kinds: every canvas draws them (ADR-0015).
            for (const q of allPanes(panes.current)) {
              q.view?.setKindDefaults(kinds);
              ownIconsRef.current(q);
            }
          }
          // A step made since the question is not in the answer yet; the
          // looks read back below move the version too, so it is asked first.
          const fresh = g.version === at;
          followFolds(g, nv);
          if (fresh) followLinks(activePane(panes.current), g, nv);
        })
        .catch(() => undefined);
      // The panel is the one node chosen's (06 §11).
      const id = editor.current?.chosen ?? null;
      const ticket = ++asked;
      if (!id) {
        setDetails(null);
        return;
      }
      const still = () => ticket === asked && editor.current?.chosen === id;
      void (sync.current?.settled() ?? Promise.resolve())
        .then(() => core.node(id))
        .then((d) => {
          if (still()) setDetails(d);
        })
        .catch(() => {
          if (still()) setDetails(null);
        });
    };
    // A network the core does not give is said, not left an empty canvas.
    const load = (id?: string, way?: readonly string[]) =>
      queue(() => show(id ?? netRef.current, way)).catch((e: unknown) => {
        if (!cancelled) toast('ws.unopened', { message: errorText(localeRef.current, e) });
      });
    loadRef.current = load;

    makeDocs.current = () =>
      new CoreDocs(
        core,
        () => {
          // The core rewired a note's links: its wires and ghosts follow, outside
          // undo, and its embeds ask again what they name (13 §2.5).
          for (const r of resolvers.current.values()) r.reset();
          void core.view(netRef.current).then((nv) => {
            const g = graph.current;
            if (!g || cancelled || nv.net !== netRef.current) return;
            followLinks(activePane(panes.current), g, nv);
          });
        },
        refused,
        home.live ? (id, mine, why) => notTakenRef.current(id, mine, why) : undefined,
      );
    docs.current = makeDocs.current();

    // On a server others work here too (ADR-0018): their steps come in.
    const unfollow = home.live
      ? followOthers<Pane>({
          live: home.live,
          core,
          panes: () => allPanes(panes.current),
          queue,
          followed: (p, nv) => {
            p.textWires = new Set(nv.edges.filter((e) => e.text).map((e) => pair(e.from, e.to)));
            ownIconsRef.current(p);
            void pictures(p);
          },
          docs: (names) => void docs.current?.pull(names),
          refresh: () => {
            refreshRef.current();
            refreshTrash();
            void core.history().then(setHistory, () => undefined);
          },
          show: (p, id, way) => showIn(p, id, way),
          gone: (space) => toast(space ? 'server.toast.spaceGone' : 'server.toast.netGone'),
          access: (a) => {
            lock = viewerLock(a, () => toast('role.viewOnlyToast'));
            for (const p of allPanes(panes.current)) if (p.graph) p.graph.locked = lock;
          },
          cancelled: () => cancelled,
        })
      : null;

    /**
     * A canvas's view as the screen draws it; the second one's as the first
     * (ADR-0015). Returns the ground it painted (`Pane.ground`), none under `&plain`.
     */
    const dress = (
      v: CanvasView,
      icons: Awaited<ReturnType<typeof nodeIconImages>>,
    ): string | null => {
      // The Chrome's icons on the nodes too (owner, 2026-10-24); an asset's by its content.
      v.iconKey = (n) => nodeIconFile(n.kind, n.attrs);
      // A near or past deadline in a word under the label (Q-07-22).
      v.dueWord = (n) => dueWord(n.attrs.deadline, localeRef.current);
      // The rim's marks in words (06 §12.2, §14): what ↳, «×N» and «↗N» mean.
      v.markWord = (mark, n) =>
        mark === 'external'
          ? t(localeRef.current, 'canvas.mark.external', { n: n.external })
          : t(localeRef.current, n.appearance ? 'canvas.mark.appearance' : 'canvas.mark.places', {
              n: n.places,
            });
      v.setKindIcons(icons, readableRef.current);
      v.setReadable(readableRef.current);
      // Circles on both ends (✅ Q-07-20, owner, 2026-10-24).
      v.wireEnds = 'sockets';
      v.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      // `&plain`: no background, for e2e on software WebGL (see Prototype).
      if (new URLSearchParams(window.location.search).has('plain')) {
        v.background.container.visible = false;
        return null;
      }
      // «Туман» until the network's comes, as `paintGround` makes it; the
      // readable mode's ground is plain (07 §11.4).
      v.setBackground(readableRef.current ? plainBackdrop() : fog(), backgroundLook(null));
      v.setBackgroundDots(dotsRef.current);
      return pictureKey(null, readableRef.current);
    };

    /**
     * The second canvas (ADR-0015, ☑ Q-06-27): in `hostEl`, at the network,
     * way and camera it had as it closed in this session, else at the active
     * canvas's; it becomes the active one.
     */
    let opening = false;
    splitRef.current.open = async (hostEl) => {
      if (opening || panes.current.second || cancelled) return;
      opening = true;
      try {
        const from = activePane(panes.current);
        // A network asked for it comes first, framed afresh; then where it closed.
        const asked = besideAsk.current;
        besideAsk.current = null;
        const last = asked ? null : lastSecond.current;
        const [v, icons] = await Promise.all([
          CanvasView.create(hostEl),
          nodeIconImages(readableRef.current),
        ]);
        if (cancelled || panes.current.second || !hostEl.isConnected) {
          v.destroy();
          return;
        }
        const ground = dress(v, icons);
        const p = newPane(asked?.net ?? last?.net ?? from.net);
        p.host = hostEl;
        p.view = v;
        p.ground = ground;
        const camera = asked
          ? null
          : (last?.camera ??
            (from.view
              ? { x: from.view.camera.x, y: from.view.camera.y, zoom: from.view.camera.zoom }
              : null));
        if (camera) p.cameras.set(p.net, camera);
        panes.current.second = p;
        await queue(() => showIn(p, p.net, asked?.way ?? last?.entry ?? from.entry, true));
        activateRef.current('second');
        p.view?.canvas.focus();
      } catch (e: unknown) {
        toast('ws.noCanvas', { message: errorText(localeRef.current, e) });
      } finally {
        opening = false;
      }
    };
    /** The second canvas goes; where it was is kept for the next opening. */
    splitRef.current.close = () => {
      const ps = panes.current;
      const p = ps.second;
      if (!p) return;
      if (ps.active === 'second') activateRef.current('first');
      const v = p.view;
      lastSecond.current = {
        net: p.net,
        entry: p.entry,
        camera: v ? { x: v.camera.x, y: v.camera.y, zoom: v.camera.zoom } : null,
      };
      p.editor?.destroy();
      p.sync?.destroy();
      v?.destroy();
      ps.second = null;
    };
    /** Network `net` on canvas `which`, which becomes the active one (B6.1). */
    splitRef.current.show = async (which, net, way) => {
      const p = which === 'second' ? panes.current.second : panes.current.first;
      if (!p || cancelled) return;
      try {
        await queue(() => showIn(p, net, way, true));
        activateRef.current(which);
        p.view?.canvas.focus();
      } catch (e: unknown) {
        toast('ws.unopened', { message: errorText(localeRef.current, e) });
      }
    };

    Promise.all([CanvasView.create(el), nodeIconImages(readableRef.current)])
      .then(([v, icons]) => {
        if (cancelled) {
          v.destroy();
          return;
        }
        view = v;
        panes.current.first.view = v;
        panes.current.first.ground = dress(v, icons);
        // Test hook for e2e: the canvas, the graph and when the core has it all.
        (window as unknown as { __strataWs: unknown }).__strataWs = {
          view: v,
          graph: () => graph.current,
          editor: () => editor.current,
          // NFR-80: the next window of this kind fails once at its render.
          faultWindow: (kind: string) => windowFaults.add(kind),
          core,
          net: () => netRef.current,
          // The screen's canvases (ADR-0015): which is active, each one's parts.
          panes: () => {
            const ps = panes.current;
            const of = (p: Pane | null) =>
              p
                ? { view: p.view, graph: p.graph, editor: p.editor, net: p.net, ground: p.ground }
                : null;
            return { active: ps.active, first: of(ps.first), second: of(ps.second) };
          },
          map: () => space3d.current,
          settled: async () => {
            await busy.current;
            await docs.current?.flush();
            await sync.current?.settled();
          },
        };
        void load(openedRef.current.root);
      })
      .catch((e: unknown) => {
        // A canvas the page cannot have (no WebGL context) is said, not an empty screen.
        if (!cancelled) toast('ws.noCanvas', { message: errorText(localeRef.current, e) });
      });

    const leave = () => void docs.current?.flush();
    window.addEventListener('pagehide', leave);
    return () => {
      cancelled = true;
      unfollow?.();
      if (trashTimer) clearTimeout(trashTimer);
      if (detailsTimer) clearTimeout(detailsTimer);
      window.removeEventListener('pagehide', leave);
      void docs.current?.flush().finally(() => docs.current?.destroy());
      for (const r of resolvers.current.values()) r.dispose();
      space3d.current?.destroy();
      space3d.current = null;
      layouter.current?.destroy();
      layouter.current = null;
      if (besideTimer) clearTimeout(besideTimer);
      for (const p of allPanes(panes.current)) {
        p.editor?.destroy();
        p.editor = null;
        p.sync?.destroy();
        p.sync = null;
        if (p !== panes.current.first) p.view?.destroy();
        p.view = null;
      }
      view?.destroy();
      revokeUrls();
    };
  }, []);

  // A copy waits for `Ctrl+V` while one stays here: away in another app, the
  // clipboard may come to hold something else to paste (13 §3.9). A cut stays.
  useEffect(() => {
    const away = () => {
      if (!clipRef.current || clipRef.current.cut) return;
      clipRef.current = null;
      setClipped(false);
    };
    window.addEventListener('blur', away);
    return () => window.removeEventListener('blur', away);
  }, []);

  // The canvas's words follow the language: deadlines under labels (Q-07-22).
  useEffect(() => {
    if (locale) for (const p of allPanes(panes.current)) p.view?.invalidate();
  }, [locale]);

  // A list or a dialog over the screen behind its backdrop — «↗N», «Удалить
  // везде?», «Очистить корзину?», «Перенести на сервер», «Импорт прерван», the
  // import's report, «Своя иконка» — holds the keys while open.
  const modal =
    external !== null ||
    removal !== null ||
    emptying !== null ||
    sending !== null ||
    interrupted !== null ||
    importReport !== null ||
    ownPick !== null ||
    journal;
  /** A note's window waits for its text: the keys are its own, not the canvas's (06 §13.1). */
  const noteWaits = note !== null && note.doc === null;
  /** Anything that holds the keys over the canvas (Д3). */
  const overlayOpen = overlayOpenOf({
    search: searching,
    iconPick,
    colorPick,
    bgPick,
    help,
    name,
    modal,
    view3d,
    boardFocus,
    viewerFocus,
    noteWaits,
    covered,
  });
  /** The overlay state when a canvas is created (Д3): `showIn` runs between
   *  renders, so it reads this, not the state of the render that made it. */
  const overlayOpenRef = useRef(false);
  overlayOpenRef.current = overlayOpen;
  /** The overlays `showIn` leaves open over the canvas (Д3): while one is
   *  open the shown canvas takes no focus, however `active` it becomes. */
  const keepFocus = keepsFocusFromCanvas({
    iconPick,
    colorPick,
    bgPick,
    help,
    journal,
    search: searching?.lead === 'create' ? null : searching,
    removal,
    emptying,
    sending,
    interrupted,
    importReport,
    ownPick,
    boardFocus,
    viewerFocus,
    noteWaits,
    covered,
  });
  const keepFocusRef = useRef(false);
  keepFocusRef.current = keepFocus;

  useEffect(() => {
    // «Настройки» in front cover the canvas: its keys are off too (✅ Q-06-23).
    editor.current?.setOverlayOpen(overlayOpen);
  }, [overlayOpen]);
  // The window that waited went, or another note's took its place: what was
  // pasted into it goes too.
  const noteId = note?.id;
  useEffect(() => {
    if (notePaste.current && notePaste.current.id !== noteId) notePaste.current = null;
  }, [noteId]);
  const boardId = board?.id;
  useEffect(() => {
    if (boardPaste.current && boardPaste.current.id !== boardId) boardPaste.current = null;
  }, [boardId]);

  // «Настройки» reach every canvas's editor (ADR-0015).
  useEffect(() => {
    snapRef.current = props.prefs.snap;
    for (const p of allPanes(panes.current)) if (p.editor) p.editor.snap = props.prefs.snap;
  }, [props.prefs.snap]);

  useEffect(() => {
    hoverCardRef.current = props.prefs.card === 'hover';
    for (const p of allPanes(panes.current))
      if (p.editor) p.editor.hoverCard = hoverCardRef.current;
  }, [props.prefs.card]);

  // The readable mode (07 §11.4) on every canvas: the labels, the wires and
  // the grain, and the ground — the active canvas's follows with the
  // background below, the other's is its network's as it read it.
  useEffect(() => {
    const active = activePane(panes.current);
    for (const p of allPanes(panes.current)) {
      const v = p.view;
      if (!v || v.readable === readable) continue;
      v.setReadable(readable);
      if (p !== active) paintGround(p, groundOf(p.info), readable, assetOf);
      // The nodes' icons: Phosphor's line drawings or SerenityOS's pictures.
      nodeIconImages(readable).then(
        (icons) => {
          if (p.view === v) v.setKindIcons(icons, readable);
        },
        (e: unknown) => console.error('icons', e),
      );
    }
  }, [readable, assetOf]);

  // The search knows the workspace's names (09 §2.7): the core's tree, as it changes.
  useEffect(() => searchClient().set('space', tree), [tree]);
  // In 3D a change shows at once, a step here or anyone else's (08 §8.3).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the view asks the core itself, once the tree has changed
  useEffect(() => void space3d.current?.refresh(), [tree]);

  /**
   * `Ctrl+F`, `Ctrl+O`, `Ctrl+P`, the gecko and «Ноды» (09 §3.1): the search
   * window. On the canvas the editor opens it, for it knows where a node made
   * in it goes; in 3D it looks through the workspace.
   */
  const openSearch = useCallback(
    (lead: Exclude<SearchLead, 'create'> = 'nodes') => {
      if (view3d === '2d' && editor.current) editor.current.openFind('', lead);
      else setSearching({ lead, query: '', from: [], beside: [], seq: searchOpening() });
    },
    [view3d],
  );
  // The window ranks the canvas's nodes as they are now (09 §2.7): set as it
  // opens and as the canvas under it is read again, before it asks.
  useLayoutEffect(() => {
    const now = graph.current;
    if (searching && now) searchClient().set('net', netItems(now.nodes.values(), netRef.current));
  }, [searching]);

  /** What takes the keys in the middle of the screen: the canvas, or the space in 3D over it. */
  const pictureNow = useCallback(
    (): HTMLElement | null =>
      (view3dRef.current === '3d' ? space3d.current?.stage?.keys : viewRef.current?.canvas) ?? null,
    [],
  );
  const focusCanvas = useCallback(() => pictureNow()?.focus({ preventScroll: true }), [pictureNow]);

  /**
   * Canvas `which` becomes the active one (ADR-0015): the keys, the Chrome
   * and the undo go with it; the other's editor takes no keys.
   */
  const activate = useCallback((which: 'first' | 'second') => {
    const ps = panes.current;
    if (ps.active === which || (which === 'second' && !ps.second)) return;
    const from = activePane(ps);
    ps.active = which;
    const to = activePane(ps);
    from.editor?.setOverlayOpen(true);
    to.editor?.setOverlayOpen(overlayOpenRef.current);
    setSplit((s) => (s ? { ...s, active: which } : s));
    setNet(to.info);
    setEntry(to.entry);
    // The panel shows what is chosen on the canvas now active.
    refreshRef.current();
  }, []);

  activateRef.current = activate;
  /** `M` and the bar's «2D | 3D»: the 3D view, one canvas first (ADR-0015). */
  toMapRef.current = () => {
    if (panes.current.second) closeSplit();
    space3d.current?.toggle();
  };

  /** One canvas again (ADR-0015): the second goes, its place kept for `Ctrl+\`. */
  const closeSplit = useCallback(() => {
    if (!panes.current.second) return;
    splitRef.current.close();
    // At once: the 3D view opened next measures the first canvas whole.
    flushSync(() => setSplit(null));
    focusCanvas();
  }, [focusCanvas]);

  /** `Ctrl+\`, «Разделить холст»: the second canvas, or one again (ADR-0015). */
  const toggleSplit = useCallback(() => {
    if (panes.current.second) closeSplit();
    else setSplit((s) => s ?? { active: 'first', at: 0.5 });
  }, [closeSplit]);

  /**
   * «Открыть во втором холсте» of a folder or project (B6.1): with one canvas
   * a second one is made with its network, with two the one not active shows
   * it; either becomes active. `way` — the entry path to it (05 §9.3).
   */
  const openBeside = (id: string, way: string[]) => {
    const ps = panes.current;
    const which = besideOf(ps.active, ps.second !== null);
    if (which === 'second' && !ps.second) {
      // The second canvas is being made: this one asks nothing of it.
      if (split) return;
      besideAsk.current = { net: id, way };
      setSplit({ active: 'first', at: 0.5 });
      return;
    }
    void splitRef.current.show(which, id, way);
  };
  /** The item of «Открыть во втором холсте», as the canvases are now. */
  const openBesideKey = (): MessageKey =>
    besideOf(split?.active ?? 'first', split !== null) === 'first'
      ? 'ctx.openFirst'
      : 'ctx.openSecond';

  // The second canvas is made once its element is there.
  useEffect(() => {
    const el = host2.current;
    if (!split || !el || panes.current.second) return;
    void splitRef.current.open(el);
  }, [split]);

  // The keys are there as soon as the view is: a layout effect runs in the
  // commit that shows the space in 3D, a passive one after paint, and a key
  // pressed between the two was lost (CI under load).
  useLayoutEffect(() => {
    // On the way there or back (08 §7) neither view takes keys.
    if (view3d === 'to3d' || view3d === 'to2d') return;
    // The search window, palettes, content windows with focus, and modals take their own keys.
    if (
      searching ||
      covered ||
      help ||
      modal ||
      colorPick ||
      iconPick ||
      bgPick ||
      boardFocus ||
      viewerFocus ||
      noteWaits
    )
      return;
    const key = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      // A field keeps its keys, and so does a window over the 3D view
      // (08 §5.4) — `Esc` gives them back.
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          (view3d !== '2d' && target.closest('.window, .dialog, .context-menu') !== null));
      // `?` — the keys (06 §17), on the canvas and in 3D; by the key's
      // place, and by the sign where a layout puts it elsewhere.
      if (((e.code === 'Slash' && e.shiftKey) || e.key === '?') && !mod && !e.altKey) {
        if (typing || name) return;
        e.preventDefault();
        setHelp(true);
        return;
      }
      if (view3d === '2d') {
        // `Ctrl+\`: the second canvas, or one again (ADR-0015).
        if (mod && !e.altKey && !e.shiftKey && e.code === 'Backslash') {
          if (typing || name) return;
          e.preventDefault();
          toggleSplit();
          return;
        }
        return;
      }
      if (typing || name || mapCtx || removal) return;
      // Pressed on the canvas: the `M` that opened the view, which stands
      // before that very press has bubbled here.
      if (e.timeStamp < (space3d.current?.since ?? 0)) return;
      if (e.code === 'KeyM' && !mod && !e.altKey) {
        if (!e.repeat) space3d.current?.toggle();
        return;
      }
      if (space3d.current?.key(e)) e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [
    view3d,
    searching,
    covered,
    help,
    modal,
    colorPick,
    iconPick,
    bgPick,
    boardFocus,
    viewerFocus,
    noteWaits,
    name,
    mapCtx,
    removal,
    toggleSplit,
  ]);

  // `Ctrl+F`, `Ctrl+O`, `Ctrl+P` (09 §3.1): the search window, on the canvas
  // and in 3D, from a text and a window's content too (06 §1.1) —
  // caught before the note's editor and Excalidraw, whose «open» asks for a file.
  useLayoutEffect(() => {
    if (view3d === 'to3d' || view3d === 'to2d') return;
    if (
      searching ||
      covered ||
      help ||
      modal ||
      name ||
      mapCtx ||
      colorPick ||
      iconPick ||
      bgPick ||
      noteWaits
    )
      return;
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey)) return;
      if (e.code !== 'KeyF' && e.code !== 'KeyO' && e.code !== 'KeyP') return;
      // The field of a menu or a palette keeps them; and on a Mac any text keeps
      // `Ctrl+F`, `Ctrl+O`, `Ctrl+P`, which move the caret: the search's are `Cmd`.
      const inMenu = e.target instanceof Element && e.target.closest('[role="dialog"]') !== null;
      if (typesInto(e.target) && (inMenu || (!e.metaKey && onMac()))) return;
      e.preventDefault();
      e.stopPropagation();
      openSearch(e.code === 'KeyP' ? 'commands' : 'nodes');
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [
    view3d,
    searching,
    covered,
    help,
    modal,
    name,
    mapCtx,
    colorPick,
    iconPick,
    bgPick,
    noteWaits,
    openSearch,
  ]);

  // A window opened over the 3D view belongs to it (08 §6.3): back in 2D it
  // stays only for a node of the canvas's network.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on the view's change only
  useEffect(() => {
    setMapCtx(null);
    if (view3d !== '2d') return;
    const now = graph.current;
    const off = (id: string | undefined) => id !== undefined && !now?.nodes.has(id);
    if (off(note?.id) || off(board?.id)) void docs.current?.flush();
    if (off(note?.id)) setNote(null);
    if (off(board?.id)) {
      setBoard(null);
      setBoardFocus(false);
    }
    if (off(viewer?.id)) {
      setViewer(null);
      setViewerFocus(false);
    }
  }, [view3d]);

  // A window's node gone to the trash by any path — `Del`, «Удалить везде»,
  // its network's cascade, an undo, «Откатить», the 3D view, the canvas
  // beside (06 §2.2): its window closes, as at «Очистить», and «Вернуть» does
  // not open it again. The tree has live nodes only; a node missing from it is
  // asked of the core, so the window of a node made after that tree was read
  // stays. Its document is let go: the core refuses it now (10 §2.4).
  // biome-ignore lint/correctness/useExhaustiveDependencies: on a new tree only
  useEffect(() => {
    const live = new Set(tree.map((i) => i.id));
    const asked = [note?.id, board?.id, viewer?.id].filter(
      (id): id is string => id !== undefined && !live.has(id),
    );
    if (asked.length === 0) return;
    let stale = false;
    void Promise.all(
      asked.map((id) =>
        core.node(id).then(
          () => null,
          // Refused: no such node, or one in the trash.
          (e: unknown) => (e instanceof CoreError && e.invalid ? id : null),
        ),
      ),
    ).then((answers) => {
      const went = new Set(answers.filter((id): id is string => id !== null));
      if (stale || went.size === 0) return;
      docs.current?.forget(went);
      // The keys go back to the canvas only from a window that goes.
      const held = WINDOW_KINDS.some((k) => {
        const w = windowsRef.current[k];
        return w !== null && went.has(w.id) && document.activeElement?.closest(WINDOW_CLASS[k]);
      });
      const close = <W extends { id: string }>(w: W | null) => (w && went.has(w.id) ? null : w);
      setNote(close);
      setBoard(close);
      setViewer(close);
      const { board: b, viewer: v } = windowsRef.current;
      if (b && went.has(b.id)) setBoardFocus(false);
      if (v && went.has(v.id)) setViewerFocus(false);
      if (held) focusCanvas();
    });
    return () => {
      stale = true;
    };
  }, [tree]);

  // A search of one view closes with it (2D ↔ 3D) — in the commit that
  // changes the view: after paint it would close a `Ctrl+F` typed at once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on the view's change only
  useLayoutEffect(() => {
    setSearching(null);
    editor.current?.menuCancel();
  }, [view3d]);

  // The history's place in 2D, once the 3D view has gone (09 §6.1); its
  // place in 3D once it is there.
  useEffect(() => {
    view3dRef.current = view3d;
    const e3 = pending3d.current;
    if (view3d === '3d' && e3) {
      pending3d.current = null;
      space3d.current?.goPlace(e3.net, e3.camera3d, e3.selection?.[0]);
    }
    const e = pending.current;
    if (view3d !== '2d' || !e) return;
    pending.current = null;
    walking.current = true;
    void placeRef.current(e).finally(() => {
      walking.current = false;
    });
  }, [view3d]);

  /** `Alt+←`, `Alt+→`, `` ` `` (09 §6.1). */
  const walk = useCallback((how: 'back' | 'forward' | 'previous') => {
    const nav = navRef.current;
    const now = hereRef.current();
    const to =
      how === 'back' ? nav.back(now) : how === 'forward' ? nav.forward(now) : nav.previous(now);
    if (!to) return;
    writeLocal(navKey(openedRef.current.workspace.id), nav.save());
    setNavState({ back: nav.canBack, forward: nav.canForward });
    void walkRef.current(to);
  }, []);

  /** Quick marks (09 §6.2): set — the place now, without the selection; go — a step of the history. */
  const setMark = useCallback((i: number) => {
    setMarks((all) => {
      const next = [...all];
      next[i] = markOf(hereRef.current());
      writeLocal(marksKey(openedRef.current.workspace.id), JSON.stringify(next));
      return next;
    });
  }, []);
  const clearMark = useCallback((i: number) => {
    setMarks((all) => {
      const next = [...all];
      next[i] = null;
      writeLocal(marksKey(openedRef.current.workspace.id), JSON.stringify(next));
      return next;
    });
  }, []);
  const marksRef = useRef(marks);
  marksRef.current = marks;
  const goMark = useCallback((i: number) => {
    const m = marksRef.current[i];
    if (!m) return;
    leaveRef.current();
    void walkRef.current(m);
  }, []);

  // The history's and the marks' keys (06 §10.3), on the canvas and in
  // 3D; a layout effect for the same reason as the view's keys above.
  useLayoutEffect(() => {
    if (
      view3d === 'to3d' ||
      view3d === 'to2d' ||
      searching ||
      covered ||
      help ||
      modal ||
      colorPick ||
      iconPick ||
      bgPick ||
      boardFocus ||
      viewerFocus ||
      noteWaits
    )
      return;
    // A digit held: its timer, or -1 once the mark is set.
    const held = new Map<string, number>();
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (name || e.isComposing) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.altKey && !mod && !e.shiftKey && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
        e.preventDefault();
        walk(e.code === 'ArrowLeft' ? 'back' : 'forward');
        return;
      }
      if (e.code === 'Backquote' && !mod && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        walk('previous');
        return;
      }
      const slot = DIGITS[e.code];
      if (slot === undefined || e.altKey || e.shiftKey) return;
      e.preventDefault();
      // `Ctrl+1…5` sets at once on the desktop; the browser keeps it for its tabs.
      if (mod) {
        setMark(slot);
        return;
      }
      if (e.repeat || held.has(e.code)) return;
      held.set(
        e.code,
        window.setTimeout(() => {
          held.set(e.code, -1);
          setMark(slot);
        }, MARK_HOLD_MS),
      );
    };
    const up = (e: KeyboardEvent) => {
      const timer = held.get(e.code);
      const slot = DIGITS[e.code];
      if (timer === undefined || slot === undefined) return;
      held.delete(e.code);
      if (timer < 0) return;
      window.clearTimeout(timer);
      goMark(slot);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      for (const timer of held.values()) if (timer >= 0) window.clearTimeout(timer);
    };
  }, [
    view3d,
    searching,
    covered,
    help,
    modal,
    colorPick,
    iconPick,
    bgPick,
    boardFocus,
    viewerFocus,
    noteWaits,
    name,
    walk,
    setMark,
    goMark,
  ]);

  /** The canvas one sees, page px: the properties panel covers its right (review 2026-10-24). */
  const seenBounds = (): DOMRect | undefined => {
    const r = activePane(panes.current).host?.getBoundingClientRect();
    if (!r) return undefined;
    const covered = editor.current?.coveredRight() ?? 0;
    return new DOMRect(r.left, r.top, Math.max(0, r.width - covered), r.height);
  };

  /** A choice of the search window opened in 3D to make a node (08 §6.4). Set below. */
  const mapChooseRef = useRef<(choice: MenuChoice, m: MapTarget) => void>(() => undefined);
  /** The search window goes to a node (☑ Q-06-26); `open` — `Shift+Enter`. Set below. */
  const goToRef = useRef<(id: string, open: boolean, way?: readonly string[]) => void>(
    () => undefined,
  );
  /** «В корзине» of the search window (09 §3.4): the node back, then gone to. Set below. */
  const backToRef = useRef<(id: string) => void>(() => undefined);

  /** Back to the home screen: everything written, a picture for the card. */
  // The tabs ask this screen to write everything before they switch away.
  useEffect(() => {
    const save = async () => {
      await busy.current;
      await docs.current?.flush();
      await sync.current?.settled();
    };
    props.bridge.current = {
      save,
      // In 3D the bar's undo is the core's (08 §6.4: one step).
      undo: () =>
        view3dRef.current === '3d' ? mapCalls.current?.undo(false) : editor.current?.undo(),
      redo: () =>
        view3dRef.current === '3d' ? mapCalls.current?.undo(true) : editor.current?.redo(),
      map: () => toMapRef.current(),
      back: () => walk('back'),
      forward: () => walk('forward'),
      canvas: () => {
        const view = viewRef.current;
        const ed = editor.current;
        return view && ed ? { view, editor: ed } : null;
      },
      say: (key, params, label, run) => toast(key, params, false, { label, run }),
      leave: async () => {
        if (leaving.current) return { picture: Promise.resolve() };
        leaving.current = true;
        await save();
        // The picture is read at once; encoding and saving it go on in the
        // background, so the next tab does not wait for them.
        const id = opened.workspace.id;
        const shot = viewRef.current?.snapshot() ?? Promise.resolve(null);
        const picture = shot
          .then((png) => (png ? home.setPreview(id, png) : undefined))
          .catch(() => undefined);
        return { picture };
      },
    };
  }, [home, opened.workspace.id, props.bridge, walk, toast]);

  // Another tab: the same canvas, the other workspace's root network.
  useEffect(() => {
    if (openedRef.current.workspace.id === opened.workspace.id) return;
    // Another workspace on the same canvas: one canvas, nothing of this
    // one's second kept (ADR-0015).
    if (panes.current.second) {
      splitRef.current.close();
      setSplit(null);
    }
    lastSecond.current = null;
    // It comes in 2D: what stands in 3D is the workspace left.
    space3d.current?.close();
    openedRef.current = opened;
    leaving.current = false;
    cameras.current.clear();
    docs.current?.destroy();
    docs.current = makeDocs.current();
    for (const r of resolvers.current.values()) r.dispose();
    resolvers.current.clear();
    revokeUrls();
    setFileUrl(null);
    setNote(null);
    setBoard(null);
    setBoardFocus(false);
    setViewer(null);
    setViewerFocus(false);
    setJournal(false);
    setHelp(false);
    setRemoval(null);
    setEmptying(null);
    setSending(null);
    setInterrupted(null);
    setOwnPick(null);
    setIconPick(null);
    setColorPick(null);
    setBgPick(null);
    setExternal(null);
    setSearching(null);
    setCtx(null);
    setMapCtx(null);
    setInfo(null);
    setName(null);
    setTrash(null);
    // Nodes cut or copied belong to the workspace they came from.
    clipRef.current = null;
    setClipped(false);
    setImportReport(freshReport(opened.workspace.id) ?? null);
    setFixed(fixedLines(opened.workspace.id));
    navRef.current = NavHistory.load(readLocal(navKey(opened.workspace.id)));
    setNavState({ back: navRef.current.canBack, forward: navRef.current.canForward });
    setMarks(loadMarks(readLocal(marksKey(opened.workspace.id))));
    netRef.current = opened.root;
    void loadRef.current(opened.root);
  }, [opened, revokeUrls]);

  // A report is shown once; the palette opens it again (13 §3.6).
  useEffect(() => reportShown(opened.workspace.id), [opened.workspace.id]);

  // The import coming into this workspace (13 §3.3, S1 step 5): the canvas
  // reads the core again as each batch lands, the networks appearing; the
  // last batch brings the report and the step of undo.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the refs are stable
  useEffect(() => {
    const job = jobOf(opened.workspace.id);
    setImporting(null);
    if (!job) return;
    let landed = -1;
    return job.watch((e) => {
      if (e.type !== 'progress') {
        setImporting(null);
        return;
      }
      const report = e.progress.report;
      if (report) {
        setImporting(null);
        setImportReport(report);
        reportShown(e.workspace);
        void core.history().then(setHistory);
      } else {
        setImporting(e.progress);
        if (e.progress.done === landed) return;
      }
      landed = e.progress.done;
      void loadRef.current();
      refreshRef.current();
    });
  }, [opened.workspace.id]);

  // An import the app left in the middle (10 §3.3, NFR-71): asked as its
  // workspace opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the core is the workspace's
  useEffect(() => {
    setInterrupted(null);
    if (jobOf(opened.workspace.id)) return;
    let live = true;
    void core
      .interrupted()
      .then((label) => {
        if (live && label?.key === 'core.change.import') {
          setInterrupted(String(label.params?.name ?? ''));
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [opened.workspace.id]);

  /**
   * A ghost of the report made a node where the ghost stands, as a click on
   * it makes: a note, or with `asset` the asset of the file picked (13 §2.5).
   * A refusal goes to the report, which says it (`onFailed`).
   */
  const materialize = async (item: ImportItem, asset?: [AttrKey, string][]) => {
    if (!item.node || !item.link) return;
    const d = await core.node(item.node);
    if (d.parent && d.parent !== netRef.current) await loadRef.current(d.parent);
    editor.current?.flyTo([item.node]);
    if (!editor.current?.materializeGhost(item.node, item.link, asset)) {
      throw new Error(item.link);
    }
  };
  /**
   * The report's fixes (13 §3.6), each one step of undo: a ghost's note or,
   * for a file's ghost, its asset; a link written as the path to the node
   * it is to name (S1 step 8).
   */
  const reportActions: ReportActions = {
    create: (item) => materialize(item),
    // The picker in the click itself (WebKit), the network after the pick.
    pick: async (item) => {
      const file = item.link ? fileGhost(item.link) : null;
      if (!file) return;
      const attrs = await pickFile(file.accept).then(fileAttrs);
      await materialize(item, attrs);
    },
    bind: async (item) => {
      if (!item.node || !item.link || !item.target) return;
      await pinLink(item.node, item.link, item.target, true);
    },
    targets: (item) => core.linkTargets(item.node ?? '', item.link ?? ''),
    choose: async (item, target) => {
      if (!item.node || !item.link) return;
      await pinLink(item.node, item.link, target, false);
    },
  };

  /** A link fixed by the core: the text, its wire and the undo step; a refusal goes to the report. */
  const pinLink = async (note: string, link: string, target: string, alias: boolean) => {
    await sync.current?.settled();
    const h = await core.pinLink(note, link, target, alias);
    graph.current?.clearHistory();
    setHistory(h);
    refreshRef.current();
    await loadRef.current();
  };

  /** «Оставить» or «Откатить» the import the app broke off. */
  const settle = (keep: boolean) => {
    setInterrupted(null);
    focusCanvas();
    void core
      .settleInterrupted(keep)
      .then((h) => {
        setHistory(h);
        refreshRef.current();
        return loadRef.current();
      })
      .catch(failed);
  };

  /**
   * Goes to a node (09 §3.4): the network of its primary placement on the
   * canvas, a flight to it, the node selected (06 §10.3); `open` — into a
   * folder or project, or its content beside it.
   */
  const goNode = (id: string, open: boolean): Promise<void> => {
    leaveRef.current();
    return core
      .node(id)
      .then(async (d) => {
        if (!d.parent || (open && hasCanvas(d.kind))) {
          await loadRef.current(id);
          return;
        }
        if (d.parent !== netRef.current) await loadRef.current(d.parent);
        editor.current?.flyTo([id]);
        if (open) eventsRef.current?.open?.(id);
      })
      .catch(failed);
  };

  const restore = async (item: TrashItem) => {
    try {
      await sync.current?.settled();
      await core.apply([{ op: 'restore', ids: [item.id] }], {
        key: 'ws.change.restore',
        params: { name: item.name },
      });
      await loadRef.current();
    } catch (e) {
      toast('ws.said', { message: refusedText(localeRef.current, e) });
    }
  };

  /** Every canvas's steps in the core (ADR-0015): what a step of the whole workspace waits for. */
  const allSettled = () =>
    Promise.all(allPanes(panes.current).map((p) => p.sync?.settled())).then(() => undefined);

  /**
   * «Очистить корзину…» (06 §12.4): the dialog asks first, with how many
   * nodes would go — the core counts what went inside a network too.
   */
  const askEmptyTrash = (back?: HTMLElement) => {
    void allSettled()
      .then(() => core.purgeTrash(true))
      .then(({ gone }) => {
        if (gone.length > 0) setEmptying({ count: gone.length, ...(back ? { back } : {}) });
      })
      .catch(failed);
  };

  /**
   * «Очистить» (06 §12.4, 10 §10.4): every node in the trash gone for good.
   * The purge empties the core's undo (05 §11), so every canvas's graph
   * forgets its own too, and a toast's «Отменить» has nothing to take back;
   * the windows of what went close, as the core no longer has their
   * documents; the canvases read their networks again — a link to what
   * went is a ghost now (05 §8.5).
   */
  const emptyTrash = async () => {
    setEmptying(null);
    focusCanvas();
    try {
      await allSettled();
      await docs.current?.flush();
      const { gone, history: h } = await core.purgeTrash();
      for (const p of allPanes(panes.current)) p.graph?.clearHistory();
      setToasts((ts) => ts.filter((x) => !x.undo));
      const went = new Set(gone);
      docs.current?.forget(went);
      const close = <W extends { id: string }>(w: W | null) => (w && went.has(w.id) ? null : w);
      setNote(close);
      setBoard(close);
      setViewer(close);
      if (board && went.has(board.id)) setBoardFocus(false);
      if (viewer && went.has(viewer.id)) setViewerFocus(false);
      verdicts.current = new Map();
      setHistory(h);
    } catch (e) {
      failed(e);
      // Refused (an import under way, 13 §3.3): nothing was written.
      if (e instanceof CoreError && e.invalid) return;
    }
    refreshTrash();
    await loadRef.current();
  };

  /**
   * «Перенести на сервер…» (06 §21.1): the window opens with all it says —
   * what stays here, how large the board is, the servers this device knows.
   */
  const askSend = async (id: string) => {
    if (!transfer) return;
    await allSettled();
    await docs.current?.flush();
    const [facts, servers] = await Promise.all([core.boardFacts(id), transfer.desk.servers()]);
    setSending({ id, name: facts.name || t(locale, 'note.untitled'), facts, servers });
  };
  /** The board as it is now, every letter of it. */
  const packBoard = async (id: string) => {
    await allSettled();
    await docs.current?.flush();
    return core.boardArchive(id);
  };
  /**
   * The board is on the server, and only now it leaves for the trash (05 §17
   * rule 4) — or stays: by one's wish, or as the window was closed before the
   * answer. A trash that is refused leaves it here too, and the transfer known.
   */
  const boardSent = async ({ id, name }: Sending, at: SentBoard, how: SentHow) => {
    // Closed before the answer, its window may have given way to another board's.
    if (how !== 'late') setSending(null);
    const { origin, account, space, board: there } = at;
    let gone = how === 'moved';
    if (gone) {
      try {
        await coreStep([{ op: 'trash', ids: [id] }], 'ws.change.toServer', { name });
        await (view3dRef.current === '3d' ? afterMapStep() : loadRef.current());
        refreshTrash();
      } catch (e) {
        gone = false;
        failed(e);
      }
    }
    if (gone || how === 'both') {
      arrived(`${opened.workspace.id}/${id}`, { origin, account: account.id, space });
    }
    const key = gone ? 'send.done' : how === 'late' ? 'send.late' : 'send.doneBoth';
    const place = { t: 'board', space, board: there } as const;
    toast(key, { name }, false, {
      label: 'home.openCard',
      run: () => transfer?.onServer({ origin, account, place }),
    });
  };
  /** One board's way between the computer and a server (05 §17): what its menu offers. */
  const boardWays = (n: { id: string; kind: NodeKind }): MenuEntry[] => {
    if (n.kind !== 'board') return [];
    const copyBoard = scope?.copy;
    if (copyBoard) {
      const onSelect = () => copyBoard(opened.workspace.id, n.id);
      return [{ label: t(locale, 'copy.open'), separated: true, onSelect }];
    }
    if (scope || !transfer) return [];
    const onSelect = () => void askSend(n.id).catch(failed);
    return [{ label: t(locale, 'send.open'), separated: true, onSelect }];
  };

  /**
   * A step the canvas's graph cannot hold (a node in another network, a
   * person): written by the core; the graph's own undo is cleared, so undo
   * goes to the core's history from here (05 §11).
   */
  const coreStep = async (
    ops: CoreOp[],
    labelKey: string,
    params?: Record<string, string | number>,
  ) => {
    await sync.current?.settled();
    const h = await core.apply(ops, { key: labelKey, ...(params ? { params } : {}) });
    graph.current?.clearHistory();
    verdicts.current = new Map();
    setHistory(h);
    refreshRef.current();
    // The canvas beside reads its network again, as after a step on the
    // graph (ADR-0015): the step may be its network's or its ground's.
    besideRef.current(activePane(panes.current), true);
    void core.tree().then(setTree);
  };

  /**
   * «Откатить» in «История изменений» (10 §9.3): the core writes it as a step
   * of undo; the graph's own undo is cleared, so `Ctrl+Z` goes to the core's
   * history, and the canvas reads its network again — or the root, when the
   * revert took its network away.
   */
  const revertChangeset = async (id: string): Promise<RevertResult> => {
    await sync.current?.settled();
    try {
      const r = await core.revertChangeset(id);
      graph.current?.clearHistory();
      verdicts.current = new Map();
      setHistory(r.history);
      const here = (await core.tree()).some((i) => i.id === netRef.current);
      await loadRef.current(here ? netRef.current : openedRef.current.root);
      refreshTrash();
      return { skipped: r.skipped, nothing: r.nothing };
    } catch (e) {
      // On a server what stands on it may be another's (05 §11): not theirs to revert first.
      if (e instanceof CoreError && e.code === 'depends' && !home.live)
        return { refused: 'depends' };
      throw e;
    }
  };
  const journalPage = useCallback((before?: string) => core.journal(before), [core]);

  const failed = (e: unknown) =>
    importingRef.current
      ? toast('import.busy')
      : toast('ws.said', { message: refusedText(localeRef.current, e) });

  /**
   * An icon for the nodes — a preset (07 §6.3) or one's own (§6.5) — or back
   * to their kind's: one step of undo; the core keeps the reference (05 §4.1
   * `IconRef`).
   */
  const setIcon = (ids: readonly string[], icon: string | null) => {
    const g = graph.current;
    if (!g) return;
    // A node that has it already makes no step.
    const nodes = ids.filter((id) => {
      const n = g.nodes.get(id);
      return n && (n.attrs.icon ?? null) !== icon;
    });
    if (nodes.length === 0) return;
    g.transaction({ key: 'change.icon', params: { n: nodes.length } }, (tx) => {
      for (const id of nodes) tx.attr(id, 'icon', icon);
    });
  };

  /**
   * The icon of the nodes' kinds (05 §3, §4.1, S10 step 5): every node of
   * those kinds without its own shows it; these nodes give their own up to
   * show it too. One step of undo; an asset has no kind's icon.
   */
  const setKindIcon = (ids: readonly string[], icon: string | null) => {
    const g = graph.current;
    if (!g) return;
    const nodes = ids.flatMap((id) => {
      const n = g.nodes.get(id);
      return n && n.ghostOf === null && n.kind !== 'asset' ? [n] : [];
    });
    const kinds = [...new Set(nodes.map((n) => n.kind))];
    if (kinds.length === 0) return;
    const ops: CoreOp[] = [
      ...kinds.map((kind): CoreOp => ({ op: 'setKindIcon', kind, icon })),
      ...nodes
        .filter((n) => n.attrs.icon != null)
        .map((n): CoreOp => ({ op: 'setAttr', id: n.id, key: 'icon', value: null })),
    ];
    const names = kinds.map((k) => t(locale, `kind.${k}` as MessageKey)).join(', ');
    void coreStep(ops, 'change.kindIcon', { kind: names })
      .then(() => loadRef.current())
      .catch(failed);
  };

  /**
   * «Своя иконка» with a picture from the disk (07 §6.4): decoded for the
   * dialog, stored only on «Готово».
   */
  const ownFromFile = (ids: string[], file: File, style: StyleParams) =>
    decodePicture(file).then(
      (px) =>
        setOwnPick({
          ids,
          original: { file },
          picture: { px, name: file.name, seq: ++ownSeq.current },
          style,
        }),
      () => toast('own.unreadable', { name: file.name }),
    );

  /**
   * «Своя иконка» with an emoji (07 §6.4): drawn by the system's font, it is
   * the original, so it looks the same on every device afterwards.
   */
  const ownFromEmoji = (ids: string[], emoji: string) => {
    const px = drawEmoji(emoji);
    void encodePng(px)
      .then((bytes) =>
        setOwnPick({
          ids,
          original: { file: new File([bytes as BlobPart], `${emoji}.png`, { type: 'image/png' }) },
          picture: { px, name: emoji, seq: ++ownSeq.current },
          style: DEFAULT_STYLE,
        }),
      )
      .catch(failed);
  };

  /** «Своя иконка» for the nodes' own icon `ref`: its original from the store, its style. */
  const ownRestyle = (ids: string[], ref: string) => {
    const own = parseOwnIcon(ref);
    if (!own) return;
    void core
      .asset(own.sha)
      .then(async (bytes) => {
        const blob = blobOf(bytes);
        const px = await decodePicture(blob);
        setOwnPick({
          ids,
          original: { sha: own.sha },
          picture: { px, name: '', seq: ++ownSeq.current },
          style: own.style,
        });
      })
      .catch(failed);
  };

  /** An own icon's mask as a picture, for the palette's «Свои» (07 §6.5). */
  const ownMaskUrl = useCallback(
    (ref: string) => ownIconUrl(ref, (sha) => core.asset(sha)),
    [core],
  );

  /**
   * The masks of one's own icons on a canvas (07 §6.6): made for the
   * references its network's nodes have, once each; the rest let go.
   */
  ownIconsRef.current = (p = activePane(panes.current)) => {
    const v = p.view;
    const g = p.graph;
    if (!v || !g) return;
    const used = new Set<string>();
    for (const n of g.nodes.values()) {
      // Its own icon, or its kind's of the workspace (05 §4.1).
      const ref = n.attrs.icon ?? kindIconsRef.current[n.kind];
      if (ref?.startsWith(OWN_ICON)) used.add(ref);
    }
    const given = p.ownIcons;
    for (const ref of given) {
      if (used.has(ref)) continue;
      given.delete(ref);
      v.setOwnIcon(ref, null);
    }
    for (const ref of used) {
      if (given.has(ref)) continue;
      given.add(ref);
      ownIconMask(ref, (sha) => core.asset(sha)).then(
        (mask) => {
          if (given.has(ref) && p.view === v) v.setOwnIcon(ref, mask, MASK_SIDE);
        },
        // Not a picture the browser can draw: the bubble keeps its kind's icon.
        (e: unknown) => console.error('own icon', e),
      );
    }
  };

  /**
   * The background of `scope` set from network `nv` on the canvas (07 §7.4,
   * ☑ B5): the network's own, or the workspace's — the root's. The
   * workspace's from a network with its own takes that away too, so it
   * shows the workspace's like the rest; other networks keep their own
   * (☑ Q-07-6). One step of undo.
   */
  const setBackground = (
    nv: NetworkView,
    scope: BackgroundScope,
    background: Background | null,
  ) => {
    const root = opened.root;
    if (scope === 'workspace' || nv.net === root) {
      const ops: CoreOp[] = [{ op: 'setBackground', net: root, background }];
      if (nv.net !== root && nv.background)
        ops.push({ op: 'setBackground', net: nv.net, background: null });
      return coreStep(ops, 'ws.change.workspaceBackground').catch(failed);
    }
    const item = treeById.get(nv.net);
    return coreStep(
      [{ op: 'setBackground', net: nv.net, background }],
      item?.kind === 'project' ? 'ws.change.projectBackground' : 'ws.change.folderBackground',
      { name: item?.name ?? nv.name },
    ).catch(failed);
  };

  /** The nodes' colour (05 §4.1, 07 §2.2): an index of the palette, or null — the kind's. One step. */
  const setColor = (ids: readonly string[], color: number | null) => {
    const g = graph.current;
    if (!g) return;
    const nodes = ids.filter((id) => {
      const n = g.nodes.get(id);
      return n && n.ghostOf === null && (n.color ?? null) !== color;
    });
    // A row of «Ноды» from another network (owner 2026-11-15): through the core.
    const away = ids.filter((id) => {
      if (g.nodes.has(id)) return false;
      const item = treeRef.current.find((i) => i.id === id);
      return item !== undefined && (item.color ?? null) !== color;
    });
    if (away.length > 0) {
      void coreStep(
        away.map((id): CoreOp => ({ op: 'setAttr', id, key: 'color', value: color })),
        'change.color',
        { n: away.length },
      ).catch(failed);
    }
    if (nodes.length === 0) return;
    g.transaction({ key: 'change.color', params: { n: nodes.length } }, (tx) => {
      for (const id of nodes) tx.attr(id, 'color', color);
    });
  };

  /** The bubbles' size in this network (06 §4.2): by hand, or null — by the rules. One step. */
  const setSize = (ids: readonly string[], size: NodeSize | null) => {
    const g = graph.current;
    if (!g) return;
    // A ghost is the canvas's own: it has no placement to size (05 §8.5).
    const nodes = ids.filter((id) => {
      const n = g.nodes.get(id);
      return n && n.ghostOf === null && n.size !== size;
    });
    if (nodes.length === 0) return;
    g.transaction({ key: 'change.size', params: { n: nodes.length } }, (tx) => {
      for (const id of nodes) tx.size(id, size);
    });
  };

  /**
   * «Показать здесь» (06 §14): appearances of the other ends of node `id`'s
   * wires beside it, by the autoplace (§5.4); one step; their wires show.
   */
  const showHere = (id: string, ends: readonly ExternalWire[]) => {
    const net = netRef.current;
    const spots = editor.current?.spotsBeside(id, ends) ?? [];
    const ops = ends.map(
      (e, i): CoreOp => ({ op: 'place', id: e.id, net, x: spots[i]?.x ?? 0, y: spots[i]?.y ?? 0 }),
    );
    void coreStep(ops, 'ws.change.show', { n: ops.length })
      .then(() => loadRef.current())
      .then(() => editor.current?.reveal(id))
      .catch(failed);
  };

  /**
   * A new subtask of `parent` (05 §4.3, ADR-0010): a task wired from it,
   * beside it on its canvas; in a project, a task inside. One step of undo.
   */
  const addSubtask = (parent: NodeDetails, name: string) => {
    const g = graph.current;
    const v = viewRef.current;
    const id = newId();
    const inside = parent.kind === 'project';
    const net = inside ? parent.id : (parent.parent ?? netRef.current);
    const k = inside ? parent.children.length : parent.outputs.filter((o) => isTask(o.kind)).length;
    if (g && v && net === netRef.current) {
      const at = g.nodes.get(parent.id);
      const x = inside || !at ? 0 : at.x + 180;
      const y = inside || !at ? 140 * k : at.y + 110 * k;
      g.transaction({ key: 'proto.change.create', params: { name } }, (tx) => {
        tx.add(newNode({ id, name, kind: 'task', icon: v.iconFor('task'), x, y }));
        if (!inside) tx.connect(parent.id, id);
      });
      return;
    }
    const ops: CoreOp[] = [
      { op: 'createNode', id, kind: 'task', name, net, x: 0, y: 140 * (k + 1) },
    ];
    if (!inside) ops.push({ op: 'connect', from: parent.id, to: id });
    void coreStep(ops, 'proto.change.create', { name }).catch(failed);
  };

  // The info card's fields from the core (06 §4.4); an answer for another card is dropped.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the core is the workspace's
  useEffect(() => {
    setInfoDetails(null);
    const id = info?.id;
    if (!id) return;
    let live = true;
    void (sync.current?.settled() ?? Promise.resolve())
      .then(() => core.node(id))
      .then((d) => {
        if (live) setInfoDetails(d);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [info?.id]);

  // Another node in the panel: a list's open request no longer stands.
  useEffect(() => {
    setListFocus((f) => (f === details?.id ? f : null));
    setPlacesFocus((f) => (f === details?.id ? f : null));
  }, [details?.id]);

  /**
   * An asset's file as an object URL, typed so the browser can show it; made
   * once. Askers at once share the making: the pictures of one file in a
   * note's text are drawn together, and each would read the file and leave
   * an object URL no one revokes.
   */
  const urlOf = (sha: string, mime: string): Promise<string> => {
    const key = `${sha}|${mime}`;
    const known = urls.current.get(key);
    if (known) return Promise.resolve(known);
    const going = making.current.get(key);
    if (going) return going;
    const gen = urlsGen.current;
    const made = core
      .asset(sha)
      .then((bytes) => {
        if (urlsGen.current !== gen) throw new Error('workspace closed');
        const blob = new Blob([new Uint8Array(bytes)], { type: mime });
        const url = URL.createObjectURL(blob);
        urls.current.set(key, url);
        blobs.current.set(url, blob);
        return url;
      })
      .finally(() => {
        if (making.current.get(key) === made) making.current.delete(key);
      });
    making.current.set(key, made);
    return made;
  };
  /** An asset's file for its viewer: the object URL, and the file itself for pdf.js (ADR-0013). */
  const viewerFile = async (sha: string, mime: string) => {
    const url = await urlOf(sha, mime);
    return { url, file: blobs.current.get(url) ?? null };
  };
  const urlRef = useRef(urlOf);
  urlRef.current = urlOf;

  // The viewer's file (06 §13.4), read for what it shows: when it opens and
  // when its node gets another file.
  const viewerId = viewer?.id;
  const viewerSha = viewer?.sha;
  const viewerMime = viewer?.mime;
  // biome-ignore lint/correctness/useExhaustiveDependencies: by the file shown; the reader and the toast are the workspace's
  useEffect(() => {
    if (viewerId === undefined || viewerSha === undefined || viewerMime === undefined) return;
    let live = true;
    viewerFile(viewerSha, viewerMime)
      .then((f) => {
        if (live) setViewer((w) => (w?.id === viewerId ? { ...w, ...f } : w));
      })
      .catch((e: unknown) => {
        if (live) failed(e);
      });
    return () => {
      live = false;
    };
  }, [viewerId, viewerSha, viewerMime]);

  // The selected asset's file for the panel; a link's preview picture.
  useEffect(() => {
    // A link asset is a link whatever file it holds (assetType).
    const link = Boolean(details?.url);
    const sha = details?.kind !== 'asset' ? undefined : link ? details.preview : details.asset;
    const mime = details?.mime ?? '';
    if (!sha) {
      setFileUrl(null);
      return;
    }
    const known = urls.current.get(`${sha}|${mime}`);
    if (known) {
      setFileUrl(known);
      return;
    }
    // Not the last asset's file while this one loads.
    setFileUrl(null);
    let live = true;
    urlRef
      .current(sha, mime)
      .then((url) => {
        if (live) setFileUrl(url);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [details?.kind, details?.asset, details?.mime, details?.preview, details?.url]);

  // A link without a preview shown in the panel asks for it once (made before
  // previews, or offline then).
  useEffect(() => {
    const id = details?.kind === 'asset' && details.url && !details.preview ? details.id : null;
    if (id && !previewed.current.has(id)) void previewRef.current([id]);
  }, [details?.id, details?.kind, details?.url, details?.preview]);

  /**
   * Files dropped or pasted on the canvas become assets (05 §4.4): each keeps
   * its type, a picture shows in its body; a link becomes a link asset.
   * In a row from `w`, world coordinates; the last one is selected.
   */
  const addAssets = async (files: File[], links: string[], w: { x: number; y: number }) => {
    const g = graph.current;
    const v = viewRef.current;
    // Not one's to change (05 §16): said before the files go to the server.
    if (!g || !v || g.refuses()) return;
    let i = 0;
    let last: string | null = null;
    const add = (name: string, attrs: [AttrKey, string][]) => {
      const id = newId();
      const x = w.x + i * 90;
      g.transaction({ key: 'proto.change.create', params: { name } }, (tx) => {
        tx.add(newNode({ id, name, kind: 'asset', icon: v.iconFor('asset'), x, y: w.y }));
        for (const [key, value] of attrs) tx.attr(id, key, value);
      });
      last = id;
      i++;
    };
    for (const f of files) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const sha = await core.putAsset(bytes);
      const name = f.name.replace(/\.[^.]+$/, '') || t(locale, 'kind.asset');
      const mime = f.type || sniffMime(bytes);
      add(name, [['asset', sha], ...(mime ? ([['mime', mime]] as [AttrKey, string][]) : [])]);
    }
    for (const url of links) {
      let name = url;
      try {
        name = new URL(url).hostname || url;
      } catch {
        // Not a URL the browser parses: the name is the text.
      }
      add(name, [['url', url]]);
    }
    if (last) editor.current?.focusNode(last);
  };

  const dropFiles = (files: File[], links: string[], clientX: number, clientY: number) => {
    const v = viewRef.current;
    if (!v) return Promise.resolve();
    const r = v.canvas.getBoundingClientRect();
    return addAssets(files, links, v.camera.toWorld(clientX - r.left, clientY - r.top));
  };
  /** Files and links may be dropped on a canvas (05 §4.4). */
  const dragOver = (e: React.DragEvent) => {
    const types = e.dataTransfer.types;
    if (types.includes('Files') || types.includes('text/uri-list')) e.preventDefault();
  };
  /** Files or links dropped on canvas `which`: it becomes the active one, they its assets. */
  const dropOn = (which: 'first' | 'second', e: React.DragEvent) => {
    const files = [...e.dataTransfer.files];
    const links =
      files.length > 0
        ? []
        : e.dataTransfer
            .getData('text/uri-list')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('#'));
    if (files.length === 0 && links.length === 0) return;
    e.preventDefault();
    activate(which);
    void dropFiles(files, links, e.clientX, e.clientY).catch(failed);
  };

  /**
   * The clipboard on the canvas (06 §12.1, 13 §3.9): pictures and files are
   * assets, a link is a link asset, other text a note — the text its body as
   * it came, where `[[links]]` become wires as in any note, the start of its
   * first line the name (`pastedNote`).
   */
  const paste = async (files: File[], text: string, w: { x: number; y: number }) => {
    const link = files.length === 0 && /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+$/i.test(text);
    if (files.length > 0 || link) {
      await addAssets(files, link ? [linkOf(text)] : [], w);
      return;
    }
    const g = graph.current;
    const v = viewRef.current;
    if (!g || !v || g.refuses()) return;
    const { name, body } = pastedNote(text, t(locale, 'note.untitled'));
    const id = newId();
    g.transaction({ key: 'proto.change.create', params: { name } }, (tx) => {
      tx.add(newNode({ id, name, kind: 'note', icon: v.iconFor('note'), x: w.x, y: w.y }));
    });
    editor.current?.focusNode(id);
    if (!body) return;
    // The note is the core's before its content document is.
    await sync.current?.settled();
    const doc = await docs.current?.doc(id);
    if (!doc) return;
    noteText(doc).insert(0, body);
    doc.commit();
  };
  const pasteRef = useRef(paste);
  pasteRef.current = (files, text, w) => paste(files, text, w).catch(failed);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      // Fields, editors and windows paste into themselves — judged by the
      // path the paste was sent along, not by where its target is now: the
      // editor has pasted and redrawn before the paste bubbles up here, and
      // over a selection the target was the selection's mark, out of the
      // document by then (owner 2026-11-27: a third note).
      const own = e
        .composedPath()
        .find(
          (el): el is HTMLElement =>
            el instanceof HTMLElement &&
            (el.isContentEditable || el.matches('input, textarea, .window, .dialog, .tab-menu')),
        );
      const data = e.clipboardData;
      // A note's window waiting for its text (06 §13.1): a paste into it, or
      // one the engine sent to the page's body, is the note's — its text
      // goes in with the editor; files the window takes only once it has one.
      // A board's window waiting likewise takes text and pictures (06 §13.1).
      const board = boardPaste.current;
      const keys = own ?? document.activeElement;
      const inBoard = keys instanceof Element && keys.closest('.board-window') !== null;
      if (
        board &&
        (own === undefined || own.matches('.board-window')) &&
        (inBoard || !notePaste.current)
      ) {
        const files = [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'));
        const text = files.length === 0 ? (data?.getData('text/plain') ?? '').trim() : '';
        if (files.length > 0 || text) {
          e.preventDefault();
          board.pastes.push({ text, files });
        }
        return;
      }
      const waiting = notePaste.current;
      if (waiting && (own === undefined || own.matches('.note-window'))) {
        const text = data && data.files.length === 0 ? data.getData('text/plain') : '';
        if (text) {
          e.preventDefault();
          waiting.text += text;
        }
        return;
      }
      if (own) return;
      const w = editor.current?.pasteSpot();
      if (!w || !data) return;
      const files = [...data.files];
      const text = files.length > 0 ? '' : data.getData('text/plain').trim();
      if (files.length === 0 && !text) return;
      e.preventDefault();
      void pasteRef.current(files, text, w);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  /**
   * A layer chosen (owner, 2026-10-24: like Figma): the node selected on
   * the canvas — in its own network, gone into first; `open` opens it too,
   * as `Enter` there would (06 §13.1).
   */
  const selectLayer = async (id: string, open?: OpenAs) => {
    const item = tree.find((x) => x.id === id);
    if (!item) return;
    // The row of the network on the canvas, where `F6` lands: it is open
    // already, the keys go to it. Out to its parent and back in would load
    // the canvas twice and leave the parent in the history (09 §6.1).
    if (open && id === netRef.current && view3d === '2d') {
      focusCanvas();
      return;
    }
    leaveRef.current();
    if (!item.parent) {
      await loadRef.current(id);
      return;
    }
    if (item.parent !== netRef.current) await loadRef.current(item.parent);
    editor.current?.focusNode(id);
    if (open) eventsRef.current?.open?.(id, open);
  };

  /**
   * A picture dragged onto a board out of a browser comes as its link (06
   * §13.2, owner 2026-11-15): the core fetches it on the desktop; a browser
   * page cannot (Q-13-17). Either failure is said in a toast.
   */
  const pictureLink = async (url: string): Promise<File | null> => {
    if (!isTauri()) {
      toast('board.pictureBrowser');
      return null;
    }
    const file = await pictureOf(url).catch(() => null);
    if (!file) toast('board.pictureFailed', { url });
    return file;
  };

  /**
   * A name typed in «Ноды» (owner 2026-11-15, as in Figma): a node of the
   * canvas's network is renamed on the canvas, as F2 does; another in the core.
   */
  const renameNode = (id: string, name: string) => {
    const gr = graph.current;
    if (gr?.nodes.has(id)) {
      gr.transaction({ key: 'proto.change.rename', params: { name } }, (tx) => tx.rename(id, name));
      return;
    }
    void coreStep([{ op: 'rename', id, name }], 'proto.change.rename', { name }).catch(failed);
  };

  const g = graph.current;
  const ed = editor.current;
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const treeById = useMemo(() => new Map(tree.map((i) => [i.id, i])), [tree]);

  /**
   * The assets a note's text embeds (13 §2.5): one resolver per note, made
   * once, so its editor is made once too; each forgets its answers when a
   * wire, the tree or the text changes.
   */
  const resolvers = useRef(new Map<string, NoteResolver>());

  type TreeAttrs = NonNullable<Parameters<typeof nodeIcon>[1]>;

  /** Only what the tree item has, so no `undefined` reaches an optional attr. */
  const attrsOf = (item: TreeItem): TreeAttrs => {
    const a: TreeAttrs = {};
    if (item.asset !== undefined) a.asset = item.asset;
    if (item.mime !== undefined) a.mime = item.mime;
    if (item.url !== undefined) a.url = item.url;
    if (item.icon !== undefined) a.icon = item.icon;
    return a;
  };

  /** The asset's viewer beside the embed, as a double click on its bubble opens it. */
  const openEmbed = (id: string, rect: DOMRect): void => {
    const item = treeRef.current.find((i) => i.id === id);
    if (item?.kind !== 'asset' || !item.asset) return;
    const type = assetType(item);
    if (!viewable(type)) return;
    const root = host.current?.parentElement;
    if (!root) return;
    const r = root.getBoundingClientRect();
    const side = rect.left + rect.width / 2 < r.left + r.width / 2 ? 'right' : 'left';
    const x = side === 'right' ? rect.right - r.left + 16 : rect.left - r.left - 16;
    const y = Math.max(8, rect.top - r.top);
    openWindowRef.current('viewer', {
      id,
      type,
      sha: item.asset,
      mime: item.mime ?? '',
      url: null,
      file: null,
      at: { side, x, y },
      mode: 'float',
      was: 'float',
    });
  };

  /**
   * Files dropped or pasted into a note become assets in the note's own
   * network beside it (13 §3.9, §2.6): put in the core first, then named in
   * the text, so the text never points at a file the core lacks.
   */
  const noteFiles = async (
    note: string,
    files: File[],
    how: 'drop' | 'paste',
  ): Promise<string[]> => {
    try {
      return await placeFiles(note, files, how);
    } catch (e) {
      failed(e);
      return [];
    }
  };

  const placeFiles = async (
    note: string,
    files: File[],
    how: 'drop' | 'paste',
  ): Promise<string[]> => {
    const net = treeRef.current.find((i) => i.id === note)?.parent;
    if (!net) return [];
    const taken = new Set(
      treeRef.current.filter((i) => i.parent === net).map((i) => nameKey(i.name)),
    );
    const now = new Date();
    const made: { id: string; name: string; sha: string; mime: string }[] = [];
    for (const f of files) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const sha = await core.putAsset(bytes);
      const name = freeName(assetName(f, how, now), (k) => taken.has(k));
      taken.add(nameKey(name));
      made.push({ id: newId(), name, sha, mime: f.type || sniffMime(bytes) || '' });
    }
    const first = made[0];
    if (!first) return [];

    const g = graph.current;
    const v = viewRef.current;
    if (g && v && netRef.current === net && g.nodes.has(note)) {
      // The note's network is on the active canvas: one change for all of them.
      const spots =
        editor.current?.spotsBeside(
          note,
          made.map(() => ({ kind: 'asset' as const, incoming: false })),
        ) ?? [];
      g.transaction({ key: 'proto.change.create', params: { name: first.name } }, (tx) => {
        for (let i = 0; i < made.length; i++) {
          const m = made[i];
          if (!m) continue;
          const at = spots[i];
          tx.add(
            newNode({
              id: m.id,
              name: m.name,
              kind: 'asset',
              icon: v.iconFor('asset'),
              x: at?.x ?? 0,
              y: at?.y ?? 0,
            }),
          );
          tx.attr(m.id, 'asset', m.sha);
          if (m.mime !== '') tx.attr(m.id, 'mime', m.mime);
        }
      });
      // The core has the assets before the text names them.
      await sync.current?.settled();
    } else {
      // Another network: place them in the core's own view of it.
      const view = await core.view(net);
      const placed: Parameters<typeof placeIn>[0][number][] = [...view.nodes];
      const ops: CoreOp[] = [];
      for (const m of made) {
        const at = placeIn(placed, view.edges, note, 'asset');
        placed.push({ id: m.id, kind: 'asset', x: at.x, y: at.y });
        ops.push({
          op: 'createNode',
          id: m.id,
          kind: 'asset',
          name: m.name,
          net,
          x: at.x,
          y: at.y,
        });
        ops.push({ op: 'setAttr', id: m.id, key: 'asset', value: m.sha });
        if (m.mime !== '') ops.push({ op: 'setAttr', id: m.id, key: 'mime', value: m.mime });
      }
      await coreStep(ops, 'proto.change.create', { name: first.name });
    }
    return made.map((m) => embedLink(m.name));
  };

  const embedOpenRef = useRef(openEmbed);
  const noteFilesRef = useRef(noteFiles);
  embedOpenRef.current = openEmbed;
  noteFilesRef.current = noteFiles;

  const resolverFor = (note: string): NoteResolver => {
    const known = resolvers.current.get(note);
    if (known) return known;
    const made = new NoteResolver({
      note,
      linkTargets: (n, link) => core.linkTargets(n, link),
      item: (id) => treeRef.current.find((i) => i.id === id),
      urlOf: (sha, mime) => urlRef.current(sha, mime),
      open: (id, rect) => embedOpenRef.current(id, rect),
      files: (n, fs, how) => noteFilesRef.current(n, fs, how),
      // A viewable asset (assetType → viewable) says the double click opens it; others — the name.
      title: (item) =>
        item.kind === 'asset' && viewable(assetType(item))
          ? t(localeRef.current, 'embed.title', { name: item.name })
          : item.name,
      icon: (item) => iconSrc(nodeIcon(item.kind, attrsOf(item))),
    });
    resolvers.current.set(note, made);
    return made;
  };

  // A new tree: names, files and places may have changed; another language — the titles.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the tree and the language are the triggers
  useEffect(() => {
    for (const r of resolvers.current.values()) r.reset();
  }, [tree, locale]);
  const nets = useMemo(() => childNetworks(tree), [tree]);
  const collator = useMemo(() => new Intl.Collator(locale), [locale]);

  // The viewer's node got another file — replaced in its panel, or that
  // undone (06 §13.4): the viewer shows the one the core's tree has; with
  // nothing left to view large, it closes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on the tree's change only — a viewer just opened has the canvas's file, which the tree may not have yet
  useEffect(() => {
    const item = viewer ? treeById.get(viewer.id) : undefined;
    if (!viewer || !item) return;
    const mime = item.mime ?? '';
    if (item.asset === viewer.sha && mime === viewer.mime) return;
    const type = assetType(item);
    if (item.asset && viewable(type)) {
      const file = { type, sha: item.asset, mime, url: null, file: null };
      setViewer((w) => (w?.id === item.id ? { ...w, ...file } : w));
    } else {
      setViewer(null);
      setViewerFocus(false);
      setFront((f) => (f === 'viewer' ? null : f));
    }
  }, [treeById]);

  // An entry path a step took away a placement from, or a network of, gives
  // way to the canonical path (05 §9.3).
  useEffect(() => {
    const way = entryRef.current;
    const here = way.at(-1);
    if (!here || tree.length === 0 || entryHolds(way, treeById)) return;
    const canonical = pathTo(tree, here).map(([id]) => id);
    if (canonical.length === 0) return;
    entryRef.current = canonical;
    setEntry(canonical);
  }, [tree, treeById]);

  /** The networks lying in `id` as `▾` lists them (09 §4.3). */
  const childrenOf = (id: string): PathChildren => {
    const { rows, recent } = menuRows(
      nets.get(id) ?? [],
      visits(openedRef.current.workspace.id),
      collator,
    );
    return {
      rows: rows.map((i) => ({
        id: i.id,
        name: i.name,
        kind: i.kind,
        appearance: appearsIn(i, id),
      })),
      recent,
    };
  };

  // Content windows (06 §2.2): the dock and the whole canvas hold one each.
  const windowsNow: WindowState = { note, board, viewer };
  const setters: { [K in WindowKind]: Dispatch<SetStateAction<WindowState[K]>> } = {
    note: setNote,
    board: setBoard,
    viewer: setViewer,
  };
  /** Others give up the dock or the whole canvas to `kind`'s window. */
  const yieldTo = (kind: WindowKind, mode: WindowMode) => {
    if (mode === 'float') return;
    const docked = (except: WindowKind) =>
      WINDOW_KINDS.some((k) => k !== kind && k !== except && windowsNow[k]?.mode === 'pinned');
    for (const k of WINDOW_KINDS) {
      if (k === kind) continue;
      const give = <T extends Moded>(w: T | null): T | null => {
        if (!w || w.mode !== mode) return w;
        if (mode === 'pinned') return stepMode(w, 'float');
        // Back from the whole canvas: to the dock only while no one else holds it.
        const back = stepMode(w, 'back');
        return back.mode === 'pinned' && docked(k) ? stepMode(back, 'float') : back;
      };
      (setters[k] as Dispatch<SetStateAction<Moded | null>>)(give);
    }
  };
  const openWindow: OpenWindow = (kind, w) => {
    // Open already (06 §13.1): the keys go to it; `Enter` leaves its mode,
    // `Shift+Enter` and `Ctrl+Enter` ask for theirs.
    if (windowsNow[kind]?.id === w.id) {
      if (w.mode !== 'float') setWindowMode(kind, w.mode);
      focusWindow(kind);
      setFront(kind);
      return;
    }
    (setters[kind] as Dispatch<SetStateAction<typeof w | null>>)(w);
    yieldTo(kind, w.mode);
    setFront(kind);
  };
  openWindowRef.current = openWindow;
  /**
   * A note's window opens at once and its text comes after (06 §13.1): the
   * first time the core gives the document over IPC, tens of ms on desktop.
   * Closed or replaced meanwhile, the late document does nothing; refused,
   * the window that waited goes and `fail` says why.
   */
  const openNote = (
    d: CoreDocs,
    id: string,
    at: Beside,
    mode: Moded,
    fail: (e: unknown) => void,
  ) => {
    if (windowsRef.current.note?.id !== id) notePaste.current = { id, text: '' };
    openWindow('note', { id, doc: null, at, ...mode });
    d.doc(id).then(
      (doc) => setNote((w) => (w?.id === id && w.doc === null ? { ...w, doc } : w)),
      (e: unknown) => {
        if (notePaste.current?.id === id) notePaste.current = null;
        const keys = document.activeElement?.closest('.note-window');
        setNote((w) => (w?.id === id && w.doc === null ? null : w));
        if (keys) focusCanvas();
        fail(e);
      },
    );
  };
  const openNoteRef = useRef(openNote);
  openNoteRef.current = openNote;
  /** A board's window as a note's: at once, its document after (06 §13.1). */
  const openBoard = (d: CoreDocs, id: string, mode: Moded, fail: (e: unknown) => void) => {
    if (windowsRef.current.board?.id !== id) boardPaste.current = { id, pastes: [] };
    openWindow('board', { id, doc: null, ...mode });
    d.doc(id).then(
      (doc) => setBoard((w) => (w?.id === id && w.doc === null ? { ...w, doc } : w)),
      (e: unknown) => {
        if (boardPaste.current?.id === id) boardPaste.current = null;
        const keys = document.activeElement?.closest('.board-window');
        setBoard((w) => (w?.id === id && w.doc === null ? null : w));
        if (keys) {
          setBoardFocus(false);
          focusCanvas();
        }
        fail(e);
      },
    );
  };
  const openBoardRef = useRef(openBoard);
  openBoardRef.current = openBoard;
  /**
   * What was typed here is not on the server: one's role was lowered
   * meanwhile, and one may have typed for long with no connection (05 §16);
   * or it is more than the server takes at once. The windows show the
   * document as the server has it; the text can be kept.
   */
  notTakenRef.current = (id, mine, why) => {
    const d = docs.current;
    if (!d) return;
    const text = noteText(mine).toString();
    const tell = (typed: string) => {
      const copied = (ok: boolean) => toast(ok ? 'path.copied' : 'path.uncopied', { text: typed });
      const run = () => void copyText(typed).then(copied);
      const copy = { label: 'server.toast.copyMine', keep: true, run } as const;
      toast(REFUSED_SAID[why], undefined, false, typed ? copy : undefined);
    };
    const wait = <W extends { id: string; doc: LoroDoc | null }>(w: W | null) =>
      w?.id === id ? { ...w, doc: null } : w;
    setNote(wait);
    setBoard(wait);
    setReread((n) => n + 1);
    d.doc(id).then((doc) => {
      const show = <W extends { id: string; doc: LoroDoc | null }>(w: W | null) =>
        w?.id === id && w.doc === null ? { ...w, doc } : w;
      setNote(show);
      setBoard(show);
      // Of a board — what the server's has not.
      if (!text) tell(textBeyond(mine, doc));
    }, failed);
    if (text) tell(text);
  };
  /** ◎ ▭ □ of a window (06 §2.2). */
  const setWindowMode = (kind: WindowKind, step: ModeStep) => {
    const now = windowsNow[kind];
    if (!now) return;
    (setters[kind] as Dispatch<SetStateAction<Moded | null>>)((w) => (w ? stepMode(w, step) : w));
    yieldTo(kind, stepMode(now, step).mode);
    setFront(kind);
  };
  /** × or `Ctrl+W`: the window goes, what it wrote is kept, the keys go back to the canvas. */
  const closeWindow = (kind: WindowKind) => {
    if (kind !== 'viewer') void docs.current?.flush();
    (setters[kind] as Dispatch<SetStateAction<Moded | null>>)(null);
    if (kind === 'board') setBoardFocus(false);
    if (kind === 'viewer') setViewerFocus(false);
    setFront((f) => (f === kind ? null : f));
    focusCanvas();
  };
  const closeWindowRef = useRef(closeWindow);
  closeWindowRef.current = closeWindow;
  /** ◎: the bubble on the canvas — its network, framed; a window over the canvas steps back. */
  const locateWindow = (kind: WindowKind, id: string) => {
    if (windowsNow[kind]?.mode === 'full') setWindowMode(kind, 'back');
    void goNode(id, false);
  };
  /** The window over the whole canvas steps back: where the search goes is seen (09 §3.2). */
  const uncover = () => {
    for (const kind of WINDOW_KINDS)
      if (windowsNow[kind]?.mode === 'full') setWindowMode(kind, 'back');
  };
  /**
   * `Esc` its editor has no use for (06 §13.1, ☑ 2026-11-27): a floating
   * window closes, a docked one gives the keys to the canvas, one over the
   * canvas goes back where it was and keeps them.
   */
  const escapeWindow = (kind: WindowKind) => {
    const mode = windowsNow[kind]?.mode;
    if (mode === 'full') setWindowMode(kind, 'back');
    else if (mode === 'float') closeWindow(kind);
    else focusCanvas();
  };
  /** The keys to `kind`'s window: its editor, its scene, else itself. */
  const focusWindow = (kind: WindowKind) => {
    const w = host.current?.closest('.workspace')?.querySelector(WINDOW_CLASS[kind]);
    const target = w ? windowKeys(w) : null;
    if (target instanceof HTMLElement) target.focus();
  };
  const dockWidth = (width: number) => setDock(width);
  // The dock's width kept on the device once the edge rests (05 §13).
  useEffect(() => {
    if (dock === null) return;
    const timer = setTimeout(() => saveDock(dock), 300);
    return () => clearTimeout(timer);
  }, [dock]);
  // `F6` / `Shift+F6` (06 §1.1, §17): the focus to the next area of the
  // screen, or the one before — from a field and a window too, not over a
  // menu or a dialog. `Ctrl+F6` as well: a browser may keep `F6` for itself.
  useEffect(() => {
    const step = (e: KeyboardEvent) => {
      if (e.key !== 'F6' || e.altKey || e.metaKey) return;
      if (document.querySelector('.menu-backdrop, .dialog-backdrop, .context-menu')) return;
      const screen = host.current?.closest('.workspace');
      if (!screen) return;
      const to = nextArea(areasOf(screen, pictureNow()), document.activeElement, e.shiftKey);
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      to.target.focus();
    };
    window.addEventListener('keydown', step, true);
    return () => window.removeEventListener('keydown', step, true);
  }, [pictureNow]);
  // `Ctrl+W` closes a content window on desktop (06 §13.1); a browser keeps
  // the key for its tab.
  useEffect(() => {
    if (!isTauri()) return;
    const close = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== 'KeyW') return;
      const kind = windowAt(document.activeElement) ?? frontRef.current;
      if (!kind) return;
      e.preventDefault();
      closeWindowRef.current(kind);
    };
    window.addEventListener('keydown', close, true);
    return () => window.removeEventListener('keydown', close, true);
  }, []);

  /** Text to the clipboard (09 §4.6), said by a toast. */
  const copy = (text: string) => {
    void copyText(text).then((ok) => toast(ok ? 'path.copied' : 'path.uncopied', { text }));
  };

  /**
   * A node a typed path named (09 §4.4), by the way the path went. `into` —
   * the path field: a network is entered, any other node chosen in its
   * network; `go` — `Enter` of the search window: the node chosen in its
   * network, a network too; `open` — `Shift+Enter`: into a network, a node's content open.
   */
  const goHit = (hit: PathHit, how: 'into' | 'go' | 'open') =>
    goWay(
      hit.path.map(([id]) => id),
      hit.kind,
      how,
    );
  /** The node at the end of `way`, by the networks it names (09 §4.4); as `goHit`. */
  const goWay = (way: readonly string[], kind: NodeKind, how: 'into' | 'go' | 'open') => {
    const id = way.at(-1);
    if (!id) return;
    const visit = () => visited(openedRef.current.workspace.id, id);
    if (view3dRef.current === '3d') {
      visit();
      space3d.current?.flyTo(id);
      return;
    }
    leaveRef.current();
    // A network entered is a visit of its own (`show`).
    if (way.length === 1 || (hasCanvas(kind) && how !== 'go')) {
      void loadRef.current(id, [...way]);
      return;
    }
    const parent = way.slice(0, -1);
    void loadRef.current(parent.at(-1), parent).then(() => {
      editor.current?.focusNode(id);
      visit();
      if (how === 'open') eventsRef.current?.open?.(id);
    });
  };
  /**
   * A node chosen in the search window (☑ Q-06-26), a visit (09 §2.5): by
   * the way a typed path went (09 §4.4); on this canvas — a flight to it;
   * else the network of its primary placement (09 §3.4). `open` —
   * `Shift+Enter`: into a network, a node's content open.
   */
  goToRef.current = (id, open, way) => {
    const kind = treeById.get(id)?.kind ?? graph.current?.nodes.get(id)?.kind;
    if (way && kind) {
      goWay(way, kind, open ? 'open' : 'go');
      return;
    }
    const visit = () => visited(openedRef.current.workspace.id, id);
    const here = graph.current?.nodes.get(id);
    if (here && !(open && hasCanvas(here.kind))) {
      leaveRef.current();
      editor.current?.flyTo([id]);
      visit();
      if (open) eventsRef.current?.open?.(id);
      return;
    }
    void goNode(id, open).then(visit);
  };
  backToRef.current = (id) => {
    const item = trash?.find((x) => x.id === id);
    if (item) void restore(item).then(() => goToRef.current(id, false));
  };
  const field = (key: AttrKey) => t(locale, `ins.${key}` as MessageKey);
  const actions: InspectorActions | null =
    details && g
      ? {
          rename: (name) =>
            g.transaction({ key: 'proto.change.rename', params: { name } }, (tx) =>
              tx.rename(details.id, name),
            ),
          attr: (key, value) =>
            g.transaction(
              { key: 'change.attr', params: { name: details.name, field: field(key) } },
              (tx) => tx.attr(details.id, key, value),
            ),
          assign: (person, on) =>
            g.transaction({ key: 'change.assign', params: { name: details.name } }, (tx) =>
              tx.assign(details.id, person, on),
            ),
          addPerson: async (name) => {
            const id = newId();
            let ok = true;
            await coreStep(
              // The core gives the next colour of the palette (07 §2.2).
              [{ op: 'addPerson', id, name }],
              'change.assign',
              { name },
            ).catch((e: unknown) => {
              ok = false;
              failed(e);
            });
            if (!ok) return null;
            const ppl = await core.people();
            peopleRef.current = ppl;
            setPeople(ppl);
            return id;
          },
          content: async () => docs.current?.doc(details.id) ?? null,
          embeds: details.kind === 'note' ? resolverFor(details.id) : undefined,
          count: ({ done, total }) => g.setFold(details.id, { done, total, burning: null }),
          file: (file) =>
            void file
              .arrayBuffer()
              .then(async (b) => {
                const bytes = new Uint8Array(b);
                const sha = await core.putAsset(bytes);
                const mime = file.type || sniffMime(bytes);
                g.transaction({ key: 'change.file', params: { name: details.name } }, (tx) => {
                  tx.attr(details.id, 'asset', sha);
                  tx.attr(details.id, 'mime', mime);
                  tx.attr(details.id, 'url', null);
                });
              })
              .catch(failed),
          fileUrl,
          open: () => eventsRef.current?.open?.(details.id),
          close: () => {
            ed?.deselect();
            setDetails(null);
            focusCanvas();
          },
          toCanvas: focusCanvas,
          focus: (id) => {
            leaveRef.current();
            if (g.nodes.has(id)) {
              ed?.focusNode(id);
              return;
            }
            void core.node(id).then(async (d) => {
              if (d.parent) await loadRef.current(d.parent);
              editor.current?.focusNode(id);
            });
          },
          link: (from, to) =>
            g.transaction(
              {
                key: 'change.link',
                params: { from: details.name, to: g.nodes.get(to)?.name ?? '' },
              },
              (tx) => tx.connect(from, to),
            ),
          unlink: (from, to) => {
            if (g.hasEdge(from, to)) {
              g.transaction({ key: 'proto.change.disconnect' }, (tx) => tx.disconnect(from, to));
            } else {
              void coreStep([{ op: 'disconnect', from, to }], 'proto.change.disconnect').catch(
                failed,
              );
            }
          },
          candidates: [...g.nodes.values()].map((n) => ({ id: n.id, kind: n.kind, name: n.name })),
          subtask: (name) => addSubtask(details, name),
          done: (id, name, done) => {
            const status = done ? 'done' : 'todo';
            const params = { name, field: t(locale, 'ins.status') };
            if (g.nodes.has(id)) {
              g.transaction({ key: 'change.attr', params }, (tx) => tx.attr(id, 'status', status));
              return;
            }
            void coreStep(
              [{ op: 'setAttr', id, key: 'status', value: status }],
              'change.attr',
              params,
            ).catch(failed);
          },
          net: netRef.current,
          goPlace: (net) => {
            const id = details.id;
            leaveRef.current();
            void loadRef.current(net).then(() => editor.current?.focusNode(id));
          },
          makePrimary: (net) => {
            const path = pathLabel(details.places.find((p) => p.net === net)?.path ?? []);
            void coreStep([{ op: 'setPrimary', id: details.id, net }], 'ws.change.primary', {
              name: details.name,
              path,
            })
              .then(() => toast('ws.toast.primary', { path }))
              .catch(failed);
          },
          unplace: (net) => {
            const path = pathLabel(details.places.find((p) => p.net === net)?.path ?? []);
            void coreStep([{ op: 'unplace', id: details.id, net }], 'ws.change.unplace', {
              name: details.name,
              path,
            }).catch(failed);
          },
        }
      : null;

  /** Of what would go to the trash one is another's board: it is said, and nothing goes. */
  const keptByOwner = (going: readonly { id: string; kind: NodeKind; name: string }[]) => {
    const theirs = going.find(isAnothers);
    if (theirs) toast('role.anothersBoard', { name: theirs.name });
    return theirs !== undefined;
  };

  /**
   * Asks before a removal that takes more than one sees (06 §12.3): «Удалить
   * везде» of a node placed elsewhere too, or a network that goes to the
   * trash with what is inside. True — the dialog will remove them, or they
   * stay: another's board is its owner's to throw away (05 §16 rule 4).
   */
  askDeleteRef.current = (ids, everywhere) => {
    const now = graph.current;
    if (!now) return false;
    const nodes = ids.flatMap((id) => now.nodes.get(id) ?? []);
    // To the trash: all with «везде», else those placed only here.
    const going = nodes.filter((n) => everywhere || n.places <= 1);
    const placed = everywhere ? nodes.filter((n) => n.places > 1) : [];
    if (keptByOwner(going)) return true;
    if (placed.length === 0 && !going.some((n) => hasCanvas(n.kind))) return false;
    void (async () => {
      await sync.current?.settled();
      const preview =
        going.length > 0
          ? await core.trashPreview(going.map((n) => n.id))
          : { trashed: [], staying: [], wires: 0 };
      const nested = preview.trashed.length > going.length || preview.staying.length > 0;
      if (placed.length === 0 && !nested) {
        editor.current?.removeNodes(ids, everywhere);
        return;
      }
      const details = await Promise.all(placed.map((n) => core.node(n.id)));
      setRemoval({ ids, everywhere, placed: details, preview });
    })().catch(failed);
    return true;
  };

  /** «Вставить» and «Вставить как появление» while nodes wait for them (06 §12.1). */
  const pasteItems = (at: () => { x: number; y: number }): MenuEntry[] =>
    clipped
      ? [
          {
            label: t(locale, 'ctx.paste'),
            hint: 'Ctrl+V',
            onSelect: () => moves.current.paste(false, at()),
          },
          {
            label: t(locale, 'ctx.pasteAppearance'),
            hint: 'Ctrl+Shift+V',
            onSelect: () => moves.current.paste(true, at()),
          },
        ]
      : [];
  /**
   * After a step in 3D (08 §3.4): the view reads the space again and the
   * canvas its network before 2D; a
   * network gone with the step leaves the root on the canvas.
   */
  const afterMapStep = async () => {
    canvasStale.current = true;
    const items = await core.tree();
    setTree(items);
    if (!items.some((i) => i.id === netRef.current)) {
      keepMap.current = true;
      try {
        canvasStale.current = false;
        await loadRef.current(openedRef.current.root);
      } finally {
        keepMap.current = false;
      }
    }
    await space3d.current?.refresh();
  };

  /** A node out of the network it is met in: «Убрать отсюда» or «Удалить везде» (08 §6.7). */
  const mapRemoveNow = async (id: string, net: string, everywhere: boolean, places: number) => {
    await sync.current?.settled();
    const view = await core.view(net);
    const stay = !everywhere && places > 1;
    await coreStep(
      removeOps(id, view, everywhere),
      stay ? 'proto.change.unplace' : 'proto.change.delete',
      { n: 1 },
    );
    toast(stay ? 'proto.toast.unplaced' : 'proto.toast.deleted', { n: 1 });
    await afterMapStep();
  };

  /** Removing in 3D asks first as on the canvas (06 §12.3). */
  const mapRemove = async (id: string, net: string, everywhere: boolean) => {
    await sync.current?.settled();
    const d = await core.node(id);
    const going = everywhere || d.places.length <= 1;
    if (going && keptByOwner([d])) return;
    const placed = everywhere && d.places.length > 1;
    const preview = going ? await core.trashPreview([id]) : { trashed: [], staying: [], wires: 0 };
    const nested = preview.trashed.length > 1 || preview.staying.length > 0;
    if (placed || nested) {
      setRemoval({ ids: [id], everywhere, placed: placed ? [d] : [], preview, map: net });
      return;
    }
    await mapRemoveNow(id, net, everywhere, d.places.length);
  };

  /** A page point in this screen's points, where windows and the name field lie. */
  const screenPoint = (page: { x: number; y: number }) => {
    const el = host.current;
    const r = el?.getBoundingClientRect();
    return {
      x: page.x - (r?.left ?? 0) + (el?.offsetLeft ?? 0),
      y: page.y - (r?.top ?? 0) + (el?.offsetTop ?? 0),
    };
  };

  /**
   * A node's content over the 3D view (08 §6.3, 06 §13): a note or a picture
   * beside it, a board in its window; anything else has none there.
   */
  const openOverMap = (id: string, at: { x: number; y: number; r: number }): boolean => {
    const item = treeRef.current.find((i) => i.id === id);
    const d = docs.current;
    const el = host.current;
    if (!item || !d || !el) return false;
    const r = el.getBoundingClientRect();
    const sx = at.x - r.left;
    const sy = at.y - r.top;
    const side = sx < r.width / 2 ? 'right' : 'left';
    const x = el.offsetLeft + (side === 'right' ? sx + at.r + 24 : sx - at.r - 24);
    const y = el.offsetTop + Math.max(8, Math.min(sy - 120, r.height - 320));
    const place = { side, x, y } as const;
    const float = { mode: 'float', was: 'float' } as const;
    if (item.kind === 'board') {
      openBoard(d, id, float, failed);
      return true;
    }
    if (item.kind === 'note') {
      openNote(d, id, place, float, failed);
      return true;
    }
    const type = item.kind === 'asset' ? assetType(item) : null;
    if (type === null || !viewable(type) || !item.asset) return false;
    const file = { sha: item.asset, mime: item.mime ?? '', url: null, file: null };
    openWindow('viewer', { id, type, ...file, at: place, ...float });
    return true;
  };

  /**
   * A choice of the search window opened in 3D (08 §6.4): the node goes into
   * the target network where autoPlace puts it, wired from the selected
   * node; one step of undo; its figure is chosen.
   */
  const mapChoose = async (c: MenuChoice, m: MapTarget) => {
    await sync.current?.settled();
    const view = await core.view(m.net);
    const from = m.from && view.nodes.some((n) => n.id === m.from) ? m.from : null;
    const inputs = m.from ? [m.from] : [];
    const at = (kind: NodeKind) => placeIn(view.nodes, view.edges, from, kind);
    if (c.t === 'template') {
      const p = at(c.kind);
      const r = await core.copyNode(c.id, { net: m.net, ...p }, inputs, {
        key: 'proto.change.template',
        params: { name: c.name },
      });
      graph.current?.clearHistory();
      setHistory(r.history);
      await afterMapStep();
      space3d.current?.selectId(r.id);
      return;
    }
    if (c.t === 'existing') {
      const name = treeRef.current.find((i) => i.id === c.id)?.name ?? '';
      const wires = inputs
        .filter((f) => f !== c.id)
        .map((f): CoreOp => ({ op: 'connect', from: f, to: c.id }));
      const here = view.nodes.some((n) => n.id === c.id);
      // Another network's node is placed here (05 §5); one here is only wired.
      if (!here) {
        const p = at(c.kind);
        await coreStep([{ op: 'place', id: c.id, net: m.net, ...p }, ...wires], 'ws.change.place', {
          name,
        });
      } else if (wires.length > 0) {
        await coreStep(wires, 'proto.change.connect', { name });
      }
      await afterMapStep();
      space3d.current?.selectId(c.id);
      return;
    }
    if (c.t !== 'create') return;
    const id = newId();
    const p = at(c.kind);
    await coreStep(
      [
        { op: 'createNode', id, kind: c.kind, name: c.name, net: m.net, ...p },
        ...inputs.map((f): CoreOp => ({ op: 'connect', from: f, to: id })),
      ],
      'proto.change.create',
      { name: c.name },
    );
    await afterMapStep();
    space3d.current?.selectId(id);
    // A kind without a name: its name is typed under its figure, as on the canvas (06 §5.2).
    const s = c.rename ? space3d.current?.screenOf(id) : null;
    if (s) {
      const pt = screenPoint({ x: s.x, y: s.y + 24 });
      setName({ id, sx: pt.x, sy: pt.y, name: '', map: m });
    }
  };

  /** Undo and redo in 3D: the core's history (05 §11, 08 §6.4). */
  const mapUndo = async (redo: boolean) => {
    await sync.current?.settled();
    const h = redo ? await core.redo() : await core.undo();
    graph.current?.clearHistory();
    setHistory(h);
    await afterMapStep();
  };

  mapChooseRef.current = (choice, m) => void mapChoose(choice, m).catch(failed);
  /** One who only looks at the workspace (05 §16) is told so; 3D has no lock of its own. */
  const looksOnly = (): boolean => {
    if (onlyLooks) toast('role.viewOnlyToast');
    return onlyLooks;
  };
  mapCalls.current = {
    create: ({ net, from }) => {
      if (looksOnly()) return;
      const path = pathLabel(pathTo(treeRef.current, net));
      const source = from ? (treeRef.current.find((i) => i.id === from)?.name ?? '') : '';
      const target = from
        ? t(locale, 'map.menu.targetFrom', { path, name: source })
        : t(locale, 'map.menu.target', { path });
      setSearching({
        lead: 'create',
        query: '',
        from: from ? [from] : [],
        beside: [],
        seq: searchOpening(),
        map: { net, from, target },
      });
    },
    flag: (ids, flag) => {
      if (looksOnly()) return;
      const items = treeRef.current;
      const on = ids.some((id) => !items.find((i) => i.id === id)?.flags?.includes(flag));
      void coreStep(
        ids.map((id): CoreOp => ({ op: 'setFlag', id, flag, on })),
        `proto.change.flag.${flag}.${on ? 'on' : 'off'}`,
        { n: ids.length },
      )
        .then(() => afterMapStep())
        .catch(failed);
    },
    remove: (id, net, everywhere) => {
      if (!looksOnly()) void mapRemove(id, net, everywhere).catch(failed);
    },
    menu: (x, y, id) => setMapCtx({ x, y, id }),
    undo: (redo) => void mapUndo(redo).catch(failed),
    open: openOverMap,
  };

  /** The right button's menu in 3D (08 §5.4): a node's steps, or the space's. */
  const mapCtxItems = (id: string | null): MenuEntry[] => {
    const map = space3d.current;
    if (!map) return [];
    if (id === null) {
      return [
        ...(onlyLooks
          ? []
          : [{ label: t(locale, 'ctx.create'), hint: 'Tab', onSelect: () => map.act('create') }]),
        { label: t(locale, 'ctx.showAll'), hint: 'H', onSelect: () => map.act('overview') },
      ];
    }
    const item = tree.find((i) => i.id === id);
    if (!item) return [];
    const flags = item.flags ?? [];
    const flag = (f: Flag, hint?: string, separated = false): MenuEntry => ({
      label: t(locale, `flag.${f}` as MessageKey),
      ...(hint ? { hint } : {}),
      separated,
      title: t(locale, `flag.${f}.what` as MessageKey),
      checked: flags.includes(f),
      onSelect: () => map.act(`flag:${f}` as Action3d, id),
    });
    return [
      { label: t(locale, 'ctx.open'), hint: 'Enter', onSelect: () => map.act('open', id) },
      // A press flies to a figure already: only a folder has more than one look (owner 2026-12-22).
      ...(hasCanvas(item.kind)
        ? [
            { label: t(locale, 'map.ctx.into'), hint: 'I', onSelect: () => map.act('into', id) },
            { label: t(locale, 'map.ctx.frame'), hint: 'F', onSelect: () => map.act('frame', id) },
          ]
        : []),
      ...boardWays(item),
      // `E` turns the picture here (☑ Q-08-22): the template's flag is in this menu alone.
      ...(onlyLooks || !item.parent ? [] : [flag('key', 'R', true), flag('template')]),
      ...(onlyLooks || !item.parent
        ? []
        : [
            {
              label: t(locale, 'ctx.delete'),
              hint: 'Del',
              separated: true,
              onSelect: () => map.act('delete', id),
            },
            {
              label: t(locale, 'ctx.deleteEverywhere'),
              hint: 'Shift+Del',
              separated: true,
              onSelect: () => map.act('deleteEverywhere', id),
            },
          ]),
    ];
  };

  /** A node's name: on the canvas, or anywhere in the workspace (a window over 3D). */
  const nameOf = (id: string) =>
    g?.nodes.get(id)?.name ?? tree.find((i) => i.id === id)?.name ?? '';

  // A board copied here from a server is opened as its workspace comes (06 §21.2).
  const { aim, onAimed } = props;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once the board is in the tree
  useEffect(() => {
    if (!aim || !net || !tree.some((i) => i.id === aim)) return;
    onAimed?.();
    void selectLayer(aim, 'float');
  }, [aim, net, tree]);

  /**
   * The right button's menu (06 §5): for a node, a wire, or the bare canvas.
   * One who only looks at the workspace (05 §16) is offered nothing that
   * changes it, and a wire or a dot has no menu for them.
   */
  const ctxItems = (at: MenuTarget): MenuEntry[] => {
    if (!g || !ed) return [];
    if (at.t === 'empty') {
      const r = viewRef.current?.canvas.getBoundingClientRect();
      const sx = (ctx?.x ?? 0) - (r?.left ?? 0);
      const sy = (ctx?.y ?? 0) - (r?.top ?? 0);
      const at = viewRef.current?.camera.toWorld(sx, sy) ?? { x: 0, y: 0 };
      const looks: MenuEntry[] = [
        { label: t(locale, 'ctx.showAll'), hint: 'H', onSelect: () => ed.fitAll() },
        // The second canvas by the mouse too (B6.1, ADR-0015).
        {
          label: t(locale, split ? 'ctx.splitClose' : 'ctx.split'),
          hint: 'Ctrl+\\',
          onSelect: toggleSplit,
        },
      ];
      if (onlyLooks) return looks;
      return [
        { label: t(locale, 'ctx.create'), hint: 'Tab', onSelect: () => ed.createAt(sx, sy) },
        ...looks,
        // What was cut or copied goes where the menu was opened (06 §12.1).
        ...pasteItems(() => at),
        // The network's wire styles (06 §6.2): the one they have is ticked,
        // `Shift+S` stands by the one it turns them to.
        ...WIRE_SHAPES.map(
          (shape, i): MenuEntry => ({
            label: t(locale, `ctx.wires.${shape}` as const),
            ...(shape === ed.nextWireShape ? { hint: 'Shift+S' } : {}),
            checked: shape === g.wireShape,
            radio: true,
            separated: i === 0,
            onSelect: () => ed.setWireShape(shape),
          }),
        ),
        // The background of the network or of the workspace (07 §7.4, ☑ B5).
        {
          label: t(locale, 'ctx.background'),
          separated: true,
          onSelect: () => setBgPick({ x: ctx?.x ?? 0, y: ctx?.y ?? 0 }),
        },
      ];
    }
    if (at.t === 'wire') {
      return [
        { label: t(locale, 'ctx.deleteWire'), hint: 'Del', onSelect: () => ed.deleteSelected() },
      ];
    }
    // A dot's own (06 §6.6): a branch through it, pinning, taking it away.
    if (at.t === 'dot') {
      const dot = g.dots.get(at.id);
      if (!dot) return [];
      return [
        {
          label: t(locale, 'ctx.branch'),
          // A pinned dot no wire goes through has no source to branch from.
          disabled: g.sourceOf(at.id) === null,
          onSelect: () => ed.branchFrom(at.id),
        },
        {
          label: t(locale, dot.pinned ? 'ctx.unpinDot' : 'ctx.pinDot'),
          onSelect: () => ed.switchDotPin(at.id),
        },
        {
          label: t(locale, 'ctx.deleteDot'),
          hint: 'Del',
          separated: true,
          onSelect: () => ed.deleteSelected(),
        },
      ];
    }
    const n = g.nodes.get(at.id);
    if (!n) return [];
    const done = n.attrs.status === 'done';
    const type = n.kind === 'asset' ? assetType(n.attrs) : null;
    const openable =
      ['network', 'project', 'note', 'board'].includes(n.kind) || (type !== null && viewable(type));
    const items: MenuEntry[] = [];
    if (openable) {
      items.push({
        label: t(locale, 'ctx.open'),
        hint: 'Enter',
        onSelect: () => eventsRef.current?.open?.(n.id),
      });
    }
    // A folder's or project's network on the other canvas (B6.1), the way
    // through this one: one node's command, not the selection's.
    if ((n.kind === 'network' || n.kind === 'project') && ed.selected.length <= 1) {
      items.push({
        label: t(locale, openBesideKey()),
        onSelect: () => openBeside(n.id, [...entryRef.current, n.id]),
      });
    }
    // 09 §4.6: its canonical path and a [[link]] to it, to the clipboard.
    const links: MenuEntry[] = treeById.has(n.id)
      ? [
          {
            label: t(locale, 'ctx.copyPath'),
            separated: true,
            onSelect: () => copy(pathText(pathTo(tree, n.id))),
          },
          { label: t(locale, 'ctx.copyLink'), onSelect: () => copy(`[[${n.name}]]`) },
        ]
      : [];
    // One board's way out (06 §21): of several chosen, none is meant.
    const ways = ed.selected.length <= 1 ? boardWays(n) : [];
    if (onlyLooks) return [...items, ...links, ...ways];
    // A board one is no editor of (05 §16 rule 4): its place is the network's,
    // its name and looks are not.
    const looked = isFixed(n);
    if (!looked) {
      items.push({
        label: t(locale, 'ctx.rename'),
        hint: 'F2',
        onSelect: () => ed.rename(n.id),
      });
    }
    // A task's and a project's own entries (ADR-0010).
    if (isTask(n.kind)) {
      items.push(
        {
          label: t(locale, done ? 'ctx.undone' : 'ctx.done'),
          onSelect: () =>
            g.transaction(
              { key: 'change.attr', params: { name: n.name, field: t(locale, 'ins.status') } },
              (tx) => tx.attr(n.id, 'status', done ? 'todo' : 'done'),
            ),
        },
        {
          label: t(locale, 'ctx.addSubtask'),
          onSelect: () =>
            void core
              .node(n.id)
              .then((d) => addSubtask(d, t(locale, 'ins.newSubtask')))
              .catch(failed),
        },
      );
    }
    // «Сделать проектом / задачей / папкой» (05 §4.2): a step of the core's,
    // the network read again so the canvas shows the new kind.
    const makeInto = (kind: 'project' | 'task' | 'network', key: MessageKey): MenuEntry => ({
      label: t(locale, key),
      onSelect: () =>
        void coreStep([{ op: 'setKind', id: n.id, kind }], 'change.kind', {
          name: n.name,
          kind: t(locale, `kind.${kind}` as MessageKey),
        })
          .then(() => loadRef.current())
          .catch(failed),
    });
    if (n.kind === 'task' || n.kind === 'network')
      items.push(makeInto('project', 'ctx.makeProject'));
    if (n.kind === 'project') {
      items.push(makeInto('task', 'ctx.makeTask'), makeInto('network', 'ctx.makeFolder'));
    }
    // The flags of 06 §8, ticked when every node they hit has them.
    const hit = ed.flagTargets(n.id).flatMap((id) => g.nodes.get(id) ?? []);
    const flag = (f: Flag, hint: string, separated = false): MenuEntry => ({
      label: t(locale, `flag.${f}` as MessageKey),
      hint,
      separated,
      checked: hit.every((x) => flagsOf(x).includes(f)),
      // What a flag does, in its tooltip (05 §7; owner 2026-11-15 asked what E is).
      title: t(locale, `flag.${f}.what` as MessageKey),
      onSelect: () => ed.switchFlag(f, ed.flagTargets(n.id)),
    });
    if (!looked) items.push(flag('key', 'R', true), flag('template', 'E'));
    // Moves of 06 §12.1 and the wrap of §13.3, on the selection.
    items.push(
      {
        label: t(locale, 'ctx.cut'),
        hint: 'Ctrl+X',
        separated: true,
        onSelect: () => ed.act('cut'),
      },
      { label: t(locale, 'ctx.copy'), hint: 'Ctrl+C', onSelect: () => ed.act('copy') },
      { label: t(locale, 'ctx.duplicate'), hint: 'Ctrl+D', onSelect: () => ed.act('duplicate') },
      // Beside the node the menu is for, not on it.
      ...pasteItems(() => ({ x: n.x + 160, y: n.y })),
      { label: t(locale, 'ctx.wrap'), hint: 'Shift+C', onSelect: () => ed.act('wrap') },
    );
    if (!looked) {
      items.push(
        // The palette at the menu's corner, for what the flags would take (06 §8).
        {
          label: t(locale, 'ctx.icon'),
          hint: 'Z',
          onSelect: () => {
            setIconPick({ ids: ed.flagTargets(n.id), x: ctx?.x ?? 0, y: ctx?.y ?? 0 });
            void iconPresets().then(setPresets, failed);
            void core.ownIcons().then(setOwnIcons, failed);
          },
        },
        {
          label: t(locale, 'ctx.color'),
          hint: 'C',
          onSelect: () =>
            setColorPick({ ids: ed.flagTargets(n.id), x: ctx?.x ?? 0, y: ctx?.y ?? 0 }),
        },
      );
    }
    // Two nodes chosen and more: the palette's lines of 06 §9.1, by this node.
    if (ed.selected.length > 1) {
      const line = (action: 'alignRow' | 'alignColumn' | 'distributeX' | 'distributeY') => ({
        label: t(locale, `cmd.canvas.${action}` as const),
        onSelect: () => ed.act(action),
      });
      items.push(
        { ...line('alignRow'), separated: true },
        line('alignColumn'),
        line('distributeX'),
        line('distributeY'),
      );
    }
    items.push(...links, ...ways);
    // Two commands, not side by side (06 §12.3): «Убрать отсюда» and «Удалить везде».
    items.push({
      label: t(locale, 'ctx.delete'),
      hint: 'Del',
      separated: true,
      onSelect: () => ed.deleteSelected(),
    });
    if (!isAnothers(n)) {
      items.push({
        label: t(locale, 'ctx.deleteEverywhere'),
        hint: 'Shift+Del',
        separated: true,
        onSelect: () => ed.deleteSelected(true),
      });
    }
    return items;
  };

  // Templates of the whole workspace for the search window (06 §5.2); what this
  // screen has not written yet is in the tree after its next refresh.
  const templates = useMemo(
    () =>
      tree
        .filter((i) => i.flags?.includes('template'))
        .map((i) => ({ id: i.id, name: i.name, kind: i.kind })),
    [tree],
  );
  // The workspace's nodes for the search window (05 §5, ☑ Q-06-26): each by the
  // path of the network it lies in, as `pathLabel` writes it (09 §3.4).
  const space = useMemo((): SmartNode[] => {
    const byId = new Map(tree.map((i) => [i.id, i]));
    /** The names under the root down to a network, `/` between them. */
    const under = new Map<string, string>();
    const below = (net: string): string => {
      const known = under.get(net);
      if (known !== undefined) return known;
      const item = byId.get(net);
      const up = item?.parent ? below(item.parent) : null;
      const names = up === null ? '' : up ? `${up} / ${item?.name ?? ''}` : (item?.name ?? '');
      under.set(net, names);
      return names;
    };
    // The root by its own name.
    const where = (net: string) => below(net) || (byId.get(net)?.name ?? '');
    return tree.flatMap((i) =>
      i.parent
        ? [
            {
              id: i.id,
              name: i.name,
              kind: i.kind,
              where: where(i.parent),
              icon: nodeIcon(i.kind, i),
            },
          ]
        : [],
    );
  }, [tree]);
  /** What the search window looks through: the canvas under it, or in 3D the workspace. */
  const searchAsk = useMemo((): SmartAsk | null => {
    if (!searching) return null;
    const now = view3d === '2d' ? graph.current : null;
    const nodes = new Map(space.map((n) => [n.id, n]));
    // The workspace itself is a node too; on the canvas it is the board, not one.
    const root = now || searching.map ? undefined : tree.find((i) => !i.parent);
    if (root) nodes.set(root.id, { id: root.id, name: root.name, kind: root.kind });
    const ghosts: SmartGhost[] = [];
    for (const n of now?.nodes.values() ?? []) {
      if (n.ghostOf) {
        ghosts.push({ id: n.id, name: n.name, from: now?.nodes.get(n.ghostOf)?.name ?? '' });
      } else {
        // As the canvas has it: its last steps are not in the tree yet.
        const known = nodes.get(n.id) ?? { icon: nodeIcon(n.kind, n.attrs) };
        nodes.set(n.id, { ...known, id: n.id, name: n.name, kind: n.kind, here: true });
      }
    }
    return {
      lead: searching.lead,
      nodes,
      templates,
      ghosts,
      // A node back from the trash is gone to on the canvas.
      trash: now ? (trash ?? []).map((x) => ({ id: x.id, name: x.name, kind: x.kind })) : [],
      commands: true,
      canvas: now !== null,
      context: {
        // In 3D the folder one is in is where one is.
        here: (now ? null : mapFocus) ?? netRef.current,
        visits: visits(openedRef.current.workspace.id),
        now: Date.now(),
      },
      light: searching.map ? null : now ? 'net' : 'space',
    };
  }, [searching, view3d, tree, space, templates, trash, mapFocus]);
  // The nodes visited last (09 §3.4); on the canvas without the one chosen and
  // the network it shows: one is there.
  const searchVisited = useMemo((): readonly SmartNode[] => {
    if (!searchAsk) return [];
    const there = searchAsk.canvas ? [searchAsk.context.here, editor.current?.chosen] : [];
    return Object.entries(searchAsk.context.visits ?? {})
      .sort(([, a], [, b]) => b.at - a.at)
      .flatMap(([id]) => (there.includes(id) ? [] : (searchAsk.nodes.get(id) ?? [])));
  }, [searchAsk]);
  /** In 3D: what lies already in the network a choice goes to (08 §6.4). */
  const searchLying = useMemo((): ReadonlySet<string> => {
    const net = searching?.map?.net;
    if (net === undefined) return new Set();
    return new Set(
      tree.flatMap((i) => (i.parent === net || i.appears?.includes(net) ? [i.id] : [])),
    );
  }, [searching, tree]);
  /** The line under the window's field: what a choice is wired from (06 §5.3), in 3D where it goes too. */
  const searchTarget = (): string | undefined => {
    if (!searching) return undefined;
    if (searching.map) return searching.map.target;
    const ids = searching.from.length > 0 ? searching.from : searching.beside;
    const names = ids.flatMap((id) => g?.nodes.get(id)?.name ?? []);
    return names.length > 0 ? wiredFrom(locale, names) : undefined;
  };
  /** What `Enter`, `Shift+Enter` and `Alt+Enter` do to a node in the search window (09 §3.2). */
  const searchActs = (n: SmartNode): NodeActs => {
    const other = (ids: Iterable<string>) => [...ids].some((id) => id !== n.id);
    const from = searching?.from ?? [];
    // In 3D: wired from the node chosen or placed in its network (08 §6.4), else flown to.
    if (searching?.map) {
      const enter = other(from) ? 'link' : searchLying.has(n.id) ? 'go' : 'place';
      return { enter, shift: null, alt: null };
    }
    if (view3d !== '2d') return { enter: 'go', shift: 'open', alt: null };
    if (other(from) || (searching && searching.beside.length > 0 && !n.here)) {
      return { enter: 'link', shift: 'open', alt: null };
    }
    const alt = other(ed?.selection ?? []) ? 'link' : n.here ? null : 'place';
    return { enter: 'go', shift: 'open', alt };
  };
  /** A row chosen in the search window: the canvas's, the 3D view's, or a command. */
  const pickFound = (row: SmartRow, act: NodeAct) => {
    if (!searching) return;
    const { lead, map } = searching;
    setSearching(null);
    if (lead !== 'create') gecko.current?.react('search-found');
    if (row.t === 'command') {
      ed?.menuCancel();
      focusCanvas();
      row.command.run(commandContext);
      return;
    }
    uncover();
    const choice = choiceOf(row, act);
    if (map) {
      if (choice) mapChooseRef.current(choice, map);
    } else if (view3d !== '2d') {
      if (row.t === 'node') {
        // The node chosen is the visit (09 §2.5).
        visited(openedRef.current.workspace.id, row.node.id);
        if (act === 'open') space3d.current?.act('open', row.node.id);
        else space3d.current?.flyTo(row.node.id);
      }
    } else if (row.t === 'all') {
      ed?.menuCancel();
      ed?.selectNodes([...row.ids]);
    } else if (row.t === 'trash') {
      ed?.menuCancel();
      backToRef.current(row.node.id);
    } else if (row.t === 'node' && act === 'open') {
      // A node opened is gone to first, whatever is selected (☑ Q-06-26).
      ed?.menuCancel();
      goToRef.current(row.node.id, true, row.way);
    } else if (choice) {
      ed?.setOverlayOpen(false);
      ed?.menuChoose(choice);
    }
    focusCanvas();
  };
  /** What the search finds stays bright where one sees it, the rest dims (07 §4.5). */
  const lightFound = (ids: readonly string[] | null) => {
    // Dark again in both views: the one it was lit in may have gone.
    if (!ids || view3d === '2d') viewRef.current?.setLens(ids && new Set(ids));
    if (!ids || view3d !== '2d') space3d.current?.lens(ids);
  };
  const canUndo = Boolean(g?.canUndo || history.undo);
  const canRedo = Boolean(g?.canRedo || history.redo);
  /** What the commands may do here (09 §3.5). */
  const commandContext: CommandContext = {
    view: view3d === '2d' ? '2d' : '3d',
    selected: ed?.selection.size ?? 0,
    current: ed?.chosen ?? null,
    canUndo,
    canRedo,
    canBack: navState.back,
    canForward: navState.forward,
    marks: marks.map((m) => m !== null),
    clip: clipped,
    looks: onlyLooks,
    anothers: !owns,
    act: (action) => editor.current?.act(action),
    toggleSplit,
    walk,
    setMark,
    goMark,
    importReport: reportOf(opened.workspace.id)
      ? () => setImportReport(reportOf(opened.workspace.id) ?? null)
      : undefined,
    mapAct: (action) => space3d.current?.act(action),
    help: () => setHelp(true),
    history: () => setJournal(true),
    trash: trash?.length ?? 0,
    emptyTrash: () => askEmptyTrash(),
    typePath: () => setPathAsk((n) => n + 1),
    nextArea: () => {
      const screen = host.current?.closest('.workspace');
      const to = screen
        ? nextArea(areasOf(screen, pictureNow()), document.activeElement, false)
        : null;
      to?.target.focus();
    },
    // The node the panel shows, else the network on the canvas (09 §4.6).
    copyPath: () => {
      const id = ed?.chosen ?? net?.net;
      if (id && treeById.has(id)) copy(pathText(pathTo(tree, id)));
    },
    copyLink: () => {
      const id = ed?.chosen ?? net?.net;
      const name = id ? treeById.get(id)?.name : undefined;
      if (name !== undefined) copy(`[[${name}]]`);
    },
    app: props.app,
    // At the canvas's middle, as the search window has no cursor to open at.
    background: () => {
      const r = viewRef.current?.canvas.getBoundingClientRect();
      setBgPick({
        x: (r?.left ?? 0) + (r?.width ?? 0) / 3,
        y: (r?.top ?? 0) + (r?.height ?? 0) / 3,
      });
    },
  };
  const lastStep = canUndo
    ? t(locale, 'proto.lastStep', { label: label(g?.canUndo ? g.undoLabel : history.undo) })
    : label(null);
  const path = net?.path ?? [];
  // The network's background on the canvas (07 §7.4): its own, else the
  // workspace's, else «Туман» — made once per source and parameters.
  const shownBackground = groundOf(net);
  const shownKey = pictureKey(shownBackground, readable);
  const shownDots = backgroundDots(shownBackground);
  dotsRef.current = shownDots;
  // The active canvas's ground; the other's is painted as it reads its
  // network (ADR-0015). A picture it shows already is not made again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: by its picture's key and dots: a new object of the same background draws nothing new
  useEffect(() => {
    paintGround(activePane(panes.current), shownBackground, readable, assetOf);
  }, [shownKey, shownDots]);
  // The entry path with the tree's names (05 §9.3); in 3D, the way
  // to the cluster in focus (08 §5.1).
  const barPath: NamedPath = useMemo(() => {
    if (!net) return [];
    if (view3d === '3d') return pathTo(tree, mapFocus ?? net.net);
    if (entry.at(-1) !== net.net) return net.path;
    return entry.map(
      (id) => [id, treeById.get(id)?.name ?? (id === net.net ? net.name : '')] as const,
    );
  }, [net, view3d, tree, mapFocus, entry, treeById]);
  // The canvas beside the active one (ADR-0015): its way in names, under its corner.
  const beside = split
    ? split.active === 'first'
      ? panes.current.second
      : panes.current.first
    : null;
  // As the path bar: none at the root, which the tab names.
  const besideLabel =
    beside && beside.entry.length >= 2
      ? pathLabel(beside.entry.map((id) => [id, treeById.get(id)?.name ?? ''] as const))
      : null;
  /** What a typed path names, from the entry path (09 §4.4): the path field and the search windows. */
  const resolvePath = useCallback(
    (text: string) =>
      core.resolve(
        text,
        barPath.map(([id]) => id),
      ),
    [core, barPath],
  );
  // The canonical path, grey under the entry path when it is another (06 §10.2).
  const barCanonical = useMemo(() => {
    const canonical = net && view3d !== '3d' ? pathTo(tree, net.net) : [];
    const differs = !samePath(
      canonical.map(([id]) => id),
      barPath.map(([id]) => id),
    );
    return canonical.length > 0 && differs ? canonical : undefined;
  }, [net, view3d, tree, barPath]);
  const { onUndoState } = props;
  useEffect(
    () =>
      onUndoState({
        canUndo,
        canRedo,
        step: lastStep,
        map: view3d !== '2d',
        canBack: navState.back,
        canForward: navState.forward,
      }),
    [onUndoState, canUndo, canRedo, lastStep, view3d, navState],
  );

  return (
    <div
      className="proto workspace"
      data-net={net?.net ?? ''}
      data-depth={path.length}
      data-nodes={[...(g?.nodes.values() ?? [])].filter((n) => !n.ghostOf).length}
      data-wires={g?.edges().length ?? 0}
      data-view={view3d}
      data-panel={details ? 'open' : 'closed'}
      data-front={front ?? undefined}
      data-minimap={minimap ? 'open' : 'closed'}
      data-background={shownBackground?.source ?? 'preset:fog'}
      data-split={split ? 'on' : 'off'}
      data-active={split?.active ?? 'first'}
      style={
        {
          '--layers-w': `${layersCh}ch`,
          '--panel-w': `${panelCh}ch`,
          ...(split ? { '--split': split.at } : {}),
        } as CSSProperties
      }
    >
      <div className="ws-panel-probe" aria-hidden="true" />
      <input
        ref={ghostInput}
        className="sr-only"
        type="file"
        tabIndex={-1}
        aria-label={t(locale, 'ins.pickFile')}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          const then = ghostPicked.current;
          ghostPicked.current = null;
          e.currentTarget.value = '';
          if (file && then) then(file);
        }}
      />
      <div
        ref={host}
        className={split?.active === 'first' ? 'proto-canvas is-active' : 'proto-canvas'}
        data-pane="first"
        role="application"
        aria-label={panes.current.first.info?.name ?? ''}
        // A press or the wheel on a canvas makes it the active one (ADR-0015).
        onPointerDownCapture={() => activate('first')}
        onWheelCapture={() => activate('first')}
        onDragOver={dragOver}
        onDrop={(e) => dropOn('first', e)}
      />
      {split ? (
        <>
          <div
            ref={host2}
            className={split.active === 'second' ? 'proto-canvas is-active' : 'proto-canvas'}
            data-pane="second"
            role="application"
            aria-label={panes.current.second?.info?.name ?? ''}
            onPointerDownCapture={() => activate('second')}
            onWheelCapture={() => activate('second')}
            onDragOver={dragOver}
            onDrop={(e) => dropOn('second', e)}
          />
          <SplitBar
            label={t(locale, 'split.bar')}
            hint={t(locale, 'split.barHint')}
            at={split.at}
            onMove={(at) => setSplit((s) => (s ? { ...s, at } : s))}
          />
          {besideLabel ? (
            <button
              type="button"
              className="ws-path-beside"
              data-pane={split.active === 'first' ? 'second' : 'first'}
              aria-label={`${besideLabel} · ${t(locale, 'split.beside')}`}
              onClick={() => {
                activate(split.active === 'first' ? 'second' : 'first');
                focusCanvas();
              }}
            >
              <span className="ws-path-beside-text" title={besideLabel}>
                {besideLabel}
              </span>
            </button>
          ) : null}
        </>
      ) : null}
      {net ? (
        <Layers
          locale={locale}
          edge={panelEdge('layers')}
          items={tree}
          current={view3d === '3d' ? (mapFocus ?? net.net) : net.net}
          selected={
            new Set(view3d === '3d' ? (mapChosen ? [mapChosen] : []) : (ed?.selection ?? []))
          }
          trash={trash ?? []}
          onSelect={(id) => void selectLayer(id)}
          onOpen={(id, as) => void selectLayer(id, as)}
          beside={{
            label: openBesideKey(),
            open: (id) =>
              openBeside(
                id,
                pathTo(tree, id).map(([pid]) => pid),
              ),
          }}
          onSearch={() => openSearch()}
          onRename={renameNode}
          onColor={(id, x, y) =>
            setColorPick({
              ids: [id],
              x,
              y,
              back:
                document.querySelector<HTMLElement>(`[data-layer="${id}"] .layer-name`) ??
                undefined,
            })
          }
          onFixed={() => toast('role.viewOnlyToast')}
          onRestore={(item) => void restore(item)}
          onEmptyTrash={() =>
            askEmptyTrash(document.querySelector<HTMLElement>('.layers-trash-empty') ?? undefined)
          }
          more={boardWays}
          onMove={(ids, to) => moves.current.layers(ids, to)}
          placeable={(to, ids) => placeableRef.current(to, ids)}
        />
      ) : null}
      {net && (view3d === '2d' || view3d === '3d') ? (
        <PathBar
          locale={locale}
          path={barPath}
          canonical={barCanonical}
          appearance={barPath.map(
            ([id], i) => i > 0 && appearsIn(treeById.get(id), barPath[i - 1]?.[0] ?? ''),
          )}
          kindOf={(id) => treeById.get(id)?.kind ?? 'network'}
          canonicalOf={(id) => pathTo(tree, id)}
          childrenOf={childrenOf}
          alsoIn={(id, way) => alsoIn(treeById, id, way, (n) => pathTo(tree, n))}
          hasChildren={(id) => (nets.get(id)?.length ?? 0) > 0}
          search={searchClient()}
          panel={details !== null}
          onGo={(way) => {
            const id = way.at(-1);
            if (!id) return;
            leaveRef.current();
            if (view3d === '3d') space3d.current?.goPlace(id);
            else void loadRef.current(id, way);
          }}
          resolve={resolvePath}
          onHit={(hit) => goHit(hit, 'into')}
          onCopy={copy}
          marks={marks.map((m) => (m ? (treeById.get(m.net)?.name ?? '') : null))}
          onMark={goMark}
          onClearMark={clearMark}
          editAsked={pathAsk}
          pane={split?.active}
        />
      ) : null}
      <div ref={geckoHost} className="ws-gecko" data-panel={details ? 'open' : 'closed'}>
        <GeckoCompanion
          ref={gecko}
          scale={1.5}
          paused={covered}
          // A dweller of the canvas: away while the 3D view is shown.
          hidden={view3d !== '2d'}
          onLaunch={() => openSearch()}
          label={t(locale, 'gecko.label')}
          hint={t(locale, 'gecko.hint')}
        />
      </div>
      {/* In 3D the card of what is chosen there stands in the panel's place. */}
      {details && actions && view3d !== '3d' ? (
        <Inspector
          // Siblings keyed by a node's id alone would collide: the panel and
          // the window of one node are both here.
          key={`panel:${details.id}:${reread}`}
          locale={locale}
          node={details}
          people={people}
          actions={actions}
          focusList={listFocus === details.id}
          focusPlaces={placesFocus === details.id}
          noteOpen={note?.id === details.id}
          viewerOpen={viewer?.id === details.id}
          when={reading(props.prefs)}
          onListFocused={() => setListFocus(null)}
          onPlacesFocused={() => setPlacesFocus(null)}
          edge={panelEdge('panel')}
        />
      ) : null}
      {ctx ? (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          label={t(locale, 'ctx.label')}
          items={ctxItems(ctx.at)}
          // The bare canvas's menu says «Второй холст» or «Закрыть второй
          // холст»: one width for both and both languages (B6.1).
          width={ctx.at.t === 'empty' ? EMPTY_MENU_CH : undefined}
          onClose={() => {
            setCtx(null);
            viewRef.current?.canvas.focus();
          }}
        />
      ) : null}
      {cursorNote ? (
        <div
          ref={noteEl}
          className="ws-cursor-note"
          role="status"
          style={{ left: cursorNote.x, top: cursorNote.y }}
        >
          <Glyph name="forbid" />
          <span>{t(locale, cursorNote.key as MessageKey)}</span>
        </div>
      ) : gestureHint && view3d === '2d' && props.prefs.hints === 'show' ? (
        <div
          ref={hintEl}
          className="ws-cursor-note"
          data-kind="hint"
          role="status"
          style={{ left: pointer.current.x, top: pointer.current.y }}
        >
          <span>{t(locale, gestureHint)}</span>
        </div>
      ) : null}
      {view3d !== '2d' && space3d.current ? (
        <Space3dChrome
          view={space3d.current}
          locale={locale}
          date={reading(props.prefs).date}
          itemOf={(id) => treeById.get(id)}
          person={(id) => people.find((p) => p.id === id)?.name}
          details={(id) => core.node(id)}
          about={async (item) => {
            const doc = item.kind === 'board' ? null : await docs.current?.doc(item.id);
            return doc ? aboutOf(item.kind, doc) : null;
          }}
        />
      ) : null}
      {mapCtx && view3d === '3d' ? (
        <ContextMenu
          x={mapCtx.x}
          y={mapCtx.y}
          label={t(locale, 'ctx.label')}
          items={mapCtxItems(mapCtx.id)}
          onClose={() => setMapCtx(null)}
        />
      ) : null}
      <ul className="toasts" aria-live="polite">
        {toasts.map((x) => (
          <li key={x.id} className="toast">
            <span title={t(locale, x.key as MessageKey, x.params ?? {})}>
              {t(locale, x.key as MessageKey, x.params ?? {})}
            </span>
            {x.action ? (
              <button
                type="button"
                onClick={() => {
                  x.action?.run();
                  setToasts((ts) => ts.filter((y) => y.id !== x.id));
                }}
              >
                {t(locale, x.action.label)}
              </button>
            ) : x.undo ? (
              <button
                type="button"
                onClick={() => {
                  ed?.undo();
                  setToasts((ts) => ts.filter((y) => y.id !== x.id));
                }}
              >
                {t(locale, 'proto.undo')}
              </button>
            ) : null}
          </li>
        ))}
        {importing ? (
          <ImportStatus
            locale={locale}
            progress={importing}
            onCancel={() => void jobOf(opened.workspace.id)?.cancel()}
          />
        ) : null}
      </ul>
      {external && view3d === '2d' ? (
        <ExternalList
          locale={locale}
          name={g?.nodes.get(external.id)?.name ?? ''}
          wires={external.wires}
          cycle={external.cycle}
          x={external.x}
          y={external.y}
          flipX={external.flipX}
          bounds={seenBounds()}
          onGo={(id) => {
            setExternal(null);
            focusCanvas();
            void goNode(id, false);
          }}
          onShow={
            onlyLooks
              ? undefined
              : (ends) => {
                  setExternal(null);
                  focusCanvas();
                  showHere(external.id, ends);
                }
          }
          onClose={() => {
            setExternal(null);
            focusCanvas();
          }}
        />
      ) : null}
      {interrupted !== null ? (
        <InterruptedDialog locale={locale} name={interrupted} onSettle={settle} />
      ) : null}
      {importReport ? (
        <ImportReportWindow
          locale={locale}
          report={importReport}
          actions={reportActions}
          onFailed={failed}
          done={fixed}
          onDone={(i) => {
            fixLine(opened.workspace.id, i);
            setFixed(new Set(fixedLines(opened.workspace.id)));
          }}
          onGo={(id) => {
            setImportReport(null);
            focusCanvas();
            void goNode(id, false);
          }}
          onClose={() => {
            setImportReport(null);
            focusCanvas();
          }}
        />
      ) : null}
      {removal ? (
        <DeleteDialog
          locale={locale}
          everywhere={removal.everywhere}
          placed={removal.placed}
          preview={removal.preview}
          chosen={removal.ids.length}
          onConfirm={(everywhere) => {
            setRemoval(null);
            focusCanvas();
            const [id] = removal.ids;
            if (removal.map !== undefined && id !== undefined) {
              const places = removal.placed[0]?.places.length ?? 1;
              void mapRemoveNow(id, removal.map, everywhere, places).catch(failed);
              return;
            }
            editor.current?.removeNodes(removal.ids, everywhere);
          }}
          onCancel={() => {
            setRemoval(null);
            focusCanvas();
          }}
        />
      ) : null}
      {emptying ? (
        <EmptyTrashDialog
          locale={locale}
          count={emptying.count}
          onConfirm={() => void emptyTrash()}
          onCancel={() => {
            setEmptying(null);
            if (emptying.back?.isConnected) emptying.back.focus();
            else focusCanvas();
          }}
        />
      ) : null}
      {sending && transfer ? (
        <SendBoardWindow
          locale={locale}
          desk={transfer.desk}
          servers={sending.servers}
          from={`${opened.workspace.id}/${sending.id}`}
          name={sending.name}
          facts={sending.facts}
          pack={() => packBoard(sending.id)}
          onSent={(at, how) => void boardSent(sending, at, how).catch(failed)}
          onClose={() => setSending(null)}
        />
      ) : null}
      {iconPick ? (
        <IconPalette
          locale={locale}
          presets={presets}
          own={ownIcons}
          ownMask={ownMaskUrl}
          current={g?.nodes.get(iconPick.ids[0] ?? '')?.attrs.icon ?? null}
          kindIcon={(() => {
            const n = g?.nodes.get(iconPick.ids[0] ?? '');
            return n ? (net?.kind_icons?.[n.kind] ?? null) : null;
          })()}
          kind={(() => {
            const n = g?.nodes.get(iconPick.ids[0] ?? '');
            if (!n) return 'note';
            // What «Значок вида» gives back: the icon without the one chosen by hand.
            const { icon: _chosen, ...rest } = n.attrs;
            return nodeIcon(n.kind, rest);
          })()}
          x={iconPick.x}
          y={iconPick.y}
          bounds={seenBounds()}
          search={searchClient()}
          size={g?.nodes.get(iconPick.ids[0] ?? '')?.size ?? null}
          onPick={(icon, forKind) => {
            setIconPick(null);
            if (forKind) setKindIcon(iconPick.ids, icon);
            else setIcon(iconPick.ids, icon);
            focusCanvas();
          }}
          onOwn={(file) => {
            const ids = iconPick.ids;
            setIconPick(null);
            focusCanvas();
            const current = g?.nodes.get(ids[0] ?? '')?.attrs.icon ?? null;
            if (file) void ownFromFile(ids, file, parseOwnIcon(current)?.style ?? DEFAULT_STYLE);
            else if (current) ownRestyle(ids, current);
          }}
          onEmoji={(emoji) => {
            const ids = iconPick.ids;
            setIconPick(null);
            focusCanvas();
            ownFromEmoji(ids, emoji);
          }}
          onSize={(size) => {
            setIconPick(null);
            setSize(iconPick.ids, size);
            focusCanvas();
          }}
          onClose={() => {
            setIconPick(null);
            focusCanvas();
          }}
        />
      ) : null}
      {(() => {
        const n = info ? g?.nodes.get(info.id) : undefined;
        if (!info || !n) return null;
        return (
          <InfoCard
            item={{ id: n.id, name: n.name, kind: n.kind }}
            details={infoDetails?.id === n.id ? infoDetails : null}
            words={{ locale, date: reading(props.prefs).date }}
            person={(id) => people.find((p) => p.id === id)?.name}
            keys={tree
              .filter((i) => i.parent === n.id && i.flags?.includes('key'))
              .slice(0, 5)
              .map((i) => i.name)}
            x={info.x}
            y={info.y}
            flipX={info.flipX}
            bounds={seenBounds()}
            kept={info.kept}
            onClose={() => {
              setInfo(null);
              focusCanvas();
            }}
          />
        );
      })()}
      {journal ? (
        <HistoryWindow
          locale={locale}
          load={journalPage}
          date={reading(props.prefs).date}
          clock={reading(props.prefs).clock}
          onShow={async (id) => {
            const [first] = await core.changesetNodes(id);
            if (!first) return false;
            setJournal(false);
            focusCanvas();
            await goNode(first, false);
            return true;
          }}
          onRevert={revertChangeset}
          writers={writers}
          onClose={() => {
            setJournal(false);
            focusCanvas();
          }}
        />
      ) : null}
      {help ? (
        <HelpWindow
          locale={locale}
          onClose={() => {
            setHelp(false);
            focusCanvas();
          }}
        />
      ) : null}
      {bgPick && net ? (
        <BackgroundPalette
          locale={locale}
          of={
            net.net === opened.root
              ? 'root'
              : treeById.get(net.net)?.kind === 'project'
                ? 'project'
                : 'folder'
          }
          own={net.background ?? null}
          workspace={(net.net === opened.root ? net.background : net.workspace_background) ?? null}
          asset={assetOf}
          x={bgPick.x}
          y={bgPick.y}
          bounds={seenBounds()}
          onPick={(scope, background) => {
            setBgPick(null);
            focusCanvas();
            void setBackground(net, scope, background);
          }}
          onPicture={(scope, file, dots) => {
            setBgPick(null);
            focusCanvas();
            void file
              .arrayBuffer()
              .then((b) => core.putAsset(new Uint8Array(b)))
              .then((sha) => setBackground(net, scope, pictureBackground(sha, dots)))
              .catch(failed);
          }}
          onClose={() => {
            setBgPick(null);
            focusCanvas();
          }}
        />
      ) : null}
      {ownPick ? (
        <OwnIconDialog
          key={ownPick.picture.seq}
          locale={locale}
          picture={ownPick.picture}
          style={ownPick.style}
          onDone={(style, baked, forKind) => {
            const pick = ownPick;
            setOwnPick(null);
            focusCanvas();
            const { original } = pick;
            // The eraser's work is a picture of its own; untouched, the original goes.
            const stored = baked
              ? encodePng(baked).then((bytes) => core.putAsset(bytes))
              : 'file' in original
                ? original.file.arrayBuffer().then((b) => core.putAsset(new Uint8Array(b)))
                : Promise.resolve(original.sha);
            void stored
              .then((sha) => {
                const ref = ownIconRef(sha, style);
                if (forKind) setKindIcon(pick.ids, ref);
                else setIcon(pick.ids, ref);
              })
              .catch(failed);
          }}
          onAnother={(file, style) => void ownFromFile(ownPick.ids, file, style)}
          onCancel={() => {
            setOwnPick(null);
            focusCanvas();
          }}
        />
      ) : null}
      {colorPick ? (
        <ColorPalette
          locale={locale}
          current={
            g?.nodes.get(colorPick.ids[0] ?? '')?.color ??
            tree.find((i) => i.id === colorPick.ids[0])?.color ??
            null
          }
          x={colorPick.x}
          y={colorPick.y}
          bounds={seenBounds()}
          onPick={(color) => {
            setColorPick(null);
            setColor(colorPick.ids, color);
            if (colorPick.back?.isConnected) colorPick.back.focus();
            else focusCanvas();
          }}
          onClose={() => {
            setColorPick(null);
            if (colorPick.back?.isConnected) colorPick.back.focus();
            else focusCanvas();
          }}
        />
      ) : null}
      {searching && searchAsk ? (
        <SearchWindow
          key={searching.seq}
          locale={locale}
          engine={searchClient()}
          ask={searchAsk}
          visited={searchVisited}
          initial={searching.query}
          named={searching.named}
          target={searchTarget()}
          context={commandContext}
          acts={searchActs}
          // In 3D only where the view said a node goes (08 §6.4).
          creates={!onlyLooks && (view3d === '2d' || searching.map !== undefined)}
          resolve={searching.map ? undefined : resolvePath}
          tree={tree}
          onPick={pickFound}
          onHelp={() => {
            setSearching(null);
            ed?.menuCancel();
            setHelp(true);
          }}
          onLight={lightFound}
          onThinking={() => gecko.current?.react('search-thinking')}
          onEmpty={() => gecko.current?.react('search-empty')}
          onClose={(back) => {
            setSearching(null);
            ed?.menuCancel();
            if (back) back.focus();
            else focusCanvas();
          }}
        />
      ) : null}
      {board ? (
        <WindowGuard
          key={`board:${board.id}`}
          locale={locale}
          kind="board"
          title={nameOf(board.id)}
          onClose={() => closeWindow('board')}
        >
          <BoardWindow
            locale={locale}
            frameKey={`board:${board.id}`}
            name={nameOf(board.id)}
            doc={board.doc}
            takePaste={() => {
              const p = boardPaste.current;
              if (p?.id !== board.id) return [];
              boardPaste.current = null;
              return p.pastes;
            }}
            ids={{ workspace: opened.workspace.id, board: board.id }}
            mode={board.mode}
            dock={dock}
            onMode={(step) => setWindowMode('board', step)}
            onLocate={() => locateWindow('board', board.id)}
            onDock={dockWidth}
            onPictureLink={pictureLink}
            onNotTaken={() => toast('board.notTaken')}
            onChange={() => undefined}
            onFocus={setBoardFocus}
            onEscape={() => escapeWindow('board')}
            onSend={transfer && !scope ? () => void askSend(board.id).catch(failed) : undefined}
            onReady={(handle) => {
              // For e2e: the scene of the open board.
              const hook = (window as unknown as { __strataWs?: Record<string, unknown> })
                .__strataWs;
              if (hook) hook.board = handle;
            }}
            onClose={() => closeWindow('board')}
          />
        </WindowGuard>
      ) : null}
      {viewer ? (
        <WindowGuard
          key={`viewer:${viewer.id}`}
          locale={locale}
          kind="asset"
          title={nameOf(viewer.id)}
          onClose={() => closeWindow('viewer')}
        >
          <AssetWindow
            locale={locale}
            frameKey={`viewer:${viewer.id}`}
            name={nameOf(viewer.id)}
            type={viewer.type}
            url={viewer.url}
            file={viewer.file}
            at={viewer.at}
            mode={viewer.mode}
            dock={dock}
            panel={details !== null}
            onMode={(step) => setWindowMode('viewer', step)}
            onLocate={() => locateWindow('viewer', viewer.id)}
            onDock={dockWidth}
            onFocus={setViewerFocus}
            onEscape={() => escapeWindow('viewer')}
            onClose={() => closeWindow('viewer')}
          />
        </WindowGuard>
      ) : null}
      {note ? (
        <WindowGuard
          key={`note:${note.id}`}
          locale={locale}
          kind="note"
          title={nameOf(note.id)}
          onClose={() => closeWindow('note')}
        >
          <NoteWindow
            locale={locale}
            frameKey={`note:${note.id}`}
            name={nameOf(note.id)}
            doc={note.doc}
            takePaste={() => {
              const p = notePaste.current;
              if (p?.id !== note.id) return undefined;
              notePaste.current = null;
              return p.text || undefined;
            }}
            embeds={resolverFor(note.id)}
            at={note.at}
            mode={note.mode}
            dock={dock}
            panel={details !== null}
            onMode={(step) => setWindowMode('note', step)}
            onLocate={() => locateWindow('note', note.id)}
            onDock={dockWidth}
            onChange={() => resolvers.current.get(note.id)?.edited()}
            onEscape={() => escapeWindow('note')}
            onClose={() => closeWindow('note')}
          />
        </WindowGuard>
      ) : null}
      {name ? (
        <NameInput
          locale={locale}
          x={name.sx}
          y={name.sy}
          initial={name.name}
          onCommit={(text) => {
            setName(null);
            const w = naming.current;
            naming.current = null;
            focusCanvas();
            if (name.map) {
              void coreStep([{ op: 'rename', id: name.id, name: text }], 'proto.change.rename', {
                name: text,
              })
                .then(() => afterMapStep())
                .catch(failed);
              return;
            }
            // A wrapped folder's name goes into the wrap's step (06 §13.3).
            if (w?.id === name.id && text.trim()) {
              ed?.nameCancel();
              moves.current.named(w.id, w.n, text.trim());
              return;
            }
            ed?.nameCommit(text);
          }}
          onCancel={() => {
            setName(null);
            naming.current = null;
            focusCanvas();
            // A node just made on the map without a name is not made (06 §5.5).
            if (name.map) {
              void (async () => {
                await sync.current?.settled();
                setHistory(await core.cancel());
                await afterMapStep();
              })().catch(failed);
              return;
            }
            ed?.nameCancel();
          }}
          onMenu={(text) => {
            const m = name.map;
            if (!m) {
              ed?.nameToMenu(text);
              return;
            }
            // `Tab` in the field: the search window again with the text as its query.
            setName(null);
            void (async () => {
              await sync.current?.settled();
              setHistory(await core.cancel());
              await afterMapStep();
              setSearching({
                lead: 'create',
                query: text,
                from: m.from ? [m.from] : [],
                beside: [],
                seq: searchOpening(),
                map: m,
              });
            })().catch(failed);
          }}
        />
      ) : null}
    </div>
  );
}
