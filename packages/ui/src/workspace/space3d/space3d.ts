import type { CanvasView } from '@strata/canvas';
import type { Locale, MessageKey } from '@strata/i18n';
import { FLAG, isCluster, type SpaceWire, type Step } from '@strata/view3d';
import { type Item3d, modelOf, sameSpace } from './model';
import { type Camera3d, SpaceStage } from './stage';

/**
 * The 3D view of a workspace, «Стан» (08, ADR-0020): `M` goes from the
 * canvas into the whole space from the core and back. The view itself is
 * `SpaceStage`; here is what ties it to the screen — the way in and out,
 * the keys, the steps of `Enter`, `Tab`, `R`, `Delete` that the screen writes
 * to the core. Outside React (15 §4); what React shows over the picture is
 * `Space3dChrome`, in `layer`.
 */

/** Which view is shown; `to…` — on the way, neither takes keys. */
export type ViewState = '2d' | 'to3d' | '3d' | 'to2d';

/** What a workspace gives its 3D view to work in. */
export interface Nav3d {
  /** The whole space from the core: every live node one may see (05 §16), and the wires between them. */
  space: () => Promise<{ items: Item3d[]; wires: SpaceWire[] }>;
  locale: () => Locale;
  /** The network on the canvas now, and the node chosen there, if it is one. */
  network: () => string;
  selected: () => string | null;
  /** Network `net` on the canvas under the view, node `node` selected and in sight, or the canvas at `camera`. */
  load: (
    net: string,
    node: string | null,
    camera?: { x: number; y: number; zoom: number },
  ) => Promise<void>;
  /** Another node or folder is chosen, or the space has changed. */
  change?: () => void;
  /** A step that goes somewhere is about to: the screen keeps where it was (09 §6.1). */
  leave?: () => void;
  /** Node `id`'s content over the view, beside page point `x`, `y`; false — it has none to show there. */
  open: (id: string, at: { x: number; y: number; r: number }) => boolean;
  /** `Tab` (08 §6.4): the search window, a node made there goes to network `net`, wired from `from`. */
  create: (at: { net: string; from: string | null }) => void;
  flag: (ids: string[], flag: 'key' | 'template') => void;
  /** `Delete`, `Shift+Delete` from network `net`. */
  remove: (id: string, net: string, everywhere: boolean) => void;
  /** The right button's menu at a page point: of a node, or of the space. */
  menu: (x: number, y: number, id: string | null) => void;
  /** `Ctrl+Z`, `Ctrl+Shift+Z`: the core's history (05 §11). */
  undo: (redo: boolean) => void;
  toast: (key: MessageKey) => void;
}

/** The palette's and the menu's actions in 3D (09 §3.5). */
export type Action3d =
  | 'create'
  | 'open'
  | 'into'
  | 'up'
  | 'overview'
  | 'frame'
  | 'flag:key'
  | 'flag:template'
  | 'delete'
  | 'deleteEverywhere';

/** The canvas shows through this long on the way in and out, ms (07 §11.5: a fade stays with «Меньше движения»). */
const FADE_MS = 150;
/** `Shift` with `WASD`. */
const FAST = 2.5;
const ARROWS: Partial<Record<string, Step>> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

export class Space3D {
  /** The view's box over the canvas: the stage is in it, and the Chrome is put in it. */
  readonly layer = document.createElement('div');
  /** Made at the first `M`: a space nobody looks at in 3D costs nothing. */
  stage: SpaceStage | null = null;
  state: ViewState = '2d';
  private fading = false;
  /** When the view stood, `performance.now()`: a key pressed before is the canvas's. */
  since = 0;
  private dead = false;
  private shown: { items: Item3d[]; wires: SpaceWire[] } | null = null;
  private reading: Promise<void> = Promise.resolve();
  private queued: Promise<void> | null = null;
  /** `W A S D` held, by code. */
  private readonly down = new Set<string>();
  private readonly abort = new AbortController();

