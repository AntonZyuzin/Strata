import {
  type AttrKey,
  type ChangeLabel,
  canInsert,
  type Dot,
  downstream,
  extract,
  type Flag,
  fileGhost,
  flagsOf,
  type Graph,
  type GraphNode,
  ghostSpot,
  hasCanvas,
  insertIntoWire,
  type NodeKind,
  newId,
  newNode,
  shake,
  switchFlag,
  type Tx,
  type WireShape,
} from '@strata/backend';
import { fog } from '@strata/design-tokens';
import RBush from 'rbush';
import {
  alignTo,
  distribute,
  GRID_STEP,
  inSight,
  lockAxis,
  SNAP_PX,
  type SnapMode,
  snapToGrid,
  snapToNodes,
} from './align';
import { Camera } from './camera';
import { chainWires, touchAt } from './chain';
import { controls, pointAt, type WireEnds } from './curve';
import type { RimTarget } from './decor';
import { takenByFocus } from './focus';
import { HEX_IN, hexCorners, hexDist, rimAt } from './hex';
import { radiusOf } from './looks';
import { Minimap } from './minimap';
import { boundsOn, closestOn, crossingOn, type Places, wirePieces } from './route';
import { SHAKE_SWING_PX, ShakeDetector } from './shake';
import {
  arrowStep,
  branchOf,
  chosenCurrent,
  currentAmong,
  type Dir,
  nearestTo,
  pageStep,
  wiredStep,
  wireStep,
  wiresFrom,
} from './traverse';
import { type CanvasView, NORMAL_WIRE } from './view';
import type { WireStyle } from './wires';

/**
 * Input layer and gestures of the canvas (06 §1–§6, 15 §4.1 rule 5): pointer,
 * wheel and keys go through our hit test, not Pixi's event system. Each
 * gesture is one changeset and one undo step (06 §1.2). The Chrome (the search,
 * name input, toasts, hints) is React; the editor asks for it through events.
 */

/** 06 §1.3 */
const DRAG_PX = 4;
const MIN_HIT_PX = 12; // a 24 × 24 target at least (07 §4.10, NFR-99)
const WIRE_HIT_PX = 6;
/** Screen px around a dot on a wire that pick it (06 §6.6): its drawn 4u and a margin. */
const DOT_HIT_PX = 8;
const DROP_PX = 6;
const DROP_HOLD_MS = 200;
/** A drag resting on the bubble of a folder or project this long goes inside (06 §12.1). */
const INTO_HOLD_MS = 500;
const DOUBLE_CLICK_MS = 400;
/** Keys that do not end a double click: held for a click with them. */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']);
/** No click before: the next one is not the second of a double click. */
const NO_CLICK = { time: Number.NEGATIVE_INFINITY, sx: 0, sy: 0 };
const PORT_RING = (rs: number) => Math.max(8, 0.25 * rs);
/** 06 §6.4: neighbours downstream shift by 2·r(X) + 24 along A → B. */
const INSERT_GAP = 24;
/** autoPlace (06 §5.4) for a top-down network. */
const PLACE_DOWN = 110;
/** A spot taken by a node about to come, world units. */
type Spot = { x: number; y: number; r: number };
const PLACE_GAP = 16;
/** Scissors (06 §6.7): a stroke point every 3 px; dashes of the stroke, px, and of a crossed wire, u (07 §5). */
const CUT_STEP_PX = 3;
const STROKE_DASH = 4;
const CUT_DASH = 4;
/** Mod of the gestures (06 §17): Cmd on macOS, Ctrl elsewhere. */
const MAC = /Mac/.test(navigator.platform);
/** `Shift+S` goes through the styles of 06 §6.2 in the order of its table. */
export const WIRE_SHAPES: readonly WireShape[] = ['straight', 'bezier', 'kinetic'];

const PAPER = 0xf2efe6;
const INK = 0x0b0c0e;
const ATTENTION = Number.parseInt(fog.scene.attention.slice(1), 16);
/** The one accent (07 §2.2): a bubble that will take the drop. */
const ACCENT = Number.parseInt(fog.scene.accent.slice(1), 16);
const ACTIVE_WIRE: WireStyle = { color: PAPER, alpha: 1, width: 2, dot: false };
const RUNNING_WIRE: WireStyle = { ...ACTIVE_WIRE, dot: true };
const CANDIDATE_WIRE: WireStyle = { color: ATTENTION, alpha: 1, width: 2.5, dot: false };
/** Crossed by the scissors: dashed, not red — red is only for overdue (06 §6.7). */
const CUT_WIRE: WireStyle = {
  color: PAPER,
  alpha: 1,
  width: 2,
  dot: false,
  dash: CUT_DASH,
  serifs: true,
};
/** To a ghost (07 §5): dashed 4u / 4u at 50 % (05 §8.5). */
const GHOST_WIRE: WireStyle = {
  color: PAPER,
  alpha: fog.scene.ghostAlpha,
  width: fog.scene.edgeWidth,
  dot: false,
  dash: 4,
};
/**
 * How strongly a wire's style stands out: a piece wires share through a dot
 * (05 §9.2) is drawn in the strongest of theirs. The rest — 0.
 */
const WIRE_RANK = new Map<WireStyle, number>([
  [CUT_WIRE, 5],
  [CANDIDATE_WIRE, 4],
  [RUNNING_WIRE, 3],
  [ACTIVE_WIRE, 2],
  [GHOST_WIRE, 1],
]);

export type WheelMode = 'mouse' | 'trackpad';

/**
 * What a drop on a folder's or project's bubble does (06 §12.1): `move` —
 * «Перенести» inside; `copy` (`Alt`) — the copies inside; `appear`
 * (`Alt+Ctrl+Shift`) — appearances there.
 */
export type DropHow = 'move' | 'copy' | 'appear';

/** What a network may take (05 §5 rules 3–4): it may not hold `cycle`; `here` lie in it already. */
export interface Placeable {
  cycle: readonly string[];
  here: readonly string[];
}

/** What the cursor is over; the status bar shows a hint for it (06 §2.1). */
export type HintKey =
  | 'proto.hint.empty'
  | 'proto.hint.node'
  | 'proto.hint.port'
  | 'proto.hint.wire'
  | 'proto.hint.dot'
  | 'proto.hint.drag'
  | 'proto.hint.dragInsert'
  | 'proto.hint.wireDrag'
  | 'proto.hint.wireDot'
  | 'proto.hint.marquee'
  | 'proto.hint.cut'
  | 'proto.hint.chain'
  | 'proto.hint.ghost'
  | 'proto.hint.ghostFile';

/** Where a node's content opens (06 §2.2): beside it, docked right, over the canvas. */
export type OpenAs = 'float' | 'pinned' | 'full';

/**
 * What the key that opened the search window asked for (09 §3.1): its rows
 * go first — a node to go to, a command to run, a node to make.
 */
export type SearchLead = 'nodes' | 'commands' | 'create';

export interface EditorEvents {
  /**
   * Open the search window (09 §3); `query` pre-fills it (06 §5.5), `lead` —
   * what goes first in it. `from` — the nodes one chosen there is wired
   * from: the selection's, the wire's in hand; `beside` — a sibling's
   * parents (`Shift+Tab`): a new node and another network's are wired from
   * them, one on this canvas is gone to. `named` — the window offers the
   * kinds for a node of this name: a ghost clicked with Shift (06 §14).
   */
  search(e: {
    lead: SearchLead;
    query: string;
    from: readonly string[];
    beside: readonly string[];
    named?: string;
  }): void;
  /**
   * A click on a ghost named like a file (13 §2.5, 06 §14): node `from`
   * embeds or links `name`, which the space has no asset for. The Chrome
   * offers a file of `accept` — in this very click, as WebKit opens a
   * picker only in a gesture — and the file picked becomes the asset in the
   * ghost's place (`materializeGhost`). None — the click makes a note.
   */
  ghostFile?(e: { ghost: string; from: string; name: string; accept: string }): void;
  /**
   * A node chosen in the menu with nothing to wire it from (☑ Q-06-26): the
   * Chrome goes to it, as `Ctrl+O` does — a flight on this canvas, else to
   * its network; `way` — the choice's (a typed path, 09 §4.4). None — the
   * canvas frames a node of its own.
   */
  go?(id: string, way?: readonly string[]): void;
  /** Show or hide the inline name input over a node's label slot. */
  nameInput(e: { id: string; sx: number; sy: number; name: string } | null): void;
  toast(e: { key: string; params?: Record<string, string | number> }): void;
  hint(key: HintKey): void;
  /** The graph, the selection or the undo stack changed. */
  change(): void;
  /** `M`: to the 3D view and back (08 §7, 06 §17). */
  map?(): void;
  /** `O` opened or closed the minimap (06 §10.3). */
  minimap?(open: boolean): void;
  /**
   * Double click or `Enter` on a node: open its content (06 §13.1);
   * `Shift+Enter` — over the whole canvas, `Ctrl+Enter` — docked right.
   */
  open?(id: string, as?: OpenAs): void;
  /** `L`: lay out the selection, or the whole network when nothing is selected (06 §9.1). */
  layout?(ids: string[] | null): void;
  /**
   * `A` + drag (06 §9.1 «Ветка»): lay out `ids` by `L`'s rule, `anchor`
   * staying where it is; the answer comes back by `Editor.arranged` with
   * the same `ticket`.
   */
  arrange?(e: { ids: string[]; anchor: string; ticket: number }): void;
  /** `U`: out of this network into its parent (06 §1.4). */
  up?(): void;
  /**
   * Undo or redo with nothing left in this graph: a core behind it may
   * still hold steps of other networks (05 §11, the session's undo).
   */
  historyEmpty?(which: 'undo' | 'redo'): void;
  /**
   * The right button (06 §5): a node (selected first), a wire, or the bare
   * canvas at a screen point; the Chrome shows its menu there.
   */
  contextMenu?(e: { sx: number; sy: number; at: MenuTarget }): void;
  /**
   * A template chosen in the search window (05 §7): its copy goes at (x, y), the
   * `inputs` wired into it. The copy is the core's: everything inside comes too.
   */
  template?(e: { id: string; name: string; x: number; y: number; inputs: string[] }): void;
  /**
   * A click on a node's «↗N» (05 §8.3, 06 §14): the Chrome lists its wires
   * that leave the network, by the mark at (sx, sy). The node is chosen.
   */
  external?(e: { id: string; sx: number; sy: number }): void;
  /**
   * A click on the shortcut of an appearance (06 §12.2): the Chrome shows
   * «Где размещена». The node is chosen.
   */
  places?(e: { id: string; sx: number; sy: number }): void;
  /**
   * «Убрать отсюда» or, with `everywhere`, «Удалить везде» (05 §5, 06
   * §12.3): true when the Chrome asks first — a dialog — and removes the
   * nodes itself with `removeNodes`; false or none — they go at once.
   */
  deleting?(e: { ids: string[]; everywhere: boolean }): boolean;
  /**
   * An existing node of another network chosen in the search window (05 §5
   * «Разместить здесь»): its appearance goes at (x, y), wired from `inputs`.
   * The core places it; the graph has no such node yet.
   */
  place?(e: { id: string; x: number; y: number; inputs: string[] }): void;
  /**
   * `Ctrl+X` or `Ctrl+C` with nodes chosen (06 §12.1): the Chrome keeps them
   * for `Ctrl+V`; a cut one shows half seen until it is pasted (☑ Q-06-17).
   */
  clip?(e: { cut: boolean; ids: string[] }): void;
  /** `Ctrl+D` (06 §12.1): copies of the nodes beside them, shifted by 24. */
  duplicate?(ids: string[]): void;
  /**
   * `Ctrl+V`, with `appearance` `Ctrl+Shift+V` (06 §12.1), at (x, y) in the
   * world: true when the Chrome holds nodes and pastes them; false — the
   * browser's paste goes on (a picture, a link, text: 13 §3.9).
   */
  paste?(e: { appearance: boolean; x: number; y: number }): boolean;
  /** `Esc` with no gesture going on: a cut is taken back (☑ Q-06-17). */
  uncut?(): void;
  /** «Обернуть в папку», `Shift+C` (06 §13.3): the nodes into a new folder at (x, y). */
  wrap?(e: { ids: string[]; x: number; y: number }): void;
  /**
   * `Z` (06 §2, 07 §6.3): the icon palette for `ids` — the selection, or the
   * node under the cursor outside it — at the screen point (sx, sy).
   */
  icons?(e: { ids: string[]; sx: number; sy: number }): void;
  /** `C` (06 §2.1, 05 §4.1 `color`): the colour palette for `ids`, as `icons` has it. */
  colors?(e: { ids: string[]; sx: number; sy: number }): void;
  /**
   * The info card of node `id` (06 §4.4) beside its bubble, at the screen
   * point of its right side: `held` — while the middle button holds it,
   * `hover` — the cursor rested 600 ms, `kept` — `Shift+I`. Null: a held
   * or hovered card goes; a kept one stays till its ×.
   */
  infoCard?(
    e: {
      id: string;
      sx: number;
      sy: number;
      /** The bubble's left side: the card goes there when the right has no room. */
      flipSx: number;
      how: 'held' | 'hover' | 'kept';
    } | null,
  ): void;
  /**
   * A drag that rested 500 ms on the bubble of a folder or project and was
   * let go there (06 §12.1). `amend` — the gesture wrote a step already (the
   * copy, a shake): this one adds to it, one step of undo.
   */
  into?(e: { ids: string[]; into: string; how: DropHow; amend: boolean }): void;
  /**
   * A drag let go over another canvas of the screen (ADR-0015): into its
   * network `net`, where the page point is; `how` and `amend` as for a
   * folder (06 §12.1). The bubbles here go back to where they were.
   */
  out?(e: {
    ids: string[];
    net: string;
    how: DropHow;
    amend: boolean;
    clientX: number;
    clientY: number;
  }): void;
  /**
   * A word beside the cursor while the gesture cannot land (06 §12.1: «⊘
   * Нода уже здесь» for an appearance in its own network); null — none.
   */
  cursorNote?(e: { sx: number; sy: number; key: string } | null): void;
}

/** The canvas's actions by name (06 §1 rule 6): its keys and the palette's commands. */
export type CanvasAction =
  | 'create'
  | 'undo'
  | 'redo'
  | 'extract'
  | 'selectAll'
  | 'delete'
  | 'deleteEverywhere'
  | 'rename'
  | 'fitAll'
  | 'frame'
  | 'map'
  | 'minimap'
  | 'wireStyle'
  | 'flag:key'
  | 'flag:template'
  | 'layout'
  | 'up'
  | 'open'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'cut'
  | 'copy'
  | 'duplicate'
  | 'paste'
  | 'pasteAppearance'
  | 'wrap'
  | 'icons'
  | 'colors'
  | 'panel'
  /** The selection in the current node's row or column, spread along x or y (06 §9.1). */
  | 'alignRow'
  | 'alignColumn'
  | 'distributeX'
  | 'distributeY';

/** The commands that change the network: refused at once to one who only looks at it (05 §16). */
export const CHANGING: ReadonlySet<CanvasAction> = new Set<CanvasAction>([
  'extract',
  'delete',
  'deleteEverywhere',
  'rename',
  'wireStyle',
  'flag:key',
  'flag:template',
  'layout',
  'cut',
  'duplicate',
  'paste',
  'pasteAppearance',
  'wrap',
  'icons',
  'colors',
  'alignRow',
  'alignColumn',
  'distributeX',
  'distributeY',
]);

/** What the right button was pressed on. */
export type MenuTarget =
  | { t: 'node'; id: string }
  | { t: 'wire'; from: string; to: string }
  /** A dot on a wire (06 §6.6). */
  | { t: 'dot'; id: string }
  | { t: 'empty' };

export type MenuChoice =
  | {
      t: 'create';
      kind: NodeKind;
      name: string;
      /** Open the name input after creating (the kind's name was used as a placeholder). */
      rename: boolean;
    }
  /**
   * An existing node: wired from the selection or the wire drawn — on this
   * canvas, or as its appearance here (05 §5); nothing to wire it from —
   * gone to (☑ Q-06-26). `place` — `Alt+Enter`: another network's node
   * appears here whatever else (06 §5.3). `link` — wired from the nodes
   * chosen on the canvas though the window opened to find (09 §3.2). `way` —
   * the networks a typed path went through to it (09 §4.4), for the Chrome
   * to go by.
   */
  | {
      t: 'existing';
      id: string;
      kind: NodeKind;
      place?: boolean;
      link?: boolean;
      way?: readonly string[];
    }
  /** A node with the flag «Шаблон»: its copy (05 §7). */
  | { t: 'template'; id: string; kind: NodeKind; name: string }
  /** A ghost of this network: a note with its name, which resolves it (05 §8.5). */
  | { t: 'ghost'; id: string };

/** The arrows' directions on the canvas (06 §10.3). */
const ARROWS: Partial<Record<string, Dir>> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

/** The info card (06 §1.3, §4.4): the middle button held still, the cursor at rest; px from the bubble. */
const INFO_HOLD_MS = 200;
const INFO_HOVER_MS = 600;
const INFO_GAP_PX = 8;

/** `Ctrl`+arrows move the selection a grid step (06 §3: 24 world units), `Ctrl+Shift` — four (06 §17). */
/** `Ctrl`+arrows step by the grid (06 §17), the one snapping and the dot grid use. */
const NUDGE_GRID = GRID_STEP;
const NUDGE_FINE = 4;
const NUDGE_DIRS: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** The flags with a key on the canvas (06 §8); «Скрыть от AI» and «Замок» come with MCP. */
const FLAG_KEYS: Partial<Record<string, Flag>> = {
  KeyR: 'key',
  KeyE: 'template',
};

type Hit =
  | { t: 'node'; id: string }
  /** A ghost (05 §8.5): no ports, no drag; a click makes its node. */
  | { t: 'ghost'; id: string }
  | { t: 'port'; id: string; angle: number }
  /** `piece`: which piece of a wire through dots (05 §9.2), from its source. */
  | { t: 'wire'; from: string; to: string; piece: number }
  /** A dot on a wire (06 §6.6). */
  | { t: 'dot'; id: string }
  | { t: 'empty' };

/**
 * A branch through a dot (06 §6.5 «б», §6.6): the new wire comes from the
 * old one's source through the dot. `fresh` — a dot made where the wire was
 * grabbed, put into its route at `at`; none — a dot that is.
 */
interface Via {
  dot: Dot;
  fresh: { wire: [string, string]; at: number } | null;
  /** The dots the new wire goes through, the branch's dot last. */
  route: string[];
}

