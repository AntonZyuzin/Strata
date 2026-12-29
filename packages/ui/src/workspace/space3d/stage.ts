import { glyphUrl, palette } from '@strata/design-tokens';
import { type Locale, t } from '@strata/i18n';
import {
  BOX,
  basis,
  CORNERS,
  clearTilt,
  FLAG,
  fitView,
  HALF,
  type Hold,
  insideOf,
  inTheWay,
  isCluster,
  type Link,
  linksOf,
  placeAt,
  placeOf,
  rgb,
  type ShelfScene,
  ShelfView,
  SLOT,
  type SpaceModel,
  STATE,
  type Step,
  shapeOf,
  shelfScene,
  sideNormal,
  sideYaw,
  stepFrom,
  threadAt,
  threads,
  topOf,
  towerOf,
  turnGap,
  type View,
} from '@strata/view3d';
import { MAGNET, meant, type Near, PLACE } from './aim';

/**
 * «Стан» (08, ADR-0020), outside React (15 §4): the picture, the names over
 * it, the pointer and the camera. What React shows — the card, the legend —
 * is in `state`, and asks for things by methods.
 *
 * A press takes what it was aimed at, near misses too, and the camera flies
 * to it and holds on: turns and zooms go round it until it is let go.
 */

/** The space as the stage draws it: bodies, their names and the nodes they are. */
export interface StageModel extends SpaceModel {
  /** So many nodes; the bodies past them are appearances (05 §5). */
  real: number;
  /** An appearance's node as a body; any other body is its own. */
  of: Int32Array;
  /** The node of each body. */
  ids: readonly string[];
  /** The body of each node, and of each appearance by `placeKey`. */
  body: ReadonlyMap<string, number>;
}

/** A place of the camera: a quick mark and the history keep it (09 §6.2). */
export type Camera3d = View;

export interface StageState {
  /** The chosen body; 0 — the core, the space itself; −1 — nothing. */
  chosen: number;
  /** Kinds shown bright, others dimmed; none — all alike. */
  kinds: ReadonlySet<number>;
  /** Only what has a deadline near or past. */
  due: boolean;
  /** What the search window finds (09 §3): it stays bright; null — no search. */
  found: ReadonlySet<number> | null;
}

const DEG = Math.PI / 180;
/** Smaller than this it is not pressed by itself but with its shelf, then with its bookcase. */
const PRESS = 22;
/** A chosen figure's close look: CSS px to a world unit. */
const CLOSE = 190;
/** The whole space is seen from no nearer: an empty one is its core, not a wall of it. */
const HOME_NEAR = 9;
/** The whole space is seen at this tilt, or higher where big bookcases stand before the core. */
const HOME_TILT = [25 * DEG, 42 * DEG] as const;
/** Names at once. */
const POOL = 120;
/** A name's tag needs this much of its slot, CSS px. */
const TAG = 70;
/** The way in from the canvas and back into it starts and ends this much nearer. */
const DIVE = 0.62;

/** What is told of a node by a sign before its name, as on the canvas (07 §4.5, §6.2). */
const SIGNS = ['shortcut', 'bang', 'check', 'pause', 'star'] as const;
type Sign = (typeof SIGNS)[number];

interface Tag {
  key: string;
  body: number;
  signs: readonly Sign[];
  text: string;
  look: string;
  /** The middle of its line. */
  x: number;
  y: number;
  /** In letters, a sign is two: what its place surely holds, and what it may take if there is room. */
  chars: number;
  most: number;
  force: boolean;
}

/** A state is told by a sign too, not by its colour alone (07 §11.2). */
function signsOf(state: number, flags: number): Sign[] {
  const out: Sign[] = [];
  if (flags & FLAG.here) out.push('shortcut');
  if (state === STATE.overdue) out.push('bang');
  else if (state === STATE.closed) out.push('check');
  else if (flags & FLAG.pause) out.push('pause');
  if (flags & FLAG.key) out.push('star');
  return out;
}

export class SpaceStage {
  readonly view: ShelfView;
  scene: ShelfScene;
  readonly canvas = document.createElement('canvas');
  state: StageState = {
    chosen: -1,
    kinds: new Set(),
    due: false,
    found: null,
  };
  private readonly surface = document.createElement('div');
  private readonly layer = document.createElement('div');
  private readonly mark = document.createElement('div');
  private readonly tags = new Map<string, HTMLSpanElement>();
  private readonly free: HTMLSpanElement[] = [];
  /** What a name's element says now. */
  private readonly said = new WeakMap<HTMLElement, string>();
  /** Names that stand a line lower: they stay there while there is room. */
  private readonly low = new Set<string>();
  private readonly abort = new AbortController();
  private readonly watch = new Set<() => void>();
  private readonly resizer: ResizeObserver;
  private links: Link[] = [];
  /** The same, each node by itself: they are lit. */
  private wired: Link[] = [];
  private aim = -1;
  private pointer: { x: number; y: number } | null = null;
  /** Where the pointer rests while the keys act: until it moves it aims at nothing. */
  private rest: { x: number; y: number } | null = null;
  /** The keys walk: the corners are round what is chosen, until the pointer moves. */
  private walks = false;
  private dragging = false;
  private adv = 7;
  private lineH = 14;
  /** Names the last still picture hid behind something. */
  private hidden = new Set<string>();
  /** The panel at the right, CSS px. */
  private panel = 0;
  /** Boxes of the Chrome over the picture: left, top, right, bottom, one after another. */
  private chrome: number[] = [];
  private atHome = true;
  /** Not shown: it keeps up with the space, but draws nothing. */
  private hidden3d = false;
  /** Clears any active pointer drag/pinch and pending hover frame. */
  private clearInput = () => {};
  /** `Enter`, a double press: into the node. */
  onOpen: ((body: number) => void) | null = null;
  /** Another body is chosen, or none. */
  onChoose: (() => void) | null = null;
  /** The graphics card has reset (NFR-80): the picture comes back by itself. */
  onLost: (() => void) | null = null;
  /** The right button, pressed and let go in place: a page point and what is there, −1 — nothing. */
  onMenu: ((x: number, y: number, body: number) => void) | null = null;