  constructor(
    private readonly host: HTMLElement,
    private readonly canvas: CanvasView,
    private readonly onState: (s: ViewState) => void,
    private readonly nav: Nav3d,
  ) {
    this.layer.className = 'v3';
    this.layer.hidden = true;
    host.append(this.layer);
    const o = { signal: this.abort.signal };
    window.addEventListener('keyup', (e) => this.keyUp(e), o);
    window.addEventListener('blur', () => this.stand(), o);
  }

  destroy(): void {
    this.dead = true;
    this.abort.abort();
    this.stage?.destroy();
    this.stage = null;
    this.layer.remove();
  }

  // The way in and out.

  /** 2D → 3D or 3D → 2D; nothing while one is under way. */
  toggle(): void {
    if (this.state === '2d') {
      this.nav.leave?.();
      void this.enter();
      return;
    }
    const { stage } = this;
    if (this.state !== '3d' || !stage) return;
    const b = stage.state.chosen;
    // Nothing chosen: the canvas as it was. A folder: into it; a figure: to it on its canvas.
    if (b < 0) this.back(this.nav.network(), null);
    else if (this.cluster(b)) this.back(this.node(b), null);
    else this.back(this.netOf(b), this.node(b));
  }

  private async enter(): Promise<void> {
    const t0 = performance.now();
    this.set('to3d');
    try {
      await this.read();
    } catch (e) {
      console.error('3D', e);
      if (!this.dead) {
        this.nav.toast(e instanceof NoWebgl ? 'view3d.noWebgl' : 'view3d.failed');
        this.set('2d');
      }
      return;
    }
    const { stage } = this;
    if (this.dead || !stage || this.state !== 'to3d') return;
    this.layer.hidden = false;
    stage.setHidden(false);
    stage.arrive(this.placeIn());
    // The first frame in this very task: `M` → the picture (NFR-15).
    stage.view.frame();
    this.host.dataset.firstFrame = (performance.now() - t0).toFixed(1);
    this.fade(0, 1);
    this.set('3d');
    stage.focus();
    this.nav.change?.();
  }

  /** Where one comes from: the node chosen on the canvas, else its network; the root — the whole space. */
  private placeIn(): number {
    const { body } = (this.stage as SpaceStage).model;
    const net = this.nav.network();
    const node = this.nav.selected();
    if (node === null) return body.get(net) ?? 0;
    // Chosen where it only appears: its figure on that very shelf.
    return body.get(`${node}@${net}`) ?? body.get(node) ?? body.get(net) ?? 0;
  }

  /** Back to 2D in network `net` (the history, a quick mark), at its own camera. */
  leaveTo(net: string, camera?: { x: number; y: number; zoom: number }): void {
    if (this.state === '3d') this.back(net, null, camera);
  }

  /** The canvas loads `net` under the picture first, then the picture goes. */
  private back(
    net: string,
    node: string | null,
    camera?: { x: number; y: number; zoom: number },
  ): void {
    const { stage } = this;
    if (!stage || this.state !== '3d') return;
    this.nav.leave?.();
    this.stand();
    this.set('to2d');
    stage.depart(stage.model.body.get(node ?? net) ?? 0);
    this.nav
      .load(net, node, camera)
      .then(() => {
        if (this.dead || this.state !== 'to2d') return undefined;
        this.canvas.renderNow();
        return this.fade(1, 0);
      })
      .then(() => {
        if (this.state === 'to2d') this.close();
      })
      .catch((e: unknown) => {
        console.error('3D', e);
        if (!this.dead) this.set('3d');
      });
  }

  /** The canvas at once: another network or another workspace has been opened on it. */
  close(): void {
    if (this.state === '2d' || this.dead) return;
    const had = this.layer.contains(document.activeElement);
    this.stand();
    this.layer.hidden = true;
    this.stage?.setHidden(true);
    this.stage?.light(null);
    this.set('2d');
    if (had) this.canvas.canvas.focus();
  }

  private fade(from: number, to: number): Promise<unknown> {
    this.fading = true;
    // `fill` holds the last frame until the layer itself is hidden.
    const a = this.layer.animate([{ opacity: from }, { opacity: to }], {
      duration: FADE_MS,
      fill: to < from ? 'forwards' : 'none',
    });
    return a.finished.then(
      () => {
        this.fading = false;
        // The next task hides the layer: only then may it be whole again.
        if (to < from) requestAnimationFrame(() => a.cancel());
      },
      () => {
        this.fading = false;
      },
    );
  }

