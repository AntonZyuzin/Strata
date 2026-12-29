/// <reference path="./css.d.ts" />

// Excalidraw's own element package (its dependency, the same version): the embeddable's constructor.
import { newEmbeddableElement, newImageElement, newTextElement } from '@excalidraw/element';
import {
  CaptureUpdateAction,
  Excalidraw,
  FONT_FAMILY,
  newElementWith,
  viewportCoordsToSceneCoords,
} from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from '@excalidraw/excalidraw/types';
import { palette } from '@strata/design-tokens';
import type { LoroDoc } from 'loro-crdt';
import { type ReactElement, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  type BoardElement,
  type BoardFile,
  elementsOf,
  hasStaleLocal,
  LOCAL,
  readElements,
  readFiles,
  reconcile,
  writeFiles,
  writeLocal,
} from './binding';
import { contentId } from './digest';
import type { BoardTool } from './tools';
import { createWidget, parseWidgetLink, type WidgetKind, widgetKind } from './widgets';

/** Scene units a new widget steps off one already in its place. */
const CASCADE = 24;

/** A picture put on the board is at most this long a side, in scene units. */
const PICTURE_SIDE = 400;

/** The pictures Excalidraw takes (its `IMAGE_MIME_TYPES`). */
const PICTURE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/svg+xml',
]);

/** How long a side, px, a picture that is too large is drawn anew: the first that fits. */
const SMALLER = [3200, 1600];

/**
 * `bmp` at most `side` px long: a JPEG, or, where something is seen through
 * it, a WebP — a PNG in a WebKit, which does not write those.
 */
function drawn(
  bmp: CanvasImageSource,
  srcW: number,
  srcH: number,
  side: number,
): Promise<Blob | null> {
  const k = Math.min(1, side / Math.max(srcW, srcH, 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(srcW * k));
  canvas.height = Math.max(1, Math.round(srcH * k));
  const g = canvas.getContext('2d');
  if (!g) return Promise.resolve(null);
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const { data } = g.getImageData(0, 0, canvas.width, canvas.height);
  let solid = true;
  for (let i = 3; solid && i < data.length; i += 4) solid = data[i] === 255;
  return new Promise((done) => canvas.toBlob(done, solid ? 'image/jpeg' : 'image/webp', 0.9));
}

/** Loads an image via `<img>` (for `image/svg+xml`, which `createImageBitmap` rejects). */
function loadImage(file: Blob): Promise<HTMLImageElement | null> {
  return new Promise((done) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const finish = (res: HTMLImageElement | null) => {
      URL.revokeObjectURL(url);
      done(res);
    };
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = url;
  });
}

/**
 * A file as a picture for the board, with its size in px: as it is or, over
 * `max` bytes, drawn smaller. Null — not a picture, or it cannot be made to fit.
 */
async function pictureOf(
  file: File,
  max: number,
): Promise<{ bytes: Blob; width: number; height: number } | null> {
  if (!PICTURE_TYPES.has(file.type)) return null;
  if (file.type === 'image/svg+xml') {
    const img = await loadImage(file);
    if (!img) return null;
    const width = img.naturalWidth > 0 ? img.naturalWidth : PICTURE_SIDE;
    const height = img.naturalHeight > 0 ? img.naturalHeight : PICTURE_SIDE;
    let bytes: Blob | null = file;
    for (const side of SMALLER) {
      if (bytes && bytes.size <= max) break;
      bytes = await drawn(img, width, height, side);
    }
    return bytes && bytes.size <= max ? { bytes, width, height } : null;
  }
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return null;
  try {
    const { width, height } = bmp;
    let bytes: Blob | null = file;
    for (const side of SMALLER) {
      if (bytes && bytes.size <= max) break;
      bytes = await drawn(bmp, width, height, side);
    }
    return bytes && bytes.size <= max ? { bytes, width, height } : null;
  } finally {
    bmp.close();
  }
}

