import { palette } from '@strata/design-tokens';
import { formatNumber, type Locale, type MessageKey, t } from '@strata/i18n';
import {
  type Anchor,
  type ConceptId,
  type ConceptScene,
  conceptScene,
  FLAG,
  isCluster,
  KIND,
  type Lines,
  linkMarks,
  PixelView,
  rgb,
  STATE,
  wiresOf,
} from '@strata/view3d/pixel';
import { kindKey, type LoadedModel } from './data';

/**
 * The 3D view prototype on the canvas (S12 §6), outside React (15 §4): the
 * pixel pipeline, names over it, the card, the input. Click — select and the
 * card; double click and `Enter` — into 2D (A4's decision; here a toast).
 */

/** Names shown at once: a pool of spans, the heaviest first. */
const POOL = 48;
/** A section's name shows once its radius covers this many CSS pixels, a bead's once its own does. */
const SECTION_PX = 64;
const BEAD_PX = 16;
/** Names near the camera stop here; the groups, the selected and the «×N» marks are not counted out. */
const NEAR_MAX = 32;
const EMPTY: Lines = {
  pos: new Float32Array(),
  color: new Float32Array(),
  weak: new Float32Array(),
};

export class View3dScreen {
  readonly view: PixelView;
  private readonly canvas = document.createElement('canvas');
  private readonly layer = document.createElement('div');
  private readonly pool: HTMLSpanElement[] = [];
  private readonly card = document.createElement('div');
  private readonly toast = document.createElement('div');
  private readonly abort = new AbortController();
  private readonly ins: Uint32Array;
  private readonly outs: Uint32Array;
  private readonly also: Uint32Array;
  private scene: ConceptScene | null = null;
  private order: Anchor[] = [];
  /** «×N» on the selected folder's bundles. */
  private marks: Anchor[] = [];
  private anchorOf = new Map<number, Anchor>();
  private adv = 7;
  private lineH = 14;
  /** Pick ids: body + 1, 0 — none. */
  private hover = 0;
  private picked = 0;
  private hoverRaf = 0;
  private hx = 0;
  private hy = 0;
  private wheel = 0;
  private toastTimer = 0;
  private statusTimer = 0;
  private readonly resizer: ResizeObserver;

  constructor(
    private readonly host: HTMLElement,
    private readonly model: LoadedModel,
    private readonly locale: Locale,
    px: number,
    concept: ConceptId,
    private readonly status: HTMLElement | null,
  ) {
    const x = model.x;
    this.ins = new Uint32Array(x.count);
    this.outs = new Uint32Array(x.count);
    this.also = new Uint32Array(x.count);
    for (let i = 0; i + 1 < x.edges.length; i += 2) {
      const a = x.edges[i] as number;
      const b = x.edges[i + 1] as number;
      this.outs[a] = (this.outs[a] ?? 0) + 1;
      this.ins[b] = (this.ins[b] ?? 0) + 1;
    }
    const ap = x.appear ?? new Uint32Array();
    for (let i = 0; i + 1 < ap.length; i += 2) {
      const b = ap[i] as number;
      this.also[b] = (this.also[b] ?? 0) + 1;
    }
    this.view = new PixelView(
      this.canvas,
      {
        bg: rgb(palette.ink850),
        ink: rgb(palette.ink1000),
        paper: rgb(palette.paper),
        pick: rgb(palette.lime400),
        hover: rgb(palette.paper),
      },
      px,
    );
    this.view.reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.canvas.setAttribute('aria-hidden', 'true');
    this.layer.className = 'v3-labels';
    this.card.className = 'map-card is-full v3-card';
    this.card.hidden = true;
    this.toast.className = 'toast v3-toast';
    this.toast.setAttribute('role', 'status');
    this.toast.hidden = true;
    host.prepend(this.canvas, this.layer, this.card, this.toast);
    for (let i = 0; i < POOL; i++) {
      const s = document.createElement('span');
      s.className = 'v3-label';
      s.hidden = true;
      this.layer.append(s);
      this.pool.push(s);
    }
    this.measureFont();
    this.view.onFrame = () => this.placeLabels();
    this.resizer = new ResizeObserver(() => {
      this.view.resize(host.clientWidth, host.clientHeight, devicePixelRatio);
      this.view.frame();
    });
    this.resizer.observe(host);
    this.view.resize(host.clientWidth, host.clientHeight, devicePixelRatio);
    this.listen();
    this.setConcept(concept);
    this.statusTimer = window.setInterval(() => this.showStatus(), 500);
    this.showStatus();
  }

