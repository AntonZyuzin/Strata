import { syntaxTree } from '@codemirror/language';
import {
  type EditorState,
  type Extension,
  MapMode,
  Prec,
  type Range,
  StateEffect,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { sizeOf } from './ofm';
import { activeLines } from './preview';

/**
 * Assets shown inside a note's text (ADR-0007 item 3, 13 §2.5): `![[x.png|300]]`
 * and `![alt](x.png)` become media under their line or a chip. Only decorations:
 * the text stays the source, and the drop/paste handlers (part 6) are its only
 * other writer.
 */

/** What an asset holds (05 §4.4). */
export type EmbedType = 'image' | 'video' | 'audio' | 'pdf' | 'file' | 'url' | 'empty';

/** The node an embed names, as the workspace knows it. */
export interface EmbedTarget {
  id: string;
  kind: string;
  name: string;
  /** What the asset holds; null — not an asset (a note, a board…): its embed stays text. */
  type: EmbedType | null;
  /** The asset's file (its SHA-256) or link: a new one draws the widget anew. */
  file?: string;
  /** Tooltip; none — the name. */
  title?: string;
  /** URL of a 16 × 16 icon for a chip. */
  icon?: string;
}

/** Where the editor learns what an embed names; given by the app, stable for the editor's life. */
export interface EmbedSource {
  /** The node `link` names: undefined — not known yet (`subscribe` tells when); null — a ghost. */
  target(link: string): EmbedTarget | null | undefined;
  /** A URL of the asset's bytes (a `blob:` URL). */
  url(link: string): Promise<string>;
  /** Open the asset's viewer; `rect` — the widget's client rect. */
  open(link: string, rect: DOMRect): void;
  /** Files dropped or pasted into the note become assets; the text to insert for each. */
  files(files: File[], how: 'drop' | 'paste'): Promise<string[]>;
  /** `cb` runs when what `target` answers may have changed; returns the unsubscribe. */
  subscribe(cb: () => void): () => void;
}

/** One embed of the text. */
export interface EmbedRef {
  /** The whole embed in the document: `![[…]]` or `![…](…)`. */
  from: number;
  to: number;
  /** What it names: see part 2. */
  target: string;
  /** Alias or alt text that is not a size; '' if none. */
  alt: string;
  width?: number;
  height?: number;
}

const PERCENT = 37; // %
const HEX = /^[0-9a-fA-F]{2}$/;
/** A scheme, as the core's `strata_markdown::local`. */
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/** A node of the syntax tree (Lezer's `SyntaxNode`, without a dependency on `@lezer/common`). */
type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

/** Natural sizes of the pictures, by `file ?? id`, so a box has its height at once. */
const natural = new Map<string, { w: number; h: number }>();

/** `%XX` to its byte, every other character to its UTF-8 bytes, then decode; on error `s` as it is. */
export function percentDecode(s: string): string {
  const bytes: number[] = [];
  let i = 0;
  while (i < s.length) {
    if (s.charCodeAt(i) === PERCENT && HEX.test(s.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(s.slice(i + 1, i + 3), 16));
      i += 3;
      continue;
    }
    const cp = s.codePointAt(i);
    if (cp === undefined) break;
    if (cp < 0x80) {
      bytes.push(cp);
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
    i += cp > 0xffff ? 2 : 1;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return s;
  }
}

/** What is before the first `#`, trimmed. */
function cut(s: string): string {
  const at = s.indexOf('#');
  return (at < 0 ? s : s.slice(0, at)).trim();
}

/** A local address, as the core's `strata_markdown::local`. */
function isLocal(address: string): boolean {
  const s = address.trim();
  return s.length > 0 && !s.startsWith('#') && !s.startsWith('//') && !SCHEME.test(s);
}

function sizeFields(s: { width: number; height?: number }): { width: number; height?: number } {
  return s.height === undefined ? { width: s.width } : { width: s.width, height: s.height };
}

/** The alias or alt text: a size, an `alias|size`, or plain text. */
function sized(alias: string): Omit<EmbedRef, 'from' | 'to' | 'target'> {
  const whole = sizeOf(alias);
  if (whole) return { ...sizeFields(whole), alt: '' };
  const at = alias.lastIndexOf('|');
  if (at >= 0) {
    const part = sizeOf(alias.slice(at + 1));
    if (part) return { ...sizeFields(part), alt: alias.slice(0, at).trim() };
  }
  return { alt: alias.trim() };
}

/** The embed a node names, or null when the node is none. */
export function embedAt(state: EditorState, node: SyntaxNode): EmbedRef | null {
  const name = node.name;
  if (name !== 'Embed' && name !== 'Image') return null;
  if (name === 'Embed') {
    const t = node.getChild('WikiLinkTarget');
    if (!t) return null;
    let text = state.sliceDoc(t.from, t.to);
    // A table cell writes `![[x.png\|300]]`: the one backslash goes.
    if (text.endsWith('\\')) text = text.slice(0, -1);
    const alias = node.getChild('WikiLinkAlias');
    const target = cut(text);
    if (target === '') return null;
    const text2 = alias ? state.sliceDoc(alias.from, alias.to) : '';
    return { from: node.from, to: node.to, target, ...sized(text2) };
  }
  const url = node.getChild('URL');
  if (!url) return null;
  let address = state.sliceDoc(url.from, url.to);
  if (address.startsWith('<') && address.endsWith('>')) address = address.slice(1, -1);
  if (!isLocal(address)) return null;
  const target = cut(percentDecode(address));
  if (target === '') return null;
  // The alt: from the end of the first `LinkMark` to the start of the `]` one.
  let alt = '';
  const first = node.getChild('LinkMark');
  for (let c = first ? first.nextSibling : null; c; c = c.nextSibling) {
    if (c.name !== 'LinkMark') continue;
    if (state.sliceDoc(c.from, c.to) === ']') {
      const start = first ? first.to : node.from;
      alt = state.sliceDoc(start, c.from);
      break;
    }
  }
  return { from: node.from, to: node.to, target, ...sized(alt) };
}

/** Every embed of a part of the document, sorted by `from`, once each. */
export function embedsIn(state: EditorState, from: number, to: number): EmbedRef[] {
  const out: EmbedRef[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      if (node.name !== 'Embed' && node.name !== 'Image') return;
      const ref = embedAt(state, node.node);
      if (ref) out.push(ref);
      return false;
    },
  });
  return out.sort((a, b) => a.from - b.from);
}