/** A branch through a dot that is (06 §6.6): from `source`, the one source of the wires through it. */
interface Branch {
  source: string;
  via: Via;
}

/**
 * A wire drawn by hand over a dot (06 §6.6, ☑ Q-06-30). A wire through a
 * dot comes from the dot's source (05 §8.1, §9.2), so the release makes the
 * branch from that source through the dot to `to`: the wire's sources but it.
 */
interface DotEnd extends Branch {
  to: string[];
}

interface Candidate {
  from: string;
  to: string;
  /** The piece of a wire through dots the bubble is over (05 §9.2). */
  piece: number;
  since: number;
  /** World point on the curve where the node will land. */
  x: number;
  y: number;
  shifted: Set<string>;
}

type Mode =
  | { t: 'idle' }
  | {
      t: 'pan';
      lastX: number;
      lastY: number;
      /** The middle button pressed on a bubble: held 200 ms still, its info card (06 §4.4). */
      hold?: { id: string; sx: number; sy: number; shown: boolean };
    }
  | {
      t: 'press';
      hit: Hit;
      sx: number;
      sy: number;
      button: number;
      alt: boolean;
      shift: boolean;
      /** `Ctrl`, `Cmd` on macOS (06 §17). */
      mod: boolean;
      /** `S` was held: a drag is a marquee, over nodes too (06 §11). */
      overNodes: boolean;
    }
  | {
      t: 'drag';
      ids: string[];
      grabX: number;
      grabY: number;
      origin: Map<string, { x: number; y: number }>;
      shaker: ShakeDetector | null;
      /** Steps already committed in this gesture: copy, shake. The release amends them. */
      committed: boolean;
      candidate: Candidate | null;
      how: DropHow;
      /** The folder's or project's bubble under the cursor, since when (06 §12.1). */
      into: { id: string; since: number } | null;
      /** Another canvas's network under the cursor (ADR-0015); null — none. */
      out: string | null;
      /** The cursor, page points: where a drop on another canvas lands. */
      client: { x: number; y: number };
      /** The bubble grabbed: the one that snaps (06 §3). */
      lead: string;
      /** The neighbours' lines the lead snapped to, world units; null — none. */
      guides: { x: number | null; y: number | null };
    }
  | {
      /**
       * «Выровнять» `Shift+A` and «Распределить» `Alt+A` + a drag on a
       * sample (06 §9.1): the selection in the sample's row or column, or
       * evenly along the axis of the drag. Shown as it goes, one step at the
       * release.
       */
      t: 'align';
      how: 'align' | 'distribute';
      sample: string;
      sx: number;
      sy: number;
      /** What moves: the selection without ghosts, the sample among it. */
      ids: string[];
      /** The axis the drag chose; null — not yet. */
      axis: 'x' | 'y' | null;
      shown: Map<string, { x: number; y: number }> | null;
    }
  | {
      t: 'wire';
      sources: string[];
      ex: number;
      ey: number;
      target: string | null;
      twoClick: boolean;
      /** A branch through a dot (06 §6.5 «б»): the dot and the new wire's route. */
      via: Via | null;
      /** Over a dot, off the bubbles: what letting go there makes (06 §6.6). */
      dot: DotEnd | null;
    }
  | {
      t: 'dot';
      id: string;
      /** From the grab to the dot's centre, world units: the dot does not jump to the cursor. */
      dx: number;
      dy: number;
    }
  | {
      t: 'cut';
      /** The stroke so far, screen px. */
      stroke: { x: number; y: number }[];
      /** Crossed wires by key: their ends. */
      crossed: Map<string, { from: string; to: string }>;
    }
  | {
      t: 'chain';
      /** The stroke so far, screen px. */
      stroke: { x: number; y: number }[];
      /** The bubbles it passed through, in that order (06 §6.1). */
      crossed: string[];
    }
  | {
      t: 'arrange';
      /** The bubble the drag began on: it stays where it is. */
      anchor: string;
      /** Where the press was, screen px. */
      sx: number;
      sy: number;
      /** Up the stream (the drag went up or left), or down; null — not yet chosen. */
      up: boolean | null;
      /** What the layout moves: the selection, else the branch. */
      ids: string[];
      ticket: number;
      /** The answer shown, world units: committed on the release. */
      shown: Map<string, { x: number; y: number }> | null;
    }
  | {
      t: 'marquee';
      sx0: number;
      sy0: number;
      sx1: number;
      sy1: number;
      mode: 'set' | 'add' | 'sub';
    }
  | {
      t: 'menu';
      ax: number;
      ay: number;
      sources: string[];
      sibling: string | null;
      atAnchor: boolean;
      /** The ghost the node made here resolves (06 §14). */
      ghost?: string;
      /** A branch's dot (06 §6.5 «б»): the new node is wired through it. */
      via?: Via | null;
    }
  | { t: 'name'; id: string; created: boolean };

interface NodeBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
}
interface WireBox extends NodeBox {
  to: string;
}

export class Editor {
  readonly selection = new Set<string>();
  /** The overview at the canvas's bottom right, `O` (06 §10.3). */
  readonly minimap: Minimap;
  /**
   * The current node (06 §11): while anything is chosen, one of it — what
   * `Enter`, `I`, `F2` act on, where the arrows, `PgUp` / `PgDn` and a new
   * node start (`settleCurrent`, `currentChosen`). `Esc` and a click on the
   * empty canvas keep it unchosen, for `P` alone to bring its panel back.
   */
  current: string | null = null;
  wheelMode: WheelMode = /Mac/.test(navigator.platform) ? 'trackpad' : 'mouse';
  /** What a dragged bubble snaps to (06 §3), as «Настройки» say: its neighbours by default. */
  snap: SnapMode = 'nodes';
  /** Swing of the shake in screen px; 0 turns the gesture off (05 §8.4). */
  shakePx = SHAKE_SWING_PX;
  /**
   * Screen px along the right edge that the Chrome covers now (the
   * properties panel): framing and zoom keep to the canvas one can see.
   */
  coveredRight: () => number = () => 0;
  /**
   * The wire comes from a `[[link]]` in text (05 §8.2 rule 4): the scissors
   * leave it alone, it lives while its link is in the text (06 §6.7).
   */
  textWire: (from: string, to: string) => boolean = () => false;
  /**
   * What network `net` may take of `ids` (05 §5 rules 3–4), asked while a
   * drag rests on its bubble: null until the core has answered.
   */
  placeable: (net: string, ids: readonly string[]) => Placeable | null = () => null;
  /**
   * The network of another canvas of the screen under a page point
   * (ADR-0015): a drag let go there goes into it. Null — none.
   */
  elsewhere: (clientX: number, clientY: number) => string | null = () => null;
  private mode: Mode = { t: 'idle' };
  /** The cursor's word is up (`cursorNote`). */
  private noted = false;
  private hover: Hit = { t: 'empty' };
  /** The rim mark under the cursor (06 §12.2, §14): the decor says what it is. */
  private markHover: { id: string; mark: RimTarget } | null = null;
  private selectedWire: [string, string] | null = null;
  /** The dot on a wire last clicked (06 §6.6): `Delete` takes it away. */
  private selectedDot: string | null = null;
  private pointer = { sx: -1, sy: -1, inside: false };
  private readonly held = new Set<string>();
  /** The info card on hover (06 §4.4, «Настройки»): 600 ms of rest on a bubble. */
  hoverCard = true;
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  /** A hovered node's card is up: it goes as the cursor leaves the bubble. */
  private hoverShown = false;
  /** `A` + drag: the last layout asked for, and a release that waits for its answer. */
  private arrangeTicket = 0;
  private arrangeOnArrival: { ticket: number; ids: string[] } | null = null;
  private lastClick = NO_CLICK;
  private gestureZoom: number | null = null;
  private activePointer: number | null = null;
  private nodeIndex = new RBush<NodeBox>();
  private wireIndex = new RBush<WireBox>();
  private indexDirty = true;
  /** The view's `moves` the index was built at. */
  private indexedMoves = -1;
  private readonly detach: (() => void)[] = [];
  private overlayOpen = false;

  constructor(
    private readonly view: CanvasView,
    private readonly graph: Graph,
    private readonly events: EditorEvents,
  ) {
    this.minimap = new Minimap(
      view,
      () => this.graph,
      () => this.seen(),
    );
    view.wireStyle = (from, to) => this.styleOf(from, to);
    view.wireRank = (style) => WIRE_RANK.get(style) ?? 0;
    view.onFrame = (now) => {
      this.drawOverlay(now);
      this.minimap.draw();
    };
    view.interaction = () => {
      const h = this.hover;
      const m = this.mode;
      const hover = m.t === 'idle' && (h.t === 'node' || h.t === 'port') ? h.id : null;
      const mark = m.t === 'idle' ? this.markHover : null;
      let dotHover = m.t === 'idle' && h.t === 'dot' ? h.id : null;
      // The dot a wire drawn is about to branch through (06 §6.6).
      if (m.t === 'wire') dotHover = m.dot?.via.dot.id ?? null;
      const dotSelected = this.selectedDot;
      return {
        hover,
        selection: this.selection,
        current: this.current,
        mark,
        dotHover,
        dotSelected,
      };
    };
    this.detach.push(
      view.setGraph(graph),
      graph.subscribe((e) => {
        // A look (a roll-up read back) moves nothing and is no step: the view
        // redraws it; asking the Chrome to read the core again would loop.
        if (e.type === 'look') return;
        this.indexDirty = true;
        const before = this.selection.size;
        for (const id of this.selection) if (!graph.nodes.has(id)) this.selection.delete(id);
        if (this.current && !graph.nodes.has(this.current)) this.current = null;
        if (this.selection.size < before) this.settleCurrent();
        if (this.selectedDot && !graph.dots.has(this.selectedDot)) this.selectedDot = null;
        if (this.selectedWire && !graph.hasEdge(this.selectedWire[0], this.selectedWire[1])) {
          this.selectedWire = null;
        }
        if (this.mode.t === 'name' && !graph.nodes.has(this.mode.id)) {
          this.mode = { t: 'idle' };
          this.events.nameInput(null);
        }
        this.arrangeOnArrival = null;
        this.events.change();
      }),
    );
    this.listen();
  }

  destroy(): void {
    this.arrangeOnArrival = null;
    this.activePointer = null;
    for (const f of this.detach) f();
    this.minimap.destroy();
    // A card's timers would fire on a canvas that is gone.
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.clearHoldTimer();
  }

  /** The React Chrome tells the editor when a menu or input owns the keyboard. */
  setOverlayOpen(open: boolean): void {
    this.overlayOpen = open;
  }

  /**
   * Where a paste lands (06 §12.1, 13 §3.9), in world coordinates, or null
   * while a menu or input owns the keyboard: at the cursor over the canvas,
   * else beside the current node while it is chosen, else mid-view.
   */
  pasteSpot(): { x: number; y: number } | null {
    if (this.overlayOpen || this.mode.t !== 'idle') return null;
    const s = this.anchorScreen();
    return this.view.camera.toWorld(s.sx, s.sy);
  }

  fitAll(): void {
    const box = this.bounds();
    if (box) this.view.camera.fit(box, this.seen(), this.view.height);
    this.view.invalidate();
  }

  /** Where the network's nodes lie, rims and labels in, world units; null while there are none. */
  bounds(): { minX: number; minY: number; maxX: number; maxY: number } | null {
    return this.boxOf([...this.graph.nodes.keys()]);
  }

  /** Width of the canvas one can see: the Chrome on the right taken off. */
  private seen(): number {
    return Math.max(1, this.view.width - this.coveredRight());
  }

  undo(): void {
    this.cancelGesture();
    if (!this.graph.undo()) this.events.historyEmpty?.('undo');
  }

  redo(): void {
    this.cancelGesture();
    if (!this.graph.redo()) this.events.historyEmpty?.('redo');
  }

  /** «Создать…» of the right-button menu: the search window, a node made there at that point (06 §5). */
  createAt(sx: number, sy: number): void {
    if (this.mode.t !== 'idle') return;
    const w = this.view.camera.toWorld(sx, sy);
    this.openMenu({ ax: w.x, ay: w.y, sources: [], sibling: null, atAnchor: true });
  }

  /** The menu's «Переименовать» (F2). */
  rename(id: string): void {
    if (this.graph.nodes.has(id)) this.openName(id, false);
  }

  /** The menu's «Удалить»: the selection, or the selected wire or dot (Delete). */
  deleteSelected(everywhere = false): void {
    this.deleteSelection(everywhere);
  }

  /**
   * «Ветка…» of a dot's menu (06 §6.6): the search window, what is chosen
   * there wired from the dot's source through it, as `Shift` and a
   * drag from the dot do; a new node goes below the dot.
   */
  branchFrom(id: string): void {
    const branch = this.mode.t === 'idle' ? this.dotBranch(id) : null;
    const at = this.view.dotAt(id);
    if (!branch || !at) return;
    const spot = this.freeSpot(at.x, at.y + PLACE_DOWN, radiusOf({ kind: 'note', key: false }));
    this.openMenu({
      ax: spot.x,
      ay: spot.y,
      sources: [branch.source],
      sibling: null,
      atAnchor: true,
      via: branch.via,
    });
  }

  /** «Закрепить» or «Открепить» of a dot's menu and `Alt`+click on it (06 §6.6): one step of undo. */
  switchDotPin(id: string): void {
    const dot = this.graph.dots.get(id);
    if (!dot || this.mode.t !== 'idle') return;
    this.graph.transaction(
      { key: dot.pinned ? 'proto.change.dot.unpin' : 'proto.change.dot.pin' },
      (tx) => tx.putDot({ ...dot, pinned: !dot.pinned }),
    );
  }

  /** Nothing selected: the panel's × closes it so (06, «P»). */
  deselect(): void {
    this.selection.clear();
    this.selectedWire = null;
    this.events.change();
    this.view.invalidate();
  }

  /** Flies to nodes and selects them (09 §3.4): the camera ends framing them as `G` does. */
  flyTo(ids: string[]): void {
    const box = this.boxOf(ids.filter((id) => this.graph.nodes.has(id)));
    if (!box) return;
    const pad = 120;
    const c = new Camera();
    c.fit(
      { minX: box.minX - pad, minY: box.minY - pad, maxX: box.maxX + pad, maxY: box.maxY + pad },
      this.seen(),
      this.view.height,
    );
    this.view.flyTo({ x: c.x, y: c.y, zoom: c.zoom });
    this.select(ids);
  }

  /** Selects nodes, as a search chose them: «Выделить на холсте» (09 §3.3). */
  selectNodes(ids: string[]): void {
    this.select(ids.filter((id) => this.graph.nodes.has(id)));
  }

  /** The nodes selected. */
  get selected(): string[] {
    return [...this.selection];
  }

  /** The one node chosen, whose panel is open (06 §11); none or several — null. */
  get chosen(): string | null {
    const [id, more] = this.selection;
    return id !== undefined && more === undefined ? id : null;
  }

  /** Selects a node the core made and keeps it in view, at the zoom one has (a template's copy). */
  reveal(id: string): void {
    if (!this.graph.nodes.has(id)) return;
    this.select([id]);
    this.follow(id);
  }

  /**
   * Keeps a node in view, the selection as it is: centred when it is out of
   * the canvas one sees (06 §10.1: the bubble `U` came out of).
   */
  bringIntoView(id: string): void {
    this.follow(id);
  }

  /** Selects one node and keeps it in view (the «Структура» tree, the panel's links). */
  focusNode(id: string): void {
    if (!this.graph.nodes.has(id)) return;
    this.select([id]);
    this.frameNodes([id]);
  }

  /**
   * The nodes a flag's key hits (06 §8): the node under the cursor — the
   * whole selection when it is in it; with nothing under it, the selection.
   */
  flagTargets(id: string | null = this.hoverNode()): string[] {
    if (id && !this.selection.has(id)) return [id];
    return [...this.selection];
  }

  /**
   * `R`, `E` and the menu's flags (06 §8): set on all the nodes when
   * one of them lacks it, else cleared on all; one step of undo.
   */
  switchFlag(flag: Flag, ids: string[] = this.flagTargets()): void {
    const nodes = ids.filter((id) => this.graph.nodes.has(id));
    if (this.mode.t !== 'idle' || nodes.length === 0) return;
    const on = nodes.some((id) => {
      const n = this.graph.nodes.get(id);
      return !!n && !flagsOf(n).includes(flag);
    });
    const label = {
      key: `proto.change.flag.${flag}.${on ? 'on' : 'off'}`,
      params: { n: nodes.length },
    };
    this.graph.transaction(label, (tx) => switchFlag(this.graph, tx, nodes, flag));
    this.view.invalidate();
  }

  private hoverNode(): string | null {
    const h = this.hover;
    return this.pointer.inside && (h.t === 'node' || h.t === 'port') ? h.id : null;
  }