  constructor(
    private readonly host: HTMLElement,
    public model: StageModel,
    private locale: Locale,
  ) {
    this.view = new ShelfView(this.canvas, {
      bg: rgb(palette.ink850),
      ink: rgb(palette.ink1000),
      pick: rgb(palette.lime400),
      hover: rgb(palette.paper),
    });
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    this.view.cam.calm = calm.matches;
    calm.addEventListener('change', () => (this.view.cam.calm = calm.matches), {
      signal: this.abort.signal,
    });
    this.canvas.setAttribute('aria-hidden', 'true');
    this.surface.className = 'v3-surface';
    // The keys are the picture's while it has the focus (06 §1.1); what is chosen is said by the Chrome.
    this.surface.tabIndex = 0;
    this.surface.setAttribute('role', 'application');
    this.surface.setAttribute('aria-label', t(locale, 'view3d.canvas'));
    this.layer.className = 'v3-names';
    this.layer.setAttribute('aria-hidden', 'true');
    for (const s of SIGNS) this.layer.style.setProperty(`--v3-${s}`, glyphUrl(s));
    this.mark.className = 'v3-mark';
    this.mark.hidden = true;
    for (let i = 0; i < 4; i++) this.mark.append(document.createElement('i'));
    this.surface.append(this.canvas, this.layer, this.mark);
    host.prepend(this.surface);
    this.measureFont();
    this.scene = shelfScene(model);
    this.view.setScene(this.scene);
    this.view.onFrame = (moving) => {
      this.clearWay();
      this.placeNames(!moving && this.view.known);
      this.placeMark(moving);
    };
    this.view.onRest = () => {
      this.placeNames(true);
      if (this.pointer && !this.dragging) this.point(this.pointer.x, this.pointer.y);
    };
    this.canvas.addEventListener('webglcontextlost', () => this.onLost?.(), {
      signal: this.abort.signal,
    });
    this.canvas.addEventListener('webglcontextrestored', () => this.view.redraw(), {
      signal: this.abort.signal,
    });
    this.fit();
    this.resizer = new ResizeObserver(() => {
      if (this.hidden3d) return;
      this.fit();
      if (this.atHome) this.home(0);
      this.view.frame();
    });
    this.resizer.observe(host);
    this.relight();
    this.home(0);
    this.listen();
  }

  private fit(): void {
    this.view.resize(this.host.clientWidth, this.host.clientHeight, devicePixelRatio);
  }

  /** The interface's font is monospace: a name is as wide as it is long. */
  private measureFont(): void {
    const probe = document.createElement('span');
    probe.className = 'v3-name';
    probe.textContent = 'MMMMMMMMMM';
    this.layer.append(probe);
    const r = probe.getBoundingClientRect();
    if (r.width > 0) this.adv = r.width / 10;
    if (r.height > 0) this.lineH = r.height;
    probe.remove();
  }

  subscribe = (f: () => void): (() => void) => {
    this.watch.add(f);
    return () => this.watch.delete(f);
  };

  snapshot = (): StageState => this.state;

  private set(next: Partial<StageState>): void {
    this.state = { ...this.state, ...next };
    for (const f of this.watch) f();
  }

  name(b: number): string {
    return this.model.names[b] || t(this.locale, 'note.untitled');
  }

  setLocale(locale: Locale): void {
    if (locale === this.locale) return;
    this.locale = locale;
    this.surface.setAttribute('aria-label', t(locale, 'view3d.canvas'));
    this.view.invalidate();
  }

  /** Is anything on its way: a flight, a turn that rolls on. */
  get moving(): boolean {
    return this.view.cam.moving || !this.view.known;
  }

  /** What the pointer means now, −1 — nothing. */
  get aimed(): number {
    return this.aim;
  }

  /** Has the picture the keys: `Tab` makes a node only then, elsewhere it goes on. */
  get focused(): boolean {
    return document.activeElement === this.surface;
  }

  /** Where the keys go to from the other areas of the screen (06 §1.1). */
  get keys(): HTMLElement {
    return this.surface;
  }

  /** On the canvas side nothing is drawn; shown again it is as large as its place now. */
  setHidden(hidden: boolean): void {
    this.hidden3d = hidden;
    this.view.asleep = hidden;
    if (hidden) {
      this.clearInput();
      this.drive(0, 0);
      this.view.cam.interrupt();
      return;
    }
    this.fit();
    this.measureFont();
  }

  /**
   * The space as it is now, after a step here or anyone else's. A place is
   * a function of the tree (08 §3), so what is chosen, found and looked at is
   * found again by its node; the camera goes with the bookcase it holds.
   */
  setModel(model: StageModel): void {
    const was = { model: this.model, scene: this.scene };
    const now = (b: number) => {
      const id = was.model.ids[b];
      if (id === undefined) return -1;
      // An appearance is found where it was, else where its node is.
      const net = b < was.model.real ? undefined : was.model.ids[was.model.x.primaryNet[b] ?? 0];
      const there = net === undefined ? undefined : model.body.get(`${id}@${net}`);
      return there ?? model.body.get(id) ?? -1;
    };
    const chosen = now(this.state.chosen);
    const { cam } = this.view;
    // The bookcase looked at: the held one, or the one what is chosen stands in.
    const held = cam.hold
      ? was.scene.shelves.towers.find((w) => w.x === cam.hold?.x && w.z === cam.hold.z)
      : undefined;
    this.model = model;
    this.scene = shelfScene(model);
    this.view.setScene(this.scene);
    this.low.clear();
    this.hidden.clear();
    for (const el of this.tags.values()) {
      el.hidden = true;
      this.free.push(el);
    }
    this.tags.clear();
    this.aim = -1;
    const found = this.state.found && new Set([...this.state.found].map(now).filter((b) => b >= 0));
    this.set({ chosen, found });
    this.surface.classList.toggle('has-choice', chosen >= 0);
    this.relink();
    this.relight();
    if (this.atHome) this.home(0);
    else {
      this.fitHome();
      const top = held && now(held.top);
      const w = top !== undefined && top >= 0 ? towerOf(this.scene, top) : undefined;
      if (held && w) {
        cam.shift(w.x - held.x, w.z - held.z);
        cam.hold = this.holdOf(w.top);
      } else cam.hold = null;
    }
    this.marks();
  }

  /** From the space down to the body, itself included. */
  path(b: number): number[] {
    const out: number[] = [];
    for (let p = b, k = 0; p >= 0 && k < 64; p = this.model.x.primaryNet[p] ?? -1, k++)
      out.unshift(p);
    return out;
  }

  // The camera.

  home(ms?: number): void {
    const v = this.fitHome();
    this.view.cam.hold = null;
    this.atHome = true;
    this.view.cam.fly(v, ms);
    this.view.invalidate();
  }

  /** From where the whole space is seen. */
  private fitHome(): View {
    const pts: number[] = [];
    const { towers } = this.scene.shelves;
    for (const w of towers) {
      for (const [cx, cz] of CORNERS) {
        const [x, z] = [w.x + cx * w.radius, w.z + cz * w.radius];
        pts.push(x, 0, z, x, topOf(w) + 0.4, z);
      }
    }
    // A ring turns about its core; the core and one or two bookcases — about the middle of them all.
    const mid = (axis: 'x' | 'z') =>
      towers.length === 0 || towers.length > 3
        ? 0
        : (Math.min(...towers.map((w) => w[axis] - w.radius)) +
            Math.max(...towers.map((w) => w[axis] + w.radius))) /
          2;
    const v = fitView(
      Float32Array.from(pts),
      0,
      clearTilt(towers, ...HOME_TILT),
      this.host.clientWidth - this.panel,
      this.host.clientHeight,
      { top: 56, right: 28, bottom: 52, left: 28 },
      mid('x'),
      mid('z'),
    );
    v.dist = Math.max(v.dist, HOME_NEAR);
    this.view.cam.home = v;
    return v;
  }