/** The elements under the user's hands right now: a drag, a draw, a text being typed. */
function inHand(st: AppState): Set<string> {
  const ids = new Set<string>();
  if (st.cursorButton === 'down') {
    for (const [id, on] of Object.entries(st.selectedElementIds)) {
      if (on) ids.add(id);
    }
  }
  if (st.editingTextElement) ids.add(st.editingTextElement.id);
  if (st.newElement) ids.add(st.newElement.id);
  if (st.multiElement) ids.add(st.multiElement.id);
  return ids;
}

/** A file's bytes as a data URL, for Excalidraw's files. */
function dataUrl(file: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(file);
  });
}

/** A new widget's size in scene units (ADR-0006 item 4). */
const WIDGET_SIZE: Record<WidgetKind, { width: number; height: number }> = {
  note: { width: 260, height: 160 },
  todo: { width: 260, height: 200 },
};

/**
 * The board's canvas (ADR-0006): Excalidraw on a pinned `next` snapshot,
 * imported only in this package (15 §2.3). No Excalidraw UI (`ui={false}`):
 * Strata's window and toolbar drive it. Light theme on a transparent
 * background, so the Fog shows through and colours are not inverted; strict
 * look by default (☑ Q-15-6): no roughness, paper lines, Nunito.
 *
 * The scene lives in the board's content document (binding.ts): durable
 * increments write the touched elements, imported changes merge in with
 * Excalidraw's rule and do not enter local undo. Images (dropped or pasted)
 * are files beside the elements, written once by their id.
 *
 * The tool is the host's (`activeTool`, controlled): Strata's toolbar is the
 * only switch, and a tool stays on after use, as with Excalidraw's lock,
 * until another one is picked.
 */

type Elements = Parameters<ExcalidrawImperativeAPI['updateScene']>[0]['elements'];

/** What tests and the app read of a live board. */
export interface BoardHandle {
  /** The scene's elements, deleted ones excluded, in z-order. */
  elements(): BoardElement[];
  /** Excalidraw's active tool. */
  activeTool(): string;
  /**
   * Excalidraw has a use for `Esc` (06 §13.2): something is selected, a
   * text is being typed, a shape or a line is being drawn. Not busy, `Esc`
   * leaves the board.
   */
  busy(): boolean;
  /** Ids of the files (images) the scene holds. */
  files(): string[];
  /**
   * Centres the viewport on scene point (x, y) at `zoom` (the benchmark's
   * camera). `gesture`: as Excalidraw's own wheel and pinch do, element
   * caches are not rebuilt for every step of the zoom until it ends.
   */
  view(x: number, y: number, zoom: number, gesture?: boolean): void;
  /**
   * The text's colour from the palette (07 §8.4): the selected elements take
   * it as their line, with the texts bound to them, as Excalidraw's own panel
   * does, and so does the next text. One step of undo.
   */
  paint(color: string): void;
  /**
   * A new widget (ADR-0006 item 4) of `kind`, its content `id` in the
   * document, its element at page point `at` — none: the middle of the
   * view — linked by `link` (05 §9.4), selected. One step of the scene's
   * undo.
   */
  insertWidget(kind: WidgetKind, id: string, link: string, at?: PagePoint): void;
  /**
   * A picture (06 §5.1, `Tab` on a board) centred at page point `at` — none:
   * the middle of the view — at most 400 a side, selected; one step of the
   * scene's undo. False — not a picture the board takes.
   */
  insertPicture(file: File, at?: PagePoint): Promise<boolean>;
  /**
   * Text pasted before the board's document came (06 §13.1): one text
   * element centred at page point `at` — none: the middle of the view — in
   * the next text's colour, selected; one step of the scene's undo.
   */
  insertText(text: string, at?: PagePoint): void;
  /**
   * How the scene is seen: point (x, y) of it is at ((x + scrollX) × zoom,
   * (y + scrollY) × zoom) of the board's own box — a comment's pin (06 §20).
   */
  camera(): { scrollX: number; scrollY: number; zoom: number };
  /** The scene point under page point `at`. */
  toScene(at: PagePoint): { x: number; y: number };
  /** The topmost element under page point `at`; null — the bare board. */
  itemAt(at: PagePoint): string | null;
  /** Where these elements stand, erased ones too: a pin on one stays where it was last. */
  itemPlaces(ids: ReadonlySet<string>): Map<string, { x: number; y: number }>;
  /** Nothing is chosen on the scene any more. */
  letGo(): void;
  /** The camera moved, or something on the scene did. */
  follow(turn: () => void): () => void;
}