const scanned = StateEffect.define<{ from: number; to: number; refs: EmbedRef[] }[]>();
const refresh = StateEffect.define<null>();

interface Embeds {
  refs: EmbedRef[];
  decos: DecorationSet;
}

/** Media widgets under the lines of their embeds (part 3). */
function blocks(state: EditorState, refs: EmbedRef[], source: EmbedSource): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const ref of refs) {
    const t = source.target(ref.target);
    if (!t || (t.type !== 'image' && t.type !== 'video' && t.type !== 'audio')) continue;
    const line = state.doc.lineAt(Math.min(ref.to, state.doc.length)).to;
    ranges.push(
      Decoration.widget({
        widget: new MediaWidget(ref.target, t, ref, source),
        block: true,
        side: 1,
      }).range(line),
    );
  }
  return Decoration.set(ranges, true);
}

function embedField(source: EmbedSource): StateField<Embeds> {
  return StateField.define<Embeds>({
    create: () => ({ refs: [], decos: Decoration.none }),
    update(value, tr) {
      let refs = value.refs;
      let changed = false;
      if (tr.docChanged) {
        const mapped: EmbedRef[] = [];
        for (const ref of refs) {
          const from = tr.changes.mapPos(ref.from, 1, MapMode.TrackDel);
          const to = tr.changes.mapPos(ref.to, -1, MapMode.TrackDel);
          if (from === null || to === null || from >= to) continue;
          mapped.push({ ...ref, from, to });
        }
        refs = mapped;
        changed = true;
      }
      for (const effect of tr.effects) {
        if (!effect.is(scanned)) continue;
        const kept = refs.filter(
          (ref) => !effect.value.some((r) => ref.to >= r.from && ref.from <= r.to),
        );
        const byFrom = new Map<number, EmbedRef>();
        for (const ref of kept) byFrom.set(ref.from, ref);
        for (const r of effect.value) {
          for (const ref of r.refs) byFrom.set(ref.from, ref);
        }
        refs = [...byFrom.values()].sort((a, b) => a.from - b.from);
        changed = true;
      }
      if (!changed && !tr.effects.some((e) => e.is(refresh))) return value;
      return { refs, decos: blocks(tr.state, refs, source) };
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
  });
}

const ghost = Decoration.mark({ class: 'cm-st-embed-ghost' });

/** Ghosts, hidden source and chips over the visible embeds (part 4). */
function inline(view: EditorView, source: EmbedSource): DecorationSet {
  const state = view.state;
  const active = view.hasFocus ? activeLines(state) : new Set<number>();
  const list: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (const ref of embedsIn(state, from, to)) {
      const t = source.target(ref.target);
      if (t === null) {
        list.push(ghost.range(ref.from, ref.to));
        continue;
      }
      if (t === undefined) continue;
      const type = t.type;
      if (type === 'empty') {
        list.push(ghost.range(ref.from, ref.to));
        continue;
      }
      if (type === null) continue;
      const line = state.doc.lineAt(ref.from).number;
      if (active.has(line)) continue;
      if (type === 'image' || type === 'video' || type === 'audio') {
        list.push(Decoration.replace({}).range(ref.from, ref.to));
      } else {
        list.push(
          Decoration.replace({
            widget: new ChipWidget(ref.target, t, ref, source),
          }).range(ref.from, ref.to),
        );
      }
    }
  }
  return Decoration.set(list, true);
}