  /**
   * In from the canvas (08 §7): the picture starts close to body `b`'s place
   * — the core for the whole space — and draws back from it.
   */
  arrive(b: number): void {
    if (b > 0) {
      this.choose(b, false);
      this.dive(this.lookAt(b));
      this.look(b);
      return;
    }
    this.release();
    const v = this.fitHome();
    this.dive({ ...v });
    this.home();
  }

  /** Back into the canvas: closer to where `b` stands. */
  depart(b: number): void {
    const v = b > 0 ? this.lookAt(b) : this.fitHome();
    if (!v || this.view.cam.calm) return;
    this.view.cam.hold = null;
    this.view.cam.fly({ ...v, dist: (v.dist ?? this.view.cam.goal.dist) * DIVE });
    this.view.invalidate();
  }

  private dive(v: Partial<View> | null): void {
    const { cam } = this.view;
    if (!v || cam.calm) return;
    cam.hold = null;
    cam.fly({ ...v, dist: (v.dist ?? cam.goal.dist) * DIVE }, 0);
  }

  /** The camera as it is going to stand: a quick mark keeps it. */
  camera(): Camera3d {
    return { ...this.view.cam.goal };
  }

  /** Back to a kept place, what is chosen as it is. */
  flyBack(v: Camera3d): void {
    const { cam } = this.view;
    const b = this.state.chosen;
    const w = b < 0 ? undefined : towerOf(this.scene, b);
    cam.hold = w && Math.hypot(w.x - v.x, w.z - v.z) < 0.01 ? this.holdOf(b) : null;
    this.atHome = false;
    cam.fly(v);
    this.view.invalidate();
  }

  private holdOf(b: number): Hold | null {
    const w = towerOf(this.scene, b);
    if (!w) return null;
    return {
      x: w.x,
      z: w.z,
      r: w.apothem,
      half: w.radius / 2,
      h: w.height,
      far: Math.max(this.view.cam.home.dist * 0.9, w.radius * 5),
    };
  }

  /** From where a body is seen best: a figure close, a folder's shelves whole, a bookcase with its roof. */
  private lookAt(b: number): Partial<View> | null {
    const s = this.scene;
    const w = towerOf(s, b);
    if (!w) return null;
    const [cw, ch] = [
      Math.max(320, this.host.clientWidth - this.panel),
      Math.max(240, this.host.clientHeight),
    ];
    /** Away from a side's face so that this much of it fits. */
    const away = (wide: number, high: number) =>
      Math.max(high / (2 * HALF), wide / (2 * HALF * (cw / ch))) * 1.12;
    const close = ch / (2 * HALF * CLOSE);
    const at = { x: w.x, z: w.z, front: w.apothem };
    const i = s.shelves.sectionOf[b] ?? -1;
    const section = s.shelves.sections[i];
    if (section?.depth === 0) {
      const high = topOf(w) + 0.7;
      return {
        ...at,
        y: high / 2,
        dist: Math.max(close, away(w.radius * 2, high)),
        // The nearest corner: two of its sides are read at once.
        yaw: Math.round(this.view.cam.goal.yaw / (60 * DEG)) * 60 * DEG,
        pitch: 13 * DEG,
        slide: 0,
      };
    }
    if (section) {
      return {
        ...at,
        y: (section.y0 + section.y1) / 2,
        dist: Math.max(
          close,
          away(
            w.radius * (section.runs.some((r) => r.sides > 1) ? 1.75 : 1) + 0.6,
            section.y1 - section.y0 + 0.9,
          ),
        ),
        yaw: section.yaw,
        pitch: 12 * DEG,
        slide: 0,
      };
    }
    const [nx, nz] = sideNormal(s.shelves.side[b] as number);
    const [px, py, pz] = [0, 1, 2].map((k) => s.shelves.pos[b * 3 + k] as number) as [
      number,
      number,
      number,
    ];
    return {
      ...at,
      y: py + 0.2,
      dist: close,
      yaw: sideYaw(s.shelves.side[b] as number),
      pitch: 11 * DEG,
      slide: (px - w.x) * nz - (pz - w.z) * nx,
    };
  }

  /** Flies to the body and holds on to its bookcase. */
  private look(b: number, v = this.lookAt(b)): void {
    if (!v) return;
    this.view.cam.hold = this.holdOf(b);
    this.atHome = false;
    this.view.cam.fly(v);
    this.view.invalidate();
  }

  /** «Приблизить»: back to what is chosen; a folder seen whole already — on to its shelves. */
  approach(): void {
    const b = this.state.chosen;
    const whole = b < 0 ? null : this.lookAt(b);
    const w = towerOf(this.scene, b);
    if (!whole || !w) return;
    const { goal, hold } = this.view.cam;
    const seen = hold?.x === w.x && hold.z === w.z && goal.dist < (whole.dist ?? 0) + 0.02;
    const on = seen ? this.shelfOf(b) : -1;
    const v = (on < 0 ? null : this.lookAt(on)) ?? whole;
    // A low bookcase is seen near as it is: it comes nearer all the same.
    if (v !== whole) v.dist = Math.min(v.dist ?? 0, (whole.dist ?? 0) * DIVE);
    this.look(b, v);
  }

  /** The figure of a folder a viewer comes nearest to: the first on its shelves turned to them. */
  private shelfOf(b: number): number {
    if (!isCluster(this.model.x.kind[b] ?? 1)) return -1;
    const { shelves } = this.scene;
    const kids = (this.scene.kids[b] ?? []).filter((k) => (shelves.floor[k] as number) >= 0);
    const { yaw } = this.view.cam.goal;
    const cost = (k: number) =>
      Math.abs(turnGap(yaw, sideYaw(shelves.side[k] as number))) * 1000 +
      (shelves.floor[k] as number) * 10 +
      (shelves.slot[k] as number);
    return kids.reduce((best, k) => (best < 0 || cost(k) < cost(best) ? k : best), -1);
  }

  turn(d: number): void {
    this.atHome = false;
    this.view.cam.turn(d);
    this.view.invalidate();
  }

  zoom(step: number): void {
    this.view.cam.zoom(1.35 ** -step);
    this.atHome = false;
    this.view.invalidate();
  }

  /** Where the Chrome lies: names keep off it. */
  setChrome(boxes: readonly DOMRect[]): void {
    const o = this.host.getBoundingClientRect();
    this.chrome = boxes.flatMap((r) => [
      r.left - o.left,
      r.top - o.top,
      r.right - o.left,
      r.bottom - o.top,
    ]);
    this.view.invalidate();
  }

  /** `W A S D` held: to the right and ahead, 1 — at full speed. */
  drive(right: number, ahead: number): void {
    this.view.cam.drive(right, ahead);
    if (!right && !ahead) return;
    this.atHome = false;
    this.view.invalidate();
  }

  /** The keys go to the picture. */
  focus(): void {
    this.surface.focus({ preventScroll: true });
  }

