// One module for the edges and grips that size a piece of the screen (06 §2.1–2.2, 07 §8.2):
// the docked window's edge, a floating window's grips, the panels' edges, the icon palette's grips.
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useRef } from 'react';

/** The canvas keeps at least this much, CSS px (06 §2.2): beside a docked window or a widened panel. */
export const CANVAS_MIN = 320;
/**
 * «Ноды» and the properties panel at their least, in `ch`: their width by default, as
 * `--layers-w` and `--panel-w` in chrome.css (07 §8.2).
 */
export const LAYERS_CH = 32;
export const PANEL_CH = 46;

/** A frame given by hand, in the offset parent's points, CSS px (06 §2.2). */
export interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** An edge or a corner a frame is dragged by; `move` — the title plate. */
export type Grab = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move';

export const EDGES: readonly Exclude<Grab, 'move'>[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/** `from` dragged by `grab` for (dx, dy): an edge moves, the opposite one stays (06 §2.2). */
export function dragged(
  from: Frame,
  grab: Grab,
  dx: number,
  dy: number,
  min: { width: number; height: number },
): Frame {
  if (grab === 'move') return { ...from, left: from.left + dx, top: from.top + dy };
  let { left, top, width, height } = from;
  if (grab.includes('e')) width = Math.max(min.width, from.width + dx);
  if (grab.includes('s')) height = Math.max(min.height, from.height + dy);
  if (grab.includes('w')) {
    width = Math.max(min.width, from.width - dx);
    left = from.left + from.width - width;
  }
  if (grab.includes('n')) {
    height = Math.max(min.height, from.height - dy);
    top = from.top + from.height - height;
  }
  return { left, top, width, height };
}

/** A value kept between the bounds in whole units: `min` wins when `max < min` (06 §2.2). */
export function clampSize(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(value, max)));
}

/** The value a drag gives, in units and not rounded: the pointer going `grow` widens (06 §2.2). */
export function dragValue(
  from: number,
  x0: number,
  x: number,
  grow: 'left' | 'right',
  unit: number,
): number {
  return grow === 'right' ? from + (x - x0) / unit : from + (x0 - x) / unit;
}

/** What an edge's arrows do, in units (06 §2.2, 07 §8.2). */
export interface EdgeSteps {
  min: number;
  max: number;
  step: number;
  bigStep: number;
  grow: 'left' | 'right';
  homeEnd: boolean;
}

/** The value a key gives an edge, or null when the key is not the edge's (06 §2.2). */
export function edgeKey(key: string, shift: boolean, now: number, s: EdgeSteps): number | null {
  const by = shift ? s.bigStep : s.step;
  if (key === 'ArrowLeft') return clampSize(now + (s.grow === 'left' ? by : -by), s.min, s.max);
  if (key === 'ArrowRight') return clampSize(now + (s.grow === 'right' ? by : -by), s.min, s.max);
  if (!s.homeEnd) return null;
  if (key === 'Home') return s.min;
  if (key === 'End') return clampSize(s.max, s.min, s.max);
  return null;
}

/**
 * The most units an edge may give while the canvas keeps `CANVAS_MIN` (06 §2.2):
 * `nowPx` the piece's width now, `freePx` the canvas's free width now.
 */
export function roomMax(nowPx: number, freePx: number, unitPx: number, min: number): number {
  if (unitPx <= 0) return min;
  return Math.max(min, Math.floor((nowPx + freePx - CANVAS_MIN) / unitPx));
}

/** A grid's size in cells (06 §2.2, 07 §8.2). */
export interface Cells {
  cols: number;
  rows: number;
}

/** `from` dragged by `grab` for (dx, dy): its right and bottom edges in whole cells `pitch` px apart. */
export function cellsDragged(
  from: Cells,
  grab: Grab,
  dx: number,
  dy: number,
  pitch: number,
  min: Cells,
  max: Cells,
): Cells {
  // `move` holds an `e` too: only edges and corners size the grid.
  if (pitch <= 0 || grab === 'move') return from;
  const cols = grab.includes('e')
    ? clampSize(from.cols + Math.round(dx / pitch), min.cols, max.cols)
    : from.cols;
  const rows = grab.includes('s')
    ? clampSize(from.rows + Math.round(dy / pitch), min.rows, max.rows)
    : from.rows;
  return { cols, rows };
}