/** A known natural height of an image, scaled to its width, or −1. */
function knownHeight(t: EmbedTarget, ref: EmbedRef): number {
  if (t.type !== 'image') return -1;
  if (ref.height !== undefined) return ref.height;
  const n = natural.get(t.file ?? t.id);
  if (!n) return -1;
  const w = ref.width;
  return w === undefined ? n.h : Math.round((n.h * w) / n.w);
}

function embedPlugin(source: EmbedSource, field: StateField<Embeds>) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private readonly view: EditorView;
      private readonly off: () => void;
      private destroyed = false;
      private queued = false;
      private pending = false;

      constructor(view: EditorView) {
        this.view = view;
        this.decorations = inline(view, source);
        this.off = source.subscribe(() => this.queue(true));
        this.queue(false);
      }

      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) {
          this.queue(false);
        }
        const effects = u.transactions.some((tr) =>
          tr.effects.some((e) => e.is(refresh) || e.is(scanned)),
        );
        if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || effects) {
          this.decorations = inline(u.view, source);
        }
      }

      /** Rescan in a microtask: never dispatch inside `update`. */
      queue(refreshToo: boolean) {
        this.pending = this.pending || refreshToo;
        if (this.queued) return;
        this.queued = true;
        queueMicrotask(() => this.sync());
      }

      private sync() {
        this.queued = false;
        if (this.destroyed) return;
        const view = this.view;
        const state = view.state;
        const fresh = view.visibleRanges.map((r) => ({
          from: r.from,
          to: r.to,
          refs: embedsIn(state, r.from, r.to),
        }));
        const current = state.field(field).refs;
        const heldMap = new Map<number, EmbedRef>();
        for (const r of fresh) {
          for (const ref of current) {
            if (ref.to >= r.from && ref.from <= r.to) heldMap.set(ref.from, ref);
          }
        }
        const nowMap = new Map<number, EmbedRef>();
        for (const r of fresh) {
          for (const ref of r.refs) nowMap.set(ref.from, ref);
        }
        const held = [...heldMap.values()].sort((a, b) => a.from - b.from);
        const now = [...nowMap.values()].sort((a, b) => a.from - b.from);
        let differs = held.length !== now.length;
        for (let i = 0; i < held.length && !differs; i++) {
          const a = held[i];
          const b = now[i];
          if (
            !a ||
            !b ||
            a.from !== b.from ||
            a.to !== b.to ||
            a.target !== b.target ||
            a.alt !== b.alt ||
            a.width !== b.width ||
            a.height !== b.height
          ) {
            differs = true;
          }
        }
        const effects = [
          ...(differs ? [scanned.of(fresh)] : []),
          ...(this.pending ? [refresh.of(null)] : []),
        ];
        if (effects.length > 0) view.dispatch({ effects });
        this.pending = false;
      }

      destroy() {
        this.destroyed = true;
        this.off();
      }
    },
    { decorations: (v) => v.decorations },
  );
}

/** Tracks mounted media widget DOM elements so async callbacks ignore destroyed widgets. */
const liveMedia = new WeakMap<HTMLElement, { ok: boolean }>();

/** The picture, film or sound of an embed, under its line. */
class MediaWidget extends WidgetType {
  constructor(
    readonly link: string,
    readonly t: EmbedTarget,
    readonly ref: EmbedRef,
    readonly source: EmbedSource,
  ) {
    super();
  }