  /** The ui font is monospace: a name's width is its length times one advance. */
  private measureFont(): void {
    const probe = this.pool[0];
    if (!probe) return;
    probe.textContent = 'MMMMMMMMMM';
    probe.hidden = false;
    const r = probe.getBoundingClientRect();
    if (r.width > 0) this.adv = r.width / 10;
    if (r.height > 0) this.lineH = r.height;
    probe.hidden = true;
  }

  setConcept(id: ConceptId): void {
    this.scene = conceptScene(id, this.model);
    for (const name of ['plates', 'nodes']) this.view.setSolids(name, false, { ...emptySolids });
    for (const s of this.scene.solids) this.view.setSolids(s.name, s.flatTop, s.s);
    for (const name of ['stalks', 'bundles']) this.view.setLines(name, EMPTY);
    for (const l of this.scene.lines) this.view.setLines(l.name, l.l);
    this.order = [...this.scene.anchors].sort((a, b) => b.weight - a.weight);
    this.anchorOf = new Map(this.scene.anchors.map((a) => [a.body, a]));
    const b = this.scene.bounds;
    this.view.setBounds(b.x, b.y, b.z, b.r);
    this.select(0);
    this.home(0);
  }

  home(ms = 220): void {
    if (!this.scene) return;
    const b = this.scene.bounds;
    const deg = Math.PI / 180;
    this.view.go(
      { x: b.x, y: b.y, z: b.z, dist: this.view.fitDist(b.r), yaw: 30 * deg, pitch: 30 * deg },
      ms,
    );
  }

  turn(d: number): void {
    this.view.go({ yaw: this.view.state.yaw + (d * Math.PI) / 6 });
  }

  /** `F`: the selected body fills the view. */
  frameSelected(): void {
    const body = this.picked - 1;
    if (body < 0 || !this.scene) return;
    const e = this.scene.ends;
    const r = this.anchorOf.get(body)?.r ?? 0.5;
    this.view.go({
      x: e[body * 3] as number,
      y: e[body * 3 + 1] as number,
      z: e[body * 3 + 2] as number,
      dist: this.view.fitDist(Math.max(1.5, r * 1.6)),
      ...this.sideOf(body),
    });
  }

  /** e2e and the spike's shots: select a body. */
  selectBody(body: number): void {
    this.select(body + 1);
  }

  /** The leaf with the most wires: the shots' selected node. */
  busiest(): number {
    let best = 0;
    for (let b = 1; b < this.model.x.count; b++) {
      if (isCluster(this.model.x.kind[b] ?? 1)) continue;
      const w = (this.ins[b] ?? 0) + (this.outs[b] ?? 0);
      if (w > (this.ins[best] ?? 0) + (this.outs[best] ?? 0)) best = b;
    }
    return best;
  }

  /**
   * The spike's frame measure (S12 §6): full frames over the six turns, each
   * waited on by a pixel's read-back, so the GPU's time counts too.
   */
  measureFrames(frames = 120): { median: number; p95: number } {
    const times: number[] = [];
    const yaw = this.view.state.yaw;
    for (let i = 0; i < frames; i++) {
      this.view.go({ yaw: yaw + (i * Math.PI) / 30 }, 0);
      const t0 = performance.now();
      this.view.frame();
      this.view.pick(1, 1);
      times.push(performance.now() - t0);
    }
    this.view.go({ yaw }, 0);
    times.sort((a, b) => a - b);
    return {
      median: times[Math.floor(times.length / 2)] ?? 0,
      p95: times[Math.floor(times.length * 0.95)] ?? 0,
    };
  }