  /**
   * A canvas action by its name, as its key does it: every gesture has a
   * command (06 §1 rule 6), the palette's included (09 §3.5).
   */
  act(action: CanvasAction): void {
    if (CHANGING.has(action) && this.graph.refuses()) return;
    const cam = this.view.camera;
    const zoom = (factor: number) => {
      this.view.stopFlight();
      cam.zoomAt(this.seen() / 2, this.view.height / 2, factor);
      this.view.invalidate();
    };
    switch (action) {
      case 'create':
        this.tabKey(false);
        return;
      case 'undo':
        this.undo();
        return;
      case 'redo':
        this.redo();
        return;
      case 'extract':
        this.extractSelection();
        return;
      case 'selectAll':
        this.select([...this.graph.nodes.keys()]);
        return;
      case 'delete':
        this.deleteSelection(false);
        return;
      case 'deleteEverywhere':
        this.deleteSelection(true);
        return;
      case 'rename': {
        const id = this.currentChosen();
        if (id) this.openName(id, false);
        return;
      }
      case 'fitAll':
        this.fitAll();
        return;
      case 'frame':
        if (this.selection.size > 0) this.frameNodes([...this.selection]);
        else this.fitAll();
        return;
      case 'map':
        this.events.map?.();
        return;
      case 'minimap':
        this.minimap.open = !this.minimap.open;
        this.events.minimap?.(this.minimap.open);
        return;
      case 'wireStyle':
        this.cycleWireShape();
        return;
      case 'flag:key':
      case 'flag:template':
        // From a command the selection, not the node under the cursor (06 §8).
        this.switchFlag(action.slice('flag:'.length) as Flag, [...this.selection]);
        return;
      case 'layout':
        this.events.layout?.(this.selection.size > 0 ? [...this.selection] : null);
        return;
      case 'up':
        this.events.up?.();
        return;
      case 'open': {
        const id = this.currentChosen();
        if (id) this.events.open?.(id);
        return;
      }
      case 'zoomIn':
        zoom(1.25);
        return;
      case 'zoomOut':
        zoom(1 / 1.25);
        return;
      case 'zoomReset':
        zoom(1 / cam.zoom);
        return;
      case 'cut':
      case 'copy':
        if (this.mode.t !== 'idle' || this.selection.size === 0) return;
        this.events.clip?.({ cut: action === 'cut', ids: [...this.selection] });
        return;
      case 'duplicate':
        if (this.mode.t !== 'idle' || this.selection.size === 0) return;
        this.events.duplicate?.([...this.selection]);
        return;
      case 'paste':
      case 'pasteAppearance': {
        // At the cursor over the canvas, else beside the current node (06 §12.1).
        if (this.mode.t !== 'idle') return;
        const s = this.anchorScreen();
        const at = this.view.camera.toWorld(s.sx, s.sy);
        this.events.paste?.({ appearance: action === 'pasteAppearance', ...at });
        return;
      }
      case 'wrap':
        this.wrapSelection();
        return;
      case 'icons':
        this.openIcons();
        return;
      case 'colors':
        this.openColors();
        return;
      case 'panel':
        this.togglePanel();
        return;
      case 'alignRow':
      case 'alignColumn':
      case 'distributeX':
      case 'distributeY': {
        // The selection to the current node's row or column, or spread (06 §9.1).
        const ids = [...this.selection].filter((id) => !this.graph.nodes.get(id)?.ghostOf);
        const sample = this.current && ids.includes(this.current) ? this.current : ids[0];
        if (ids.length < 2 || sample === undefined) return;
        const how = action.startsWith('align') ? 'align' : 'distribute';
        const axis = action === 'alignRow' || action === 'distributeX' ? 'x' : 'y';
        this.commitLine(this.lined(ids, sample, how, axis), how, axis);
        return;
      }
    }
  }

  /** The style `Shift+S` turns the network's wires to next (06 §6.2). */
  get nextWireShape(): WireShape {
    const i = WIRE_SHAPES.indexOf(this.graph.wireShape);
    return WIRE_SHAPES[(i + 1) % WIRE_SHAPES.length] ?? 'bezier';
  }

  /** `Shift+S`: the network's wires in the next style, one step of undo (06 §6.2, 05 §9.2). */
  cycleWireShape(): void {
    this.setWireShape(this.nextWireShape);
  }

  /** The network's wires in `shape` (the canvas's menu), one step of undo; none if they are. */
  setWireShape(shape: WireShape): void {
    if (this.mode.t !== 'idle' || shape === this.graph.wireShape) return;
    const label = { key: `proto.change.wires.${shape}` };
    if (!this.graph.transaction(label, (tx) => tx.wireShape(shape))) return;
    this.events.toast(label);
    this.indexDirty = true;
    this.view.invalidate();
  }

  // ── The search window (06 §5, 09 §3) ──────────────────────────────

  /** A row chosen in the search window (06 §5.3): what the canvas does with it. */
  menuChoose(choice: MenuChoice): void {
    // A network read again under the window made this editor anew (Д3): it
    // chooses as one opened to find here.
    const m = this.mode.t === 'idle' ? this.finding() : this.mode;
    if (m.t !== 'menu') return;
    this.mode = { t: 'idle' };
    if (choice.t === 'existing') {
      const node = this.graph.nodes.get(choice.id);
      // «Связать с выбранной» of a window opened to find (09 §3.2): from the
      // selection, which it does not wire by itself.
      const chosen = choice.link && m.sources.length === 0 && !m.sibling;
      const wired = chosen ? [...this.selection] : m.sources;
      // On this canvas a node is wired from the selection; another network's
      // also from a sibling's parents, as a new node would be (06 §5.4).
      const sources = node
        ? wired.filter((s) => s !== choice.id)
        : m.sibling
          ? this.graph.inputs(m.sibling)
          : wired;
      // Nothing to wire it from: the Chrome goes to it (☑ Q-06-26);
      // `Alt+Enter` places another network's node all the same.
      if (sources.length === 0 && !(choice.place && !node) && this.events.go) {
        this.events.go(choice.id, choice.way);
        return;
      }
      if (!node) {
        // Another network's node: «Разместить здесь» (05 §5), where a new one would go.
        const place = this.placeNew(
          chosen ? { ...m, sources: wired, atAnchor: false } : m,
          radiusOf({ kind: choice.kind, key: false }),
        );
        this.events.place?.({ id: choice.id, x: place.x, y: place.y, inputs: [...sources] });
        return;
      }
      if (sources.length > 0) {
        this.graph.transaction({ key: 'proto.change.connect', params: { name: node.name } }, (tx) =>
          this.wireUp(tx, sources, choice.id, m.via),
        );
      } else {
        this.frameNodes([choice.id]);
      }
      this.select([choice.id]);
      return;
    }
    const ghost = choice.t === 'ghost' ? this.graph.nodes.get(choice.id) : undefined;
    if (choice.t === 'ghost' && !ghost?.ghostOf) return;
    // A file's ghost in the search window is picked, as a click on it is
    // (13 §2.5): one ghost, one meaning.
    if (ghost && this.askFile(ghost)) return;
    const kind = choice.t === 'ghost' ? 'note' : choice.kind;
    const r = radiusOf({ kind, key: false });
    const place = this.placeNew(m, r);
    const inputs = m.sibling ? this.graph.inputs(m.sibling) : m.sources;
    if (choice.t === 'template') {
      const { id, name } = choice;
      this.events.template?.({ id, name, x: place.x, y: place.y, inputs: [...inputs] });
      return;
    }
    const name = ghost ? ghost.name : choice.t === 'create' ? choice.name : '';
    // From a ghost with Shift: a kind for its name resolves it; another name does not.
    const asked = m.ghost && this.graph.nodes.get(m.ghost)?.name === name ? m.ghost : null;
    const id = this.createNode(kind, name, place, inputs, ghost?.id ?? asked, m.via);
    if (choice.t === 'create' && choice.rename) this.openName(id, true);
  }

  /**
   * A node of `kind` named `name` at `place`, wired from `inputs`, with
   * `attrs`; one step of undo. With `ghost` the node is the one its
   * `[[link]]` waits for: the ghost goes in the same step, and its wire
   * turns into the node's, which the core makes from the text (05 §8.5, 06
   * §14).
   */
  private createNode(
    kind: NodeKind,
    name: string,
    place: { x: number; y: number },
    inputs: readonly string[],
    ghost: string | null,
    via: Via | null = null,
    attrs: readonly (readonly [AttrKey, string])[] = [],
  ): string {
    const node = newNode({
      id: newId(),
      name,
      kind,
      icon: this.view.iconFor(kind),
      x: place.x,
      y: place.y,
    });
    const from = ghost ? this.graph.nodes.get(ghost)?.ghostOf : null;
    this.graph.transaction({ key: 'proto.change.create', params: { name: node.name } }, (tx) => {
      tx.add(node);
      for (const [key, value] of attrs) tx.attr(node.id, key, value);
      this.wireUp(tx, inputs, node.id, via);
      if (ghost && from) tx.remove(ghost);
    });
    if (from) this.graph.derive({ key: 'core.change.links' }, (tx) => tx.connect(from, node.id));
    this.select([node.id]);
    this.follow(node.id);
    return node.id;
  }

  /**
   * The node of node `from`'s ghost `name` (05 §8.5), in the ghost's place,
   * in one step of undo: a note, as a click on it makes — the import
   * report's «Создать» (13 §3.6); with `asset`, the attributes of the file
   * picked for it, an asset of that name — a click on a file's ghost, the
   * report's «Выбрать файл…» (13 §2.5). False when the network on the
   * canvas shows no such ghost.
   */
  materializeGhost(
    from: string,
    name: string,
    asset?: readonly (readonly [AttrKey, string])[],
  ): boolean {
    for (const n of this.graph.nodes.values()) {
      if (n.ghostOf === from && n.name === name) {
        const kind = asset ? 'asset' : 'note';
        this.createNode(kind, n.name, { x: n.x, y: n.y }, [], n.id, null, asset);
        return true;
      }
    }
    return false;
  }

  /**
   * A ghost clicked (06 §14): a note with its name in its place — for a
   * file's name, the file picked (13 §2.5); with `named`, the search window
   * first, to choose the kind.
   */
  private resolveGhost(id: string, named: boolean): void {
    const g = this.graph.nodes.get(id);
    if (!g?.ghostOf) return;
    if (named) {
      this.openMenu(
        { ax: g.x, ay: g.y, sources: [], sibling: null, atAnchor: true, ghost: id },
        { named: g.name },
      );
      return;
    }
    if (this.askFile(g)) return;
    this.createNode('note', g.name, { x: g.x, y: g.y }, [], id);
  }

  /**
   * A file's ghost (13 §2.5): the Chrome picks its file, and the file
   * becomes the asset in the ghost's place. False — not a file's name, or
   * no Chrome to pick it (the prototype): the ghost makes a note.
   */
  private askFile(g: GraphNode): boolean {
    const file = g.ghostOf && this.events.ghostFile ? fileGhost(g.name) : null;
    if (!file || !g.ghostOf) return false;
    this.events.ghostFile?.({ ghost: g.id, from: g.ghostOf, name: g.name, accept: file.accept });
    return true;
  }

  menuCancel(): void {
    if (this.mode.t === 'menu') this.mode = { t: 'idle' };
    this.view.invalidate();
  }

  // ── Name input (06 §5.5) ──────────────────────────────────────────

  nameCommit(name: string): void {
    const m = this.mode;
    if (m.t !== 'name') return;
    this.mode = { t: 'idle' };
    this.events.nameInput(null);
    const trimmed = name.trim();
    if (trimmed === '') {
      // An empty name cancels a node made by this gesture: no node, no wire, no step.
      if (m.created) this.graph.revertLast();
      return;
    }
    if (m.created) {
      this.graph.amend((tx) => tx.rename(m.id, trimmed), {
        key: 'proto.change.create',
        params: { name: trimmed },
      });
    } else {
      this.graph.transaction({ key: 'proto.change.rename', params: { name: trimmed } }, (tx) =>
        tx.rename(m.id, trimmed),
      );
    }
  }

  nameCancel(): void {
    const m = this.mode;
    if (m.t !== 'name') return;
    this.mode = { t: 'idle' };
    this.events.nameInput(null);
    if (m.created) this.graph.revertLast();
  }

  /** `Tab` or `/` in the name input turns it into the search window with the text as the query. */
  nameToMenu(text: string): void {
    const m = this.mode;
    if (m.t !== 'name' || !m.created) return;
    this.mode = { t: 'idle' };
    const node = this.graph.nodes.get(m.id);
    const sources = this.graph.inputs(m.id);
    this.events.nameInput(null);
    this.graph.revertLast();
    if (!node) return;
    this.openMenu(
      { ax: node.x, ay: node.y, sources, sibling: null, atAnchor: true },
      { query: text },
    );
  }

  // ── Input ─────────────────────────────────────────────────────────