  private set(s: ViewState): void {
    if (this.dead) return;
    this.state = s;
    if (s === '3d') this.since = performance.now();
    this.onState(s);
  }

  // The space.

  /**
   * The space read again after a step here, in a window over the view, or
   * anyone else's: resolved once everything asked before is on the picture.
   */
  refresh(): Promise<void> {
    if (this.state === '2d') return Promise.resolve();
    this.queued ??= this.reading
      .catch(() => undefined)
      .then(() => {
        this.queued = null;
        return this.read();
      });
    return this.queued;
  }

  private read(): Promise<void> {
    const run = async () => {
      const next = await this.nav.space();
      if (this.dead || (this.stage && this.shown && sameSpace(this.shown, next))) return;
      const model = modelOf(next.items, next.wires);
      if (this.stage) this.stage.setModel(model);
      else this.stage = this.makeStage(model);
      this.shown = next;
      if (this.state === '3d') this.nav.change?.();
    };
    this.reading = run();
    return this.reading;
  }

  private makeStage(model: ReturnType<typeof modelOf>): SpaceStage {
    let stage: SpaceStage;
    try {
      stage = new SpaceStage(this.layer, model, this.nav.locale());
    } catch (e) {
      console.error('3D', e);
      throw new NoWebgl();
    }
    stage.onOpen = (b) => this.open(b);
    stage.onChoose = () => this.nav.change?.();
    stage.onMenu = (x, y, b) => this.nav.menu(x, y, b < 0 ? null : this.node(b));
    stage.onLost = () => {
      if (this.state !== '2d') this.nav.toast('view3d.restarting');
    };
    return stage;
  }

  // What the screen and the tests read.

  private node(b: number): string {
    return this.stage?.model.ids[b] ?? '';
  }

  private bodyOf(id: string): number {
    return this.stage?.model.body.get(id) ?? -1;
  }

  private cluster(b: number): boolean {
    return isCluster(this.stage?.model.x.kind[b] ?? 1);
  }

  /** The network a body stands in: an appearance's is the one it appears in. */
  private netOf(b: number): string {
    return this.node(Math.max(0, this.stage?.model.x.primaryNet[b] ?? 0));
  }

  selectedId(): string | null {
    const b = this.stage?.state.chosen ?? -1;
    return b < 0 ? null : this.node(b);
  }

  /** What the pointer means. */
  hoveredId(): string | null {
    const b = this.stage?.aimed ?? -1;
    return b < 0 ? null : this.node(b);
  }

  /** The first node named `name`; for tests. */
  idNamed(name: string): string | null {
    const b = this.stage?.model.names.indexOf(name) ?? -1;
    return b < 0 ? null : this.node(b);
  }

  /** The folder one is in: the chosen one, or the one what is chosen stands in; the whole space — the root. */
  focusId(): string | null {
    const b = this.stage?.state.chosen ?? -1;
    if (!this.stage) return null;
    return b < 0 ? this.node(0) : this.cluster(b) ? this.node(b) : this.netOf(b);
  }

  /** Where node `id`'s figure is, CSS px of the page: its middle; null — not on the picture. */
  screenOf(id: string): { x: number; y: number; r: number } | null {
    return this.boxAt(this.bodyOf(id));
  }

  private boxAt(b: number): { x: number; y: number; r: number } | null {
    const box = this.stage?.view.boxOf(b, false);
    if (!box || this.layer.hidden) return null;
    const o = this.layer.getBoundingClientRect();
    return {
      x: o.left + (box[0] + box[2]) / 2,
      y: o.top + (box[1] + box[3]) / 2,
      r: Math.max(box[2] - box[0], box[3] - box[1]) / 2,
    };
  }

  /** A node's flags as they are drawn; for tests. */
  flagsOf(id: string): { key: boolean; paused: boolean; template: boolean } | null {
    const f = this.stage?.model.x.flags[this.bodyOf(id)];
    if (f === undefined) return null;
    return {
      key: (f & FLAG.key) !== 0,
      paused: (f & FLAG.pause) !== 0,
      template: (f & FLAG.template) !== 0,
    };
  }