  private select(id: number): void {
    this.picked = id;
    this.view.setHighlight(this.hover, id);
    const body = id - 1;
    const scene = this.scene;
    this.view.setLines('sel', body >= 0 && scene ? wiresOf(this.model, scene, body) : EMPTY);
    // Focus (S12 §3.3): a selection's own links, counted, stand instead of the overview's bundles.
    const overview = scene?.lines.find((l) => l.name === 'bundles');
    if (overview) this.view.setLines('bundles', body >= 0 ? EMPTY : overview.l);
    // Counts on the 8 strongest links only: more read as noise (the owner, S12 §5).
    this.marks =
      body >= 0 && scene
        ? linkMarks(this.model, scene, body, (n) => t(this.locale, 'view3d.links', { n }))
            .sort((x, y) => y.weight - x.weight)
            .slice(0, 8)
        : [];
    this.showCard(body);
    this.placeLabels();
  }

  /** Into 2D: the network a node lies in, it selected; a folder or project — itself (A4). */
  private enter(body: number): void {
    const name = this.model.names[body] || this.model.label;
    this.toast.innerHTML = '';
    const s = document.createElement('span');
    s.textContent = t(this.locale, 'view3d.to2d', { name });
    this.toast.append(s);
    this.toast.hidden = false;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toast.hidden = true;
    }, 2400);
  }

  private showCard(body: number): void {
    const x = this.model.x;
    if (body < 0) {
      this.card.hidden = true;
      return;
    }
    const name = this.model.names[body] || this.model.label;
    const rows: [MessageKey, string][] = [
      ['map.card.kind', t(this.locale, kindKey(x.kind[body] ?? 1))],
    ];
    const net = x.primaryNet[body] ?? -1;
    if (net >= 0) rows.push(['map.card.net', this.model.names[net] || this.model.label]);
    if (isCluster(x.kind[body] ?? 1)) {
      rows.push(['map.card.inside', formatNumber(this.locale, (x.subtreeSize[body] ?? 1) - 1)]);
      // What the group holds, at a glance: its tasks' progress and its key nodes.
      let tasks = 0;
      let done = 0;
      let key = 0;
      for (let b = 0; b < x.count; b++) {
        let p = x.primaryNet[b] ?? -1;
        for (let k = 0; p >= 0 && p !== body && k < 64; k++) p = x.primaryNet[p] ?? -1;
        if (p !== body) continue;
        if (x.kind[b] === KIND.task) {
          tasks++;
          if (x.state[b] === STATE.closed) done++;
        }
        if ((x.flags[b] ?? 0) & FLAG.key) key++;
      }
      if (tasks)
        rows.push(['map.card.progress', t(this.locale, 'view3d.progress', { done, total: tasks })]);
      if (key) rows.push(['map.card.key', formatNumber(this.locale, key)]);
    }
    rows.push(['map.card.in', formatNumber(this.locale, this.ins[body] ?? 0)]);
    rows.push(['map.card.out', formatNumber(this.locale, this.outs[body] ?? 0)]);
    if (this.also[body])
      rows.push(['map.card.also', formatNumber(this.locale, this.also[body] ?? 0)]);
    this.card.innerHTML = '';
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-label', t(this.locale, 'map.card.label', { name }));
    const title = document.createElement('div');
    title.className = 'map-card-title';
    const n = document.createElement('span');
    n.className = 'map-card-name';
    n.textContent = name;
    n.title = name;
    title.append(n);
    const dl = document.createElement('dl');
    dl.className = 'map-card-rows';
    for (const [k, v] of rows) {
      const dt = document.createElement('dt');
      dt.className = 'map-card-label';
      dt.textContent = t(this.locale, k);
      const dd = document.createElement('dd');
      dd.className = 'map-card-value';
      dd.textContent = v;
      dd.title = v;
      dl.append(dt, dd);
    }
    const zoom = document.createElement('button');
    zoom.type = 'button';
    zoom.className = 'v3-card-zoom';
    zoom.textContent = t(this.locale, 'view3d.zoomTo');
    zoom.addEventListener('click', () => this.frameSelected());
    this.card.append(title, dl, zoom);
    this.card.hidden = false;
  }

  private showStatus(): void {
    if (!this.status) return;
    const f = [...this.view.frameMs].sort((a, b) => a - b);
    const med = f.length ? (f[Math.floor(f.length / 2)] as number) : 0;
    this.status.textContent = [
      this.model.label,
      t(this.locale, 'nodes.count', { n: this.model.x.count }),
      t(this.locale, 'view3d.frame', { ms: formatNumber(this.locale, med, 1) }),
    ].join(' · ');
  }

  /**
   * Names over the scene by distance (S12 §3.3): from afar only the groups
   * of the top level; a section's name once it is near enough to read as a
   * block, a node's once its bead is; the selected and hovered always.
   * The nearest first, a few of each; none over another. Occlusion is not
   * checked (S12 §7).
   */
  private placeLabels(): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    const boxes: number[] = [];
    let used = 0;
    const forced = [this.picked - 1, this.hover - 1];
    const tryPlace = (a: Anchor): boolean => {
      if (used >= POOL) return false;
      const p = this.view.project(a.x, a.y, a.z);
      if (!p) return false;
      const name = a.text ?? (this.model.names[a.body] || this.model.label);
      const chars = Math.min(name.length, a.plate ? 24 : 16);
      const bw = Math.ceil(chars * this.adv) + (a.plate ? 6 : 2);
      const bh = Math.ceil(this.lineH);
      const x0 = Math.round(p[0] - bw / 2);
      const y0 = Math.round(a.plate ? p[1] + 2 : p[1] - bh - 4);
      if (x0 < 0 || y0 < 0 || x0 + bw > w || y0 + bh > h) return false;
      for (let i = 0; i < boxes.length; i += 4) {
        if (
          x0 < (boxes[i + 2] as number) &&
          x0 + bw > (boxes[i] as number) &&
          y0 < (boxes[i + 3] as number) &&
          y0 + bh > (boxes[i + 1] as number)
        ) {
          return false;
        }
      }
      boxes.push(x0 - 2, y0 - 1, x0 + bw + 2, y0 + bh + 1);
      const el = this.pool[used++] as HTMLSpanElement;
      if (el.textContent !== name) el.textContent = name;
      const look = a.text ? 'is-mark' : a.always ? 'is-plate' : a.plate ? 'is-section' : 'is-leaf';
      el.className = `v3-label ${look}${!a.text && a.body === this.picked - 1 ? ' is-picked' : ''}`;
      el.style.transform = `translate(${x0}px, ${y0}px)`;
      el.hidden = false;
      return true;
    };
    for (const b of forced) {
      const a = b >= 0 ? this.anchorOf.get(b) : undefined;
      if (a) tryPlace(a);
    }
    for (const a of this.marks) tryPlace(a);
    const near: [number, Anchor][] = [];
    for (const a of this.order) {
      if (forced.includes(a.body)) continue;
      if (a.always) {
        tryPlace(a);
        continue;
      }
      const size = a.r * this.view.scaleAt(a.x, a.y, a.z);
      if (size >= (a.plate ? SECTION_PX : BEAD_PX)) near.push([size, a]);
    }
    near.sort((x, y) => y[0] - x[0]);
    let sections = 0;
    let beads = 0;
    for (const [, a] of near) {
      if (used >= NEAR_MAX) break;
      if (a.plate ? sections >= 6 : beads >= 8) continue;
      if (!tryPlace(a)) continue;
      if (a.plate) sections++;
      else beads++;
    }
    for (let i = used; i < this.pool.length; i++) (this.pool[i] as HTMLSpanElement).hidden = true;
  }

  /** The side to see a body from, if its scene names one: a low look from there. */
  private sideOf(body: number): { yaw: number; pitch: number } | Record<string, never> {
    const v = this.scene?.view;
    const dx = v?.[body * 2] ?? 0;
    const dz = v?.[body * 2 + 1] ?? 0;
    return dx || dz ? { yaw: Math.atan2(dx, dz), pitch: (20 * Math.PI) / 180 } : {};
  }

  /** The body under CSS x, y as a world point: the wheel zooms towards it. */
  private pointAt(x: number, y: number): [number, number, number] | undefined {
    const id = this.view.pick(x, y);
    const e = this.scene?.ends;
    if (!id || !e) return undefined;
    const b = id - 1;
    return [e[b * 3] as number, e[b * 3 + 1] as number, e[b * 3 + 2] as number];
  }

  private at(e: MouseEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private listen(): void {
    const o = { signal: this.abort.signal };
    const c = this.canvas;
    let down: { x: number; y: number; moved: boolean; pan: boolean } | null = null;
    let last: [number, number] = [0, 0];
    c.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button > 2) return;
        c.setPointerCapture(e.pointerId);
        down = { x: e.clientX, y: e.clientY, moved: false, pan: e.button !== 0 || e.shiftKey };
        last = [e.clientX, e.clientY];
        this.host.focus({ preventScroll: true });
      },
      o,
    );
    c.addEventListener(
      'pointermove',
      (e) => {
        if (down) {
          if (!down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 3)
            down.moved = true;
          if (down.moved) {
            const dx = e.clientX - last[0];
            const dy = e.clientY - last[1];
            if (down.pan) this.view.panBy(dx, dy);
            else this.view.orbitBy(dx, dy);
            last = [e.clientX, e.clientY];
          }
          return;
        }
        [this.hx, this.hy] = this.at(e);
        if (this.hoverRaf) return;
        this.hoverRaf = requestAnimationFrame(() => {
          this.hoverRaf = 0;
          const id = this.view.pick(this.hx, this.hy);
          if (id === this.hover) return;
          this.hover = id;
          this.view.setHighlight(id, this.picked);
          c.style.cursor = id ? 'pointer' : '';
        });
      },
      o,
    );
    c.addEventListener(
      'pointerup',
      (e) => {
        if (!down) return;
        const click = !down.moved && !down.pan;
        down = null;
        if (click) this.select(this.view.pick(...this.at(e)));
      },
      o,
    );
    c.addEventListener(
      'dblclick',
      (e) => {
        const id = this.view.pick(...this.at(e));
        if (id) this.enter(id - 1);
      },
      o,
    );
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.wheel += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
        if (Math.abs(this.wheel) < 50) return;
        const [px, py] = this.at(e);
        this.view.zoomAt(this.wheel < 0 ? 1 : -1, px, py, this.pointAt(px, py));
        this.wheel = 0;
      },
      { ...o, passive: false },
    );
    c.addEventListener('contextmenu', (e) => e.preventDefault(), o);
    this.host.addEventListener(
      'keydown',
      (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const k = e.key.toLowerCase();
        const step = 64;
        if (k === 'q' || e.code === 'KeyQ') this.turn(-1);
        else if (k === 'e' || e.code === 'KeyE') this.turn(1);
        else if (k === '+' || k === '=') this.view.zoomAt(1);
        else if (k === '-') this.view.zoomAt(-1);
        else if (k === 'h' || e.code === 'KeyH') this.home();
        else if (k === 'f' || e.code === 'KeyF') this.frameSelected();
        else if (k === 'escape') this.select(0);
        else if (k === 'enter' && this.picked) this.enter(this.picked - 1);
        else if (k === 'arrowleft') this.view.panBy(step, 0);
        else if (k === 'arrowright') this.view.panBy(-step, 0);
        else if (k === 'arrowup' && e.shiftKey) this.view.orbitBy(0, -40);
        else if (k === 'arrowdown' && e.shiftKey) this.view.orbitBy(0, 40);
        else if (k === 'arrowup') this.view.panBy(0, step);
        else if (k === 'arrowdown') this.view.panBy(0, -step);
        else return;
        e.preventDefault();
      },
      o,
    );
  }

  destroy(): void {
    this.abort.abort();
    this.resizer.disconnect();
    cancelAnimationFrame(this.hoverRaf);
    window.clearTimeout(this.toastTimer);
    window.clearInterval(this.statusTimer);
    this.view.onFrame = null;
    this.view.destroy();
    this.canvas.remove();
    this.layer.remove();
    this.card.remove();
    this.toast.remove();
  }
}

const emptySolids = {
  count: 0,
  base: new Float32Array(),
  dim: new Float32Array(),
  top: new Float32Array(),
  rim: new Float32Array(),
  side: new Float32Array(),
  pick: new Float32Array(),
};
