import { assetType, type LinkTargets, type TreeItem } from '@strata/backend';
import type { EmbedSource, EmbedTarget } from '@strata/editor';

/** What the workspace gives the resolver of one note. */
export interface ResolverDeps {
  /** The note whose text holds the embeds. */
  note: string;
  /** The core's targets of a link of `note` (13 §3.5): the nearest first, the wire's own `chosen`. */
  linkTargets(note: string, link: string): Promise<LinkTargets>;
  /** A node as «Ноды» has it now; undefined — not in the tree. */
  item(id: string): TreeItem | undefined;
  /** A blob URL of an asset file's bytes. */
  urlOf(sha: string, mime: string): Promise<string>;
  /** The asset's viewer, as a double click on its bubble opens it. */
  open(id: string, rect: DOMRect): void;
  /** Files dropped or pasted into the note become assets beside it: the text for each. */
  files(note: string, files: File[], how: 'drop' | 'paste'): Promise<string[]>;
  /** Tooltip and chip icon URL of a node; none — no `title` / `icon` in the target. */
  title?: (item: TreeItem) => string;
  icon?: (item: TreeItem) => string;
}

/** The `EmbedSource` of one note: it names what each of its embeds points at. */
export class NoteResolver implements EmbedSource {
  private readonly deps: ResolverDeps;
  private readonly cache = new Map<string, EmbedTarget | null>();
  private readonly asked = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  private pending = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(deps: ResolverDeps) {
    this.deps = deps;
  }

  /** The last answer about `link`; asked again once per `reset`, the old one stays meanwhile. */
  target(link: string): EmbedTarget | null | undefined {
    if (!this.asked.has(link)) this.ask(link);
    return this.cache.get(link);
  }

  private ask(link: string): void {
    this.asked.add(link);
    const gen = this.generation;
    this.deps.linkTargets(this.deps.note, link).then(
      (r) => {
        if (gen !== this.generation) return;
        const id = r.chosen ?? r.targets[0]?.id;
        const item = id === undefined ? undefined : this.deps.item(id);
        this.keep(link, item ? this.toTarget(item) : null);
      },
      () => {
        if (gen !== this.generation) return;
        this.keep(link, null);
      },
    );
  }

  /** A notice only for a new answer: the same one again redraws nothing. */
  private keep(link: string, t: EmbedTarget | null): void {
    const was = this.cache.get(link);
    this.cache.set(link, t);
    if (was === undefined || !same(was, t)) this.notify();
  }

  async url(link: string): Promise<string> {
    const t = this.cache.get(link);
    if (!t) throw new Error(`no file: ${link}`);
    const item = this.deps.item(t.id);
    if (!item?.asset) throw new Error(`no file: ${link}`);
    return this.deps.urlOf(item.asset, item.mime || 'application/octet-stream');
  }

  open(link: string, rect: DOMRect): void {
    const t = this.cache.get(link);
    if (!t) return;
    this.deps.open(t.id, rect);
  }

  files(files: File[], how: 'drop' | 'paste'): Promise<string[]> {
    return this.deps.files(this.deps.note, files, how);
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  /**
   * A wire, the tree or the text changed: every link is asked again when
   * next shown. The old answers stay until the new ones come, so a picture
   * does not blink or change the text's height meanwhile.
   */
  reset(): void {
    this.generation++;
    this.asked.clear();
    this.notify();
  }

  /** The note's text changed: `reset` after `ms` without another change. */
  edited(ms = 500): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.reset(), ms);
  }

  /** The window closed: no more callbacks, timers stopped. */
  dispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.listeners.clear();
    this.generation++;
  }

  private toTarget(item: TreeItem): EmbedTarget {
    const t: EmbedTarget = {
      id: item.id,
      kind: item.kind,
      name: item.name,
      type: item.kind === 'asset' ? assetType(item) : null,
    };
    const file = item.asset ?? item.url;
    if (file !== undefined) t.file = file;
    const title = this.deps.title?.(item);
    if (title !== undefined) t.title = title;
    const icon = this.deps.icon?.(item);
    if (icon !== undefined) t.icon = icon;
    return t;
  }

  /** At most one notice per microtask. */
  private notify(): void {
    if (this.pending) return;
    this.pending = true;
    queueMicrotask(() => {
      this.pending = false;
      for (const cb of [...this.listeners]) cb();
    });
  }
}

function same(a: EmbedTarget | null, b: EmbedTarget | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.name === b.name &&
    a.type === b.type &&
    a.file === b.file &&
    a.title === b.title &&
    a.icon === b.icon
  );
}

const EXTS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
};

function two(n: number): string {
  return String(n).padStart(2, '0');
}

function stamp(now: Date): string {
  return (
    String(now.getFullYear()) +
    two(now.getMonth() + 1) +
    two(now.getDate()) +
    two(now.getHours()) +
    two(now.getMinutes()) +
    two(now.getSeconds())
  );
}

/** As Obsidian names a pasted picture, in local time: `Pasted image 20240506121314.png`. */
export function pastedName(now: Date, mime: string): string {
  const ext = EXTS[mime];
  if (mime.startsWith('image/')) return `Pasted image ${stamp(now)}.${ext ?? 'png'}`;
  return ext === undefined ? `Pasted file ${stamp(now)}` : `Pasted file ${stamp(now)}.${ext}`;
}

/** The characters that break `[[links]]` (13 §5.2) become spaces; runs collapse; trimmed. */
export function linkSafe(name: string): string {
  return name
    .replace(/[[\]#|^]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The node's name with its extension (13 §2.6) for a dropped or pasted file. */
export function assetName(file: File, how: 'drop' | 'paste', now: Date): string {
  const name = file.name.trim();
  const picture = how === 'paste' && file.type.startsWith('image/');
  // Browsers call a picture from the clipboard `image.png` and the like.
  if (picture && (name === '' || /^image\.[A-Za-z0-9]+$/.test(name))) {
    return pastedName(now, file.type);
  }
  if (name === '') return pastedName(now, file.type);
  const safe = linkSafe(name);
  return safe === '' ? pastedName(now, file.type) : safe;
}

/** How names collide (13 §5.2). */
export function nameKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/** The name and its last `.xxx` (no spaces or dots inside, not at the start). */
function splitExt(name: string): [string, string] {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return [name, ''];
  const ext = name.slice(dot + 1);
  if (ext === '' || /[\s.]/.test(ext)) return [name, ''];
  return [name.slice(0, dot), `.${ext}`];
}

/** `name` when free, else `name (2)`, `name (3)`, … with the extension kept. */
export function freeName(name: string, taken: (key: string) => boolean): string {
  if (!taken(nameKey(name))) return name;
  const [base, ext] = splitExt(name);
  for (let n = 2; ; n++) {
    const next = `${base} (${n})${ext}`;
    if (!taken(nameKey(next))) return next;
  }
}

/** The text of an embed of `name` (13 §2.5). */
export function embedLink(name: string): string {
  return `![[${name}]]`;
}