  /** `Shift` and an arrow: a small turn or tilt. */
  nudge(step: Step): void {
    const { cam } = this.view;
    const d = 40;
    cam.rotate(
      step === 'left' ? d : step === 'right' ? -d : 0,
      step === 'up' ? d : step === 'down' ? -d : 0,
    );
    this.atHome = false;
    this.view.invalidate();
  }

  /** A panel at the right takes this much: the picture moves into the rest. */
  setPanel(px: number): void {
    if (px === this.panel) return;
    this.panel = px;
    this.view.cam.setInset(px);
    if (this.atHome) this.home();
    this.view.invalidate();
  }

  /** Bookcases between the eye and what it looks at go down into the ground. */
  private clearWay(): void {
    const { cam } = this.view;
    const towers = this.scene.shelves.towers;
    const near = cam.hold !== null || cam.goal.dist < cam.home.dist * 0.6;
    const wide = (HALF * this.host.clientWidth) / Math.max(1, this.host.clientHeight);
    this.view.setSunk((i) => {
      const w = towers[i];
      return near && !!w && inTheWay(cam.goal, cam.hold, w, wide);
    });
  }

  // What is chosen.

  /** Chooses a body and flies to it. */
  choose(b: number, fly = true): void {
    if (b !== this.state.chosen) {
      this.set({ chosen: b });
      // What is chosen is outlined: a frame round the whole picture would be a second one.
      this.surface.classList.toggle('has-choice', b >= 0);
      this.relink();
      this.relight();
      this.onChoose?.();
    }
    if (fly && b >= 0) this.look(b);
    this.marks();
  }

  private relink(): void {
    const at = this.state.chosen;
    const b = this.real(at);
    // An appearance's wires are its node's, drawn from where it was chosen.
    const from = (list: Link[]) =>
      b === at
        ? list
        : list.map((l) => ({
            ...l,
            from: l.from === b ? at : l.from,
            to: l.to === b ? at : l.to,
          }));
    this.links = b >= 0 ? from(linksOf(this.scene, b)) : [];
    this.wired = b > 0 ? from(linksOf(this.scene, b, Infinity, false)) : this.links;
  }

  /** The node a body is, as a body: an appearance's is elsewhere. */
  real(b: number): number {
    return this.model.of[b] ?? b;
  }

  /** What kind of node it is: an appearance of a folder is a folder. */
  kindOf(b: number): number {
    return this.model.x.kind[this.real(b)] ?? 1;
  }

  /** Lets go: the picture stays where it is. */
  release(): void {
    this.choose(-1, false);
  }

  /** One level up: from a figure to its folder, from a bookcase to the whole space. */
  up(): void {
    const b = this.state.chosen;
    if (b <= 0) {
      this.release();
      this.home();
      return;
    }
    const p = Math.max(0, this.model.x.primaryNet[b] ?? 0);
    if (p === 0 && isCluster(this.model.x.kind[b] ?? 1)) {
      this.release();
      this.home();
    } else this.choose(p);
  }

  /** Into a folder: to the first figure on its shelves; into a space with none — to its first bookcase. */
  into(): void {
    const b = this.state.chosen;
    const kids = this.scene.kids[b];
    if (b < 0 || !kids?.length || !isCluster(this.model.x.kind[b] ?? 1)) return;
    const { shelves } = this.scene;
    const place = (k: number) =>
      ((shelves.floor[k] as number) * 6 + (shelves.side[k] as number)) * 100 +
      (shelves.slot[k] as number);
    const first =
      kids
        .filter((k) => (shelves.floor[k] as number) >= 0)
        .sort((a, c) => place(a) - place(c))[0] ?? kids[0];
    if (first !== undefined) this.choose(first);
  }

  open(b = this.state.chosen): void {
    if (b >= 0) this.onOpen?.(b);
  }

  /** The arrows: along the shelves; from a roof — to the next bookcase or down to its shelves. */
  walk(step: Step): void {
    this.keysAct();
    this.setWalks(true);
    const b = this.state.chosen;
    const { shelves } = this.scene;
    if (b < 0) {
      // Nothing chosen yet: the bookcase nearest to the middle of the picture.
      const v = this.view.cam.goal;
      const { right } = basis(v.yaw, v.pitch);
      const near = [...shelves.towers].sort(
        (p, q) =>
          Math.abs((p.x - v.x) * right[0] + (p.z - v.z) * right[2]) -
          Math.abs((q.x - v.x) * right[0] + (q.z - v.z) * right[2]),
      )[0];
      if (near) this.choose(near.top);
      return;
    }
    if ((shelves.floor[b] as number) >= 0) {
      const next = stepFrom(shelves, b, step);
      if (next >= 0) this.choose(next);
      else if (step === 'up') this.choose(towerOf(this.scene, b)?.top ?? b);
      return;
    }
    if (step === 'down') {
      const w = shelves.tower[b] as number;
      const side = Math.floor(this.view.cam.goal.yaw / (60 * DEG) + 0.51);
      const m = shelves.towers[w]?.m ?? 0;
      for (const d of [0, 1, -1, 2, -2, 3]) {
        for (let p = 0; p < m; p++) {
          const first = shelves.at(w, 0, side + d, p);
          if (first < 0) continue;
          this.choose(first);
          return;
        }
      }
      return;
    }
    if (step === 'up') return;
    // Round the ring as it is seen: to the right is to the right.
    const v = this.view.cam.goal;
    const { right } = basis(v.yaw, v.pitch);
    const list = shelves.towers
      .map((w) => ({ top: w.top, x: w.x * right[0] + w.z * right[2] }))
      .sort((p, q) => p.x - q.x || p.top - q.top);
    const at = list.findIndex((w) => w.top === b);
    const next = list[(at + (step === 'right' ? 1 : -1) + list.length) % list.length];
    if (next) this.choose(next.top);
  }

  // What is bright.

  toggleKind(kind: number): void {
    const kinds = new Set(this.state.kinds);
    if (!kinds.delete(kind)) kinds.add(kind);
    this.set({ kinds });
    this.relight();
  }

  toggleDue(): void {
    this.set({ due: !this.state.due });
    this.relight();
  }

  /** What the search window finds, as it is typed (08 §6.1): the rest steps back; null — the window is gone. */
  light(found: ReadonlySet<number> | null): void {
    if (found) this.keysAct();
    this.set({ found });
    this.relight();
  }

  due(b: number): boolean {
    const s = this.model.x.state[b];
    return s === STATE.soon || s === STATE.today || s === STATE.overdue;
  }

  /** What stands with a body: a folder's whole contents, a figure's own shelves, at the core — the nodes round it. */
  private around(b: number): Uint8Array {
    const { x } = this.model;
    const net = isCluster(x.kind[b] ?? 1) ? b : Math.max(0, x.primaryNet[b] ?? 0);
    if (net > 0 || b === 0) return insideOf(this.scene, net);
    const out = new Uint8Array(x.count);
    out[0] = 1;
    for (const k of this.scene.kids[0] ?? []) if (!isCluster(x.kind[k] ?? 1)) out[k] = 1;
    return out;
  }