  override eq(o: MediaWidget): boolean {
    return (
      o.link === this.link &&
      o.t.id === this.t.id &&
      o.t.name === this.t.name &&
      o.t.file === this.t.file &&
      o.t.type === this.t.type &&
      o.t.title === this.t.title &&
      o.ref.width === this.ref.width &&
      o.ref.height === this.ref.height &&
      o.ref.alt === this.ref.alt
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const type = this.t.type ?? 'empty';
    const box = document.createElement('div');
    const state = { ok: true };
    liveMedia.set(box, state);
    box.className = `cm-st-embed-box cm-st-embed-${type}`;
    box.title = this.t.title ?? this.t.name;
    box.dataset.embed = this.link;
    const w = this.ref.width;
    const h = this.ref.height;
    const key = this.t.file ?? this.t.id;
    let media: HTMLImageElement | HTMLVideoElement | HTMLAudioElement;
    if (type === 'image') {
      const img = document.createElement('img');
      img.decoding = 'async';
      img.alt = this.ref.alt || this.t.name;
      img.draggable = false;
      const n = natural.get(key);
      if (h === undefined && n) {
        // The box has its height before the picture loads.
        const width = w ?? n.w;
        img.width = width;
        img.height = Math.round((n.h * width) / n.w);
      }
      img.addEventListener('load', () => {
        if (!state.ok) return;
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          natural.set(key, { w: img.naturalWidth, h: img.naturalHeight });
        }
        view.requestMeasure();
      });
      media = img;
    } else {
      media = document.createElement(type === 'video' ? 'video' : 'audio');
      media.controls = true;
      media.preload = 'metadata';
      media.addEventListener('loadedmetadata', () => {
        if (state.ok) view.requestMeasure();
      });
    }
    if (w !== undefined) media.style.width = `${w}px`;
    if (h !== undefined && type !== 'audio') media.style.height = `${h}px`;
    box.appendChild(media);
    const broken = () => {
      if (!state.ok) return;
      box.classList.add('cm-st-embed-broken');
      view.requestMeasure();
    };
    media.addEventListener('error', broken);
    this.source.url(this.link).then(
      (url) => {
        if (state.ok) media.src = url;
      },
      () => broken(),
    );
    pressable(view, box, this.link, this.source);
    return box;
  }

  override destroy(dom: HTMLElement): void {
    const state = liveMedia.get(dom);
    if (state) state.ok = false;
  }

  override get estimatedHeight(): number {
    return knownHeight(this.t, this.ref);
  }

  override ignoreEvent(e: Event): boolean {
    const type = this.t.type;
    if (type === 'audio' || type === 'video') return true;
    return e.type !== 'mousedown';
  }
}

/** A chip for a PDF, a file, a link. */
class ChipWidget extends WidgetType {
  constructor(
    readonly link: string,
    readonly t: EmbedTarget,
    readonly ref: EmbedRef,
    readonly source: EmbedSource,
  ) {
    super();
  }