  private listen() {
    const el = this.view.canvas;
    el.tabIndex = 0;
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement | Window,
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, fn as EventListener, opts);
      this.detach.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };
    on(el, 'pointerdown', (e) => this.onDown(e));
    on(el, 'pointermove', (e) => this.onMove(e));
    on(el, 'pointerup', (e) => {
      // The middle button pans and holds the info card (06 §3, §4.4). On
      // Linux its release would paste the primary selection (X11, GTK): the
      // canvas took that for a paste and made a note of it at every pan.
      if (e.button === 1) e.preventDefault();
      this.onUp(e);
    });
    on(el, 'auxclick', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    on(el, 'pointercancel', () => this.cancelGesture());
    on(el, 'lostpointercapture', (e) => {
      if (this.activePointer !== e.pointerId) return;
      this.activePointer = null;
      if (this.mode.t !== 'idle' && !(this.mode.t === 'wire' && this.mode.twoClick)) {
        this.cancelGesture();
      }
    });
    on(el, 'pointerleave', () => {
      this.endHoverCard();
      this.pointer.inside = false;
      this.markHover = null;
      this.view.invalidate();
    });
    on(el, 'contextmenu', (e) => {
      e.preventDefault();
      // Mod + the right button is the scissors' alias (06 §6.7), not the menu.
      if (this.mode.t !== 'idle' || this.overlayOpen || cutMod(e)) return;
      const { sx, sy } = this.local(e);
      const hit = this.hitTest(sx, sy);
      let at: MenuTarget = { t: 'empty' };
      // What the menu is for is chosen, and only it: its «Удалить» takes that.
      if (hit.t === 'node' || hit.t === 'port') {
        if (!this.selection.has(hit.id)) this.select([hit.id]);
        else this.current = hit.id;
        this.selectedDot = null;
        at = { t: 'node', id: hit.id };
      } else if (hit.t === 'wire') {
        this.select([]);
        this.selectedWire = [hit.from, hit.to];
        this.selectedDot = null;
        at = { t: 'wire', from: hit.from, to: hit.to };
      } else if (hit.t === 'dot') {
        // A dot has a menu of its own (06 §6.6): a mouse does all its keys do.
        this.select([]);
        this.selectedDot = hit.id;
        at = { t: 'dot', id: hit.id };
      }
      this.view.invalidate();
      this.events.contextMenu?.({ sx, sy, at });
    });
    on(el, 'wheel', (e) => this.onWheel(e), { passive: false });
    // WebKit delivers trackpad pinch as gesture events (06 §3).
    on(el, 'gesturestart' as keyof HTMLElementEventMap, (e) => {
      e.preventDefault();
      this.gestureZoom = this.view.camera.zoom;
    });
    on(el, 'gesturechange' as keyof HTMLElementEventMap, (e) => {
      e.preventDefault();
      const g = e as unknown as { scale: number; clientX: number; clientY: number };
      if (this.gestureZoom === null) return;
      const rect = el.getBoundingClientRect();
      const target = this.gestureZoom * g.scale;
      this.view.camera.zoomAt(
        g.clientX - rect.left,
        g.clientY - rect.top,
        target / this.view.camera.zoom,
      );
      this.view.invalidate();
    });
    on(el, 'gestureend' as keyof HTMLElementEventMap, (e) => {
      e.preventDefault();
      this.gestureZoom = null;
    });
    on(
      window,
      'keydown',
      (e) => {
        // A key between two clicks makes them two clicks, not a double click:
        // a node chosen, a name typed, the node chosen again opens nothing.
        if (!MODIFIER_KEYS.has(e.key)) this.lastClick = NO_CLICK;
        this.onKey(e);
      },
      { capture: true },
    );
    on(window, 'keyup', (e) => {
      this.held.delete(e.code);
      if (e.code === 'MetaLeft' || e.code === 'MetaRight') {
        // macOS drops keyup for keys pressed with Command.
        this.held.clear();
        this.strokeCursor();
      }
      // `Shift` let go: dragged bubbles go free at once (06 §3).
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.shiftChanged(e.shiftKey);
      if (e.code === 'Digit8') this.view.invalidate();
      if (e.code === 'KeyY' || e.code === 'KeyJ') this.strokeCursor();
    });
    on(window, 'blur', () => {
      this.held.clear();
      this.gestureZoom = null;
      this.strokeCursor();
      if (this.mode.t !== 'idle' && this.mode.t !== 'menu' && this.mode.t !== 'name') {
        this.cancelGesture();
      }
    });
  }

  private local(e: { clientX: number; clientY: number }) {
    const r = this.view.canvas.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  private onDown(e: PointerEvent) {
    const { sx, sy } = this.local(e);
    this.view.canvas.focus({ preventScroll: true });
    this.view.stopFlight();
    const m = this.mode;
    if (m.t === 'wire' && m.twoClick && e.button === 0) {
      this.finishWire(sx, sy);
      return;
    }
    if (m.t !== 'idle') return;
    const capture = () => {
      this.activePointer = e.pointerId;
      try {
        this.view.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events in tests may not have an active pointer id.
      }
    };
    this.endHoverCard();
    if (e.button === 1 || (e.button === 0 && this.held.has('Space'))) {
      e.preventDefault(); // no autoscroll on Windows
      capture();
      const hit = e.button === 1 ? this.hitTest(sx, sy) : null;
      const m: Extract<Mode, { t: 'pan' }> = { t: 'pan', lastX: sx, lastY: sy };
      if (hit?.t === 'node') {
        // Held still 200 ms: the card, not a pan (06 §1.3, §4.4).
        m.hold = { id: hit.id, sx, sy, shown: false };
        this.holdTimer = setTimeout(() => {
          if (this.mode !== m || !m.hold || m.hold.shown) return;
          m.hold.shown = true;
          this.showCard(m.hold.id, 'held');
        }, INFO_HOLD_MS);
      }
      this.mode = m;
      return;
    }
    // Scissors (06 §6.7): hold `Y` and stroke with the left button, or Mod + the right.
    if ((e.button === 0 && this.held.has('KeyY')) || (e.button === 2 && cutMod(e))) {
      e.preventDefault();
      if (this.graph.refuses()) return;
      capture();
      this.mode = { t: 'cut', stroke: [{ x: sx, y: sy }], crossed: new Map() };
      this.events.hint('proto.hint.cut');
      this.view.invalidate();
      return;
    }
    // The chain (06 §6.1): hold `J` and stroke through two or more bubbles.
    if (e.button === 0 && this.held.has('KeyJ')) {
      e.preventDefault();
      if (this.graph.refuses()) return;
      capture();
      const m: Extract<Mode, { t: 'chain' }> = { t: 'chain', stroke: [], crossed: [] };
      this.mode = m;
      this.chainTo(m, sx, sy);
      this.events.hint('proto.hint.chain');
      return;
    }
    if (e.button !== 0) return;
    // A mark on the rim: «↗N» opens its list (06 §14), the shortcut of an
    // appearance «Где размещена» (06 §12.2); not a press on the bubble.
    const mark = this.view.markAt(sx, sy);
    const open = mark && (mark.mark === 'external' ? this.events.external : this.events.places);
    if (mark && open) {
      // No mousedown after it: what opens keeps the focus it takes.
      e.preventDefault();
      this.select([mark.id]);
      open({ id: mark.id, sx, sy });
      return;
    }
    capture();
    this.mode = {
      t: 'press',
      hit: this.hitTest(sx, sy),
      sx,
      sy,
      button: e.button,
      alt: e.altKey,
      shift: e.shiftKey,
      mod: e.metaKey || e.ctrlKey,
      overNodes: this.held.has('KeyS'),
    };
  }

  private onMove(e: PointerEvent) {
    const m = this.mode;
    if (
      this.activePointer !== null &&
      e.pointerId !== this.activePointer &&
      m.t !== 'idle' &&
      m.t !== 'menu' &&
      m.t !== 'name' &&
      !(m.t === 'wire' && m.twoClick)
    ) {
      return;
    }
    const { sx, sy } = this.local(e);
    this.pointer = { sx, sy, inside: true };
    switch (m.t) {
      case 'idle': {
        let dirty = false;
        const mark = this.view.markAt(sx, sy);
        if (mark?.id !== this.markHover?.id || mark?.mark !== this.markHover?.mark) {
          this.markHover = mark;
          dirty = true;
        }
        const hit = this.hitTest(sx, sy);
        if (!sameHit(hit, this.hover)) {
          this.hover = hit;
          this.events.hint(hintOf(hit, this.graph, this.events.ghostFile !== undefined));
          this.hoverChanged(hit);
          dirty = true;
        }
        if (dirty) this.view.invalidate();
        return;
      }
      case 'pan':
        if (m.hold?.shown) return;
        if (m.hold && Math.hypot(sx - m.hold.sx, sy - m.hold.sy) >= DRAG_PX) {
          delete m.hold;
          this.clearHoldTimer();
        }
        this.view.camera.panBy(sx - m.lastX, sy - m.lastY);
        m.lastX = sx;
        m.lastY = sy;
        this.view.invalidate();
        return;
      case 'press':
        if (Math.hypot(sx - m.sx, sy - m.sy) >= DRAG_PX) this.startDrag(m, sx, sy, e);
        return;
      case 'drag':
        this.dragTo(m, sx, sy, e);
        return;
      case 'dot':
        this.dotTo(m, sx, sy);
        return;
      case 'wire': {
        const w = this.view.camera.toWorld(sx, sy);
        m.ex = w.x;
        m.ey = w.y;
        const hit = this.hitTest(sx, sy, true);
        const id = hit.t === 'node' || hit.t === 'port' ? hit.id : null;
        m.target = id && !m.sources.includes(id) ? id : null;
        const dot = hit.t === 'dot' ? this.dotEnd(m, hit.id) : null;
        if (!dot !== !m.dot) this.events.hint(dot ? 'proto.hint.wireDot' : 'proto.hint.wireDrag');
        m.dot = dot;
        this.view.invalidate();
        return;
      }
      case 'marquee':
        m.sx1 = sx;
        m.sy1 = sy;
        this.view.invalidate();
        return;
      case 'cut':
        this.cutTo(m, sx, sy);
        return;
      case 'chain':
        this.chainTo(m, sx, sy);
        return;
      case 'arrange':
        this.arrangeTo(m, sx, sy);
        return;
      case 'align':
        this.alignToHand(m, sx, sy);
        return;
      default:
        return;
    }
  }

  private onUp(e: PointerEvent) {
    if (this.activePointer !== null && e.pointerId !== this.activePointer) return;
    this.activePointer = null;
    const { sx, sy } = this.local(e);
    const m = this.mode;
    switch (m.t) {
      case 'pan':
        this.mode = { t: 'idle' };
        this.clearHoldTimer();
        if (m.hold?.shown) this.events.infoCard?.(null);
        return;
      case 'press':
        this.mode = { t: 'idle' };
        this.click(m.hit, sx, sy, e);
        return;
      case 'drag':
        this.dropDrag(m);
        return;
      case 'dot':
        this.dropDot(m);
        return;
      case 'wire':
        if (!m.twoClick) this.finishWire(sx, sy);
        return;
      case 'marquee':
        this.finishMarquee(m);
        return;
      case 'cut':
        this.cutTo(m, sx, sy);
        this.finishCut(m);
        return;
      case 'chain':
        this.chainTo(m, sx, sy);
        this.finishChain(m);
        return;
      case 'arrange':
        this.finishArrange(m);
        return;
      case 'align':
        this.finishAlign(m);
        return;
      default:
        return;
    }
  }

  private click(hit: Hit, sx: number, sy: number, e: PointerEvent) {
    const mod = e.metaKey || e.ctrlKey;
    // When the click happened, not when it is handled: a busy frame between
    // the two clicks of a double click must not split it.
    const now = e.timeStamp;
    const double =
      now - this.lastClick.time < DOUBLE_CLICK_MS &&
      Math.hypot(sx - this.lastClick.sx, sy - this.lastClick.sy) <= DRAG_PX;
    this.lastClick = { time: now, sx, sy };
    // A label is drawn over what lies under it (06 §17): a click on it is its
    // node's — it selects, a double click renames; only the bubble itself
    // goes before it. Before, the click fell through to the empty canvas, and
    // a double click there opened the search window.
    if (hit.t !== 'node' && hit.t !== 'ghost') {
      const id = this.view.labelAt(sx, sy);
      const node = id ? this.graph.nodes.get(id) : undefined;
      if (id && node) {
        if (node.ghostOf) {
          this.resolveGhost(id, e.shiftKey);
          return;
        }
        if (double && !e.shiftKey && !mod) {
          this.select([id]);
          this.current = id;
          this.selectedWire = null;
          this.events.change();
          this.view.invalidate();
          this.openName(id, false);
          return;
        }
        hit = { t: 'node', id };
      }
    }
    if (hit.t === 'ghost') {
      this.resolveGhost(hit.id, e.shiftKey);
      return;
    }
    if (hit.t === 'port') {
      if (this.graph.refuses()) return;
      // A click on the port without moving: the wire is "in hand" (06 §6.1, two-click mode).
      const w = this.view.camera.toWorld(sx, sy);
      this.mode = {
        t: 'wire',
        sources: this.sourcesFor(hit.id),
        ex: w.x,
        ey: w.y,
        target: null,
        twoClick: true,
        via: null,
        dot: null,
      };
      this.events.hint('proto.hint.wireDrag');
      this.view.invalidate();
      return;
    }
    if (hit.t === 'node') {
      // A branch (06 §11): `Alt+Shift` — up the stream, `Alt+Ctrl` — down.
      if (e.altKey && (e.shiftKey || mod)) {
        this.select(branchOf(this.graph, hit.id, e.shiftKey));
        this.current = hit.id;
        this.selectedWire = null;
        this.events.change();
        this.view.invalidate();
        return;
      }
      if (double && !e.shiftKey && !mod) {
        this.select([hit.id]);
        this.current = hit.id;
        this.events.change();
        this.view.invalidate();
        this.events.open?.(hit.id);
        return;
      }
      if (e.shiftKey) this.selection.add(hit.id);
      else if (mod) {
        if (this.selection.has(hit.id)) this.selection.delete(hit.id);
        else this.selection.add(hit.id);
      } else this.select([hit.id]);
      // The node clicked is the current one, unless `Ctrl` took it out (06 §11).
      if (this.selection.has(hit.id)) this.current = hit.id;
      else this.settleCurrent();
      this.selectedWire = null;
      this.events.change();
      this.view.invalidate();
      return;
    }
    if (hit.t === 'wire') {
      // `Alt`+click: a dot on the wire there (06 §6.6).
      if (e.altKey) {
        this.dotOnWire(hit.from, hit.to, sx, sy);
        return;
      }
      this.selectedWire = [hit.from, hit.to];
      this.selectedDot = null;
      this.selection.clear();
      this.events.change();
      this.view.invalidate();
      return;
    }
    if (hit.t === 'dot') {
      // `Alt`+click pins or unpins it (06 §6.6).
      if (e.altKey) this.switchDotPin(hit.id);
      this.selectedDot = hit.id;
      this.selectedWire = null;
      this.selection.clear();
      this.events.change();
      this.view.invalidate();
      return;
    }
    // Empty: the first click clears the selection, the second creates (06 §5.1).
    this.selection.clear();
    this.selectedWire = null;
    this.selectedDot = null;
    this.events.change();
    this.view.invalidate();
    if (double) {
      const w = this.view.camera.toWorld(sx, sy);
      this.openMenu({ ax: w.x, ay: w.y, sources: [], sibling: null, atAnchor: true });
    }
  }

  private startDrag(m: Extract<Mode, { t: 'press' }>, sx: number, sy: number, e: PointerEvent) {
    const hit = m.hit;
    // `S` held: only a selection, whatever the press began on (06 §11).
    if (m.overNodes) {
      this.startMarquee(m, sx, sy, e);
      return;
    }
    // One who only looks (05 §16) moves and wires nothing: it is said as the
    // hand sets out, and the bubbles stay where they are.
    const changes = hit.t === 'wire' ? m.shift : hit.t !== 'empty' && hit.t !== 'ghost';
    if (changes && this.graph.refuses()) {
      this.mode = { t: 'idle' };
      return;
    }
    // `Shift+A` / `Alt+A` on a bubble: the selection aligned to it or spread (06 §9.1).
    if (hit.t === 'node' && this.held.has('KeyA') && (m.shift || m.alt)) {
      const ids = [...new Set([...this.selection, hit.id])].filter(
        (id) => !this.graph.nodes.get(id)?.ghostOf,
      );
      const a: Extract<Mode, { t: 'align' }> = {
        t: 'align',
        how: m.shift ? 'align' : 'distribute',
        sample: hit.id,
        sx: m.sx,
        sy: m.sy,
        ids,
        axis: null,
        shown: null,
      };
      this.mode = a;
      this.alignToHand(a, sx, sy);
      return;
    }
    // `A` held on a bubble: its branch is laid out as the drag goes (06 §9.1).
    if (hit.t === 'node' && this.held.has('KeyA') && this.events.arrange) {
      const a: Extract<Mode, { t: 'arrange' }> = {
        t: 'arrange',
        anchor: hit.id,
        sx: m.sx,
        sy: m.sy,
        up: null,
        ids: [],
        ticket: 0,
        shown: null,
      };
      this.mode = a;
      this.arrangeTo(a, sx, sy);
      return;
    }
    // A ghost stands where its note puts it (06 §14).
    if (hit.t === 'ghost') {
      this.mode = { t: 'idle' };
      return;
    }
    if (hit.t === 'port') {
      const w = this.view.camera.toWorld(sx, sy);
      this.mode = {
        t: 'wire',
        sources: this.sourcesFor(hit.id),
        ex: w.x,
        ey: w.y,
        target: null,
        twoClick: false,
        via: null,
        dot: null,
      };
      this.events.hint('proto.hint.wireDrag');
      return;
    }
    if (hit.t === 'wire' && m.shift) {
      // A branch from the middle of A → B (06 §6.5 «б»): a dot where the
      // wire was grabbed, on every wire that draws that piece, and the new
      // wire from A through it.
      const grab = this.view.camera.toWorld(m.sx, m.sy);
      const at = closestOn(this.pieces(hit.from, hit.to), grab.x, grab.y);
      const route = this.graph.route(hit.from, hit.to);
      const dot: Dot = { id: newId(), x: at.x, y: at.y, pinned: false };
      const w = this.view.camera.toWorld(sx, sy);
      this.selectedWire = null;
      this.mode = {
        t: 'wire',
        sources: [hit.from],
        ex: w.x,
        ey: w.y,
        target: null,
        twoClick: false,
        via: {
          dot,
          fresh: { wire: [hit.from, hit.to], at: at.piece },
          route: [...route.slice(0, at.piece), dot.id],
        },
        dot: null,
      };
      this.events.hint('proto.hint.wireDrag');
      this.view.invalidate();
      return;
    }
    if (hit.t === 'dot') {
      const dot = this.graph.dots.get(hit.id);
      if (!dot) {
        this.mode = { t: 'idle' };
        return;
      }
      if (m.shift) {
        // A new wire from a dot: from its source, through it (06 §6.6).
        const branch = this.dotBranch(hit.id);
        if (!branch) {
          this.mode = { t: 'idle' };
          return;
        }
        const w = this.view.camera.toWorld(sx, sy);
        this.mode = {
          t: 'wire',
          sources: [branch.source],
          ex: w.x,
          ey: w.y,
          target: null,
          twoClick: false,
          via: branch.via,
          dot: null,
        };
        this.events.hint('proto.hint.wireDrag');
        this.view.invalidate();
        return;
      }
      // The dot follows the hand; the graph takes its place at the drop.
      const grab = this.view.camera.toWorld(m.sx, m.sy);
      this.selection.clear();
      this.selectedWire = null;
      this.selectedDot = hit.id;
      const d: Extract<Mode, { t: 'dot' }> = {
        t: 'dot',
        id: hit.id,
        dx: dot.x - grab.x,
        dy: dot.y - grab.y,
      };
      this.mode = d;
      this.dotTo(d, sx, sy);
      this.events.change();
      return;
    }
    if (hit.t === 'node') {
      if (!this.selection.has(hit.id)) this.select([hit.id]);
      this.current = hit.id;
      let ids = [...this.selection];
      let committed = false;
      // `Alt+Ctrl+Shift`: appearances of the nodes, not copies (06 §12.1).
      const appear = m.alt && m.mod && m.shift;
      if (m.alt && !appear) {
        // Alt-drag: an independent copy of the selection follows the cursor (06 §12.1).
        ids = this.copyNodes(ids);
        committed = ids.length > 0;
        this.select(ids);
      }
      const grab = this.view.camera.toWorld(m.sx, m.sy);
      const origin = new Map<string, { x: number; y: number }>();
      for (const id of ids) {
        const p = this.view.nodeAt(id);
        if (p) origin.set(id, { x: p.x, y: p.y });
      }
      this.mode = {
        t: 'drag',
        ids,
        grabX: grab.x,
        grabY: grab.y,
        origin,
        // An appearance leaves the node's chains alone: no shake.
        shaker: ids.length === 1 && !appear ? new ShakeDetector(sx, sy, this.shakePx) : null,
        committed,
        candidate: null,
        how: appear ? 'appear' : m.alt ? 'copy' : 'move',
        into: null,
        out: null,
        client: { x: e.clientX, y: e.clientY },
        lead: ids.includes(hit.id) ? hit.id : (ids[0] ?? hit.id),
        guides: { x: null, y: null },
      };
      this.events.hint('proto.hint.drag');
      this.dragTo(this.mode, sx, sy, e);
      return;
    }
    // From empty space: marquee (06 §11).
    this.startMarquee(m, sx, sy, e);
  }

  /** A marquee from the press: `Shift` adds, `Ctrl` takes away (06 §11). */
  private startMarquee(m: Extract<Mode, { t: 'press' }>, sx: number, sy: number, e: PointerEvent) {
    const mod = e.metaKey || e.ctrlKey;
    this.mode = {
      t: 'marquee',
      sx0: m.sx,
      sy0: m.sy,
      sx1: sx,
      sy1: sy,
      mode: e.shiftKey ? 'add' : mod ? 'sub' : 'set',
    };
    this.events.hint('proto.hint.marquee');
  }

  private dragTo(m: Extract<Mode, { t: 'drag' }>, sx: number, sy: number, e: PointerEvent) {
    m.client = { x: e.clientX, y: e.clientY };
    this.placeDragged(m, sx, sy, e.shiftKey);
    const single = m.ids.length === 1 ? m.ids[0] : undefined;
    if (single === undefined) return;
    // Shake: the node comes out of its chains, still on the cursor (06 §6.7).
    const samples = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const s of samples.length > 0 ? samples : [e]) {
      const p = this.local(s);
      if (m.shaker?.feed(p.sx, p.sy, s.timeStamp)) this.shakeOut(m, single);
    }
    this.aimDrop(m, single);
  }

  /**
   * `Shift` pressed or let go while bubbles are dragged (06 §3): they go
   * along one axis or free at once, where the cursor is, not at its next move.
   */
  private shiftChanged(shift: boolean) {
    const m = this.mode;
    if (m.t !== 'drag') return;
    this.placeDragged(m, this.pointer.sx, this.pointer.sy, shift);
    const single = m.ids.length === 1 ? m.ids[0] : undefined;
    if (single !== undefined) this.aimDrop(m, single);
  }

  /** The dragged bubbles where the cursor at (sx, sy) takes them; `shift` — along one axis. */
  private placeDragged(m: Extract<Mode, { t: 'drag' }>, sx: number, sy: number, shift: boolean) {
    const out = this.events.out ? this.elsewhere(m.client.x, m.client.y) : null;
    if (out !== m.out) {
      m.out = out;
      this.view.invalidate();
    }
    const w = this.view.camera.toWorld(sx, sy);
    // `Shift` held: along the axis the drag went further along from the grab
    // (06 §3, as Figma has it), asked at every move — pressed or let go
    // halfway, it counts at once. Not for an appearance (`Alt+Ctrl+Shift`),
    // nor over another canvas.
    const lock =
      shift && m.how !== 'appear' && !m.out ? lockAxis(w.x - m.grabX, w.y - m.grabY) : null;
    let dx = lock ? lock.dx : w.x - m.grabX;
    let dy = lock ? lock.dy : w.y - m.grabY;
    const freeX = lock?.along !== 'y';
    const freeY = lock?.along !== 'x';
    // The grabbed bubble snaps (06 §3): to its neighbours' centres or the
    // grid, as «Настройки» say, along a free axis only; `X` held — not now,
    // nor over another canvas.
    m.guides = { x: null, y: null };
    const lead = m.origin.get(m.lead);
    if (lead && !m.out && this.snap !== 'off' && !this.held.has('KeyX')) {
      const at = { x: lead.x + dx, y: lead.y + dy };
      let g: { x: number; y: number; gx: number | null; gy: number | null };
      if (this.snap === 'grid') {
        g = { ...snapToGrid(at), gx: null, gy: null };
      } else {
        const moved = new Set(m.ids);
        const cam = this.view.camera;
        const tl = cam.toWorld(0, 0);
        const br = cam.toWorld(this.seen(), this.view.height);
        const seen = { minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y };
        const others: { x: number; y: number }[] = [];
        for (const [id, p] of this.view.eachNode()) {
          if (moved.has(id) || this.graph.nodes.get(id)?.ghostOf) continue;
          // What is in sight pulls; a bubble off the screen does not (06 §3).
          if (inSight(p, seen)) others.push(p);
        }
        g = snapToNodes(at, others, SNAP_PX / cam.zoom);
      }
      if (freeX) dx += g.x - at.x;
      if (freeY) dy += g.y - at.y;
      m.guides = { x: freeX ? g.gx : null, y: freeY ? g.gy : null };
    }
    for (const [id, o] of m.origin) {
      this.view.place(id, o.x + dx, o.y + dy);
      // Its ghosts stand beside it on the way (06 §14).
      for (const g of this.graph.outputs(id)) {
        const ghost = this.graph.nodes.get(g);
        if (ghost?.ghostOf !== id) continue;
        const at = ghostSpot({ x: o.x + dx, y: o.y + dy }, ghost.name);
        this.view.place(g, at.x, at.y);
      }
    }
    this.updateInto(m, sx, sy);
  }

  /** Over a folder's bubble or another canvas the drag goes there, not into a wire. */
  private aimDrop(m: Extract<Mode, { t: 'drag' }>, single: string) {
    if (m.into || m.out || m.how === 'appear') m.candidate = null;
    else this.updateCandidate(m, single);
  }

  /**
   * The folder or project whose bubble is under the cursor (06 §12.1): the
   * drop goes inside once it has rested there 500 ms. An appearance cannot
   * be where the node is (05 §5 rule 3): away from such a bubble, and over
   * one where it lies already, the cursor says «⊘ Нода уже здесь».
   */
  private updateInto(m: Extract<Mode, { t: 'drag' }>, sx: number, sy: number) {
    if (m.out) {
      // Over another canvas (ADR-0015): what its network says to the drop.
      if (m.into) m.into = null;
      const v = this.verdict(m, m.out);
      const key = v === 'cycle' ? 'canvas.inside' : v === 'here' ? 'canvas.isHere' : null;
      this.noteAt(key ? { sx, sy, key } : null);
      return;
    }
    const id = this.events.into ? this.bubbleUnder(sx, sy, m.ids) : null;
    const n = id ? this.graph.nodes.get(id) : undefined;
    const target = n && !n.ghostOf && hasCanvas(n.kind) ? n.id : null;
    if (target !== (m.into?.id ?? null)) {
      m.into = target ? { id: target, since: performance.now() } : null;
      this.view.invalidate();
    }
    const said = m.how === 'appear' && (!m.into || this.verdict(m, m.into.id) === 'here');
    this.noteAt(said ? { sx, sy, key: 'canvas.isHere' } : null);
  }

  /**
   * What network `to` — the bubble under a drag, another canvas's — says to
   * it (05 §5); null — the core has not answered yet.
   */
  private verdict(
    m: Extract<Mode, { t: 'drag' }>,
    to: string | null,
  ): 'ok' | 'cycle' | 'here' | null {
    if (!to) return null;
    const p = this.placeable(to, m.ids);
    if (!p) return null;
    if (m.ids.some((id) => p.cycle.includes(id))) return 'cycle';
    if (m.how === 'appear' && m.ids.some((id) => p.here.includes(id))) return 'here';
    return 'ok';
  }

  /** The drag has rested on a bubble that takes it (06 §12.1). */
  private intoReady(m: Extract<Mode, { t: 'drag' }>, now: number): boolean {
    if (!m.into || now - m.into.since < INTO_HOLD_MS) return false;
    const v = this.verdict(m, m.into.id);
    return v !== 'cycle' && v !== 'here';
  }

  /** The word beside the cursor and the «⊘» cursor (06 §12.1); null takes both away. */
  private noteAt(e: { sx: number; sy: number; key: string } | null) {
    if (!e && !this.noted) return;
    this.noted = e !== null;
    this.view.canvas.style.cursor = e ? 'not-allowed' : '';
    this.events.cursorNote?.(e);
  }

  /** The bubble under a screen point, `except` those (the dragged ones). */
  private bubbleUnder(sx: number, sy: number, except: readonly string[]): string | null {
    // The bubbles that stay put are where the index has them; the dragged ones are left out.
    this.refreshIndex();
    const zoom = this.view.camera.zoom;
    const w = this.view.camera.toWorld(sx, sy);
    const reach = MIN_HIT_PX / zoom;
    let best: { id: string; d: number } | null = null;
    for (const b of this.nodeIndex.search({
      minX: w.x - reach,
      minY: w.y - reach,
      maxX: w.x + reach,
      maxY: w.y + reach,
    })) {
      if (except.includes(b.id)) continue;
      const p = this.view.nodeAt(b.id);
      if (!p) continue;
      const d = hexDist(w.x - p.x, w.y - p.y);
      if (d <= Math.max(p.r * HEX_IN, reach) && (!best || d < best.d)) best = { id: b.id, d };
    }
    return best?.id ?? null;
  }

  private shakeOut(m: Extract<Mode, { t: 'drag' }>, id: string) {
    const node = this.graph.nodes.get(id);
    if (!node) return;
    let result = { inputs: 0, healed: false };
    const label = { key: 'proto.change.shake', params: { name: node.name } };
    const step = (tx: Tx) => {
      result = shake(this.graph, tx, id);
    };
    if (m.committed) this.graph.amend(step, label);
    else m.committed = this.graph.transaction(label, step) !== null;
    if (result.inputs >= 2) {
      this.events.toast({ key: 'proto.toast.notHealed', params: { n: result.inputs } });
    }
    this.events.hint('proto.hint.dragInsert');
  }

  /** Drop candidate: the wire nearest the dragged bubble, held 200 ms (06 §6.4). */
  private updateCandidate(m: Extract<Mode, { t: 'drag' }>, id: string) {
    this.refreshIndex();
    const p = this.view.nodeAt(id);
    if (!p || !canInsert(this.graph, id)) {
      m.candidate = null;
      return;
    }
    const reach = p.r + DROP_PX / this.view.camera.zoom;
    let best: {
      from: string;
      to: string;
      piece: number;
      dist: number;
      x: number;
      y: number;
    } | null = null;
    for (const b of this.wireIndex.search({
      minX: p.x - reach,
      minY: p.y - reach,
      maxX: p.x + reach,
      maxY: p.y + reach,
    })) {
      if (b.id === id || b.to === id) continue;
      const c = closestOn(this.pieces(b.id, b.to), p.x, p.y);
      if (c.dist <= reach && (!best || c.dist < best.dist)) best = { from: b.id, to: b.to, ...c };
    }
    if (!best) {
      m.candidate = null;
      return;
    }
    const was = m.candidate;
    if (was && was.from === best.from && was.to === best.to && was.piece === best.piece) {
      was.x = best.x;
      was.y = best.y;
    } else {
      const shifted = downstream(this.graph, best.to);
      shifted.delete(best.from);
      shifted.delete(id);
      m.candidate = {
        from: best.from,
        to: best.to,
        piece: best.piece,
        since: performance.now(),
        x: best.x,
        y: best.y,
        shifted,
      };
    }
    this.view.invalidate();
  }

  private candidateReady(m: Extract<Mode, { t: 'drag' }>, now: number): boolean {
    return (
      m.candidate !== null && now - m.candidate.since >= DROP_HOLD_MS && !this.held.has('Digit8')
    );
  }

  private dropDrag(m: Extract<Mode, { t: 'drag' }>) {
    this.mode = { t: 'idle' };
    this.noteAt(null);
    if (m.out) {
      // Another canvas takes them (ADR-0015): here they go back; the core
      // moves them there, and both networks are read again.
      this.view.settle(m.origin.keys());
      const v = this.verdict(m, m.out);
      if (v !== 'cycle' && v !== 'here') {
        const { ids, out: net, how, committed: amend } = m;
        this.events.out?.({ ids, net, how, amend, clientX: m.client.x, clientY: m.client.y });
      }
      this.afterGesture();
      return;
    }
    if (m.into && this.intoReady(m, performance.now())) {
      // An appearance leaves the nodes where they were; moved or copied, the
      // network read again takes them away.
      if (m.how === 'appear') this.view.settle(m.origin.keys());
      this.events.into?.({ ids: m.ids, into: m.into.id, how: m.how, amend: m.committed });
      this.afterGesture();
      return;
    }
    if (m.how === 'appear') {
      // An appearance cannot land on the same canvas or a disallowed target (05 §5).
      if (m.committed) this.graph.revertLast();
      this.view.settle(m.origin.keys());
      this.afterGesture();
      return;
    }
    const single = m.ids.length === 1 ? m.ids[0] : undefined;
    const c = m.candidate;
    const positions = m.ids.map((id) => ({ id, p: this.view.nodeAt(id) }));
    if (
      single !== undefined &&
      c &&
      this.candidateReady(m, performance.now()) &&
      canInsert(this.graph, single) &&
      this.graph.hasEdge(c.from, c.to)
    ) {
      const node = this.graph.nodes.get(single);
      const a = this.view.nodeAt(c.from);
      const b = this.view.nodeAt(c.to);
      if (node && a && b) {
        const len = Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1e-4);
        const shift = 2 * this.radius(node) + INSERT_GAP;
        const ux = ((b.x - a.x) / len) * shift;
        const uy = ((b.y - a.y) / len) * shift;
        const from = this.graph.nodes.get(c.from)?.name ?? '';
        const to = this.graph.nodes.get(c.to)?.name ?? '';
        const label = { key: 'proto.change.insert', params: { name: node.name, from, to } };
        const step = (tx: Tx) => {
          if (!insertIntoWire(this.graph, tx, single, c.from, c.to, c.piece)) return;
          tx.move(single, c.x, c.y);
          for (const id of c.shifted) {
            const n = this.graph.nodes.get(id);
            if (n) tx.move(id, n.x + ux, n.y + uy);
          }
        };
        if (m.committed) this.graph.amend(step, label);
        else this.commitPlaces(m.ids, label, step);
        this.afterGesture();
        return;
      }
    }
    const label =
      m.ids.length === 1
        ? {
            key: 'proto.change.move',
            params: { name: this.graph.nodes.get(m.ids[0] ?? '')?.name ?? '' },
          }
        : { key: 'proto.change.moveMany', params: { n: m.ids.length } };
    const step = (tx: Tx) => {
      for (const { id, p } of positions) if (p) tx.move(id, p.x, p.y);
    };
    if (m.committed) this.graph.amend(step);
    else this.commitPlaces(m.ids, label, step);
    this.afterGesture();
  }

  /**
   * The step of a gesture that has shown the nodes where it puts them. Not
   * one's to make any more (05 §16: the role was lowered as the hand went) —
   * they go back.
   */
  private commitPlaces(ids: Iterable<string>, label: ChangeLabel, step: (tx: Tx) => void) {
    if (!this.graph.transaction(label, step)) this.view.settle(ids);
  }

  private finishWire(sx: number, sy: number) {
    const m = this.mode;
    if (m.t !== 'wire') return;
    this.mode = { t: 'idle' };
    const hit = this.hitTest(sx, sy, true);
    const target = hit.t === 'node' || hit.t === 'port' ? hit.id : null;
    if (target && !m.sources.includes(target)) {
      const name = this.graph.nodes.get(target)?.name ?? '';
      const via = m.via;
      // A wire that is already there makes no dot either.
      const made =
        via && m.sources.every((s) => this.graph.hasEdge(s, target))
          ? null
          : this.graph.transaction({ key: 'proto.change.connect', params: { name } }, (tx) =>
              this.wireUp(tx, m.sources, target, via),
            );
      if (!made && !this.graph.locked) this.events.toast({ key: 'proto.toast.exists' });
      this.afterGesture();
      return;
    }
    if (target) {
      this.afterGesture();
      return;
    }
    // Released on a dot: the branch through it, or nothing — a note is never
    // made on a dot (06 §6.6, ☑ Q-06-30).
    if (hit.t === 'dot') {
      const end = this.dotEnd(m, hit.id);
      if (end) this.branchTo(end);
      this.afterGesture();
      return;
    }
    // Released on empty space: a note at once, then its name (06 §5.5, ☑ Q-06-2).
    const w = this.view.camera.toWorld(sx, sy);
    const node = newNode({
      id: newId(),
      name: '',
      kind: 'note',
      icon: this.view.iconFor('note'),
      x: w.x,
      y: w.y,
    });
    const made = this.graph.transaction(
      { key: 'proto.change.create', params: { name: '' } },
      (tx) => {
        tx.add(node);
        this.wireUp(tx, m.sources, node.id, m.via);
      },
    );
    if (!made) {
      this.afterGesture();
      return;
    }
    this.select([node.id]);
    this.openName(node.id, true);
  }

  /**
   * Wires from `sources` to `target` in step `tx`; through a branch's dot
   * (06 §6.5 «б»): a new dot goes first onto every wire that draws the piece
   * it was made on, then the new wire through it.
   */
  private wireUp(tx: Tx, sources: readonly string[], target: string, via: Via | null | undefined) {
    if (!via) {
      for (const s of sources) tx.connect(s, target);
      return;
    }
    if (via.fresh) {
      const [from, to] = via.fresh.wire;
      const at = via.fresh.at;
      tx.putDot(via.dot);
      for (const [f, t] of this.alongPiece(from, to, at)) {
        const route = this.graph.route(f, t);
        tx.route(f, t, [...route.slice(0, at), via.dot.id, ...route.slice(at)]);
      }
    }
    for (const s of sources) if (tx.connect(s, target)) tx.route(s, target, via.route);
  }

  /**
   * The wires that draw piece `piece` of wire `from → to` (05 §9.2): a piece
   * that ends at a dot is every wire's that goes the same way to that dot.
   */
  private alongPiece(from: string, to: string, piece: number): [string, string][] {
    const route = this.graph.route(from, to);
    if (piece >= route.length) return [[from, to]];
    const head = route.slice(0, piece + 1);
    return this.graph
      .outputs(from)
      .filter((t) => {
        const r = this.graph.route(from, t);
        return head.every((d, i) => r[i] === d);
      })
      .map((t): [string, string] => [from, t]);
  }

  /** A dot on wire `from → to` where (sx, sy) is closest (06 §6.6): `Alt`+click, `.`. */
  private dotOnWire(from: string, to: string, sx: number, sy: number) {
    const w = this.view.camera.toWorld(sx, sy);
    const at = closestOn(this.pieces(from, to), w.x, w.y);
    const dot: Dot = { id: newId(), x: at.x, y: at.y, pinned: false };
    this.graph.transaction({ key: 'proto.change.dot.add' }, (tx) => {
      tx.putDot(dot);
      for (const [f, t] of this.alongPiece(from, to, at.piece)) {
        const route = this.graph.route(f, t);
        tx.route(f, t, [...route.slice(0, at.piece), dot.id, ...route.slice(at.piece)]);
      }
    });
    this.selection.clear();
    this.selectedWire = null;
    this.selectedDot = this.graph.dots.has(dot.id) ? dot.id : null;
    this.events.change();
    this.view.invalidate();
  }

  /**
   * A new wire through dot `id` (06 §6.6): from the source of the wires
   * through it, along their route up to it. Null — none goes through it.
   */
  private dotBranch(id: string): Branch | null {
    const dot = this.graph.dots.get(id);
    const [through] = this.graph.wiresThrough(id);
    if (!dot || !through) return null;
    const route = this.graph.route(through[0], through[1]);
    const via: Via = { dot, fresh: null, route: route.slice(0, route.indexOf(id) + 1) };
    return { source: through[0], via };
  }

  /**
   * What wire `m` let go on dot `id` makes (06 §6.6, ☑ Q-06-30): the branch
   * from the dot's source to the wire's sources. Null — nothing: a branch
   * drawn from a wire or a dot already, a dot no wire goes through, a wire
   * from the dot's source alone.
   */
  private dotEnd(m: Extract<Mode, { t: 'wire' }>, id: string): DotEnd | null {
    const branch = m.via ? null : this.dotBranch(id);
    const to = branch ? m.sources.filter((s) => s !== branch.source) : [];
    return branch && to.length > 0 ? { ...branch, to } : null;
  }

  /** The branch of a wire let go on a dot, one step of undo; there already — the toast (06 §6.1). */
  private branchTo(end: DotEnd) {
    const fresh = end.to.filter((s) => !this.graph.hasEdge(end.source, s));
    const name = this.graph.nodes.get(end.source)?.name ?? '';
    const made =
      fresh.length > 0 &&
      this.graph.transaction({ key: 'proto.change.connect', params: { name } }, (tx) => {
        for (const s of fresh) this.wireUp(tx, [end.source], s, end.via);
      });
    if (!made && !this.graph.locked) this.events.toast({ key: 'proto.toast.exists' });
  }

  /** A dragged dot under the hand (06 §6.6): drawn there, the graph untouched. */
  private dotTo(m: Extract<Mode, { t: 'dot' }>, sx: number, sy: number) {
    const w = this.view.camera.toWorld(sx, sy);
    this.view.dragDot(m.id, { x: w.x + m.dx, y: w.y + m.dy });
  }

  /** The dot dropped: one step of undo, its new place. */
  private dropDot(m: Extract<Mode, { t: 'dot' }>) {
    this.mode = { t: 'idle' };
    const dot = this.graph.dots.get(m.id);
    const at = this.view.dotAt(m.id);
    this.view.dragDot(m.id, null);
    if (dot && at) {
      this.graph.transaction({ key: 'proto.change.dot.move' }, (tx) =>
        tx.putDot({ ...dot, x: at.x, y: at.y }),
      );
    }
    this.afterGesture();
  }

  private finishMarquee(m: Extract<Mode, { t: 'marquee' }>) {
    this.mode = { t: 'idle' };
    const a = this.view.camera.toWorld(Math.min(m.sx0, m.sx1), Math.min(m.sy0, m.sy1));
    const b = this.view.camera.toWorld(Math.max(m.sx0, m.sx1), Math.max(m.sy0, m.sy1));
    this.refreshIndex();
    const hits = this.nodeIndex
      .search({ minX: a.x, minY: a.y, maxX: b.x, maxY: b.y })
      .map((h) => h.id)
      .filter((id) => !this.graph.nodes.get(id)?.ghostOf);
    if (m.mode === 'set') this.selection.clear();
    const added: GraphNode[] = [];
    for (const id of hits) {
      if (m.mode === 'sub') this.selection.delete(id);
      else if (!this.selection.has(id)) {
        this.selection.add(id);
        const n = this.graph.nodes.get(id);
        if (n) added.push(n);
      }
    }
    // The band takes its nodes in at once: the last one is the nearest to the hand.
    this.settleCurrent(nearestTo(this.view.camera.toWorld(m.sx1, m.sy1), added));
    this.afterGesture();
  }

  /** The stroke goes on to (sx, sy): wires it crosses on the way are marked (06 §6.7). */
  private cutTo(m: Extract<Mode, { t: 'cut' }>, sx: number, sy: number) {
    const last = m.stroke.at(-1);
    if (!last || Math.hypot(sx - last.x, sy - last.y) < CUT_STEP_PX) return;
    m.stroke.push({ x: sx, y: sy });
    this.refreshIndex();
    const cam = this.view.camera;
    const p = cam.toWorld(last.x, last.y);
    const q = cam.toWorld(sx, sy);
    for (const b of this.wireIndex.search({
      minX: Math.min(p.x, q.x),
      minY: Math.min(p.y, q.y),
      maxX: Math.max(p.x, q.x),
      maxY: Math.max(p.y, q.y),
    })) {
      const key = wireKey(b.id, b.to);
      if (m.crossed.has(key) || this.textWire(b.id, b.to)) continue;
      if (crossingOn(this.pieces(b.id, b.to), p.x, p.y, q.x, q.y)) {
        m.crossed.set(key, { from: b.id, to: b.to });
      }
    }
    this.view.invalidate();
  }

  /** Every wire the stroke crossed goes, one step of undo (05 §8.4 «Разрезать ножом»). */
  private finishCut(m: Extract<Mode, { t: 'cut' }>) {
    this.mode = { t: 'idle' };
    const cut = [...m.crossed.values()];
    if (cut.length > 0) {
      this.graph.transaction({ key: 'proto.change.cut', params: { n: cut.length } }, (tx) => {
        for (const w of cut) tx.disconnect(w.from, w.to);
      });
      if (this.selectedWire && m.crossed.has(wireKey(...this.selectedWire))) {
        this.selectedWire = null;
      }
    }
    this.afterGesture();
  }

  /**
   * The chain's stroke on to (sx, sy): the bubbles it passes through join
   * the chain in the order it reaches them (06 §6.1); ghosts take no wires.
   */
  private chainTo(m: Extract<Mode, { t: 'chain' }>, sx: number, sy: number) {
    const last = m.stroke.at(-1);
    if (last && Math.hypot(sx - last.x, sy - last.y) < CUT_STEP_PX) return;
    m.stroke.push({ x: sx, y: sy });
    this.refreshIndex();
    const cam = this.view.camera;
    const p = cam.toWorld(last?.x ?? sx, last?.y ?? sy);
    const q = cam.toWorld(sx, sy);
    const slack = MIN_HIT_PX / cam.zoom;
    const touched: { id: string; t: number }[] = [];
    for (const b of this.nodeIndex.search({
      minX: Math.min(p.x, q.x) - slack,
      minY: Math.min(p.y, q.y) - slack,
      maxX: Math.max(p.x, q.x) + slack,
      maxY: Math.max(p.y, q.y) + slack,
    })) {
      const n = this.view.nodeAt(b.id);
      if (!n || m.crossed.includes(b.id) || this.graph.nodes.get(b.id)?.ghostOf) continue;
      // As the hit test reaches: the hexagon, 24 px across at least (07 §4.10).
      const t = touchAt(p, q, n, Math.max(n.r * HEX_IN, slack));
      if (t !== null) touched.push({ id: b.id, t });
    }
    touched.sort((a, b) => a.t - b.t);
    for (const { id } of touched) m.crossed.push(id);
    this.view.invalidate();
  }

  /** Each bubble to the next, one step of undo; wires there already stay (06 §6.1). */
  private finishChain(m: Extract<Mode, { t: 'chain' }>) {
    this.mode = { t: 'idle' };
    const wires = chainWires(m.crossed, (a, b) => this.graph.hasEdge(a, b));
    if (wires.length > 0) {
      this.graph.transaction({ key: 'proto.change.chain', params: { n: wires.length } }, (tx) => {
        for (const [from, to] of wires) tx.connect(from, to);
      });
    }
    this.afterGesture();
  }

  /**
   * `A` + drag on to (sx, sy) (06 §9.1): up or left — the branch up the
   * stream is laid out, down or right — the one below; a selection the
   * bubble is in is laid out instead. A turn the other way asks again.
   */
  private arrangeTo(m: Extract<Mode, { t: 'arrange' }>, sx: number, sy: number) {
    const dx = sx - m.sx;
    const dy = sy - m.sy;
    if (Math.hypot(dx, dy) < DRAG_PX) return;
    const up = Math.abs(dx) > Math.abs(dy) ? dx < 0 : dy < 0;
    if (up === m.up) return;
    if (m.shown) this.view.settle(m.ids);
    m.up = up;
    m.shown = null;
    const chosen = this.selection.has(m.anchor) && this.selection.size > 1;
    // Ghosts stand by their notes (06 §14): a layout moves the notes.
    m.ids = chosen
      ? [...this.selection].filter((id) => !this.graph.nodes.get(id)?.ghostOf)
      : branchOf(this.graph, m.anchor, up);
    m.ticket = ++this.arrangeTicket;
    this.events.hint('proto.hint.drag');
    this.events.arrange?.({ ids: m.ids, anchor: m.anchor, ticket: m.ticket });
  }

  /**
   * The layout `A` + drag asked for: shown as the drag goes, committed if
   * the release came first. Positions are `[x, y]` per id of the request.
   */
  arranged(ticket: number, pos: Float32Array): void {
    const at = (ids: readonly string[]) =>
      new Map(ids.map((id, i) => [id, { x: pos[i * 2] ?? 0, y: pos[i * 2 + 1] ?? 0 }]));
    const m = this.mode;
    if (m.t === 'arrange' && m.ticket === ticket) {
      m.shown = at(m.ids);
      for (const [id, p] of m.shown) this.view.place(id, p.x, p.y);
      this.view.invalidate();
      return;
    }
    const late = this.arrangeOnArrival;
    if (late?.ticket !== ticket) return;
    this.arrangeOnArrival = null;
    this.commitArrange(at(late.ids));
  }

  /** The release: the layout shown is one step of undo; one still on its way, when it comes. */
  private finishArrange(m: Extract<Mode, { t: 'arrange' }>) {
    this.mode = { t: 'idle' };
    if (m.shown) this.commitArrange(m.shown);
    else if (m.up !== null) this.arrangeOnArrival = { ticket: m.ticket, ids: m.ids };
    this.afterGesture();
  }

  private commitArrange(shown: Map<string, { x: number; y: number }>) {
    const moved = [...shown].filter(([id]) => this.graph.nodes.has(id));
    if (moved.length === 0) return;
    const label = { key: 'proto.change.layout', params: { n: moved.length } };
    this.commitPlaces(shown.keys(), label, (tx) => {
      for (const [id, p] of moved) tx.move(id, p.x, p.y);
    });
  }

  /**
   * `Shift+A` / `Alt+A` and a drag (06 §9.1): past the drag threshold the
   * larger motion picks the axis — sideways a row or a spread along x, up
   * or down a column or a spread along y — and the bubbles go there.
   */
  private alignToHand(m: Extract<Mode, { t: 'align' }>, sx: number, sy: number) {
    const dx = sx - m.sx;
    const dy = sy - m.sy;
    if (Math.hypot(dx, dy) < DRAG_PX) return;
    const axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    if (axis === m.axis) return;
    m.axis = axis;
    m.shown = this.lined(m.ids, m.sample, m.how, axis);
    this.view.settle(m.ids);
    for (const [id, p] of m.shown) this.view.place(id, p.x, p.y);
    this.view.invalidate();
  }

  /** Where `ids` go: in the sample's row or column, or spread along the axis (06 §9.1). */
  private lined(
    ids: readonly string[],
    sample: string,
    how: 'align' | 'distribute',
    axis: 'x' | 'y',
  ): Map<string, { x: number; y: number }> {
    const points = new Map<string, { x: number; y: number }>();
    for (const id of ids) {
      const n = this.graph.nodes.get(id);
      if (n) points.set(id, { x: n.x, y: n.y });
    }
    const s = this.graph.nodes.get(sample);
    if (how === 'distribute') return distribute(points, axis);
    return s ? alignTo(points, s, axis === 'x' ? 'row' : 'column') : points;
  }

  /** The release: what was shown, one step of undo. */
  private finishAlign(m: Extract<Mode, { t: 'align' }>) {
    this.mode = { t: 'idle' };
    if (m.shown && m.axis) this.commitLine(m.shown, m.how, m.axis);
    this.afterGesture();
  }

  private commitLine(
    shown: Map<string, { x: number; y: number }>,
    how: 'align' | 'distribute',
    axis: 'x' | 'y',
  ) {
    const moved = [...shown].filter(([id, p]) => {
      const n = this.graph.nodes.get(id);
      return n && (n.x !== p.x || n.y !== p.y);
    });
    if (moved.length === 0) {
      this.view.settle(shown.keys());
      return;
    }
    const key =
      how === 'distribute'
        ? 'proto.change.distribute'
        : axis === 'x'
          ? 'proto.change.alignRow'
          : 'proto.change.alignColumn';
    this.commitPlaces(shown.keys(), { key, params: { n: shown.size } }, (tx) => {
      for (const [id, p] of moved) tx.move(id, p.x, p.y);
    });
  }

  /** A cross-hair while `Y` or `J` is held over the canvas: the left button strokes now. */
  private strokeCursor() {
    this.view.canvas.style.cursor =
      this.held.has('KeyY') || this.held.has('KeyJ') ? 'crosshair' : '';
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    this.view.stopFlight();
    const { sx, sy } = this.local(e);
    const cam = this.view.camera;
    const scale = e.deltaMode === 1 ? 16 : 1;
    if (e.ctrlKey) {
      // Pinch in Chromium and WebView2 arrives as ctrl+wheel (06 §3).
      if (this.gestureZoom === null) cam.zoomAt(sx, sy, Math.exp(-e.deltaY * scale * 0.01));
    } else if (this.wheelMode === 'trackpad') {
      cam.panBy(-e.deltaX * scale, -e.deltaY * scale);
    } else if (e.shiftKey) {
      cam.panBy(-(e.deltaY || e.deltaX) * scale, 0);
    } else {
      cam.zoomAt(sx, sy, Math.exp(-e.deltaY * scale * 0.0015));
    }
    this.view.invalidate();
  }

  private onKey(e: KeyboardEvent) {
    if (e.isComposing || this.overlayOpen) return;
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.tagName === 'INPUT' ||
        t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' ||
        t.isContentEditable)
    ) {
      return;
    }
    // A button's `Enter`, a list's arrows, `Tab` on through the Chrome: the
    // focused control's own, not the canvas's too (06 §1.1).
    const plain = !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey);
    if (takenByFocus(t, e.key, this.view.canvas, e.code, plain)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (!e.repeat && !e.metaKey) this.held.add(e.code);
    switch (e.code) {
      case 'Tab': {
        e.preventDefault();
        this.tabKey(e.shiftKey);
        return;
      }
      case 'Escape':
        if (this.mode.t !== 'idle') this.cancelGesture();
        else {
          // A cut is taken back (☑ Q-06-17), the selection cleared.
          this.events.uncut?.();
          this.selection.clear();
          this.selectedWire = null;
          this.selectedDot = null;
          this.events.change();
        }
        this.view.invalidate();
        return;
      case 'ShiftLeft':
      case 'ShiftRight':
        // Bubbles dragged go along one axis at once (06 §3), not at the next move.
        if (!e.repeat) this.shiftChanged(e.shiftKey);
        return;
      case 'Period': {
        // `.` over a wire: a dot there (06 §6.6).
        const h = this.hover;
        if (mod || e.altKey || this.mode.t !== 'idle' || h.t !== 'wire') return;
        e.preventDefault();
        this.dotOnWire(h.from, h.to, this.pointer.sx, this.pointer.sy);
        return;
      }
      case 'KeyZ':
        // `Z` alone — the icon palette (06 §2, 07 §6.3); with `Ctrl` — undo.
        if (!mod) {
          if (e.shiftKey || e.altKey) return;
          e.preventDefault();
          this.act('icons');
          return;
        }
        e.preventDefault();
        this.act(e.shiftKey ? 'redo' : 'undo');
        return;
      case 'KeyX':
        // `Ctrl+X` — cut (06 §12.1), `Ctrl+Shift+X` — out of the chain.
        if (!mod || e.altKey) return;
        e.preventDefault();
        this.act(e.shiftKey ? 'extract' : 'cut');
        return;
      case 'KeyC':
        if (e.altKey) return;
        if (mod && !e.shiftKey) {
          // Nothing chosen: the browser copies what it would.
          if (this.selection.size === 0) return;
          e.preventDefault();
          this.act('copy');
        } else if (!mod && e.shiftKey) {
          e.preventDefault();
          this.act('wrap');
        } else if (!mod) {
          // `C` alone — the colour palette (06 §2.1).
          e.preventDefault();
          this.act('colors');
        }
        return;
      case 'KeyP':
        // `P` — the panel of the current node; `Ctrl+P` is the search's.
        if (mod || e.altKey || e.shiftKey) return;
        e.preventDefault();
        this.act('panel');
        return;
      case 'KeyD':
        // `Ctrl+D` — copies beside (06 §12.1); the browser's bookmark is not ours.
        if (!mod || e.altKey || e.shiftKey || this.selection.size === 0) return;
        e.preventDefault();
        this.act('duplicate');
        return;
      case 'KeyV': {
        // Nodes cut or copied paste here; anything else is the browser's paste (13 §3.9).
        if (!mod || e.altKey || this.mode.t !== 'idle') return;
        const at = this.pasteSpot();
        if (at && this.events.paste?.({ appearance: e.shiftKey, ...at })) e.preventDefault();
        return;
      }
      case 'KeyA':
        if (!mod) return;
        e.preventDefault();
        this.act('selectAll');
        return;
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        // `Shift` — «Удалить везде», else «Убрать отсюда» (06 §12.3).
        this.act(e.shiftKey ? 'deleteEverywhere' : 'delete');
        return;
      case 'F2':
        this.act('rename');
        return;
      case 'KeyH':
        if (mod) return;
        this.act('fitAll');
        return;
      case 'KeyM':
        if (mod) return;
        this.act('map');
        return;
      case 'KeyO':
        if (mod || e.altKey || e.shiftKey) return;
        this.act('minimap');
        return;
      case 'KeyS':
        if (mod || !e.shiftKey) return;
        e.preventDefault();
        this.act('wireStyle');
        return;
      case 'KeyY':
      case 'KeyJ':
        if (mod) return;
        this.strokeCursor();
        return;
      case 'KeyI': {
        if (mod || e.altKey) return;
        // `Shift+I` keeps the card of the node under the cursor, else of the current one (06 §4.4).
        if (e.shiftKey) {
          const id = this.hoverNode() ?? this.currentChosen();
          if (!id) return;
          e.preventDefault();
          this.endHoverCard();
          this.showCard(id, 'kept');
          return;
        }
        // `I` dives in as `Enter` does (06 §10.1).
        if (!this.currentChosen()) return;
        e.preventDefault();
        this.act('open');
        return;
      }
      case 'KeyR':
      case 'KeyQ':
      case 'KeyE': {
        const flag = FLAG_KEYS[e.code];
        if (mod || e.shiftKey || e.altKey || !flag) return;
        e.preventDefault();
        this.switchFlag(flag);
        return;
      }
      case 'KeyL':
        if (mod) return;
        this.act('layout');
        return;
      case 'KeyU':
        if (mod) return;
        this.act('up');
        return;
      case 'Enter':
      case 'NumpadEnter': {
        const id = this.currentChosen();
        if (!id || e.altKey) return;
        e.preventDefault();
        // 06 §13.1: `Shift+Enter` — over the canvas, `Ctrl+Enter` — docked right.
        this.events.open?.(id, e.shiftKey ? 'full' : mod ? 'pinned' : 'float');
        return;
      }
      case 'KeyG':
      case 'KeyF':
        if (mod) return;
        this.act('frame');
        return;
      case 'Equal':
      case 'NumpadAdd':
        this.act('zoomIn');
        return;
      case 'Minus':
      case 'NumpadSubtract':
        this.act('zoomOut');
        return;
      case 'Digit0':
        this.act('zoomReset');
        return;
      case 'PageUp':
      case 'PageDown': {
        if (mod) return;
        e.preventDefault();
        const down = e.code === 'PageDown';
        // `Alt`: the outgoing or the incoming wire, again — the next (06 §6.1).
        if (e.altKey) {
          const id = wiresFrom(this.selection, this.current, this.selectedWire);
          if (id && !e.shiftKey) this.stepWire(id, down);
          return;
        }
        // Along the chain; with Shift — to the neighbours; none chosen — the
        // node in the middle of the view, as the arrows (06 §10.3).
        this.step(pageStep(this.graph, this.currentChosen(), down, e.shiftKey, this.middle()));
        return;
      }
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowDown': {
        if (e.altKey) return;
        if (mod) {
          // The selection moves a grid step, with `Shift` four units (06 §17).
          e.preventDefault();
          const d = e.shiftKey ? NUDGE_FINE : NUDGE_GRID;
          const [ux, uy] = NUDGE_DIRS[e.code] ?? [0, 0];
          this.nudge(ux * d, uy * d);
          return;
        }
        // To the nearest node that way (06 §10.3), with `Shift` — to a node wired
        // to this one (owner 2026-11-15; `Shift` panned before); none chosen —
        // the one in the middle of the view, not the current one left unchosen.
        e.preventDefault();
        const dir = ARROWS[e.code] ?? 'right';
        const from = this.currentChosen();
        this.step(
          e.shiftKey && from
            ? wiredStep(this.graph, from, dir)
            : arrowStep(this.graph, from, dir, this.middle()),
        );
        return;
      }
      default:
        return;
    }
  }

  /**
   * `Ctrl+F`, `Ctrl+O`, `Ctrl+P` (09 §3.1): the search window with nothing
   * wired from the selection; a node made in it goes to the middle of the
   * canvas in sight, beside a node that is there.
   */
  openFind(query = '', lead: Exclude<SearchLead, 'create'> = 'nodes'): void {
    if (this.mode.t === 'idle') this.openMenu(this.finding(), { lead, query });
  }

  /** The window opened to find: nothing to wire from, a new node in the middle in sight. */
  private finding(): Extract<Mode, { t: 'menu' }> {
    const at = this.middle();
    return { t: 'menu', ax: at.x, ay: at.y, sources: [], sibling: null, atAnchor: false };
  }

  /**
   * `Tab` (06 §5.1): the search window to make a node — at the free end of a
   * wire being drawn, else at the cursor; `Shift+Tab` — a sibling.
   */
  private tabKey(shift: boolean) {
    const m = this.mode;
    if (m.t === 'wire') {
      this.openMenu({
        ax: m.ex,
        ay: m.ey,
        sources: m.sources,
        sibling: null,
        atAnchor: true,
        via: m.via,
      });
      return;
    }
    if (m.t !== 'idle') return;
    const { sx, sy } = this.anchorScreen();
    const w = this.view.camera.toWorld(sx, sy);
    if (shift && this.current && this.selection.size === 1) {
      this.openMenu({
        ax: w.x,
        ay: w.y,
        sources: [],
        sibling: this.current,
        atAnchor: false,
      });
      return;
    }
    this.openMenu({
      ax: w.x,
      ay: w.y,
      sources: [...this.selection],
      sibling: null,
      // At the cursor only when it is over the canvas; from the panel or the
      // bar a new node finds a free place beside (review 2026-10-24).
      atAnchor: this.selection.size === 0 && this.pointer.inside,
    });
  }

  /**
   * Where a new node, a paste or a palette goes (06 §5.4, §12.1): the cursor
   * over the canvas, else the current node while it is chosen, else the
   * middle of the view — after `Esc` too, not the node left unchosen.
   */
  private anchorScreen(): { sx: number; sy: number } {
    if (this.pointer.inside) return { sx: this.pointer.sx, sy: this.pointer.sy };
    const id = this.currentChosen();
    const p = id ? this.view.nodeAt(id) : null;
    if (p) {
      const s = this.view.camera.toScreen(p.x, p.y);
      return { sx: s.x, sy: s.y };
    }
    return { sx: this.seen() / 2, sy: this.view.height / 2 };
  }

  private openMenu(
    m: Omit<Extract<Mode, { t: 'menu' }>, 't'>,
    ask: { lead?: SearchLead; query?: string; named?: string } = {},
  ) {
    if (this.graph.locked && ask.lead === undefined) {
      // One who only looks (05 §16) makes nothing and wires nothing: they find.
      this.openMenu(this.finding(), { lead: 'nodes', query: ask.query ?? '' });
      return;
    }
    this.mode = { ...m, t: 'menu' };
    const beside = m.sibling === null ? [] : this.graph.inputs(m.sibling);
    this.events.search({
      lead: 'create',
      query: '',
      ...ask,
      from: [...m.sources],
      beside,
    });
    this.view.invalidate();
  }

  private openName(id: string, created: boolean) {
    const p = this.view.nodeAt(id);
    const node = this.graph.nodes.get(id);
    if (!p || !node || this.graph.refuses()) return;
    this.mode = { t: 'name', id, created };
    const s = this.view.camera.toScreen(p.x, p.y + p.r + 4);
    this.events.nameInput({ id, sx: s.x, sy: s.y, name: node.name });
  }

  private cancelGesture() {
    const m = this.mode;
    this.mode = { t: 'idle' };
    this.activePointer = null;
    this.arrangeOnArrival = null;
    this.noteAt(null);
    if (m.t === 'drag') {
      // Esc during a drag: positions back, steps of this gesture reverted (06 §1.2).
      if (m.committed) this.graph.revertLast();
      this.view.settle(m.origin.keys());
    }
    if (m.t === 'name') {
      this.events.nameInput(null);
      if (m.created) this.graph.revertLast();
    }
    if (m.t === 'pan') {
      this.clearHoldTimer();
      if (m.hold?.shown) this.events.infoCard?.(null);
    }
    if (m.t === 'arrange') {
      // Esc: what the preview moved stands where it stood (06 §1.2).
      this.arrangeTicket++;
      this.view.settle(m.ids);
    }
    // Esc during a dot's drag: it stays where it stood.
    if (m.t === 'dot') this.view.dragDot(m.id, null);
    // Esc while aligning: the bubbles back where they stood.
    if (m.t === 'align') this.view.settle(m.ids);
    this.view.invalidate();
  }

  /** The card of `id` beside its bubble's right side (06 §4.4). */
  private showCard(id: string, how: 'held' | 'hover' | 'kept') {
    const p = this.view.nodeAt(id);
    if (!p || !this.events.infoCard || this.graph.nodes.get(id)?.ghostOf) return;
    const cam = this.view.camera;
    const s = cam.toScreen(p.x, p.y);
    const side = p.r * cam.zoom * HEX_IN + INFO_GAP_PX;
    this.events.infoCard({ id, sx: s.x + side, sy: s.y, flipSx: s.x - side, how });
  }

  /** The hovered node changed: a new 600 ms begin, a hovered card goes (06 §4.4). */
  private hoverChanged(hit: Hit) {
    this.endHoverCard();
    if (!this.hoverCard || hit.t !== 'node') return;
    const id = hit.id;
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null;
      const h = this.hover;
      if (this.mode.t !== 'idle' || h.t !== 'node' || h.id !== id) return;
      this.hoverShown = true;
      this.showCard(id, 'hover');
    }, INFO_HOVER_MS);
  }

  private endHoverCard() {
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.hoverTimer = null;
    if (!this.hoverShown) return;
    this.hoverShown = false;
    this.events.infoCard?.(null);
  }

  private clearHoldTimer() {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  /** `Alt+PgDn` / `Alt+PgUp`: the next outgoing or incoming wire of `id` is chosen (06 §6.1). */
  private stepWire(id: string, out: boolean) {
    const w = wireStep(this.graph, id, out, this.selectedWire);
    if (!w) return;
    // A chosen wire, not nodes: `Delete` takes the wire (06 §6.7); `id` stays current.
    this.selection.clear();
    this.selectedWire = w;
    this.events.change();
    this.view.invalidate();
  }

  /** The selection a step aside, one step of undo; ghosts stand by their notes (06 §14). */
  private nudge(dx: number, dy: number) {
    if (this.mode.t !== 'idle') return;
    const ids = [...this.selection].filter((id) => {
      const n = this.graph.nodes.get(id);
      return n !== undefined && !n.ghostOf;
    });
    const first = ids[0];
    if (first === undefined) return;
    const label =
      ids.length === 1
        ? { key: 'proto.change.move', params: { name: this.graph.nodes.get(first)?.name ?? '' } }
        : { key: 'proto.change.moveMany', params: { n: ids.length } };
    this.graph.transaction(label, (tx) => {
      for (const id of ids) {
        const n = this.graph.nodes.get(id);
        if (n) tx.move(id, n.x + dx, n.y + dy);
      }
    });
    this.afterGesture();
  }

  private afterGesture() {
    this.events.change();
    this.events.hint(hintOf(this.hover, this.graph, this.events.ghostFile !== undefined));
    this.view.invalidate();
  }

  // ── Commands ──────────────────────────────────────────────────────

  /** «Обернуть в папку» (06 §13.3): the chosen nodes into a new folder at their middle. */
  /** `Z`: the icon palette for the nodes `R` / `Q` / `E` would flag (06 §8); ghosts take none. */
  private openIcons() {
    if (this.mode.t !== 'idle' || !this.events.icons) return;
    const ids = this.paletteTargets();
    if (ids.length === 0) return;
    const { sx, sy } = this.anchorScreen();
    this.events.icons({ ids, sx, sy });
  }

  /** `C`: the colour palette for the nodes `Z` would take (06 §2.1). */
  private openColors() {
    if (this.mode.t !== 'idle' || !this.events.colors) return;
    const ids = this.paletteTargets();
    if (ids.length === 0) return;
    const { sx, sy } = this.anchorScreen();
    this.events.colors({ ids, sx, sy });
  }

  /** What a palette gives to: the nodes the flags would take, ghosts aside. */
  private paletteTargets(): string[] {
    return this.flagTargets().filter((id) => {
      const n = this.graph.nodes.get(id);
      return n !== undefined && !n.ghostOf;
    });
  }

  /**
   * `P` (06 §17, §11 «Текущая нода»): the properties panel of the current
   * node — it is chosen alone, which opens the panel; pressed again, the
   * panel closes as its × does.
   */
  private togglePanel() {
    const id = this.current;
    if (this.mode.t !== 'idle' || !id || !this.graph.nodes.has(id)) return;
    if (this.selection.size === 1 && this.selection.has(id)) this.deselect();
    else this.select([id]);
  }

  private wrapSelection() {
    const nodes = [...this.selection].flatMap((id) => this.graph.nodes.get(id) ?? []);
    if (this.mode.t !== 'idle' || nodes.length === 0) return;
    this.events.wrap?.({
      ids: nodes.map((n) => n.id),
      x: nodes.reduce((a, n) => a + n.x, 0) / nodes.length,
      y: nodes.reduce((a, n) => a + n.y, 0) / nodes.length,
    });
  }

  private extractSelection() {
    const ids = [...this.selection];
    if (ids.length === 0) return;
    let result = { inputs: 0, healed: false };
    this.graph.transaction({ key: 'proto.change.extract', params: { n: ids.length } }, (tx) => {
      result = extract(this.graph, tx, ids);
    });
    if (result.inputs >= 2)
      this.events.toast({ key: 'proto.toast.notHealed', params: { n: result.inputs } });
  }

  /** `Delete` with healing (06 §6.7, §12.3): extract, then remove; undo brings it back. */
  private deleteSelection(everywhere: boolean) {
    const ids = [...this.selection];
    const dot = this.selectedDot;
    if (ids.length === 0 && dot) {
      // A dot taken away: its wires go straight, the links stay (06 §6.6).
      this.graph.transaction({ key: 'proto.change.dot.remove' }, (tx) => tx.removeDot(dot));
      this.selectedDot = null;
      return;
    }
    if (ids.length === 0) {
      const w = this.selectedWire;
      if (!w) return;
      this.graph.transaction({ key: 'proto.change.disconnect' }, (tx) => tx.disconnect(w[0], w[1]));
      this.selectedWire = null;
      return;
    }
    if (this.events.deleting?.({ ids, everywhere })) return;
    this.removeNodes(ids, everywhere);
  }

  /**
   * The nodes out of this network, one step of undo (05 §5, 06 §12.3): the
   * chains through them heal (§6.7); a node placed nowhere else, or all of
   * them with `everywhere`, goes to the trash.
   */
  removeNodes(ids: readonly string[], everywhere: boolean): void {
    const here = ids.filter((id) => this.graph.nodes.has(id));
    if (here.length === 0) return;
    // Placed elsewhere too: they leave only this network.
    const stay = !everywhere && here.some((id) => (this.graph.nodes.get(id)?.places ?? 1) > 1);
    const n = here.length;
    const gone = this.graph.transaction(
      { key: stay ? 'proto.change.unplace' : 'proto.change.delete', params: { n } },
      (tx) => {
        extract(this.graph, tx, here);
        for (const id of here) tx.remove(id, everywhere);
      },
    );
    // Not one's to change (05 §16): they are where they were, and still chosen.
    if (!gone) return;
    for (const id of here) this.selection.delete(id);
    this.events.toast({
      key: stay ? 'proto.toast.unplaced' : 'proto.toast.deleted',
      params: { n },
    });
  }

  /**
   * `Alt`+drag (06 §12.1): copies the cursor takes at once, under ids of
   * their own; the core copies the rest of each — content, fields, all
   * inside — under the same id.
   */
  private copyNodes(ids: string[]): string[] {
    const copies: [GraphNode, string][] = [];
    const map = new Map<string, string>();
    for (const id of ids) {
      const n = this.graph.nodes.get(id);
      if (!n || n.ghostOf) continue;
      const copy = { ...n, id: newId() };
      map.set(id, copy.id);
      copies.push([copy, id]);
    }
    this.graph.transaction({ key: 'proto.change.copy', params: { n: copies.length } }, (tx) => {
      for (const [c, of] of copies) tx.copy(c, of);
      // Wires between copied nodes are copied too (06 §12.1).
      for (const [a, b] of this.graph.edges()) {
        const ca = map.get(a);
        const cb = map.get(b);
        if (ca && cb) tx.connect(ca, cb);
      }
    });
    return copies.map(([c]) => c.id);
  }

  private sourcesFor(id: string): string[] {
    // From a selected node's port: every selected node is a source (06 §6.1).
    return this.selection.has(id) ? [...this.selection] : [id];
  }

  private select(ids: string[]) {
    // A ghost is not a node (05 §8.5): no selection, no gestures.
    const nodes = ids.filter((id) => !this.graph.nodes.get(id)?.ghostOf);
    this.selection.clear();
    for (const id of nodes) this.selection.add(id);
    // Chosen again (`Ctrl+A`, a search's matches), the current node stays.
    this.settleCurrent(nodes.at(-1) ?? null);
    this.selectedWire = null;
    this.events.change();
    this.view.invalidate();
  }

  /**
   * The current node among the chosen after a gesture changed them (06
   * §11, `currentAmong`). `Esc` and a click on the empty canvas do not come
   * here: they leave it unchosen, for `P`.
   */
  private settleCurrent(added: string | null = null): void {
    this.current = currentAmong(this.selection, this.current, added);
  }

  /** The current node while it is chosen: what the keys act on and start from (06 §11). */
  private currentChosen(): string | null {
    return chosenCurrent(this.selection, this.current);
  }

  /** The middle of the canvas one sees, world units: the keys start there with none chosen. */
  private middle(): { x: number; y: number } {
    return this.view.camera.toWorld(this.seen() / 2, this.view.height / 2);
  }

  // ── Placement and camera ──────────────────────────────────────────

  /** Where a node made in the search window goes (06 §5.4). */
  private placeNew(m: Extract<Mode, { t: 'menu' }>, r: number): { x: number; y: number } {
    if (m.atAnchor) return { x: m.ax, y: m.ay };
    if (m.sibling) {
      const s = this.graph.nodes.get(m.sibling);
      if (s) return this.freeSpot(s.x + 2 * this.radius(s) + r + PLACE_GAP * 2, s.y, r);
    }
    const parents = m.sources
      .map((id) => this.graph.nodes.get(id))
      .filter((n): n is GraphNode => !!n);
    if (parents.length === 1) {
      const p = parents[0] as GraphNode;
      // Under P, to the right of its last child.
      let x = p.x;
      for (const c of this.graph.outputs(p.id)) {
        const n = this.graph.nodes.get(c);
        if (n && n.y > p.y && n.x + this.radius(n) + r + PLACE_GAP >= x)
          x = n.x + this.radius(n) + r + PLACE_GAP * 3;
      }
      return this.freeSpot(x, p.y + PLACE_DOWN, r);
    }
    if (parents.length > 1) {
      const cx = parents.reduce((a, n) => a + n.x, 0) / parents.length;
      const cy = Math.max(...parents.map((n) => n.y));
      return this.freeSpot(cx, cy + PLACE_DOWN, r);
    }
    // No cursor on the canvas and nothing selected: the middle of the canvas
    // one sees, but never on top of a node there.
    return this.freeSpot(m.ax, m.ay, r);
  }

  /**
   * Where the other ends of node `id`'s wires go when shown here (06 §14,
   * autoplace of §5.4): those wired into it above it, those it wires to
   * below, side by side in the order given; never on a node, nor on each other.
   */
  spotsBeside(
    id: string,
    ends: readonly { kind: GraphNode['kind']; incoming: boolean }[],
  ): { x: number; y: number }[] {
    const n = this.graph.nodes.get(id);
    if (!n) return [];
    const total = { in: 0, out: 0 };
    for (const e of ends) total[e.incoming ? 'in' : 'out']++;
    const seen = { in: 0, out: 0 };
    const taken: Spot[] = [];
    return ends.map((e) => {
      const side = e.incoming ? 'in' : 'out';
      const r = radiusOf({ kind: e.kind, key: false });
      const k = seen[side]++;
      const x = n.x + (k - (total[side] - 1) / 2) * (2 * r + PLACE_GAP * 3);
      const y = n.y + (e.incoming ? -PLACE_DOWN : PLACE_DOWN);
      const at = this.freeSpot(x, y, r, taken);
      taken.push({ ...at, r });
      return at;
    });
  }

  /**
   * Spiral search with a step of r(M) until nothing is closer than the gap
   * (06 §5.4); `taken` — spots chosen for nodes not on the canvas yet.
   */
  private freeSpot(x: number, y: number, r: number, taken: readonly Spot[] = []) {
    const clear = (n: Spot, px: number, py: number) =>
      // + room for the label below
      Math.hypot(n.x - px, n.y - py) >= n.r + r + PLACE_GAP + 20;
    const free = (px: number, py: number) => {
      for (const n of this.graph.nodes.values()) {
        if (!clear({ x: n.x, y: n.y, r: this.radius(n) }, px, py)) return false;
      }
      return taken.every((t) => clear(t, px, py));
    };
    if (free(x, y)) return { x, y };
    for (let ring = 1; ring < 40; ring++) {
      const steps = ring * 8;
      for (let k = 0; k < steps; k++) {
        const a = (k / steps) * Math.PI * 2;
        const px = x + Math.cos(a) * ring * 24;
        const py = y + Math.sin(a) * ring * 24;
        if (free(px, py)) return { x: px, y: py };
      }
    }
    return { x, y };
  }

  /** A key's step to node `id`: it alone is chosen, the camera keeps it in view. */
  private step(id: string | null) {
    if (!id || this.mode.t !== 'idle') return;
    this.view.stopFlight();
    this.select([id]);
    this.follow(id);
  }

  /** Moves the camera only if the node left the screen, with a 48 px margin (06 §3). */
  private follow(id: string) {
    const n = this.graph.nodes.get(id);
    if (!n) return;
    const s = this.view.camera.toScreen(n.x, n.y);
    const margin = 48;
    if (
      s.x < margin ||
      s.y < margin ||
      s.x > this.seen() - margin ||
      s.y > this.view.height - margin
    ) {
      this.view.camera.panBy(this.seen() / 2 - s.x, this.view.height / 2 - s.y);
      this.view.invalidate();
    }
  }

  private frameNodes(ids: string[]) {
    const box = this.boxOf(ids);
    if (!box) return;
    const pad = 120;
    this.view.camera.fit(
      { minX: box.minX - pad, minY: box.minY - pad, maxX: box.maxX + pad, maxY: box.maxY + pad },
      this.seen(),
      this.view.height,
    );
    this.view.invalidate();
  }

  /** A bubble's radius as the view draws it (07 §4.2); by the rules for one not drawn yet. */
  private radius(n: GraphNode): number {
    return this.view.nodeAt(n.id)?.r ?? radiusOf(n);
  }

  private boxOf(ids: string[]) {
    let box: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    for (const id of ids) {
      const n = this.graph.nodes.get(id);
      if (!n) continue;
      const r = this.radius(n);
      box = box
        ? {
            minX: Math.min(box.minX, n.x - r),
            minY: Math.min(box.minY, n.y - r),
            maxX: Math.max(box.maxX, n.x + r),
            maxY: Math.max(box.maxY, n.y + r + 20),
          }
        : { minX: n.x - r, minY: n.y - r, maxX: n.x + r, maxY: n.y + r + 20 };
    }
    return box;
  }

  // ── Hit test (15 §4.1 rule 5) ─────────────────────────────────────

  private refreshIndex() {
    // Built from where bubbles are drawn: again when the graph changed and
    // when anything drawn moved since — a drag, and a glide too, which goes
    // on for frames after its step. Before, a pointer move during the glide
    // of an undo left the bubble indexed half way, and a click where it
    // came to rest fell on the empty canvas and cleared the selection.
    const moves = this.view.moves;
    if (!this.indexDirty && moves === this.indexedMoves) return;
    this.indexDirty = false;
    this.indexedMoves = moves;
    const nodes: NodeBox[] = [];
    for (const [id, p] of this.view.eachNode()) {
      nodes.push({ id, minX: p.x - p.r, minY: p.y - p.r, maxX: p.x + p.r, maxY: p.y + p.r });
    }
    this.nodeIndex = new RBush<NodeBox>().load(nodes);
    const wires: WireBox[] = [];
    for (const [from, to] of this.graph.edges()) {
      // A ghost's wire is its note's text: not picked, cut or branched.
      if (this.graph.nodes.get(to)?.ghostOf) continue;
      const b = boundsOn(this.pieces(from, to));
      wires.push({ ...b, id: from, to });
    }
    this.wireIndex = new RBush<WireBox>().load(wires);
  }

  /** Where bubbles and dots are drawn now, for the wires' pieces. */
  private readonly places: Places = {
    node: (id) => this.view.nodeAt(id),
    dot: (id) => this.view.dotAt(id),
  };

  /**
   * Wire `from → to` as the curves of its pieces through its dots (05 §9.2),
   * exactly as drawn: bubble ends run into their sockets on the rim (07 §5).
   */
  private pieces(from: string, to: string): WireEnds[] {
    return wirePieces(this.graph, from, to, this.places, this.graph.wireShape === 'straight');
  }

  /**
   * Bubble body over port ring over wire over empty (06 §1.3). Body and port
   * are hexagons (ADR-0011): the hexagonal distance against the inradius.
   * `end` — where a wire drawn by hand lands (06 §6.1): on a bubble first.
   */
  private hitTest(sx: number, sy: number, end = false): Hit {
    this.refreshIndex();
    const zoom = this.view.camera.zoom;
    const w = this.view.camera.toWorld(sx, sy);
    const reach = (Math.max(MIN_HIT_PX, 36 * zoom) + PORT_RING(36 * zoom)) / zoom;
    let best: { id: string; d: number; r: number } | null = null;
    for (const b of this.nodeIndex.search({
      minX: w.x - reach,
      minY: w.y - reach,
      maxX: w.x + reach,
      maxY: w.y + reach,
    })) {
      const p = this.view.nodeAt(b.id);
      if (!p) continue;
      const d = hexDist(w.x - p.x, w.y - p.y) * zoom;
      if (!best || d < best.d) best = { id: b.id, d, r: p.r };
    }
    const dot = this.dotHit(w.x, w.y, zoom);
    if (best) {
      const rs = best.r * zoom;
      const hitR = Math.max(rs * HEX_IN, MIN_HIT_PX);
      // A ghost has no ports: nothing is wired to it by hand (05 §8.5).
      const ghost = !!this.graph.nodes.get(best.id)?.ghostOf;
      // A dot lies on its wires: it comes before them, and before a bubble's
      // port ring and least hit area too — not before the body drawn (06
      // §6.6). A wire's end lands on the bubble, ring and all, before a dot
      // beside it (☑ Q-06-30).
      const own = end ? hitR + (ghost ? 0 : PORT_RING(rs)) : rs * HEX_IN;
      if (dot && best.d > own) return dot;
      if (best.d <= hitR) return { t: ghost ? 'ghost' : 'node', id: best.id };
      if (!ghost && best.d <= hitR + PORT_RING(rs)) {
        const p = this.view.nodeAt(best.id);
        return { t: 'port', id: best.id, angle: Math.atan2(w.y - (p?.y ?? 0), w.x - (p?.x ?? 0)) };
      }
    }
    if (dot) return dot;
    const wr = WIRE_HIT_PX / zoom;
    let wire: { from: string; to: string; piece: number; dist: number } | null = null;
    for (const b of this.wireIndex.search({
      minX: w.x - wr,
      minY: w.y - wr,
      maxX: w.x + wr,
      maxY: w.y + wr,
    })) {
      const c = closestOn(this.pieces(b.id, b.to), w.x, w.y);
      if (c.dist <= wr && (!wire || c.dist < wire.dist))
        wire = { from: b.id, to: b.to, piece: c.piece, dist: c.dist };
    }
    return wire ? { t: 'wire', from: wire.from, to: wire.to, piece: wire.piece } : { t: 'empty' };
  }

  /** The dot on a wire within `DOT_HIT_PX` of world point (x, y), the nearest. */
  private dotHit(x: number, y: number, zoom: number): Hit | null {
    const reach = DOT_HIT_PX / zoom;
    let near: { id: string; d: number } | null = null;
    for (const id of this.graph.dots.keys()) {
      const p = this.view.dotAt(id);
      if (!p) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= reach && (!near || d < near.d)) near = { id, d };
    }
    return near ? { t: 'dot', id: near.id } : null;
  }

  // ── Drawing (07 §4.5, §5) ─────────────────────────────────────────

  private styleOf(from: string, to: string): WireStyle {
    if (this.graph.nodes.get(to)?.ghostOf) return GHOST_WIRE;
    const m = this.mode;
    if (m.t === 'cut') return m.crossed.has(wireKey(from, to)) ? CUT_WIRE : NORMAL_WIRE;
    if (m.t === 'drag' && m.candidate && m.candidate.from === from && m.candidate.to === to) {
      return this.candidateReady(m, performance.now()) ? CANDIDATE_WIRE : ACTIVE_WIRE;
    }
    const sw = this.selectedWire;
    if (sw && sw[0] === from && sw[1] === to) return RUNNING_WIRE;
    const h = this.hover;
    if (h.t === 'wire' && h.from === from && h.to === to) return RUNNING_WIRE;
    // The wires through a dot run when it is selected, light when it is hovered (06 §6.6).
    const sd = this.selectedDot;
    if (sd && this.graph.route(from, to).includes(sd)) return RUNNING_WIRE;
    if (h.t === 'dot' && this.graph.route(from, to).includes(h.id)) return ACTIVE_WIRE;
    if (this.selection.has(from) || this.selection.has(to)) return RUNNING_WIRE;
    if ((h.t === 'node' || h.t === 'port') && (h.id === from || h.id === to)) return ACTIVE_WIRE;
    return NORMAL_WIRE;
  }

  private drawOverlay(now: number) {
    const g = this.view.overlay;
    const cam = this.view.camera;
    const zoom = cam.zoom;
    const screen = (id: string) => {
      const p = this.view.nodeAt(id);
      if (!p) return null;
      const s = cam.toScreen(p.x, p.y);
      return { x: s.x, y: s.y, r: p.r * zoom };
    };
    // Hover and selection rings are the Decor's (07 §4.5); the port is a gesture (07 §4.8).
    const h = this.hover;
    if (this.mode.t === 'idle' && h.t === 'port') {
      const s = screen(h.id);
      if (s) {
        const out = s.r * rimAt(h.angle) + 1;
        const px = s.x + Math.cos(h.angle) * out;
        const py = s.y + Math.sin(h.angle) * out;
        g.circle(px, py, 4).fill(PAPER).stroke({ color: INK, width: 1 });
      }
    }
    const m = this.mode;
    const straight = this.graph.wireShape === 'straight';
    if (m.t === 'wire') {
      const end = cam.toScreen(m.ex, m.ey);
      /** A wire being made, world points: from `a`, `ra` off its centre, to `b`, `rb` off. */
      const pull = (
        a: { x: number; y: number },
        ra: number,
        b: { x: number; y: number },
        rb: number,
      ) => {
        const c = controls({ ax: a.x, ay: a.y, bx: b.x, by: b.y, ra, rb, straight });
        const q = { x: 0, y: 0 };
        for (let i = 0; i <= 16; i++) {
          pointAt(c, i / 16, q);
          const s = cam.toScreen(q.x, q.y);
          if (i === 0) g.moveTo(s.x, s.y);
          else g.lineTo(s.x, s.y);
        }
        g.stroke({ color: PAPER, width: 2 });
      };
      const on = m.dot ? this.view.dotAt(m.dot.via.dot.id) : null;
      if (m.dot && on) {
        // Let go on a dot, the wire is the branch from its source: drawn as
        // it will run, from the dot to each source of the wire (06 §6.6).
        for (const id of m.dot.to) {
          const p = this.view.nodeAt(id);
          if (p) pull(on, 0, p, p.r + 1);
        }
      } else {
        const tgt = m.target ? this.view.nodeAt(m.target) : null;
        // A branch grows out of its dot (06 §6.5 «б»).
        const dot = m.via ? (m.via.fresh ? m.via.dot : this.view.dotAt(m.via.dot.id)) : null;
        for (const src of m.sources) {
          const p = this.view.nodeAt(src);
          if (!p) continue;
          const from = dot ? { x: dot.x, y: dot.y, r: -1 } : p;
          pull(from, from.r + 1, tgt ?? { x: m.ex, y: m.ey }, tgt ? tgt.r + 1 : 0);
        }
      }
      // A dot to be made shows where it will stand.
      if (m.via?.fresh) {
        const f = cam.toScreen(m.via.dot.x, m.via.dot.y);
        g.circle(f.x, f.y, 4).fill(PAPER).stroke({ color: INK, width: 1 });
      }
      if (m.target) {
        const s = screen(m.target);
        // 10 px out across the sides, as the selection's ring (ADR-0011).
        if (s) g.poly(hexCorners(s.x, s.y, s.r + 10 / HEX_IN)).stroke({ color: PAPER, width: 2 });
      } else if (!m.dot) {
        // Over a dot its own ring of the accent shows the end (decor.ts).
        g.circle(end.x, end.y, 3).fill(PAPER);
      }
    }
    if (m.t === 'cut') {
      // The stroke dashed (06 §6.7); the wires it crossed are dashed with serifs (CUT_WIRE).
      dashed(g, m.stroke, STROKE_DASH);
      g.stroke({ color: PAPER, width: 1, alpha: 0.9 });
    }
    if (m.t === 'chain') {
      // The stroke dashed (06 §6.1); the bubbles it reached are ringed, and
      // the wires the release will make run rim to rim between them.
      dashed(g, m.stroke, STROKE_DASH);
      g.stroke({ color: PAPER, width: 1, alpha: 0.9 });
      for (const [from, to] of chainWires(m.crossed, (a, b) => this.graph.hasEdge(a, b))) {
        const a = screen(from);
        const b = screen(to);
        if (!a || !b) continue;
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        const ux = Math.cos(angle);
        const uy = Math.sin(angle);
        const ra = a.r * rimAt(angle);
        const rb = b.r * rimAt(angle + Math.PI);
        g.moveTo(a.x + ux * ra, a.y + uy * ra).lineTo(b.x - ux * rb, b.y - uy * rb);
      }
      g.stroke({ color: PAPER, width: 2, alpha: 0.7 });
      for (const id of m.crossed) {
        const c = screen(id);
        if (c) g.poly(hexCorners(c.x, c.y, c.r + 10 / HEX_IN)).stroke({ color: PAPER, width: 2 });
      }
    }
    if (m.t === 'marquee') {
      const x = Math.min(m.sx0, m.sx1);
      const y = Math.min(m.sy0, m.sy1);
      g.rect(x, y, Math.abs(m.sx1 - m.sx0), Math.abs(m.sy1 - m.sy0))
        .fill({ color: PAPER, alpha: 0.06 })
        .stroke({ color: PAPER, width: 1, alpha: 0.8 });
    }
    // Cut nodes (06 §12.1): a dashed hexagon round each until the paste or `Esc`.
    for (const id of this.view.cut) {
      const s = screen(id);
      if (!s) continue;
      const c = hexCorners(s.x, s.y, s.r + 6 / HEX_IN);
      const pts: { x: number; y: number }[] = [];
      for (let k = 0; k <= 6; k++) pts.push({ x: c[(k % 6) * 2] ?? 0, y: c[(k % 6) * 2 + 1] ?? 0 });
      dashed(g, pts, STROKE_DASH);
      g.stroke({ color: PAPER, width: 1, alpha: 0.9 });
    }
    if (m.t === 'drag' && m.into) {
      const s = screen(m.into.id);
      const v = this.verdict(m, m.into.id);
      const u = this.view.unit;
      if (s && (v === 'cycle' || v === 'here')) {
        // «⊘» (06 §12.1): this network may not take them.
        const r = Math.max(8 * u, 0.5 * s.r);
        const k = r * Math.SQRT1_2;
        for (const [color, width] of [
          [INK, 4 * u],
          [PAPER, 2 * u],
        ] as const) {
          g.circle(s.x, s.y, r)
            .moveTo(s.x - k, s.y + k)
            .lineTo(s.x + k, s.y - k);
          g.stroke({ color, width });
        }
      } else if (s) {
        // Resting: a faint rim; held 500 ms, the accent's — the drop goes inside.
        const ready = this.intoReady(m, now);
        g.poly(hexCorners(s.x, s.y, s.r + (10 * u) / HEX_IN)).stroke({
          color: ready ? ACCENT : PAPER,
          width: 2 * u,
          alpha: ready ? 1 : 0.5,
        });
        if (!ready) this.view.invalidate();
      }
      if (v === null) this.view.invalidate();
    }
    if (m.t === 'drag' && m.candidate) {
      if (this.candidateReady(m, now)) {
        // Where the neighbours will move: dashed outlines at 40 % (06 §6.4).
        const node = this.graph.nodes.get(m.ids[0] ?? '');
        const a = this.view.nodeAt(m.candidate.from);
        const b = this.view.nodeAt(m.candidate.to);
        if (node && a && b) {
          const len = Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1e-4);
          const shift = 2 * this.radius(node) + INSERT_GAP;
          for (const id of m.candidate.shifted) {
            const p = this.view.nodeAt(id);
            if (!p) continue;
            const s = cam.toScreen(
              p.x + ((b.x - a.x) / len) * shift,
              p.y + ((b.y - a.y) / len) * shift,
            );
            g.poly(hexCorners(s.x, s.y, p.r * zoom)).stroke({
              color: ATTENTION,
              width: 1,
              alpha: 0.4,
            });
          }
        }
      } else {
        // Keep drawing until the 200 ms hold turns the candidate yellow.
        this.view.invalidate();
      }
    }
    // The lines the dragged bubble snapped to (06 §3): thin, in the accent,
    // through it and the neighbours on the line.
    if (m.t === 'drag' && (m.guides.x !== null || m.guides.y !== null)) {
      const lead = this.view.nodeAt(m.lead);
      if (lead) {
        const moved = new Set(m.ids);
        const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
        // The vertical line runs from top to bottom, the horizontal from left to right.
        let top = lead.y;
        let bottom = lead.y;
        let left = lead.x;
        let right = lead.x;
        for (const [id, p] of this.view.eachNode()) {
          if (moved.has(id)) continue;
          if (m.guides.x !== null && near(p.x, m.guides.x)) {
            top = Math.min(top, p.y);
            bottom = Math.max(bottom, p.y);
          }
          if (m.guides.y !== null && near(p.y, m.guides.y)) {
            left = Math.min(left, p.x);
            right = Math.max(right, p.x);
          }
        }
        if (m.guides.x !== null) {
          const a = cam.toScreen(m.guides.x, top);
          const b = cam.toScreen(m.guides.x, bottom);
          g.moveTo(Math.round(a.x) + 0.5, a.y).lineTo(Math.round(b.x) + 0.5, b.y);
        }
        if (m.guides.y !== null) {
          const a = cam.toScreen(left, m.guides.y);
          const b = cam.toScreen(right, m.guides.y);
          g.moveTo(a.x, Math.round(a.y) + 0.5).lineTo(b.x, Math.round(b.y) + 0.5);
        }
        g.stroke({ color: ACCENT, width: 1 });
      }
    }
  }
}