  private relight(): void {
    const { x } = this.model;
    const { chosen, kinds, due, found } = this.state;
    const asked = found !== null || kinds.size > 0 || due;
    if (!asked && chosen < 0) {
      this.view.setLit(null);
      this.lit = null;
      this.inTower = null;
      this.view.setThreads(threads(this.scene, linksOf(this.scene, 0, 24), 0), false);
      return;
    }
    const lit = new Uint8Array(x.count);
    if (asked) {
      for (let b = 1; b < x.count; b++) {
        const on =
          (!found || found.has(this.real(b))) &&
          (!(kinds.size || due) || kinds.has(this.kindOf(b)) || (due && this.due(b)));
        if (on) lit[b] = 255;
      }
      // Shelves of what is found stay seen, the others fade more.
      for (let b = x.count - 1; b > 0; b--) {
        const p = Math.max(0, x.primaryNet[b] ?? 0);
        if ((lit[b] as number) >= 110 && (lit[p] as number) < 110) lit[p] = 110;
      }
      // Where the chosen one stands is seen as well.
      if (chosen >= 0) {
        const near = this.around(chosen);
        for (let b = 0; b < x.count; b++) if (near[b]) lit[b] = Math.max(lit[b] as number, 170);
      }
    } else {
      // Around what is chosen: its own shelves and what it is linked to.
      lit.fill(96);
      const near = this.around(chosen);
      for (let b = 0; b < x.count; b++) if (near[b]) lit[b] = 255;
      for (const l of this.wired) {
        for (const end of [l.from, l.to]) {
          lit[end] = 255;
          if (isCluster(x.kind[end] ?? 1)) continue;
          const p = Math.max(0, x.primaryNet[end] ?? 0);
          lit[p] = Math.max(lit[p] as number, 170);
        }
      }
    }
    // The core shines at full while nothing else is chosen: one thing in lime at a time.
    if (chosen > 0) lit[0] = Math.min(lit[0] as number, 140);
    this.view.setLit(lit);
    this.lit = asked ? lit : null;
    this.inTower = null;
    if (asked) {
      const n = new Uint32Array(this.scene.shelves.towers.length);
      for (let b = 1; b < x.count; b++) {
        const w = this.scene.shelves.tower[b] ?? -1;
        if (lit[b] === 255 && w >= 0) n[w] = (n[w] as number) + 1;
      }
      this.inTower = n;
    }
    this.view.setThreads(chosen >= 0 ? threads(this.scene, this.links, chosen) : null);
  }
  /** What a filter or a search asked for: pressed by itself even when small. */
  private lit: Uint8Array | null = null;
  /** How much of it is in each bookcase. */
  private inTower: Uint32Array | null = null;

  private marks(): void {
    this.view.setMarks(
      this.aim >= 0 && this.aim !== this.state.chosen ? this.aim + 1 : 0,
      this.state.chosen + 1,
    );
    this.view.invalidate();
  }

  // The pointer.

  /** What a pick id stands for at this size: the figure, its folder's shelves, or the bookcase. */
  private aimOf(id: number): { body: number; behind: boolean } {
    const b = id - 1;
    const s = this.scene;
    const w = s.shelves.tower[b] ?? -1;
    const tower = s.shelves.towers[w];
    if (!tower) return { body: -1, behind: true };
    const at = b * 3;
    const scale = this.view.scaleAt(
      s.shelves.pos[at] as number,
      s.shelves.pos[at + 1] as number,
      s.shelves.pos[at + 2] as number,
    );
    const cluster = isCluster(s.model.x.kind[b] ?? 1);
    if (!cluster) {
      if (scale * 0.52 >= PRESS || this.lit?.[b] === 255) return { body: b, behind: false };
    }
    const net = cluster ? b : Math.max(0, s.model.x.primaryNet[b] ?? 0);
    const section = s.shelves.sections[s.shelves.sectionOf[net] ?? -1];
    if (section && section.depth > 0 && (section.y1 - section.y0) * scale >= PRESS * 1.4)
      return { body: net, behind: cluster };
    return { body: tower.top, behind: cluster };
  }

  /** Whose place on a shelf is under the pointer, where the shelf itself is seen: a pick id, 0 — nobody's. */
  private placeId(x: number, y: number): number {
    const under = this.view.pick(x, y) - 1;
    if (under < 0 || !isCluster(this.model.x.kind[under] ?? 1)) return 0;
    const w = this.scene.shelves.tower[under] ?? -1;
    const { eye, way } = this.view.rayAt(x, y);
    return placeAt(this.scene, w, eye, way, this.view.sunkBy(w)) + 1;
  }

  /** The body the pointer means: whose place it is in, or the nearest within the magnet's reach. */
  aimAt(x: number, y: number): number {
    const place = this.placeId(x, y);
    const near = this.view.around(x, y, MAGNET);
    if (place && !near.some((n) => n.id === place)) near.push({ id: place, px: PLACE });
    const list: Near[] = [];
    for (const { id, px } of near) {
      const { body, behind } = this.aimOf(id);
      if (body < 0) continue;
      // The core has no figure of its own: what stands before it is over it.
      const own = behind && body > 0 && body === id - 1;
      const figure = own ? this.view.toFigure(body, x, y) : Infinity;
      list.push({ body, px, behind, figure, place: id === place });
    }
    return meant(list, this.aim);
  }

  private point(x: number, y: number, body = this.aimAt(x, y)): void {
    this.surface.style.cursor = body >= 0 ? 'pointer' : '';
    if (body === this.aim) return;
    this.aim = body;
    this.marks();
  }

  private unpoint(): void {
    if (this.aim < 0) return;
    this.aim = -1;
    this.marks();
  }

  private setWalks(on: boolean): void {
    if (this.walks === on) return;
    this.walks = on;
    this.view.invalidate();
  }

  /** The keys act: the picture that moves under a resting pointer is not aimed at. */
  private keysAct(): void {
    if (!this.pointer) return;
    this.rest = this.pointer;
    this.pointer = null;
    this.unpoint();
  }