  override eq(o: ChipWidget): boolean {
    return (
      o.link === this.link &&
      o.t.id === this.t.id &&
      o.t.file === this.t.file &&
      o.t.type === this.t.type &&
      o.t.name === this.t.name &&
      o.t.icon === this.t.icon &&
      o.t.title === this.t.title &&
      o.ref.alt === this.ref.alt
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const chip = document.createElement('span');
    chip.className = 'cm-st-embed-chip';
    chip.dataset.type = this.t.type ?? '';
    chip.title = this.t.title ?? this.t.name;
    const icon = this.t.icon;
    if (icon) {
      const glyph = document.createElement('span');
      glyph.className = 'cm-st-embed-icon';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.style.setProperty('--glyph', `url("${icon}")`);
      chip.appendChild(glyph);
    }
    const name = document.createElement('span');
    name.className = 'cm-st-embed-name';
    name.textContent = this.ref.alt || this.t.name;
    chip.appendChild(name);
    pressable(view, chip, this.link, this.source);
    return chip;
  }

  override ignoreEvent(e: Event): boolean {
    return e.type !== 'mousedown';
  }
}

/**
 * The embed a first press landed on, per editor. That press puts the cursor
 * on the embed's line, its source shows and the text may wrap anew, so the
 * second press of a double click can land on text: the double click still
 * opens what the first press chose (06 §13.4).
 */
const pressed = new WeakMap<EditorView, { link: string; rect: DOMRect }>();

/** A widget's double click opens its embed; its first press is remembered. */
function pressable(view: EditorView, el: HTMLElement, link: string, source: EmbedSource): void {
  el.addEventListener('mousedown', (e) => {
    if (e.detail <= 1) pressed.set(view, { link, rect: placeOf(el) });
  });
  el.addEventListener('dblclick', (e) => {
    e.preventDefault();
    pressed.delete(view);
    source.open(link, placeOf(el));
  });
}

/**
 * Where an embed is, for its viewer: its own top and height across the
 * editor's width, so the viewer opens beside the text, not over it.
 */
function placeOf(el: HTMLElement): DOMRect {
  const own = el.getBoundingClientRect();
  const ed = el.closest('.cm-editor')?.getBoundingClientRect();
  return ed ? new DOMRect(ed.left, own.top, ed.width, own.height) : own;
}

/** A place files go once they are assets, or the end of the wait for them. */
const holdAt = StateEffect.define<{ key: object; from: number; to: number }>();
const letGo = StateEffect.define<object>();

/**
 * Where files being made assets will go, followed through the edits made
 * while they are put: typing goes on meanwhile, and a place taken before
 * the wait would land the links inside the new text.
 */
const held = StateField.define<ReadonlyMap<object, { from: number; to: number }>>({
  create: () => new Map(),
  update(value, tr) {
    let next = value;
    if (tr.docChanged && next.size > 0) {
      const moved = new Map<object, { from: number; to: number }>();
      for (const [key, r] of next) {
        // Typed at the place: after the links, as it was typed after the drop.
        const from = tr.changes.mapPos(r.from, -1);
        moved.set(key, { from, to: Math.max(from, tr.changes.mapPos(r.to, -1)) });
      }
      next = moved;
    }
    for (const e of tr.effects) {
      if (e.is(holdAt)) {
        next = new Map(next).set(e.value.key, { from: e.value.from, to: e.value.to });
      } else if (e.is(letGo)) {
        const rest = new Map(next);
        rest.delete(e.value);
        next = rest;
      }
    }
    return next;
  },
});

/** Files dropped or pasted become assets; one dispatch — one step of undo. */
async function insertFiles(
  view: EditorView,
  source: EmbedSource,
  files: File[],
  how: 'drop' | 'paste',
  from: number,
  to: number,
): Promise<void> {
  const key = {};
  view.dispatch({ effects: holdAt.of({ key, from, to: Math.max(from, to) }) });
  let links: string[] = [];
  try {
    links = await source.files(files, how);
  } catch {
    links = [];
  }
  if (!view.dom.isConnected) return;
  const place = view.state.field(held).get(key);
  if (links.length === 0 || !place) {
    view.dispatch({ effects: letGo.of(key) });
    return;
  }
  const insert = links.join('\n');
  view.dispatch({
    changes: { from: place.from, to: place.to, insert },
    selection: { anchor: place.from + insert.length },
    effects: letGo.of(key),
    userEvent: how === 'drop' ? 'input.drop' : 'input.paste',
    scrollIntoView: true,
  });
}

function fileHandlers(source: EmbedSource) {
  return EditorView.domEventHandlers({
    mousedown(e, view) {
      // A first press off the embeds forgets the one pressed before.
      const on =
        e.target instanceof Element && e.target.closest('.cm-st-embed-box, .cm-st-embed-chip');
      if (e.detail <= 1 && !on) pressed.delete(view);
      return false;
    },
    dblclick(e, view) {
      const p = pressed.get(view);
      if (!p) return false;
      pressed.delete(view);
      e.preventDefault();
      source.open(p.link, p.rect);
      return true;
    },
    drop(e, view) {
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length === 0) return false;
      e.preventDefault();
      if (view.state.readOnly) return true;
      const at = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;
      void insertFiles(view, source, files, 'drop', at, at);
      return true;
    },
    paste(e, view) {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length === 0) return false;
      e.preventDefault();
      if (view.state.readOnly) return true;
      const main = view.state.selection.main;
      void insertFiles(view, source, files, 'paste', main.from, main.to);
      return true;
    },
  });
}

/** Assets shown inside the text (ADR-0007 item 3, 13 §2.5): widgets and drop/paste of files. */
export function noteEmbeds(source: EmbedSource): Extension {
  const field = embedField(source);
  return [field, held, embedPlugin(source, field), Prec.highest(fileHandlers(source))];
}