/** A point of the page, CSS px. */
export interface PagePoint {
  x: number;
  y: number;
}

/** The scene point at page point `at`, or the middle of the view (screen = (scene + scroll) × zoom). */
function centreOf(st: AppState, at?: PagePoint): { x: number; y: number } {
  if (at) return viewportCoordsToSceneCoords({ clientX: at.x, clientY: at.y }, st);
  const z = st.zoom.value;
  return { x: st.width / 2 / z - st.scrollX, y: st.height / 2 / z - st.scrollY };
}

export function BoardCanvas(props: {
  doc: LoroDoc;
  tool: BoardTool;
  /** To look at only (05 §16): moved about and zoomed, nothing chosen or changed. */
  viewOnly?: boolean | undefined;
  /**
   * The largest picture put in as it is, bytes: a larger one is drawn
   * smaller first. None — as it is, whatever its size.
   */
  pictureMax?: number | undefined;
  /** A file is not put on the board: no picture, or too large even smaller. */
  onNotTaken?: (() => void) | undefined;
  /** The scene changed locally (for saving). */
  onChange?: () => void;
  /** The board is ready: its handle. */
  onReady?: (handle: BoardHandle) => void;
  /**
   * The scene holds the document's elements (Excalidraw's `onInitialize`):
   * what was put in before, the initial scene replaced (06 §13.1).
   */
  onLoaded?: (handle: BoardHandle) => void;
  /**
   * A widget's face (ADR-0006 item 4): Strata's component for the widget
   * `id` of `kind` in an element of the scene; a link of none — nothing.
   */
  renderWidget?: (widget: { id: string; kind: WidgetKind }) => ReactElement | null;
}) {
  const { doc, tool } = props;
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const handle = useRef<BoardHandle | null>(null);
  /** The document's scene is in: from now on Excalidraw takes a paste itself. */
  const loaded = useRef(false);
  const changed = useRef(props.onChange);
  changed.current = props.onChange;
  /**
   * To look at only: the document is not written to, whatever the scene does
   * by itself — Excalidraw puts others' elements in order, and that is an
   * edit the server refuses one who only looks.
   */
  const looks = useRef(props.viewOnly === true);
  looks.current = props.viewOnly === true;
  // Excalidraw's API is made once: what it calls is read as it is now.
  const notTaken = useRef(props.onNotTaken);
  notTaken.current = props.onNotTaken;
  const pictureMax = useRef(Number.POSITIVE_INFINITY);
  pictureMax.current = props.pictureMax ?? Number.POSITIVE_INFINITY;
  /** Ids of the files the document holds. */
  const stored = useRef(new Set<string>());
  /** Elements held in the previous `onChange`, to reconcile if released behind a remote winner. */
  const prevHand = useRef(new Set<string>());
  const initial = useMemo(() => {
    const files = readFiles(doc);
    stored.current = new Set(files.map((f) => f.id));
    return {
      elements: readElements(doc) as unknown as NonNullable<Elements>,
      files: Object.fromEntries(files.map((f) => [f.id, f])) as unknown as BinaryFiles,
      appState: {
        viewBackgroundColor: 'transparent',
        currentItemStrokeColor: palette.paper,
        currentItemRoughness: 0,
        currentItemFontFamily: FONT_FAMILY.Nunito,
      },
      scrollToContent: true,
    };
  }, [doc]);

  // Imported changes → the scene, with Excalidraw's rule; newer local ones go back.
  useEffect(
    () =>
      doc.subscribe((e) => {
        const a = api.current;
        if (!a || e.by !== 'import') return;
        const local = a.getSceneElementsIncludingDeleted() as unknown as BoardElement[];
        const merged = reconcile(local, readElements(doc), inHand(a.getAppState()));
        a.updateScene({
          elements: merged.elements as unknown as Elements,
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        if (!looks.current && writeLocal(doc, merged.elements, merged.writeBack) > 0) {
          changed.current?.();
        }
        const shown = a.getFiles();
        const fresh = readFiles(doc).filter((f) => !shown[f.id]);
        for (const f of fresh) stored.current.add(f.id);
        if (fresh.length > 0) a.addFiles(fresh as unknown as BinaryFileData[]);
      }),
    [doc],
  );

  // Made read-only under the user's hands (05 §16): Excalidraw ends the text
  // being typed or the drag in its scene, and it would stay there as if it
  // were kept. It is written once more: the server refuses it, so whoever
  // opened the document shows it as the server has it and tells of the loss.
  // In the layout's effect the scene is still as it was in their hands.
  useLayoutEffect(() => {
    const a = api.current;
    if (!props.viewOnly || !a) return;
    const held = inHand(a.getAppState());
    if (held.size === 0) return;
    const id = setTimeout(() => {
      const all = a.getSceneElementsIncludingDeleted() as unknown as BoardElement[];
      const stored = elementsOf(doc);
      // A text begun and left empty is nothing lost.
      const mine = all.filter((e) => held.has(e.id) && (!e.isDeleted || stored.get(e.id)));
      if (writeLocal(doc, mine) > 0) changed.current?.();
    });
    return () => clearTimeout(id);
  }, [doc, props.viewOnly]);

  const renderWidget = useRef(props.renderWidget);
  renderWidget.current = props.renderWidget;

  return (
    <Excalidraw
      ui={false}
      viewModeEnabled={props.viewOnly === true}
      theme="light"
      handleKeyboardGlobally={false}
      initialData={initial}
      // Only the widgets' own links go into an embeddable: no frame from outside (NFR-84).
      validateEmbeddable={(link) => parseWidgetLink(link) !== null}
      renderEmbeddable={(element) => {
        const id = parseWidgetLink(element.link)?.widget;
        const kind = id ? widgetKind(doc, id) : null;
        return id && kind ? (renderWidget.current?.({ id, kind }) ?? null) : null;
      }}
      onExcalidrawAPI={(a) => {
        api.current = a;
        // `null` on unmount.
        if (!a) return;
        const h: BoardHandle = {
          paint: (color) => {
            if (looks.current || api.current !== a) return;
            const st = a.getAppState();
            const picked = new Set(
              Object.entries(st.selectedElementIds).flatMap(([id, on]) => (on ? [id] : [])),
            );
            if (st.editingTextElement) picked.add(st.editingTextElement.id);
            let touched = false;
            const elements = a.getSceneElementsIncludingDeleted().map((e) => {
              const bound = e.type === 'text' && e.containerId;
              const hit = picked.has(e.id) || (bound && picked.has(bound));
              if (!hit || e.isDeleted || e.strokeColor === color) return e;
              touched = true;
              return newElementWith(e, { strokeColor: color });
            });
            a.updateScene({
              appState: { currentItemStrokeColor: color },
              ...(touched ? { elements } : {}),
              captureUpdate: touched ? CaptureUpdateAction.IMMEDIATELY : CaptureUpdateAction.NEVER,
            });
          },
          insertWidget: (kind, id, link, at) => {
            if (looks.current || api.current !== a) return;
            createWidget(doc, id, kind);
            const st = a.getAppState();
            const { width, height } = WIDGET_SIZE[kind];
            // At the point, or the middle of the view; a widget already
            // there — a step down and right, as windows cascade.
            const c = centreOf(st, at);
            let x = c.x - width / 2;
            let y = c.y - height / 2;
            const taken = a
              .getSceneElements()
              .filter((e) => e.type === 'embeddable')
              .map((e) => [e.x, e.y] as const);
            while (
              taken.some(([ex, ey]) => Math.abs(ex - x) < CASCADE && Math.abs(ey - y) < CASCADE)
            ) {
              x += CASCADE;
              y += CASCADE;
            }
            const el = newEmbeddableElement({
              type: 'embeddable',
              x,
              y,
              width,
              height,
              link,
              // The widget draws its own frame (07 §8.2).
              strokeColor: 'transparent',
              backgroundColor: 'transparent',
              roughness: 0,
              customData: { strata: { widget: kind, v: 1 } },
            });
            a.updateScene({
              elements: [...a.getSceneElementsIncludingDeleted(), el],
              // Selected and let in at once: one types into a new widget without a click.
              appState: {
                selectedElementIds: { [el.id]: true },
                activeEmbeddable: { element: el, state: 'active' },
              },
              captureUpdate: CaptureUpdateAction.IMMEDIATELY,
            });
          },
          insertText: (text, at) => {
            if (looks.current || api.current !== a) return;
            const st = a.getAppState();
            const c = centreOf(st, at);
            const el = newTextElement({
              x: c.x,
              y: c.y,
              text,
              strokeColor: st.currentItemStrokeColor,
              fontFamily: st.currentItemFontFamily,
              fontSize: st.currentItemFontSize,
              textAlign: st.currentItemTextAlign,
            });
            const placed = { ...el, x: c.x - el.width / 2, y: c.y - el.height / 2 };
            a.updateScene({
              elements: [...a.getSceneElementsIncludingDeleted(), placed],
              appState: { selectedElementIds: { [placed.id]: true } },
              captureUpdate: CaptureUpdateAction.IMMEDIATELY,
            });
          },
          insertPicture: async (file, at) => {
            if (looks.current || api.current !== a) return false;
            const picture = await pictureOf(file, pictureMax.current);
            if (looks.current || api.current !== a) return false;
            if (!picture) {
              notTaken.current?.();
              return false;
            }
            const { bytes } = picture;
            const id = (await contentId(bytes)) as BinaryFileData['id'];
            const url = (await dataUrl(bytes)) as BinaryFileData['dataURL'];
            if (looks.current || api.current !== a) return false;
            a.addFiles([
              {
                id,
                dataURL: url,
                mimeType: bytes.type as BinaryFileData['mimeType'],
                created: Date.now(),
              },
            ]);
            const k = Math.min(1, PICTURE_SIDE / Math.max(picture.width, picture.height, 1));
            const width = picture.width * k;
            const height = picture.height * k;
            const c = centreOf(a.getAppState(), at);
            const el = newImageElement({
              type: 'image',
              x: c.x - width / 2,
              y: c.y - height / 2,
              width,
              height,
              fileId: id,
              status: 'saved',
            });
            a.updateScene({
              elements: [...a.getSceneElementsIncludingDeleted(), el],
              appState: { selectedElementIds: { [el.id]: true } },
              captureUpdate: CaptureUpdateAction.IMMEDIATELY,
            });
            return true;
          },
          elements: () => a.getSceneElements() as unknown as BoardElement[],
          activeTool: () => a.getAppState().activeTool.type,
          busy: () => {
            const st = a.getAppState();
            return (
              Object.values(st.selectedElementIds).some(Boolean) ||
              st.editingTextElement !== null ||
              st.newElement !== null ||
              st.multiElement !== null
            );
          },
          files: () => Object.keys(a.getFiles()),
          camera: () => {
            const { scrollX, scrollY, zoom } = a.getAppState();
            return { scrollX, scrollY, zoom: zoom.value };
          },
          toScene: (at) =>
            viewportCoordsToSceneCoords({ clientX: at.x, clientY: at.y }, a.getAppState()),
          itemAt: (at) => {
            const p = viewportCoordsToSceneCoords(
              { clientX: at.x, clientY: at.y },
              a.getAppState(),
            );
            const hit = a.getSceneElements().findLast((e) => {
              // The point turned back into the element's own frame.
              const cx = e.x + e.width / 2;
              const cy = e.y + e.height / 2;
              const cos = Math.cos(-e.angle);
              const sin = Math.sin(-e.angle);
              const x = cx + (p.x - cx) * cos - (p.y - cy) * sin;
              const y = cy + (p.x - cx) * sin + (p.y - cy) * cos;
              return x >= e.x && x <= e.x + e.width && y >= e.y && y <= e.y + e.height;
            });
            return hit?.id ?? null;
          },
          itemPlaces: (ids) => {
            const all = ids.size > 0 ? a.getSceneElementsIncludingDeleted() : [];
            return new Map(all.filter((e) => ids.has(e.id)).map((e) => [e.id, { x: e.x, y: e.y }]));
          },
          letGo: () =>
            a.updateScene({
              appState: { selectedElementIds: {}, activeEmbeddable: null },
              captureUpdate: CaptureUpdateAction.NEVER,
            }),
          follow: (turn) => {
            const off = [a.onScrollChange(turn), a.onChange(turn)];
            return () => {
              for (const f of off) f();
            };
          },
          view: (x, y, zoom, gesture = false) => {
            const st = a.getAppState();
            // Excalidraw: screen = (scene + scroll) × zoom.
            a.updateScene({
              appState: {
                zoom: { value: zoom as AppState['zoom']['value'] },
                scrollX: st.width / 2 / zoom - x,
                scrollY: st.height / 2 / zoom - y,
                shouldCacheIgnoreZoom: gesture,
              },
              captureUpdate: CaptureUpdateAction.NEVER,
            });
          },
        };
        handle.current = h;
        props.onReady?.(h);
      }}
      onInitialize={() => {
        loaded.current = true;
        if (handle.current) props.onLoaded?.(handle.current);
      }}
      // One id for one picture whichever way it came (10 §11). Excalidraw's own
      // digest is not there on a server's page over plain HTTP.
      generateIdForFile={contentId}
      // Before the scene is in, a paste is the window's, kept for `onLoaded` (06 §13.1).
      onPaste={() => loaded.current && !props.viewOnly}
      activeTool={{ type: tool }}
      onChange={(_elements, state, files) => {
        // A file let go on the board that Excalidraw does not take: it says so
        // in its own interface, which is off here.
        if (state.errorMessage) {
          api.current?.updateScene({ appState: { errorMessage: null } });
          notTaken.current?.();
        }
        // If a gesture ended on an element whose remote version won while it
        // was held in hand, bring the scene back in line with the document.
        const a = api.current;
        const held = inHand(state);
        if (a && prevHand.current.size > 0) {
          const released: string[] = [];
          for (const id of prevHand.current) {
            if (!held.has(id)) released.push(id);
          }
          if (released.length > 0) {
            const local = a.getSceneElementsIncludingDeleted() as unknown as BoardElement[];
            if (hasStaleLocal(doc, local, released)) {
              const merged = reconcile(local, readElements(doc), held);
              a.updateScene({
                elements: merged.elements as unknown as Elements,
                captureUpdate: CaptureUpdateAction.NEVER,
              });
            }
          }
        }
        prevHand.current = held;
        const fresh = Object.values(files).filter((f) => !stored.current.has(f.id));
        if (fresh.length === 0 || looks.current) return;
        for (const f of fresh) stored.current.add(f.id);
        if (writeFiles(doc, fresh as unknown as BoardFile[]) > 0) changed.current?.();
      }}
      onIncrement={(inc) => {
        const a = api.current;
        if (!a || looks.current || inc.type !== 'durable' || !('delta' in inc)) return;
        const d = inc.delta.elements;
        const ids = [...Object.keys(d.added), ...Object.keys(d.removed), ...Object.keys(d.updated)];
        if (ids.length === 0) return;
        const local = a.getSceneElementsIncludingDeleted() as unknown as BoardElement[];
        const n = writeLocal(doc, local, ids);
        if (n > 0) changed.current?.();
        // If any edited element lost to a newer remote version in `doc`,
        // reconcile the scene so future edits start from the winning version.
        if (hasStaleLocal(doc, local, ids)) {
          const merged = reconcile(local, readElements(doc), inHand(a.getAppState()));
          a.updateScene({
            elements: merged.elements as unknown as Elements,
            captureUpdate: CaptureUpdateAction.NEVER,
          });
        }
      }}
    />
  );
}

export { LOCAL };
