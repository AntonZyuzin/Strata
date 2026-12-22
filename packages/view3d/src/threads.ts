import { palette } from '@strata/design-tokens';
import { isCluster } from './extract';
import { figureAt, type ShelfScene } from './shelfscene';
import { type Rgb, rgb } from './tone';

/** Threads of «Стан» (S12 §9.6): arcs in the air, from what is chosen to what it is wired to. */

export interface Threads {
  count: number;
  /** Segments: from x, y, z, to x, y, z. */
  ends: Float32Array;
  tone: Float32Array;
  /** Scene pixels. */
  width: Float32Array;
}

/** A thread, or a bundle of `n`, from one body to another. */
export interface Link {
  from: number;
  to: number;
  n: number;
}

const STEPS = 40;
/** A node with more links than this has them gathered, or its threads are a sheaf nobody reads. */
const MANY = 16;
const OUT = rgb(palette.lime400);
const IN = rgb('#5ec8e5');
const BOTH = rgb('#6a6a73');

type P3 = [number, number, number];

/** Where a thread leaves a body and which way: out of its shelf, or up from its roof. */
function lead(s: ShelfScene, b: number, d: number): [P3, P3] {
  const { p, n, roof } = figureAt(s, b);
  if (roof) {
    // From the figure's top.
    const top: P3 = [p[0], b === 0 ? p[1] : 2 * p[1] - (s.shelves.pos[b * 3 + 1] as number), p[2]];
    return [top, [top[0], top[1] + Math.min(6, 0.4 + d * 0.13), top[2]]];
  }
  const out = Math.min(4, 0.9 + d * 0.28);
  const at: P3 = [p[0] + n[0] * 0.12, p[1], p[2] + n[1] * 0.12];
  return [at, [at[0] + n[0] * out, at[1] + Math.min(2.4, d * 0.12), at[2] + n[1] * out]];
}

/** The curve between two bodies as points: at `f` 0…1. */
export function threadAt(s: ShelfScene, from: number, to: number, f: number): P3 {
  const [a, b] = [figureAt(s, from).p, figureAt(s, to).p];
  const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const [p0, p1] = lead(s, from, d);
  const [p3, p2] = lead(s, to, d);
  const g = 1 - f;
  const k = [g * g * g, 3 * g * g * f, 3 * g * f * f, f * f * f] as const;
  const at = (i: 0 | 1 | 2) => k[0] * p0[i] + k[1] * p1[i] + k[2] * p2[i] + k[3] * p3[i];
  return [at(0), at(1), at(2)];
}

/**
 * Links of a body: of a folder — of all that is in it, gathered by the other
 * end's folder; 0 — of every bookcase to every other, the strongest first.
 * A node's are each by itself while they are few; `gather` = false — always.
 */
export function linksOf(s: ShelfScene, body: number, limit = 200, gather = true): Link[] {
  const { x } = s.model;
  const e = x.edges;
  const top = (b: number) => (s.groups[b * 2 + 1] as number) - 1;
  const count = new Map<number, number>();
  const add = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0) return;
    const k = from * x.count + to;
    count.set(k, (count.get(k) ?? 0) + 1);
  };
  if (body <= 0) {
    for (let i = 0; i + 1 < e.length; i += 2) {
      const [a, b] = [top(e[i] as number), top(e[i + 1] as number)];
      add(Math.min(a, b), Math.max(a, b));
    }
  } else if (!isCluster(x.kind[body] ?? 1)) {
    const [outs, ins] = [new Set<number>(), new Set<number>()];
    for (let i = 0; i + 1 < e.length; i += 2) {
      const [a, b] = [e[i] as number, e[i + 1] as number];
      if (a === b) continue;
      if (a === body) outs.add(b);
      if (b === body) ins.add(a);
    }
    const many = gather && outs.size + ins.size > MANY;
    const own = (s.groups[body * 2] as number) - 1;
    for (const [ends, out] of [
      [outs, true],
      [ins, false],
    ] as const) {
      const by = new Map<number, number[]>();
      for (const b of ends) {
        const net = (s.groups[b * 2] as number) - 1;
        // On its own shelf each is seen by itself; far ones go by folder or by bookcase.
        const to = !many || net === own ? b : top(b) === top(body) ? net : top(b);
        by.set(to, [...(by.get(to) ?? []), b]);
      }
      for (const [to, list] of by) {
        const end = list.length > 1 ? to : (list[0] as number);
        for (const _ of list) add(out ? body : end, out ? end : body);
      }
    }
  } else {
    const inside = insideOf(s, body);
    const t = top(body);
    // Near folders by themselves, those of other bookcases by the bookcase: few and readable.
    const end = (b: number) => (top(b) === t ? (s.groups[b * 2] as number) - 1 : top(b));
    for (let i = 0; i + 1 < e.length; i += 2) {
      const [a, b] = [e[i] as number, e[i + 1] as number];
      if (inside[a] === inside[b]) continue;
      if (inside[a]) add(body, end(b));
      else add(end(a), body);
    }
  }
  const list = [...count].map(([k, n]) => ({ from: Math.floor(k / x.count), to: k % x.count, n }));
  return list.sort((a, b) => b.n - a.n || a.from - b.from || a.to - b.to).slice(0, limit);
}

/** Marks a folder's whole contents, itself included. */
export function insideOf(s: ShelfScene, body: number): Uint8Array {
  const mark = new Uint8Array(s.model.x.count);
  const stack = [body];
  while (stack.length) {
    const b = stack.pop() as number;
    if (mark[b]) continue;
    mark[b] = 1;
    if (b === 0 && body !== 0) continue;
    for (const k of s.kids[b] ?? []) stack.push(k);
  }
  return mark;
}

export function threads(s: ShelfScene, links: readonly Link[], body: number): Threads {
  const count = links.length * STEPS;
  const t: Threads = {
    count,
    ends: new Float32Array(count * 6),
    tone: new Float32Array(count * 3),
    width: new Float32Array(count),
  };
  let i = 0;
  const most = links.reduce((n, l) => Math.max(n, l.n), 1);
  for (const l of links) {
    const tone: Rgb = body <= 0 ? BOTH : l.from === body ? OUT : IN;
    // Many threads are thin: a sheaf of thick ones hides what it goes over.
    const width = (body <= 0 || links.length > 16 ? 1 : 2) + (most > 2 && l.n > most * 0.6 ? 1 : 0);
    let p = threadAt(s, l.from, l.to, 0);
    for (let k = 1; k <= STEPS; k++) {
      const q = threadAt(s, l.from, l.to, k / STEPS);
      t.ends.set([...p, ...q], i * 6);
      t.tone.set(tone, i * 3);
      t.width[i++] = width;
      p = q;
    }
  }
  return t;
}
