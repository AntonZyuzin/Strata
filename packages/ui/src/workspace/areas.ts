/**
 * The screen's areas for `F6` and `Shift+F6` (06 §1.1, §17), in reading
 * order: «Ноды», the picture — the canvas, or the space in 3D over it —, the
 * path, the content windows as they stand, the properties panel, in 3D the
 * card in its place. Each area gives the element its focus goes to: the
 * network on the canvas in «Ноды», a window's editor, the panel's first
 * control. An area that is not there is passed over.
 */
export interface Area {
  /** What the area holds: the focus inside it is the focus there. */
  box: Element;
  /** Where the focus goes in it. */
  target: HTMLElement;
  /** The picture itself: from nowhere on the screen one goes on from it. */
  picture?: true;
}

const WINDOWS = '.note-window, .board-window, .asset-window';
const CONTROLS = 'button:not([disabled]), input, textarea, select, [tabindex]:not([tabindex="-1"])';

/**
 * Where a content window takes the keys (06 §1.1): a note's editor, a
 * board's scene, else the window itself — a viewer, a board still loading.
 */
export function windowKeys(w: Element): Element {
  return w.querySelector('.cm-content') ?? w.querySelector('.excalidraw') ?? w;
}

/** The areas there are now, in reading order. */
export function areasOf(screen: Element, picture: HTMLElement | null): Area[] {
  const out: Area[] = [];
  const add = (box: Element | null, target: Element | null | undefined) => {
    if (box && target instanceof HTMLElement) out.push({ box, target });
  };
  const layers = screen.querySelector('.ws-layers');
  add(
    layers,
    layers?.querySelector('.layer-row.is-here .layer-name') ??
      layers?.querySelector('.layer-name') ??
      layers?.querySelector('.layers-search') ??
      layers?.querySelector(CONTROLS),
  );
  if (picture) out.push({ box: picture, target: picture, picture: true });
  const path = screen.querySelector('.ws-path');
  add(path, path?.querySelector(CONTROLS));
  for (const w of screen.querySelectorAll(WINDOWS)) add(w, windowKeys(w));
  const panel = screen.querySelector('.ws-inspector') ?? screen.querySelector('.v3-side');
  add(panel, panel?.querySelector(CONTROLS));
  return out;
}

/**
 * The area `F6` goes to from where the focus is: the next one, or the one
 * before with `back`; from nowhere in them — from the picture.
 */
export function nextArea(
  areas: readonly Area[],
  focus: Element | null,
  back: boolean,
): Area | null {
  if (areas.length === 0) return null;
  let at = areas.findIndex((a) => focus !== null && (a.box === focus || a.box.contains(focus)));
  if (at < 0)
    at = Math.max(
      0,
      areas.findIndex((a) => a.picture),
    );
  const step = back ? -1 : 1;
  return areas[(at + step + areas.length) % areas.length] ?? null;
}