  /** The camera, for a quick mark and the history (09 §6.2). */
  cameraNow(): Camera3d | null {
    return this.state === '3d' ? (this.stage?.camera() ?? null) : null;
  }

  /** Nothing moves and nothing is being read; for tests. */
  get still(): boolean {
    return (
      this.queued === null &&
      this.state !== 'to3d' &&
      this.state !== 'to2d' &&
      !this.fading &&
      !this.stage?.moving
    );
  }

  /** Frames drawn so far: a view at rest draws none (08 §8.1). */
  get drawn(): number {
    return this.stage?.view.drawn ?? 0;
  }

  // Keys.

  /** The view's own keys while it is shown (08 §5.2). True when the key was the view's. */
  key(e: KeyboardEvent): boolean {
    const { stage } = this;
    if (this.state !== '3d' || !stage) return false;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && (e.code === 'KeyZ' || e.code === 'KeyY')) {
      this.nav.undo(e.code === 'KeyY' || e.shiftKey);
      return true;
    }
    if (mod || e.altKey) return false;
    // A button of the Chrome has the keys that press it and the one that goes on from it.
    const on = e.target instanceof HTMLElement ? e.target.closest('button') : null;
    if (on && (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab')) return false;
    if (/^Key[WASD]$/.test(e.code) || e.key === 'Shift') {
      if (e.code.startsWith('Key')) this.down.add(e.code);
      if (this.down.size === 0) return false;
      this.drive(e.shiftKey);
      return true;
    }
    const step = ARROWS[e.key];
    if (step) {
      if (e.shiftKey) stage.nudge(step);
      else stage.walk(step);
      return true;
    }
    if (e.key === '+' || e.key === '=' || e.key === '-') {
      stage.zoom(e.key === '-' ? -1 : 1);
      return true;
    }
    if (e.code === 'KeyQ' || e.code === 'KeyE') {
      stage.turn(e.code === 'KeyQ' ? -1 : 1);
      return true;
    }
    return this.once(stage, e);
  }

  /** Keys that do a thing once: held down they do not repeat it. */
  private once(stage: SpaceStage, e: KeyboardEvent): boolean {
    const b = stage.state.chosen;
    const act = ((): (() => void) | null => {
      switch (e.code) {
        case 'Enter':
        case 'NumpadEnter':
          return b < 0 ? null : () => this.open(b);
        case 'KeyF':
          return b < 0 ? null : () => stage.approach();
        case 'KeyI':
          return b < 0 ? null : () => this.act('into');
        case 'KeyU':
          return () => this.act('up');
        case 'KeyH':
          return () => this.act('overview');
        case 'KeyR':
          return b < 0 ? null : () => this.act('flag:key');
        case 'Delete':
        case 'Backspace':
          return b < 0 ? null : () => this.act(e.shiftKey ? 'deleteEverywhere' : 'delete');
        case 'Tab':
          return () => this.act('create');
        case 'Escape':
          return () => {
            if (b >= 0) stage.release();
            else stage.home();
          };
        default:
          return null;
      }
    })();
    if (!act) return false;
    if (!e.repeat) act();
    return true;
  }

  private drive(fast: boolean): void {
    const way = (plus: string, minus: string) =>
      (this.down.has(plus) ? 1 : 0) - (this.down.has(minus) ? 1 : 0);
    const speed = fast ? FAST : 1;
    this.stage?.drive(way('KeyD', 'KeyA') * speed, way('KeyW', 'KeyS') * speed);
  }

  private keyUp(e: KeyboardEvent): void {
    if (this.down.size === 0) return;
    // With `⌘` down macOS says nothing of other keys let go.
    if (e.key === 'Meta') this.down.clear();
    if (this.down.delete(e.code) || e.key === 'Shift' || e.key === 'Meta') this.drive(e.shiftKey);
  }

  /** The held keys are let go: the window, the view or the keys have gone. */
  private stand(): void {
    if (this.down.size === 0) return;
    this.down.clear();
    this.stage?.drive(0, 0);
  }

  /** What the palette, the menu and the card run: of node `id`, or of what is chosen. */
  act(action: Action3d, id?: string): void {
    const { stage } = this;
    if (!stage || this.state !== '3d') return;
    const chosen = stage.state.chosen;
    // The menu's node where it was pressed: the chosen appearance, not its first place.
    const b = id === undefined || this.node(chosen) === id ? chosen : this.bodyOf(id);
    if (action === 'create') {
      // Beside a figure and wired from it; in a folder; else in the space itself.
      const from = b >= 0 && !this.cluster(b) ? this.node(b) : null;
      this.nav.create({ net: b < 0 ? this.node(0) : from ? this.netOf(b) : this.node(b), from });
    } else if (action === 'up') {
      this.nav.leave?.();
      stage.up();
    } else if (action === 'overview') {
      stage.release();
      stage.home();
    } else if (b < 0) {
      return;
    } else if (action === 'open') this.open(b);
    else if (action === 'into') {
      if (!this.cluster(b)) {
        this.open(b);
        return;
      }
      this.nav.leave?.();
      stage.choose(b, false);
      stage.into();
    } else if (action === 'frame') stage.choose(b);
    else if (action === 'delete' || action === 'deleteEverywhere') {
      // The space itself is not taken out of the space.
      if (b > 0) this.nav.remove(this.node(b), this.netOf(b), action === 'deleteEverywhere');
    } else if (b > 0) this.nav.flag([this.node(b)], action.slice(5) as 'key' | 'template');
  }

  /**
   * `Enter` (08 §6.3): a folder or a project — its canvas; a note, a board, a
   * picture — its window over the view; anything else — its canvas with the
   * node chosen and its panel open.
   */
  private open(b: number): void {
    const { stage } = this;
    if (!stage || this.state !== '3d') return;
    const id = this.node(b);
    if (this.cluster(b)) {
      this.back(id, null);
      return;
    }
    const at = this.boxAt(b);
    if (at && this.nav.open(id, at)) {
      stage.choose(b, false);
      return;
    }
    // A folder that appears here is gone into, wherever it lies.
    const real = stage.model.of[b] ?? b;
    if (this.cluster(real)) this.back(id, null);
    else this.back(this.netOf(b), id);
  }

  // Search, places.

  /** The search window's matches (08 §6.1): they stay bright; `null` — it is gone. */
  lens(ids: readonly string[] | null): void {
    const { stage } = this;
    if (!stage) return;
    stage.light(ids && new Set(ids.map((id) => this.bodyOf(id)).filter((b) => b >= 0)));
  }

  /** What the search lights now, or null; for tests. */
  lensIds(): string[] | null {
    const found = this.stage?.state.found;
    return found ? [...found].map((b) => this.node(b)) : null;
  }

  /** Node `id` chosen and flown to; null — none. */
  selectId(id: string | null): void {
    if (this.state !== '3d') return;
    const b = id === null ? -1 : this.bodyOf(id);
    if (b < 0) this.stage?.release();
    else this.stage?.choose(b);
  }

  /** A choice of the search, of «Ноды», of a link in the card. */
  flyTo(id: string): void {
    if (this.state !== '3d' || this.bodyOf(id) < 0) return;
    this.nav.leave?.();
    this.selectId(id);
    this.stage?.focus();
  }

  /** A link in the card: to that very figure, an appearance's too. */
  goBody(b: number): void {
    if (this.state !== '3d') return;
    this.nav.leave?.();
    this.stage?.choose(b);
  }

  /** A place of the history, a quick mark, the path: folder `net` or `node` in it, the camera where it was. */
  goPlace(net: string, camera?: Camera3d, node?: string): void {
    const { stage } = this;
    if (this.state !== '3d' || !stage) return;
    const b = this.bodyOf(node ?? net);
    if (b <= 0) {
      stage.release();
      if (camera) stage.flyBack(camera);
      else stage.home();
      return;
    }
    stage.choose(b, !camera);
    if (camera) stage.flyBack(camera);
  }
}

/** No WebGL 2: the canvas stays, and it is said why. */
class NoWebgl extends Error {}
