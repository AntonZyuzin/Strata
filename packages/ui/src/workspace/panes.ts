import type { CoreSync, Graph, NetworkView } from '@strata/backend';
import type { CanvasView, DropHow, Editor, EditorEvents } from '@strata/canvas';
import { useState } from 'react';

/** Where a canvas looks: the world point in its middle and the zoom. */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

/**
 * A canvas of the workspace's screen (ADR-0015): its element and view, the
 * network on it with its graph, editor and the core's sync, the way one
 * came to it (05 §9.3) and what it remembers of the networks it showed.
 */
export interface Pane {
  host: HTMLDivElement | null;
  view: CanvasView | null;
  graph: Graph | null;
  editor: Editor | null;
  sync: CoreSync | null;
  /** What its editor tells the Chrome, in points of its own element. */
  events: EditorEvents | null;
  net: string;
  entry: string[];
  /** The network on it as the core gave it: its path bar's names. */
  info: NetworkView | null;
  /** The camera each network had on it: back in one, the camera is where it was. */
  cameras: Map<string, Camera>;
  /** The wires the core draws from text (05 §8.2): scissors leave them alone. */
  textWires: Set<string>;
  /** The pictures in its bubbles: node → asset (owner, 2026-10-24). */
  shown: Map<string, string>;
  /** The own icons whose masks its view has (07 §6.6). */
  ownIcons: Set<string>;
  /**
   * The picture of the ground painted on its view (07 §7.4): `pictureKey`
   * of the background; the same one is not made or faded in again.
   */
  ground: string | null;
}

/** A canvas with nothing on it yet, for network `net`. */
export function newPane(net: string): Pane {
  return {
    host: null,
    view: null,
    graph: null,
    editor: null,
    sync: null,
    events: null,
    net,
    entry: [],
    info: null,
    cameras: new Map(),
    textWires: new Set(),
    shown: new Map(),
    ownIcons: new Set(),
    ground: null,
  };
}

/** The screen's canvases: the first always, a second beside it, and which one is active. */
export interface Panes {
  first: Pane;
  second: Pane | null;
  active: 'first' | 'second';
}

/** The canvas the keys and the Chrome work with (ADR-0015). */
export function activePane(p: Panes): Pane {
  return p.active === 'second' && p.second ? p.second : p.first;
}

/** The canvas beside the active one; null while there is one. */
export function otherPane(p: Panes): Pane | null {
  if (!p.second) return null;
  return p.active === 'second' ? p.first : p.second;
}

/** The screen's canvases, the first first. */
export function allPanes(p: Panes): Pane[] {
  return p.second ? [p.first, p.second] : [p.first];
}

/** The canvas beside `pane`, active or not; null while there is one. */
export function besidePane(p: Panes, pane: Pane): Pane | null {
  if (!p.second) return null;
  return pane === p.first ? p.second : p.first;
}

/**
 * The canvas «Открыть во втором холсте» shows a network on (B6.1): with one
 * canvas, a second one made for it; with two, the one not active — «Открыть
 * в первом холсте» while the second is active. It becomes the active one.
 */
export function besideOf(active: 'first' | 'second', two: boolean): 'first' | 'second' {
  return two && active === 'second' ? 'first' : 'second';
}

/** What a drop onto the canvas beside writes and says (ADR-0015, B6.1). */
export interface DropStep {
  /** The step's label, with `n` and `to`. */
  key: 'ws.change.placeIn' | 'proto.change.copy' | 'proto.change.moveMany' | 'ws.change.relocate';
  /** Nodes that lay in the network already are named by a toast (05 §5). */
  sayHere: boolean;
  /** The nodes left their network: no longer cut there (☑ Q-06-17). */
  left: boolean;
}

/**
 * A drop from network `from` onto the canvas beside, showing `to`: an
 * appearance, a copy with `Alt`, else a move. Into the same network — both
 * canvases show it — the nodes only move to where they were dropped: the
 * core relocates them within it, nothing lay there «already».
 */
export function dropStep(how: DropHow, from: string, to: string): DropStep {
  if (how === 'appear') return { key: 'ws.change.placeIn', sayHere: false, left: false };
  if (how === 'copy') return { key: 'proto.change.copy', sayHere: false, left: false };
  return from === to
    ? { key: 'proto.change.moveMany', sayHere: false, left: false }
    : { key: 'ws.change.relocate', sayHere: true, left: true };
}

/**
 * A field of the active canvas as a ref: the screen's code reads and writes
 * the canvas the keys work with, whichever it is (ADR-0015).
 */
export function activeField<K extends keyof Pane>(
  panes: { readonly current: Panes },
  key: K,
): { current: Pane[K] } {
  return {
    get current(): Pane[K] {
      return activePane(panes.current)[key];
    },
    set current(value: Pane[K]) {
      activePane(panes.current)[key] = value;
    },
  };
}

/**
 * `activeField` made once for the screen: stable as a ref, so effects need
 * not list it (Biome knows it as such, `biome.json`).
 */
export function usePaneField<K extends keyof Pane>(
  panes: { readonly current: Panes },
  key: K,
): { current: Pane[K] } {
  const [field] = useState(() => activeField(panes, key));
  return field;
}