/** The edges and corners of a floating window, each sizing it (06 §2.2). */
export function WindowGrips(props: {
  onGrab: (how: Grab, e: ReactPointerEvent) => void;
  edges?: readonly Exclude<Grab, 'move'>[];
}) {
  return (
    <>
      {(props.edges ?? EDGES).map((edge) => (
        <div
          key={edge}
          className="window-grip"
          data-edge={edge}
          aria-hidden="true"
          onPointerDown={(e) => props.onGrab(edge, e)}
        />
      ))}
    </>
  );
}

/** A vertical edge (separator) that sizes a piece of the screen: dragged, or moved by its arrows. */
export interface EdgeGripProps {
  /** CSS classes of the element, e.g. `dock-edge` or `ws-edge`. */
  className: string;
  /** Its name: `aria-label` and `title` (the only hint the Chrome has). */
  label: string;
  /** Now, in units: read as a drag or a key starts — a docked window measures itself. */
  value: () => number;
  /** The least, in units. */
  min: number;
  /** The most, in units, read when used: the room changes with the screen. */
  max: () => number;
  /** The pointer going this way widens it. */
  grow: 'left' | 'right';
  /** CSS px of a unit, read when a drag starts. */
  unit: () => number;
  /** Arrows' step and the step with Shift, in units. */
  step: number;
  bigStep: number;
  /** `Home` gives the least, `End` the most. */
  homeEnd?: boolean;
  onValue: (value: number) => void;
  /** A double click: back to the default. */
  onReset?: () => void;
}

/**
 * An edge taken by the pointer (06 §2.2). The press is cancelled, so the focus stays where it
 * was — a note's text, the canvas — but another edge's focus from the keys ends: else it stays
 * lit beside the edge in hand, and its arrows still size the other piece.
 */
export function pressEdge(edge: Element) {
  const was = document.activeElement;
  if (was instanceof HTMLElement && was !== edge && was.getAttribute('role') === 'separator') {
    was.blur();
  }
}

/** The edge a panel is sized by (06 §2.2, 07 §8.2): the docked window's edge, made general. */
export function EdgeGrip(props: EdgeGripProps) {
  const start = useRef<{ x: number; value: number; unit: number } | null>(null);
  // The last value sent during this drag: an equal one is not sent again.
  const sent = useRef<number | null>(null);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a vertical splitter is no <hr>; it takes the arrows
    <div
      className={props.className}
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      title={props.label}
      aria-valuemin={props.min}
      aria-valuemax={Math.max(props.min, Math.round(props.max()))}
      aria-valuenow={Math.round(props.value())}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        pressEdge(e.currentTarget);
        e.currentTarget.setPointerCapture(e.pointerId);
        sent.current = null;
        start.current = { x: e.clientX, value: props.value(), unit: props.unit() };
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (!s) return;
        const v = clampSize(
          dragValue(s.value, s.x, e.clientX, props.grow, s.unit),
          props.min,
          props.max(),
        );
        if (sent.current === v) return;
        sent.current = v;
        props.onValue(v);
      }}
      onPointerUp={() => {
        start.current = null;
        sent.current = null;
      }}
      onPointerCancel={() => {
        start.current = null;
        sent.current = null;
      }}
      onDoubleClick={() => props.onReset?.()}
      onKeyDown={(e) => {
        const v = edgeKey(e.key, e.shiftKey, props.value(), {
          min: props.min,
          max: props.max(),
          step: props.step,
          bigStep: props.bigStep,
          grow: props.grow,
          homeEnd: !!props.homeEnd,
        });
        if (v === null) return;
        e.preventDefault();
        e.stopPropagation();
        props.onValue(v);
      }}
    />
  );
}