/** Mod + the right button cuts (06 §6.7, §17): Cmd on macOS, where Ctrl + click is the right click. */
function cutMod(e: MouseEvent): boolean {
  return MAC ? e.metaKey : e.ctrlKey;
}

function wireKey(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

/** A polyline as dashes and gaps of `dash` px each, added to the path of `g`. */
function dashed(g: CanvasView['overlay'], pts: readonly { x: number; y: number }[], dash: number) {
  let on = true;
  let left = dash;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as { x: number; y: number };
    const b = pts[i] as { x: number; y: number };
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let at = 0;
    while (at < len) {
      const step = Math.min(left, len - at);
      if (on) {
        const k0 = at / len;
        const k1 = (at + step) / len;
        g.moveTo(a.x + (b.x - a.x) * k0, a.y + (b.y - a.y) * k0).lineTo(
          a.x + (b.x - a.x) * k1,
          a.y + (b.y - a.y) * k1,
        );
      }
      at += step;
      left -= step;
      if (left <= 0) {
        on = !on;
        left = dash;
      }
    }
  }
}

function sameHit(a: Hit, b: Hit): boolean {
  if (a.t !== b.t) return false;
  if ((a.t === 'node' && b.t === 'node') || (a.t === 'ghost' && b.t === 'ghost'))
    return a.id === b.id;
  if (a.t === 'port' && b.t === 'port') return a.id === b.id && Math.abs(a.angle - b.angle) < 0.05;
  if (a.t === 'wire' && b.t === 'wire') return a.from === b.from && a.to === b.to;
  if (a.t === 'dot' && b.t === 'dot') return a.id === b.id;
  return true;
}

/** `files` — a file's ghost is picked here (13 §2.5); without it, it makes a note. */
function hintOf(hit: Hit, graph: Graph, files: boolean): HintKey {
  switch (hit.t) {
    case 'node':
      return 'proto.hint.node';
    case 'port':
      return 'proto.hint.port';
    case 'wire':
      return 'proto.hint.wire';
    case 'dot':
      return 'proto.hint.dot';
    case 'ghost':
      // A file's ghost is picked, not written (13 §2.5).
      return files && fileGhost(graph.nodes.get(hit.id)?.name ?? '')
        ? 'proto.hint.ghostFile'
        : 'proto.hint.ghost';
    default:
      return 'proto.hint.empty';
  }
}