  private at(e: MouseEvent): [number, number] {
    const r = this.surface.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private listen(): void {
    const o = { signal: this.abort.signal };
    const el = this.surface;
    const { cam } = this.view;
    const fingers = new Map<number, [number, number]>();
    let press: {
      x: number;
      y: number;
      body: number;
      pan: boolean;
      /** The right button: in place it is a menu, moved it walks. */
      menu: boolean;
      moved: boolean;
    } | null = null;
    let last = { x: 0, y: 0, t: 0, v: 0 };
    /** The press before: a double one opens what the first took, though the picture has moved since. */
    let before = { t: 0, x: 0, y: 0, body: -1 };
    let raf = 0;
    let hoverBody = -1;
    this.clearInput = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      hoverBody = -1;
      fingers.clear();
      press = null;
      el.classList.remove('is-dragging');
      this.dragging = false;
    };
    const named = (e: Event): number => {
      const tag = (e.target as Element | null)?.closest?.<HTMLElement>('[data-body]');
      return tag ? Number(tag.dataset.body) : -1;
    };
    const spread = () => {
      const [a, b] = [...fingers.values()];
      return a && b
        ? { d: Math.hypot(a[0] - b[0], a[1] - b[1]), x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }
        : null;
    };
    el.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button > 2) return;
        this.focus();
        this.rest = null;
        this.setWalks(false);
        el.setPointerCapture(e.pointerId);
        fingers.set(e.pointerId, [e.clientX, e.clientY]);
        cam.interrupt();
        const pan = e.button !== 0 || e.shiftKey;
        press = {
          x: e.clientX,
          y: e.clientY,
          body: named(e),
          pan,
          menu: e.button === 2,
          moved: fingers.size > 1,
        };
        last = { x: e.clientX, y: e.clientY, t: performance.now(), v: 0 };
      },
      o,
    );
    el.addEventListener(
      'pointermove',
      (e) => {
        const [x, y] = this.at(e);
        // An event without a move is the browser's own, after the page changed under the pointer.
        if (this.rest && this.rest.x === x && this.rest.y === y) return;
        this.rest = null;
        this.setWalks(false);
        this.pointer = e.pointerType === 'touch' ? null : { x, y };
        if (!press) {
          hoverBody = named(e);
          if (raf) return;
          raf = requestAnimationFrame(() => {
            raf = 0;
            if (!this.hidden3d && this.pointer && !press && (hoverBody >= 0 || this.view.known))
              this.point(this.pointer.x, this.pointer.y, hoverBody >= 0 ? hoverBody : undefined);
          });
          return;
        }
        if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5) return;
        if (!press.moved) {
          press.moved = true;
          this.dragging = true;
          this.unpoint();
          el.classList.add('is-dragging');
          last = { x: e.clientX, y: e.clientY, t: performance.now(), v: 0 };
          return;
        }
        this.atHome = false;
        if (fingers.size > 1) {
          const was = spread();
          fingers.set(e.pointerId, [e.clientX, e.clientY]);
          const now = spread();
          if (was && now && was.d > 0) {
            cam.zoom(was.d / Math.max(1, now.d));
            cam.pan(now.x - was.x, now.y - was.y);
          }
          this.view.invalidate();
          return;
        }
        const [dx, dy] = [e.clientX - last.x, e.clientY - last.y];
        const now = performance.now();
        const v = dx / Math.max(1 / 240, (now - last.t) / 1000);
        last = { x: e.clientX, y: e.clientY, t: now, v: last.v * 0.4 + v * 0.6 };
        if (press.pan) cam.pan(dx, dy);
        else cam.rotate(dx, dy);
        this.view.invalidate();
      },
      o,
    );
    const up = (e: PointerEvent) => {
      fingers.delete(e.pointerId);
      const p = press;
      if (fingers.size) {
        const [rest] = [...fingers.values()];
        if (rest) last = { x: rest[0], y: rest[1], t: performance.now(), v: 0 };
        return;
      }
      press = null;
      el.classList.remove('is-dragging');
      this.dragging = false;
      if (!p || e.type === 'pointercancel' || e.type === 'lostpointercapture') return;
      if (p.moved) {
        if (!p.pan) cam.release(performance.now() - last.t < 80 ? last.v : 0);
        this.view.invalidate();
        return;
      }
      if (p.menu) {
        this.onMenu?.(e.clientX, e.clientY, p.body >= 0 ? p.body : this.aimAt(...this.at(e)));
        return;
      }
      if (p.pan) return;
      const t = performance.now();
      if (
        before.body >= 0 &&
        t - before.t < 450 &&
        Math.hypot(p.x - before.x, p.y - before.y) < 6
      ) {
        this.open(before.body);
        before = { t: 0, x: 0, y: 0, body: -1 };
        return;
      }
      const [x, y] = this.at(e);
      const body = p.body >= 0 ? p.body : this.aimAt(x, y);
      before = { t, x: p.x, y: p.y, body };
      if (body >= 0) this.choose(body);
      else this.release();
    };
    el.addEventListener('pointerup', up, o);
    el.addEventListener('pointercancel', up, o);
    el.addEventListener('lostpointercapture', up, o);
    el.addEventListener(
      'pointerleave',
      () => {
        // What the keys aim at stays: a list may open under a resting pointer.
        const aims = this.pointer !== null;
        this.pointer = null;
        this.rest = null;
        if (aims && !press) this.unpoint();
      },
      o,
    );
    el.addEventListener('contextmenu', (e) => e.preventDefault(), o);
    // `Tab` came here: the corners say where the keys walk from.
    el.addEventListener('focus', () => this.setWalks(el.matches(':focus-visible')), o);
    el.addEventListener('blur', () => this.setWalks(false), o);
    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 33 : 1;
        const [dx, dy] = [e.deltaX * unit, Math.max(-200, Math.min(200, e.deltaY * unit))];
        this.atHome = false;
        // Two fingers sideways turn, as a drag does.
        if (!e.ctrlKey && Math.abs(dx) > Math.abs(dy) * 1.2) {
          cam.rotate(-dx * 0.7, 0);
          this.view.invalidate();
          return;
        }
        this.zoomAt(Math.exp(dy * (e.ctrlKey ? 0.012 : 0.0018)), ...this.at(e));
      },
      { ...o, passive: false },
    );
  }

  /** The wheel: towards what is under the pointer; close to a bookcase the camera takes hold of it. */
  private zoomAt(factor: number, x: number, y: number): void {
    const { cam } = this.view;
    const id = !cam.hold && factor < 1 ? this.view.pick(x, y) : 0;
    const w = id ? towerOf(this.scene, id - 1) : undefined;
    if (w && cam.goal.dist * factor < cam.home.dist * 0.6) {
      cam.interrupt();
      const { eye } = placeOf(cam.goal);
      cam.hold = this.holdOf(w.top);
      Object.assign(cam.goal, {
        x: w.x,
        z: w.z,
        y: Math.max(0, Math.min(w.height, this.scene.shelves.pos[(id - 1) * 3 + 1] as number)),
        front: w.apothem,
        slide: 0,
        dist: Math.max(
          2,
          Math.hypot(eye[0] - w.x, eye[1] - w.height / 2, eye[2] - w.z) - w.apothem,
        ),
      });
      cam.zoom(factor);
    } else {
      const b = (id - 1) * 3;
      const p = this.scene.shelves.pos;
      cam.zoom(
        factor,
        id
          ? [p[b] as number, p[b + 1] as number, p[b + 2] as number]
          : this.view.pointAt(x, y, cam.goal.y),
      );
    }
    this.view.invalidate();
  }

  // Names and the pointer's corners.

  /** The corners round what the pointer means jump to it: a press takes this. */
  private placeMark(moving: boolean): void {
    const { chosen } = this.state;
    const b = this.aim >= 0 && this.aim !== chosen ? this.aim : this.walks ? chosen : -1;
    const box = b >= 0 ? this.view.boxOf(b, true) : null;
    if (!box) {
      this.mark.hidden = true;
      return;
    }
    const pad = 4;
    const [x0, y0, x1, y1] = [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad].map(
      Math.round,
    ) as [number, number, number, number];
    this.mark.classList.toggle('is-live', moving || this.mark.hidden === true);
    this.mark.hidden = false;
    this.mark.style.transform = `translate(${x0}px, ${y0}px)`;
    this.mark.style.width = `${x1 - x0}px`;
    this.mark.style.height = `${y1 - y0}px`;
  }

  private tagOf(b: number, look: string, force = false): Tag | null {
    const { shelves } = this.scene;
    const w = shelves.tower[b] ?? -1;
    const tower = shelves.towers[w];
    if (!tower) return null;
    const sunk = this.view.sunkBy(w);
    const text = this.name(b);
    const signs = signsOf(this.model.x.state[b] ?? 0, this.model.x.flags[b] ?? 0);
    if ((shelves.floor[b] as number) < 0 || b === 0) {
      const p = this.view.project(tower.x, topOf(tower) - sunk + (b === 0 ? 0.2 : 0.08), tower.z);
      return (
        p && {
          key: `b${b}`,
          body: b,
          signs,
          text,
          look,
          x: p[0],
          y: p[1] - this.lineH / 2 - 3,
          chars: 24,
          most: 24,
          force,
        }
      );
    }
    const [nx, nz] = sideNormal(shelves.side[b] as number);
    const along = ((shelves.slot[b] as number) - (tower.m - 1) / 2) * SLOT;
    const p = this.view.project(
      tower.x + nx * tower.apothem + nz * along,
      (shelves.pos[b * 3 + 1] as number) - sunk - 0.035,
      tower.z + nz * tower.apothem - nx * along,
    );
    return (
      p && {
        key: `b${b}`,
        body: b,
        signs,
        text,
        look,
        x: p[0],
        y: p[1] + this.lineH / 2 - 2,
        chars: 24,
        most: 24,
        force,
      }
    );
  }

  /** `sure` — what is where on the picture is known: names of what is hidden go away. */
  private placeNames(sure: boolean): void {
    const { shelves, model } = this.scene;
    const { cam } = this.view;
    const { chosen } = this.state;
    const list: Tag[] = [];
    const add = (g: Tag | null) => {
      if (!g) return;
      // How much of what is asked for is in a bookcase; where nothing is, its name steps back.
      const n = g.look.startsWith('is-roof')
        ? this.inTower?.[shelves.tower[g.body] ?? -1]
        : undefined;
      if (n) g.text = `${g.text} · ${n}`;
      else if (n === 0 && g.look === 'is-roof') g.look = 'is-roof is-out';
      list.push(g);
    };
    const lookFor = (b: number) =>
      (shelves.floor[b] as number) < 0 || b === 0
        ? 'is-roof'
        : isCluster(model.x.kind[b] ?? 1)
          ? 'is-folder'
          : 'is-leaf';
    if (chosen >= 0) add(this.tagOf(chosen, `${lookFor(chosen)} is-chosen`, true));
    if (this.aim >= 0 && this.aim !== chosen)
      add(this.tagOf(this.aim, `${lookFor(this.aim)} is-aim`, true));
    // The other ends of what is chosen, and how many links go there.
    if (chosen >= 0) {
      for (const l of this.links.slice(0, 8)) {
        const end = l.from === chosen ? l.to : l.from;
        if (l.n > 1) {
          const m = threadAt(this.scene, l.from, l.to, 0.5);
          const p = this.view.project(...m);
          if (p)
            add({
              key: `n${l.from}-${l.to}`,
              body: -1,
              signs: [],
              text: t(this.locale, 'view3d.links', { n: l.n }),
              look: 'is-count',
              x: p[0],
              y: p[1],
              chars: 8,
              most: 8,
              force: false,
            });
        }
        add(this.tagOf(end, `${lookFor(end)} is-link`));
      }
    }
    const held = cam.hold;
    const eye = this.view.camera.position;
    shelves.towers.forEach((w, i) => {
      const own = held ? w.x === held.x && w.z === held.z : false;
      const scale = this.view.scaleAt(w.x, cam.at.y, w.z);
      // From afar only bookcases are named: more names are noise (the owner, S12 §5).
      if (own ? scale > 34 : !held && scale > 110) this.shelfNames(i, eye.x, eye.z, scale, add);
      add(this.tagOf(w.top, 'is-roof'));
    });
    this.lay(list, sure);
  }

  /** Names on the edges of a bookcase's shelves turned to the viewer, like price tags. */
  private shelfNames(
    i: number,
    ex: number,
    ez: number,
    scale: number,
    add: (g: Tag | null) => void,
  ): void {
    const { shelves, model } = this.scene;
    const w = shelves.towers[i];
    if (!w) return;
    const [cw, ch] = [this.host.clientWidth, this.host.clientHeight];
    for (let s = 0; s < 6; s++) {
      const [nx, nz] = sideNormal(s);
      const [cx, cz] = [w.x + nx * w.apothem, w.z + nz * w.apothem];
      const far = Math.hypot(ex - cx, ez - cz) || 1;
      const facing = ((ex - cx) * nx + (ez - cz) * nz) / far;
      if (facing < 0.35) continue;
      for (let f = 0; f < w.floors; f++) {
        for (let p = 0; p < w.m; p++) {
          const b = shelves.at(i, f, s, p);
          if (b < 0) continue;
          const folder = isCluster(model.x.kind[b] ?? 1);
          const tag = this.tagOf(b, folder ? 'is-folder' : 'is-leaf');
          if (!tag || tag.x < -40 || tag.y < 0 || tag.x > cw + 40 || tag.y > ch) continue;
          const at = b * 3;
          const near =
            this.view.scaleAt(
              shelves.pos[at] as number,
              shelves.pos[at + 1] as number,
              shelves.pos[at + 2] as number,
            ) || scale;
          const slot = near * SLOT * facing;
          if (slot >= TAG) tag.chars = Math.floor((slot - 6) / this.adv);
          else if (folder && slot * (w.m - p) >= TAG) {
            // Its neighbours have no tags at this size: a folder's name runs along its shelf.
            tag.chars = Math.min(24, Math.floor((slot * Math.min(w.m - p, 4) - 6) / this.adv));
            tag.most = tag.chars;
            const wide = Math.min(tag.text.length + tag.signs.length * 2, tag.chars) * this.adv + 6;
            tag.x += Math.max(0, wide / 2 - slot / 2);
          } else continue;
          add(tag);
        }
      }
    }
  }

  /**
   * Names without overlaps, the first in the list first: each gets what its
   * place surely holds, then those cut short take the room left round them,
   * or, on a shelf, stand whole a line lower.
   */
  private lay(list: readonly Tag[], sure: boolean): void {
    const [cw, ch] = [this.host.clientWidth, this.host.clientHeight];
    const bh = Math.ceil(this.lineH);
    const wide = (g: Tag, chars: number) =>
      Math.ceil(chars * this.adv) + (g.look.includes('is-roof') ? 8 : 6);
    // Under the Chrome no name is read.
    const boxes: number[] = [...this.chrome];
    const kept: { g: Tag; chars: number; at: number }[] = [];
    const seen = new Set<string>();
    if (sure) this.hidden.clear();
    /** Free, not counting its own place. */
    const free = (x0: number, y0: number, x1: number, own = -1): boolean => {
      if (x0 < 2 || y0 < 2 || x1 > cw - 2 || y0 + bh > ch - 2) return false;
      for (let i = 0; i < boxes.length; i += 4) {
        if (
          i !== own &&
          x0 < (boxes[i + 2] as number) + 2 &&
          x1 > (boxes[i] as number) - 2 &&
          y0 < (boxes[i + 3] as number) &&
          y0 + bh > (boxes[i + 1] as number)
        )
          return false;
      }
      return true;
    };
    /** How far to slide a box off its neighbours, at most two letters; null — it does not fit. */
    const slide = (x0: number, y0: number, x1: number, own: number): number | null => {
      let dx = 0;
      for (let i = 0; i < boxes.length; i += 4) {
        const [a0, b0, a1, b1] = boxes.slice(i, i + 4) as [number, number, number, number];
        if (i === own || x0 >= a1 + 2 || x1 <= a0 - 2 || y0 >= b1 || y0 + bh <= b0) continue;
        const by = a0 + a1 < x0 + x1 ? a1 + 2 - x0 : a0 - 2 - x1;
        if (Math.abs(by) > 2 * this.adv || by * dx < 0) return null;
        if (Math.abs(by) > Math.abs(dx)) dx = by;
      }
      return free(x0 + dx, y0, x1 + dx, own) ? dx : null;
    };
    for (const g of list) {
      if (seen.has(g.key) || kept.length >= POOL) continue;
      const all = g.text.length + g.signs.length * 2;
      const chars = Math.min(all, g.chars);
      if (chars < all && chars < 3 + g.signs.length * 2) continue;
      const w = wide(g, chars);
      const x0 = Math.round(g.x - w / 2);
      const y0 = Math.round(g.y - bh / 2);
      if (!g.force && g.body >= 0) {
        if (sure && this.covered(g.body)) this.hidden.add(g.key);
        if (this.hidden.has(g.key)) continue;
      }
      if (!free(x0, y0, x0 + w)) continue;
      seen.add(g.key);
      kept.push({ g, chars, at: boxes.length });
      boxes.push(x0, y0, x0 + w, y0 + bh);
    }
    // Twice: one that went a line lower has left room for those before it.
    for (const k of [...kept, ...kept]) {
      const { g, at } = k;
      const most = Math.min(g.text.length + g.signs.length * 2, g.most);
      const line = boxes[at + 1] as number;
      const take = (chars: number, y: number): boolean => {
        const w = wide(g, chars);
        let x0 = Math.round(g.x - w / 2);
        const dx = slide(x0, y, x0 + w, at);
        if (dx === null) return false;
        x0 += dx;
        k.chars = chars;
        boxes[at] = x0;
        boxes[at + 1] = y;
        boxes[at + 2] = x0 + w;
        boxes[at + 3] = y + bh;
        return true;
      };
      if (k.chars < most) {
        const under = line + bh + 1;
        const shelf = !g.look.includes('is-roof') && g.body >= 0;
        // Where it stood before it stays: a name does not jump between lines as the picture turns.
        const lower = shelf && this.low.has(g.key) && take(most, under);
        if (!lower && !take(most, line)) {
          if (!shelf || !take(most, under)) {
            for (let chars = most - 1; chars > k.chars; chars--) if (take(chars, line)) break;
          }
        }
        if (boxes[at + 1] !== line) this.low.add(g.key);
      }
    }
    for (const { g, at } of kept) {
      if (this.low.has(g.key) && boxes[at + 1] === Math.round(g.y - bh / 2)) this.low.delete(g.key);
    }
    for (const { g, at, chars } of kept) {
      let el = this.tags.get(g.key);
      if (!el) {
        el = this.free.pop() ?? document.createElement('span');
        this.tags.set(g.key, el);
        if (!el.isConnected) this.layer.append(el);
      }
      const look = `v3-name ${g.look}`;
      if (el.className !== look) el.className = look;
      const room = chars - g.signs.length * 2;
      const text =
        room < g.text.length ? `${g.text.slice(0, Math.max(1, room - 1)).trimEnd()}…` : g.text;
      const said = `${g.signs.join()}|${text}`;
      if (this.said.get(el) !== said) {
        this.said.set(el, said);
        el.replaceChildren(
          ...g.signs.map((s) => {
            const i = document.createElement('i');
            i.className = `is-${s}`;
            return i;
          }),
          text,
        );
      }
      if (g.body >= 0) el.dataset.body = String(g.body);
      else delete el.dataset.body;
      el.style.width = `${(boxes[at + 2] as number) - (boxes[at] as number)}px`;
      el.style.transform = `translate(${boxes[at]}px, ${boxes[at + 1]}px)`;
      el.hidden = false;
    }
    for (const [key, el] of this.tags) {
      if (seen.has(key)) continue;
      el.hidden = true;
      this.tags.delete(key);
      this.free.push(el);
    }
  }

  /** Nothing of a figure is seen: something stands before it. */
  private covered(b: number): boolean {
    const { shelves, model, scale } = this.scene;
    const size = scale[b] || 1;
    const h = BOX[shapeOf(model.x, b)][1] * size;
    const down = this.view.sunkBy(shelves.tower[b] ?? -1);
    const at = b * 3;
    const [x, y, z] = [
      shelves.pos[at] as number,
      (shelves.pos[at + 1] as number) - down,
      shelves.pos[at + 2] as number,
    ];
    const seen = (dx: number, dy: number, dz: number): boolean => {
      const p = this.view.project(x + dx, y + dy, z + dz);
      return p !== null && this.view.around(p[0], p[1], 2).some((n) => n.id === b + 1);
    };
    if (b > 0) return ![0.5, 0.2, 0.85].some((f) => seen(0, h * f, 0));
    // The core's place is its middle, and it is wide: looked for at its top and to both sides too.
    const right = this.view.camera.matrixWorld.elements;
    const [rx, rz] = [(right[0] as number) * size * 0.7, (right[2] as number) * size * 0.7];
    return !(seen(0, 0, 0) || seen(0, size * 0.7, 0) || seen(rx, 0, rz) || seen(-rx, 0, -rz));
  }

  destroy(): void {
    this.clearInput();
    this.abort.abort();
    this.resizer.disconnect();
    this.view.onFrame = null;
    this.view.onRest = null;
    this.view.destroy();
    this.surface.remove();
  }
}
