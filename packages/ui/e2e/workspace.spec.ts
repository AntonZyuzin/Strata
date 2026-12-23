import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { box, chWidth, LAYOUTS, overflowing, tabKey } from './helpers';

// Milestone 1A (16 §4.7): the home screen (✅ Q-16-12) and a workspace on the
// canvas, written by the core — here the same Rust core as WASM, its store in
// IndexedDB. The checklist of the milestone, step by step: nodes through
// `Tab`, wires, `Enter` into a network and `U` out, a note in Russian whose
// `[[link]]` becomes a wire, undo of every step, the trash, a restart.

interface Node {
  id: string;
  name: string;
  kind: string;
  attrs: Record<string, unknown>;
  color: number | null;
  fold: { done: number; total: number } | null;
  /** The flags' looks (05 §7). */
  key: boolean;
  status: 'open' | 'paused' | 'done' | 'cancelled';
  template: boolean;
  /** The note whose `[[X]]` this ghost is (05 §8.5); null for a node. */
  ghostOf: string | null;
  /** Its wires to nodes not placed here, «↗N» (05 §8.3). */
  external: number;
  /** This placement is not its primary one (05 §5). */
  appearance: boolean;
  /** The networks it lies in. */
  places: number;
  /** Its bubble's size here by hand (06 §4.2); null — by the rules. */
  size: 's' | 'm' | 'l' | 'xl' | null;
  x: number;
  y: number;
}

interface WsHook {
  view: {
    hasPicture(id: string): boolean;
    iconOf(id: string): 'picture' | 'own' | 'kind' | 'preset' | null;
    readable: boolean;
    camera: { zoom: number; toScreen(x: number, y: number): { x: number; y: number } };
    nodeAt(id: string): { x: number; y: number; r: number } | null;
    markOf(id: string, mark: 'external' | 'places'): { x: number; y: number } | null;
    /** The middle of a node's label on screen, as drawn last. */
    labelOf(id: string): { x: number; y: number } | null;
    canvas: HTMLCanvasElement;
    lens: ReadonlySet<string> | null;
    /** Nodes cut with `Ctrl+X`, half seen until the paste (06 §12.1). */
    cut: ReadonlySet<string>;
  };
  core: {
    tree(): Promise<{ id: string; name: string; parent?: string }[]>;
    /** A content document's snapshot, `content/<id>` (10 §2.4). */
    openDoc(doc: string): Promise<Uint8Array>;
    node(id: string): Promise<{ icon?: string; status?: string; color?: number }>;
    view(net: string): Promise<{
      nodes: { id: string; name: string; size?: string }[];
      edges: { from: string; to: string; dots?: string[] }[];
      dots?: { id: string; x: number; y: number; pinned: boolean }[];
      kind_icons?: Record<string, string>;
      /** The network's own background and the workspace's (07 §7.4). */
      background?: { source: string; dots: number };
      workspace_background?: { source: string; dots: number };
    }>;
    putAsset(bytes: Uint8Array): Promise<string>;
    asset(sha: string): Promise<Uint8Array>;
    ownIcons(): Promise<string[]>;
  };
  editor(): {
    selected: string[];
    /** What the wheel does without `Ctrl` (06 §3): zoom or pan. */
    wheelMode: 'mouse' | 'trackpad';
    /** The width the properties panel covers on the canvas's right. */
    coveredRight(): number;
    /** Where a paste lands, world units (06 §12.1). */
    pasteSpot(): { x: number; y: number } | null;
  } | null;
  graph(): {
    nodes: Map<string, Node>;
    wireShape: 'straight' | 'bezier' | 'kinetic';
    rollups: readonly { a: string; b: string; count: number }[];
    edges(): [string, string][];
    transaction(label: { key: string }, build: (tx: unknown) => void): unknown;
    /** The dots on the wires (05 §9.2) and each wire's route through them. */
    dots: Map<string, { id: string; x: number; y: number; pinned: boolean }>;
    route(from: string, to: string): readonly string[];
  } | null;
  net(): string;
  /** The screen's canvases (ADR-0015): which is active, each one's parts. */
  panes(): {
    active: 'first' | 'second';
    first: PaneHook | null;
    second: PaneHook | null;
  };
  settled(): Promise<void>;
  /** The next content window of this kind fails at its render (NFR-80). */
  faultWindow(kind: 'note' | 'board' | 'asset'): void;
  /** The open board's scene (13 §2.8). */
  board?: {
    elements(): { type: string; text?: string; originalText?: string; link?: string }[];
    files(): string[];
    /** Excalidraw has a use for `Esc` (06 §13.2). */
    busy(): boolean;
  };
  map(): {
    state: string;
    selectedId(): string | null;
    focusId(): string | null;
    idNamed(name: string): string | null;
    screenOf(id: string): { x: number; y: number } | null;
    lensIds(): string[] | null;
  } | null;
}

/** A canvas of the screen, as the hook gives it (ADR-0015). */
interface PaneHook {
  view: WsHook['view'];
  graph: NonNullable<ReturnType<WsHook['graph']>>;
  editor: NonNullable<ReturnType<WsHook['editor']>>;
  net: string;
  /** The key of the ground's picture painted on it (07 §7.4); none under `&plain`. */
  ground: string | null;
}

/**
 * Notes' documents the core holds back (`holdDocs`): how often each was
 * asked for, and the answers waiting for the test.
 */
type HeldDocs = Map<
  string,
  { calls: number; open: boolean; waiting: { go(): void; refuse(): void }[] }
>;

declare global {
  interface Window {
    __strataWs?: WsHook;
    __heldDocs?: HeldDocs;
  }
}

/** The names on each canvas of the screen and which one is active (ADR-0015). */
const panesNow = (page: Page) =>
  page.evaluate(() => {
    const ps = (window.__strataWs as WsHook).panes();
    const names = (p: PaneHook | null) =>
      p ? [...p.graph.nodes.values()].map((n) => n.name).sort() : null;
    return {
      active: ps.active,
      first: names(ps.first),
      second: names(ps.second),
      nets: [ps.first?.net ?? null, ps.second?.net ?? null],
    };
  });

/** Where node `name` is drawn on canvas `which`, page points. */
const atIn = (page: Page, which: 'first' | 'second', name: string) =>
  page.evaluate(
    ([which, name]) => {
      const p = (window.__strataWs as WsHook).panes()[which];
      const n = p ? [...p.graph.nodes.values()].find((x) => x.name === name) : undefined;
      const at = n ? p?.view.nodeAt(n.id) : null;
      if (!p || !at) throw new Error(`no ${name} on the ${which} canvas`);
      const s = p.view.camera.toScreen(at.x, at.y);
      const r = p.view.canvas.getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    },
    [which, name] as const,
  );

/** Creates a workspace from the home screen and waits for its canvas. */
async function createWorkspace(page: Page, name: string) {
  await page.locator('.home-new').click();
  const field = page.locator('.dialog .field');
  await field.fill(name);
  await page.locator('.dialog button[type="submit"]').click();
  await expect(page.locator('.workspace')).toBeVisible();
  await page.waitForFunction(() => window.__strataWs?.graph() != null);
  // The graph comes before the network's path: the root's depth is 1 once both are in.
  // The first frames of software WebGL hold the main thread (CI's WebKit under
  // load): the render with the path may come seconds later than the graph.
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1', {
    timeout: 15_000,
  });
}

const graphNow = (page: Page) =>
  page.evaluate(() => {
    const g = window.__strataWs?.graph();
    if (!g) throw new Error('no graph');
    return {
      names: [...g.nodes.values()].map((n) => n.name).sort(),
      edges: g
        .edges()
        .map(([a, b]) => `${g.nodes.get(a)?.name}→${g.nodes.get(b)?.name}`)
        .sort(),
    };
  });

const idOf = (page: Page, name: string) =>
  page.evaluate((name) => {
    const g = window.__strataWs?.graph();
    const n = [...(g?.nodes.values() ?? [])].find((x) => x.name === name);
    if (!n) throw new Error(`no node ${name}`);
    return n.id;
  }, name);

/** What node `id` shows and holds: its body's icon and its `icon` on the canvas and in the core. */
const iconState = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const ws = window.__strataWs as WsHook;
    await ws.settled();
    const icon = ws.graph()?.nodes.get(id)?.attrs.icon ?? null;
    const core = (await ws.core.node(id)).icon ?? null;
    return { shows: ws.view.iconOf(id), icon, core };
  }, id);

/** A dark disc on white as PNG in base64, as a file would bring a picture. */
const discPng = (page: Page) =>
  page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 96;
    c.height = 96;
    const g = c.getContext('2d') as CanvasRenderingContext2D;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 96, 96);
    g.fillStyle = '#202020';
    g.beginPath();
    g.arc(48, 48, 30, 0, Math.PI * 2);
    g.fill();
    return c.toDataURL('image/png').split(',')[1] ?? '';
  });

/** Node `id` gets one's own icon of the picture `png` (07 §6.6), in «Гравюра»; its reference back. */
const giveOwnIcon = (page: Page, id: string, png: string) =>
  page.evaluate(
    async ({ id, b64 }) => {
      const ws = window.__strataWs as WsHook;
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const sha = await ws.core.putAsset(bytes);
      const icon = `asset/${sha}/engraving`;
      ws.graph()?.transaction({ key: 'change.icon' }, (tx) =>
        (tx as { attr(id: string, key: string, value: string): void }).attr(id, 'icon', icon),
      );
      await ws.settled();
      return icon;
    },
    { id, b64: png },
  );

/** A node's bubble as drawn — its radius — and its size by hand on the canvas and in the core. */
const sizeState = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const ws = window.__strataWs as WsHook;
    await ws.settled();
    const core = (await ws.core.view(ws.net())).nodes.find((n) => n.id === id)?.size ?? null;
    const size = ws.graph()?.nodes.get(id)?.size ?? null;
    return { r: ws.view.nodeAt(id)?.r ?? null, size, core };
  }, id);

/** Screen point of a node's bubble in page px. */
async function at(page: Page, name: string) {
  const id = await idOf(page, name);
  return page.evaluate((id) => {
    const ws = window.__strataWs as WsHook;
    const p = ws.view.nodeAt(id);
    if (!p) throw new Error('not drawn');
    const s = ws.view.camera.toScreen(p.x, p.y);
    const r = ws.view.canvas.getBoundingClientRect();
    return { x: r.left + s.x, y: r.top + s.y };
  }, id);
}

/** A node through the Tab menu at a free spot: the menu's text is its name. */
async function createNode(page: Page, x: number, y: number, name: string) {
  const before = (await graphNow(page)).names.length;
  await page.mouse.move(x, y);
  await page.keyboard.press('Tab');
  await expect(page.locator('.tab-menu')).toBeVisible();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('.tab-menu')).toHaveCount(0);
  await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', String(before + 1));
  await page.keyboard.press('Escape');
}

/**
 * The WebGL context of the canvas (`2d`) or of the star map (`3d`) lost, as
 * when the GPU driver resets, and given back (NFR-80).
 */
async function loseContext(page: Page, which: '2d' | '3d') {
  await page.evaluate(async (which) => {
    const c =
      which === '2d'
        ? (window.__strataWs?.view.canvas as HTMLCanvasElement)
        : document.querySelector<HTMLCanvasElement>('canvas.proto-map');
    const gl = c?.getContext('webgl2') ?? c?.getContext('webgl');
    // A lost context hands out no extensions: the one that lost it restores it.
    const ext = gl?.getExtension('WEBGL_lose_context');
    if (!ext) throw new Error('no WEBGL_lose_context');
    ext.loseContext();
    await new Promise((done) => setTimeout(done, 200));
    ext.restoreContext();
  }, which);
}

/** What `canvas` shows once two pictures in a row are the same. */
async function still(canvas: Locator): Promise<Buffer> {
  let last = await canvas.screenshot();
  await expect
    .poll(
      async () => {
        const next = await canvas.screenshot();
        const same = next.equals(last);
        last = next;
        return same;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return last;
}

async function select(page: Page, name: string) {
  const p = await at(page, name);
  await page.mouse.click(p.x, p.y);
  // The panel follows the selection from the core: until it names the node,
  // its fields may still be the previous one's (CI, slow WebKit).
  await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText(name);
}

/** A file made in the page and dropped on the canvas: a picture, a sound or a PDF. */
async function dropMade(
  page: Page,
  kind: 'png' | 'wav' | 'pdf' | 'broken-pdf',
  name: string,
  x = 600,
  y = 400,
) {
  await page.evaluate(
    async ([kind, name, x, y]) => {
      let file: File;
      if (kind === 'png') {
        const c = document.createElement('canvas');
        c.width = 160;
        c.height = 120;
        const g = c.getContext('2d') as CanvasRenderingContext2D;
        g.fillStyle = '#b6f36b';
        g.fillRect(0, 0, 160, 120);
        const blob = await new Promise<Blob>((done) =>
          c.toBlob((b) => done(b as Blob), 'image/png'),
        );
        file = new File([blob], `${name}.png`, { type: 'image/png' });
      } else if (kind === 'wav') {
        // Half a second of silence.
        const n = 4000;
        const buf = new ArrayBuffer(44 + n * 2);
        const v = new DataView(buf);
        const word = (at: number, s: string) => {
          for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
        };
        word(0, 'RIFF');
        v.setUint32(4, 36 + n * 2, true);
        word(8, 'WAVE');
        word(12, 'fmt ');
        v.setUint32(16, 16, true);
        v.setUint16(20, 1, true);
        v.setUint16(22, 1, true);
        v.setUint32(24, 8000, true);
        v.setUint32(28, 16000, true);
        v.setUint16(32, 2, true);
        v.setUint16(34, 16, true);
        word(36, 'data');
        v.setUint32(40, n * 2, true);
        file = new File([buf], `${name}.wav`, { type: 'audio/wav' });
      } else if (kind === 'pdf') {
        // Two pages, a green square on each; no xref, which readers rebuild.
        const ink = '0.7 0.95 0.42 rg 20 20 160 160 re f';
        const pdf = [
          '%PDF-1.4',
          '1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj',
          '2 0 obj <</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>> endobj',
          '3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 5 0 R>> endobj',
          '4 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 5 0 R>> endobj',
          `5 0 obj <</Length ${ink.length}>> stream`,
          ink,
          'endstream endobj',
          'trailer <</Root 1 0 R>>',
          '%%EOF',
        ].join('\n');
        file = new File([pdf], `${name}.pdf`, { type: 'application/pdf' });
      } else {
        file = new File(['not a PDF at all'], `${name}.pdf`, { type: 'application/pdf' });
      }
      const dt = new DataTransfer();
      dt.items.add(file);
      document.querySelector('.proto-canvas')?.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: dt,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    [kind, name, x, y] as const,
  );
}

/** A card's action: its icon, or its right-button menu. */
async function cardAction(page: Page, card: string, action: string, right = false) {
  const el = page.locator('.home-card', { hasText: card });
  if (!right) {
    await el.getByRole('button', { name: action }).click();
    return;
  }
  await el.locator('.home-open').click({ button: 'right' });
  await page.getByRole('menuitem', { name: action }).click();
}

/** Every step so far is written by the core. */
const settled = (page: Page) => page.evaluate(() => window.__strataWs?.settled());

/**
 * «Арт», a folder with «Эскиз» inside, and «Идея» at the root whose text
 * links to «Эскиз»: a wire to a node placed elsewhere (05 §8.3).
 */
async function linkedAway(page: Page, extra: readonly string[] = []) {
  const ws = page.locator('.workspace');
  await page.mouse.move(420, 300);
  await page.keyboard.press('Tab');
  await page.keyboard.type('папка');
  // The kind by its name in the UI's language.
  const kind = page.locator('.tab-menu-label', { hasText: /^(Папка|Folder)$/ });
  await page.locator('.tab-menu-row', { has: kind }).first().click();
  await page.keyboard.type('Арт');
  await page.keyboard.press('Enter');
  await settled(page);
  await page.keyboard.press('Enter');
  await expect(ws).toHaveAttribute('data-depth', '2');
  await createNode(page, 640, 400, 'Эскиз');
  // More nodes in «Арт», linked too: two rows of six above «Эскиз».
  for (const [i, name] of extra.entries()) {
    await createNode(page, 280 + (i % 6) * 110, 170 + Math.floor(i / 6) * 120, name);
  }
  await page.keyboard.press('KeyU');
  await expect(ws).toHaveAttribute('data-depth', '1');
  await createNode(page, 760, 520, 'Идея');
  await select(page, 'Идея');
  await page.keyboard.press('Enter');
  const editor = page.locator('.note-window .cm-content');
  await expect(editor).toBeVisible();
  await editor.click();
  const links = ['Эскиз', ...extra].map((n) => `[[${n}]]`).join(' ');
  await page.keyboard.type(`См. ${links}`, { delay: 20 });
  await page.locator('.note-window .window-close').click();
  await expect(page.locator('.note-window')).toHaveCount(0);
  const idea = await idOf(page, 'Идея');
  await expect
    .poll(() => page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.external, idea))
    .toBe(1 + extra.length);
  return idea;
}

/**
 * «Игра», a folder with «Референсы» inside, and an appearance of
 * «Референсы» at the root by the Tab menu's `Alt+Enter` (05 §5, 06 §5.3).
 */
async function appearing(page: Page) {
  const ws = page.locator('.workspace');
  await page.mouse.move(420, 300);
  await page.keyboard.press('Tab');
  await page.keyboard.type('папка');
  const kind = page.locator('.tab-menu-label', { hasText: /^(Папка|Folder)$/ });
  await page.locator('.tab-menu-row', { has: kind }).first().click();
  await page.keyboard.type('Игра');
  await page.keyboard.press('Enter');
  await settled(page);
  await page.keyboard.press('Enter');
  await expect(ws).toHaveAttribute('data-depth', '2');
  await createNode(page, 640, 400, 'Референсы');
  await page.keyboard.press('KeyU');
  await expect(ws).toHaveAttribute('data-depth', '1');
  // The workspace's tree knows it: the menu searches the whole workspace.
  await expect(page.locator('.layer-row', { hasText: 'Референсы' })).toBeVisible();
  await page.mouse.move(760, 480);
  await page.keyboard.press('Tab');
  await page.keyboard.type('Референсы');
  await page.keyboard.press('Alt+Enter');
  await expect(ws).toHaveAttribute('data-nodes', '2');
  const id = await idOf(page, 'Референсы');
  await expect.poll(() => placement(page, id)).toEqual({ appearance: true, places: 2 });
  return id;
}

const placement = (page: Page, id: string) =>
  page.evaluate((id) => {
    const n = window.__strataWs?.graph()?.nodes.get(id);
    return n ? { appearance: n.appearance, places: n.places } : null;
  }, id);

/** Clicks node `id`'s mark on the rim: «↗N» or the shortcut of an appearance. */
async function clickMark(page: Page, id: string, which: 'external' | 'places') {
  const markOf = () =>
    page.evaluate(
      ([id, which]) => {
        const ws = window.__strataWs as WsHook;
        const m = ws.view.markOf(id, which);
        const r = ws.view.canvas.getBoundingClientRect();
        return m ? { x: r.left + m.x, y: r.top + m.y } : null;
      },
      [id, which] as const,
    );
  // The mark is where the last frame drew it: the count comes before the frame.
  await expect.poll(markOf).not.toBeNull();
  const mark = await markOf();
  if (!mark) throw new Error(`no ${which} mark drawn`);
  await page.mouse.click(mark.x, mark.y);
}

/** Opens the list behind node `id`'s «↗N» by a click on the mark. */
async function openExternal(page: Page, id: string, rows = 1) {
  await page.keyboard.press('Escape');
  await clickMark(page, id, 'external');
  await expect(page.locator('.ext-list .tab-menu-row')).toHaveCount(rows);
}

/** Eleven more ends: with «Эскиз», past the ten «Показать все здесь» shows without asking. */
const ELEVEN = ['Н1', 'Н2', 'Н3', 'Н4', 'Н5', 'Н6', 'Н7', 'Н8', 'Н9', 'Н10', 'Н11'];

/** A list from the Tab menu, named at once, opened: its items are in the panel. */
async function openList(page: Page, kind: string, name: string) {
  const c = await box(page, '.proto-canvas');
  await page.mouse.move(c.x + c.width * 0.3, c.y + c.height * 0.4);
  await page.keyboard.press('Tab');
  await page.keyboard.type(kind);
  await page.locator('.tab-menu-row', { hasText: kind }).first().click();
  await expect(page.locator('.name-input')).toBeVisible();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await graphNow(page)).names).toContain(name);
  await select(page, name);
  await page.keyboard.press('Enter');
  await expect(page.locator('.ws-inspector .list-new')).toBeFocused();
}

/** A task from the Tab menu, named at once and chosen: its panel is open. */
async function createTask(page: Page, name: string) {
  const c = await box(page, '.proto-canvas');
  await page.mouse.move(c.x + c.width * 0.3, c.y + c.height * 0.4);
  await page.keyboard.press('Tab');
  await page.keyboard.type('Задача');
  await page.locator('.tab-menu-row', { hasText: 'Задача' }).first().click();
  await expect(page.locator('.name-input')).toBeVisible();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await graphNow(page)).names).toContain(name);
  await select(page, name);
  await expect(page.locator('.ws-inspector')).toBeVisible();
}

/** A folder or project from the Tab menu, named, and the canvas inside it. */
async function diveInto(page: Page, kind: string, name: string) {
  const depth = Number(await page.locator('.workspace').getAttribute('data-depth'));
  const c = await box(page, '.proto-canvas');
  await page.mouse.move(c.x + c.width * 0.3, c.y + c.height * 0.4);
  await page.keyboard.press('Tab');
  await page.keyboard.type(kind);
  await page.locator('.tab-menu-row', { hasText: kind }).first().click();
  await expect(page.locator('.name-input')).toBeVisible();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await graphNow(page)).names).toContain(name);
  await select(page, name);
  await page.evaluate(() => window.__strataWs?.view.canvas.focus());
  await page.keyboard.press('Enter');
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', String(depth + 1));
}

/** The items of the list in the panel: two spaces a level, `x` when ticked. */
const outline = (page: Page) =>
  page.locator('.ws-inspector .list-row').evaluateAll((rows) =>
    rows.map((row) => {
      let depth = 0;
      for (let ul = row.closest('ul')?.parentElement?.closest('ul'); ul; ) {
        depth++;
        ul = ul.parentElement?.closest('ul') ?? null;
      }
      const tick = row.querySelector<HTMLInputElement>('.ins-tick')?.checked ? 'x' : ' ';
      const text = row.querySelector<HTMLInputElement>('.list-text')?.value ?? '';
      return `${'  '.repeat(depth)}[${tick}] ${text}`;
    }),
  );

/** A folder from the Tab menu at (x, y), named, the canvas staying where it is. */
async function makeFolder(page: Page, name: string, x: number, y: number) {
  const before = (await graphNow(page)).names.length;
  await page.mouse.move(x, y);
  await page.keyboard.press('Tab');
  await page.keyboard.type('папка');
  const kind = page.locator('.tab-menu-label', { hasText: /^(Папка|Folder)$/ });
  await page.locator('.tab-menu-row', { has: kind }).first().click();
  await expect(page.locator('.name-input')).toBeVisible();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', String(before + 1));
  await settled(page);
}

/** The network a node's primary placement is in, by the core's tree (05 §5). */
const parentOf = (page: Page, name: string) =>
  page.evaluate(async (name) => {
    const ws = window.__strataWs as WsHook;
    await ws.settled();
    const items = await ws.core.tree();
    const item = items.find((i) => i.name === name);
    return items.find((i) => i.id === item?.parent)?.name ?? null;
  }, name);

/** How many nodes of the workspace bear this name. */
const named = (page: Page, name: string) =>
  page.evaluate(async (name) => {
    const ws = window.__strataWs as WsHook;
    await ws.settled();
    return (await ws.core.tree()).filter((i) => i.name === name).length;
  }, name);

const cutNow = (page: Page) =>
  page.evaluate(() => [...((window.__strataWs as WsHook).view.cut ?? [])]);

/**
 * Empties the system clipboard. It is the browser's, not the test's: what an
 * earlier test copied (a board's elements, JSON) would paste on the canvas
 * as a note (13 §3.9). WebKit grants no clipboard permission; there the
 * clipboard stays as it is.
 */
async function emptyClipboard(page: Page) {
  try {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  } catch {
    return;
  }
  await page.evaluate(() => navigator.clipboard.writeText(''));
}

/**
 * Text pasted in the open note's editor as the browser sends it: to the
 * element where the selection starts — the selection's mark over selected
 * text, the caret's line otherwise. The editor pastes it and redraws: a
 * mark is out of the document before the paste bubbles up from it.
 */
const pasteInNote = (page: Page, text: string) =>
  page.evaluate((text) => {
    const caret = getSelection()?.focusNode ?? null;
    const target =
      document.querySelector('.note-window .cm-st-selected') ??
      (caret instanceof Element ? caret : (caret?.parentElement ?? null));
    if (!target?.closest('.note-window .cm-content')) throw new Error('no note editor to paste in');
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    target.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
    );
  }, text);

/**
 * The core holds notes' documents back until the test lets each go or
 * refuses it, as the first answer over IPC is late on desktop (06 §13.1).
 * Held from before the notes are made: the properties panel of a node just
 * made may ask for its text, and the document would be known by then.
 * Each note's asks are counted; other documents pass.
 */
const holdDocs = (page: Page) =>
  page.evaluate(() => {
    const ws = window.__strataWs as WsHook;
    const open = ws.core.openDoc.bind(ws.core);
    const held: HeldDocs = new Map();
    window.__heldDocs = held;
    ws.core.openDoc = (doc: string) => {
      if (!doc.startsWith('content/')) return open(doc);
      const gate = held.get(doc) ?? { calls: 0, open: false, waiting: [] };
      held.set(doc, gate);
      if (gate.open) return open(doc);
      gate.calls += 1;
      return new Promise<Uint8Array>((ok, no) => {
        gate.waiting.push({
          go: () => ok(open(doc)),
          refuse: () => no(new Error('the test held it back')),
        });
      });
    };
  });

/** How often the core was asked for the note's held document. */
const heldCalls = (page: Page, id: string) =>
  page.evaluate((key) => window.__heldDocs?.get(key)?.calls ?? 0, `content/${id}`);

/**
 * The note's held document given to every ask, or refused to the last one —
 * the window's; the panel's before it stay unanswered. Later asks pass.
 */
const letDoc = (page: Page, id: string, how: 'go' | 'refuse') =>
  page.evaluate(
    ([key, how]) => {
      const gate = window.__heldDocs?.get(key);
      if (!gate) throw new Error(`never asked for: ${key}`);
      gate.open = true;
      if (how === 'refuse') gate.waiting.pop()?.refuse();
      else for (const w of gate.waiting.splice(0)) w.go();
    },
    [`content/${id}`, how] as const,
  );

/** Into a network on the canvas by its bubble: chosen, then `Enter`. */
async function enter(page: Page, name: string) {
  const depth = Number(await page.locator('.workspace').getAttribute('data-depth'));
  await select(page, name);
  await page.evaluate(() => window.__strataWs?.view.canvas.focus());
  await page.keyboard.press('Enter');
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', String(depth + 1));
}

/** Out of the network on the canvas, `U`. */
async function leave(page: Page) {
  const depth = Number(await page.locator('.workspace').getAttribute('data-depth'));
  await page.evaluate(() => window.__strataWs?.view.canvas.focus());
  await page.keyboard.press('KeyU');
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', String(depth - 1));
}

/**
 * Drags node `name` onto the bubble of `onto`, rests there `hold` ms and lets
 * go (06 §12.1), the keys of `mods` held all along; the steps written are awaited.
 */
async function dragOnto(page: Page, name: string, onto: string, mods: string[] = [], hold = 700) {
  const from = await at(page, name);
  const to = await at(page, onto);
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 8, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.waitForTimeout(hold);
  await page.mouse.move(to.x + 1, to.y, { steps: 1 });
  await page.mouse.up();
  for (const m of [...mods].reverse()) await page.keyboard.up(m);
  await settled(page);
}

for (const { viewport, deviceScaleFactor } of LAYOUTS.filter((l) => l.deviceScaleFactor !== 1.5)) {
  test.describe(`home ${viewport.width}×${viewport.height} @${deviceScaleFactor}x`, () => {
    test.use({ viewport, deviceScaleFactor, locale: 'ru-RU' });

    test('the home bar keeps its size when the language changes', async ({ page }) => {
      await page.goto('/?plain');
      await createWorkspace(page, 'Очень длинное название пространства для проверки обрезки');
      await page.getByRole('button', { name: 'Главная' }).click();
      await expect(page.locator('.home-card')).toHaveCount(1);
      const ru = await box(page, '.home-top');
      expect(await overflowing(page, '.home'), 'RU text must fit').toEqual([]);
      // The language is in «Настройки» (✅ Q-06-23); the logo brings the home back.
      await page.locator('.tabbar-settings').click();
      await page.locator('.settings .segmented label', { hasText: 'EN' }).click();
      await page.locator('.tabbar-logo').click();
      await expect(page.locator('.home-new')).toHaveText('New workspace');
      const en = await box(page, '.home-top');
      expect(await overflowing(page, '.home'), 'EN text must fit').toEqual([]);
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[k] - ru[k]), `home ${k}: RU ${ru[k]} → EN ${en[k]}`).toBeLessThanOrEqual(
          0.5,
        );
      }
    });
  });
}

test('selected text is dark on the accent in fields and notes, light on grey out of focus (owner 2026-11-15)', async ({
  page,
}) => {
  await page.goto('/?plain');
  await createWorkspace(page, 'Выделение');
  await createNode(page, 560, 360, 'Идея');
  const colours = await page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    const rgb = (v: string) => {
      const probe = document.createElement('i');
      probe.style.color = v;
      document.body.append(probe);
      const out = getComputedStyle(probe).color;
      probe.remove();
      return out;
    };
    return {
      bg: rgb(css.getPropertyValue('--st-color-selection-bg')),
      fg: rgb(css.getPropertyValue('--st-color-selection-fg')),
      blur: rgb(css.getPropertyValue('--st-color-selection-blur')),
      text: rgb(css.getPropertyValue('--st-color-text')),
    };
  });
  // Every field: the engine's own highlight gives way to the accent — one rule
  // of the Chrome for all (read from the style sheet: WebKit computes no
  // style of `::selection`).
  const rule = await page.evaluate(() => {
    for (const sheet of document.styleSheets) {
      for (const r of sheet.cssRules) {
        if (r instanceof CSSStyleRule && r.selectorText === '::selection') {
          return { bg: r.style.background, fg: r.style.color };
        }
      }
    }
    return null;
  });
  expect(rule).toEqual({
    bg: 'var(--st-color-selection-bg)',
    fg: 'var(--st-color-selection-fg)',
  });
  // A note: the drawn selection and its text.
  await select(page, 'Идея');
  await page.keyboard.press('Enter');
  const editor = page.locator('.note-window .cm-content');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type('Первая строка заметки', { delay: 20 });
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowLeft');
  const drawn = () =>
    page.evaluate(() => {
      const layer = document.querySelector('.note-window .cm-selectionBackground');
      const mark = document.querySelector('.note-window .cm-st-selected');
      return {
        bg: layer ? getComputedStyle(layer).backgroundColor : null,
        fg: mark ? getComputedStyle(mark).color : null,
      };
    });
  await expect.poll(drawn).toEqual({ bg: colours.bg, fg: colours.fg });
  // Out of focus the selection stays, quiet, and its text is the text's own.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect.poll(drawn).toEqual({ bg: colours.blur, fg: null });
  expect(
    await editor.evaluate((el) => getComputedStyle(el.querySelector('.cm-line') ?? el).color),
  ).toBe(colours.text);
});

for (const deviceScaleFactor of [1, 1.25, 2]) {
  test.describe(`the name field @${deviceScaleFactor}x`, () => {
    test.use({ deviceScaleFactor });

    test('keeps its text on whole device pixels with every letter typed (owner 2026-11-15)', async ({
      page,
    }) => {
      await page.goto('/?plain');
      await createWorkspace(page, 'Имена');
      const c = await box(page, '.proto-canvas');
      await page.mouse.move(c.x + c.width * 0.43, c.y + c.height * 0.41);
      await page.keyboard.press('Tab');
      await page.keyboard.type('Note');
      await page.locator('.tab-menu-row', { hasText: 'Note' }).first().click();
      const field = page.locator('input.name-input');
      await expect(field).toBeVisible();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      // Where the field and its first letter stand, in device pixels.
      const spots = async () =>
        field.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const css = getComputedStyle(el);
          const dpr = window.devicePixelRatio;
          const text =
            r.left + Number.parseFloat(css.borderLeftWidth) + Number.parseFloat(css.paddingLeft);
          return { left: r.left * dpr, text: text * dpr, centre: (r.left + r.width / 2) * dpr };
        });
      const first = await spots();
      for (const letter of 'Платон и ещё одно длинное имя') {
        await page.keyboard.type(letter);
        const s = await spots();
        // Within Chromium's layout unit (1/64 px): drawn on the pixel either way.
        expect(Math.abs(s.left - Math.round(s.left)), `field after «${letter}»`).toBeLessThan(0.05);
        expect(Math.abs(s.text - Math.round(s.text)), `text after «${letter}»`).toBeLessThan(0.05);
        // Centred under the bubble, a device pixel either way.
        expect(Math.abs(s.centre - first.centre)).toBeLessThanOrEqual(1.01);
      }
      await page.keyboard.press('Enter');
      await expect
        .poll(async () => (await graphNow(page)).names)
        .toEqual(['Платон и ещё одно длинное имя']);
    });
  });
}

for (const { viewport, deviceScaleFactor } of LAYOUTS.filter((l) => l.deviceScaleFactor !== 1.5)) {
  test(`a list's panel and «Слои» keep their size in RU and EN at ${viewport.width}×${viewport.height} @${deviceScaleFactor}x`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const boxes = [];
    for (const [locale, kind] of [
      ['ru-RU', 'Список'],
      ['en-US', 'List'],
    ] as const) {
      const context = await browser.newContext({ viewport, deviceScaleFactor, locale });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Списки');
      await openList(page, kind, 'Очень длинное название списка для проверки обрезки');
      await page.keyboard.type(
        'Пункт с длинным текстом, который не помещается в одну строку панели',
      );
      await page.keyboard.press('Enter');
      const panel = page.locator('.ws-inspector');
      await panel.locator('.list-text').first().click();
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Вложенный пункт');
      await page.keyboard.press('Tab');
      await panel.locator('.ins-tick').first().check();
      await expect(panel.locator('.ins-progress')).toBeVisible();
      expect(await overflowing(page, '.ws-inspector'), `${locale} text must fit`).toEqual([]);
      expect(await overflowing(page, '.ws-layers'), `${locale} layers must fit`).toEqual([]);
      boxes.push({
        panel: await box(page, '.ws-inspector'),
        heading: await box(page, '.ws-inspector .ins-heading'),
        item: await box(page, '.ws-inspector .ins-section > .ins-tree > li > .list-row .list-text'),
        nested: await box(page, '.ws-inspector .ins-tree .ins-tree .list-text'),
        fresh: await box(page, '.ws-inspector .list-new'),
        layers: await box(page, '.ws-layers'),
        layersTitle: await box(page, '.layers-title'),
        layer: await box(page, '.layer-row'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of [
      'panel',
      'heading',
      'item',
      'nested',
      'fresh',
      'layers',
      'layersTitle',
      'layer',
    ] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const { viewport, deviceScaleFactor } of LAYOUTS.filter((l) => l.deviceScaleFactor !== 1.5)) {
  test(`the path keeps its size in RU and EN at ${viewport.width}×${viewport.height} @${deviceScaleFactor}x (✅ Q-06-25)`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const boxes = [];
    for (const [locale, folder, project] of [
      ['ru-RU', 'Папка', 'Проект'],
      ['en-US', 'Folder', 'Project'],
    ] as const) {
      const context = await browser.newContext({ viewport, deviceScaleFactor, locale });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Игра «Туман»');
      // At the root the tab says where one is: no path.
      await expect(page.locator('.ws-path')).toHaveCount(0);
      await diveInto(page, folder, 'Уровни, локации и всё, что между ними');
      await diveInto(page, project, 'Болото у старой мельницы за туманным лесом');
      const path = page.locator('.ws-path');
      await expect(path).toBeVisible();
      // Two quick marks here (06 §10.3): ★1 and ★2 follow the path.
      for (const key of ['Digit1', 'Digit2']) {
        await page.keyboard.down(key);
        await page.waitForTimeout(700);
        await page.keyboard.up(key);
      }
      await expect(page.locator('.ws-mark')).toHaveCount(2);
      // The whole path as one types it (09 §4.2), and what a click and the right button do.
      await expect(path.locator('ol')).toHaveAttribute(
        'title',
        /^\/Уровни, локации и всё, что между ними\/Болото у старой мельницы за туманным лесом · /,
      );
      // Cut names keep themselves whole in their tooltips; nothing else is cut.
      expect(await overflowing(page, '.ws-path'), `${locale} path must fit`).toEqual([]);
      const here = path.locator('[aria-current="location"]');
      await expect(here).toContainText('Болото');
      boxes.push({
        path: await box(page, '.ws-path'),
        here: await box(page, '.ws-path [aria-current="location"]'),
        root: await box(page, '.ws-path .ws-path-root button'),
        marks: await box(page, '.ws-marks'),
      });
      // The bar stands on the canvas, clear of «Ноды» and of the canvas's bottom edge.
      const layers = await box(page, '.ws-layers');
      const canvas = await box(page, '.proto-canvas');
      const b = await box(page, '.ws-path');
      expect(b.x).toBeGreaterThanOrEqual(layers.x + layers.width);
      expect(b.y + b.height).toBeLessThanOrEqual(canvas.y + canvas.height);
      // A click on a folder goes there; on the workspace's icon — to the root, and the path goes.
      await path
        .getByRole('button', { name: 'Уровни, локации и всё, что между ними', exact: true })
        .click();
      await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '2');
      await expect(path.locator('[aria-current="location"]')).toContainText('Уровни');
      await path.getByRole('button', { name: 'Игра «Туман»', exact: true }).click();
      await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
      // At the root the marks alone stay.
      await expect(page.locator('.ws-path ol')).toHaveCount(0);
      await expect(page.locator('.ws-mark')).toHaveCount(2);
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['path', 'here', 'root', 'marks'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

/**
 * root ─ Проекты ─ Игра;  root ─ Фильм, where «Игра» appears too (05 §5),
 * placed there by the Tab menu's `Alt+Enter`. The canvas ends in «Фильм».
 */
async function twoWays(page: Page) {
  await makeFolder(page, 'Проекты', 420, 300);
  await makeFolder(page, 'Фильм', 760, 460);
  await enter(page, 'Проекты');
  await makeFolder(page, 'Игра', 520, 360);
  await leave(page);
  await enter(page, 'Фильм');
  await page.mouse.move(640, 400);
  await page.keyboard.press('Tab');
  await page.keyboard.type('Игра');
  await page.keyboard.press('Alt+Enter');
  await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
  const game = await idOf(page, 'Игра');
  await expect.poll(() => placement(page, game)).toEqual({ appearance: true, places: 2 });
  await settled(page);
}

/** The home screen's only card opened: its canvas ready for keys, as `createWorkspace` leaves it. */
async function openCard(page: Page) {
  await page.locator('.home-open').click();
  await page.waitForFunction(() => window.__strataWs?.graph() != null);
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1', {
    timeout: 15_000,
  });
}

/** A wire from node `from` to node `to`, by their names: one step of undo (05 §8). */
async function connect(page: Page, from: string, to: string) {
  const ends = [await idOf(page, from), await idOf(page, to), to] as const;
  await page.evaluate(([a, b, name]) => {
    window.__strataWs
      ?.graph()
      ?.transaction({ key: 'proto.change.connect', params: { name } } as { key: string }, (tx) =>
        (tx as { connect(a: string, b: string): boolean }).connect(a, b),
      );
  }, ends);
}

/** «История изменений» opened by `Ctrl+P` and its name in the page's language. */
async function openHistory(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  await page.keyboard.type(name);
  await expect(page.locator('.search-window .tab-menu-row.is-current')).toContainText(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('.history-window [role="option"]').first()).toBeVisible();
}

/**
 * Workspace `name` with both kinds of copy of its store (10 §3.5): a node,
 * its tab closed and the workspace opened again — the opening copies it —
 * then restored from that copy once, which keeps the store as it was. Ends
 * on the home screen; `restore` — the card menu's item in the page's language.
 */
async function withBackups(page: Page, name: string, restore: string) {
  await createWorkspace(page, name);
  await createNode(page, 600, 400, 'Нода');
  await settled(page);
  await page.locator('.tab-close').click();
  await expect(page.locator('.home-card')).toHaveCount(1);
  await openCard(page);
  await page.locator('.tabbar-logo').click();
  await cardAction(page, name, restore, true);
  await expect(page.locator('.restore-list [role="option"]')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page.locator('.workspace')).toBeVisible();
  await page.waitForFunction(() => window.__strataWs?.graph() != null);
  await page.locator('.tabbar-logo').click();
  await expect(page.locator('.home-card')).toHaveCount(1);
}

for (const deviceScaleFactor of [1, 2]) {
  test(`«История изменений» keeps its frame in RU and EN @${deviceScaleFactor}x (06 §1.2)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const [locale, name] of [
      ['ru-RU', 'История изменений'],
      ['en-US', 'Change history'],
    ] as const) {
      const context = await browser.newContext({
        viewport: { width: 800, height: 500 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Журнал');
      await createNode(page, 420, 300, 'Нода с очень длинным именем, которое не влезет в строку');
      await settled(page);
      // An undo and a redo: rows with their arrows.
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+Shift+z');
      await settled(page);
      await openHistory(page, name);
      expect(await overflowing(page, '.history-window'), `${locale} text must fit`).toEqual([]);
      boxes.push({
        window: await box(page, '.history-window'),
        list: await box(page, '.history-list'),
        actions: await box(page, '.history-window .dialog-actions'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['window', 'list', 'actions'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`«Восстановить из копии» keeps its frame in RU and EN @${deviceScaleFactor}x (10 §3.5)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    const name = 'Очень длинное название пространства для проверки обрезки';
    for (const [locale, restore] of [
      ['ru-RU', 'Восстановить из копии…'],
      ['en-US', 'Restore from a backup…'],
    ] as const) {
      const context = await browser.newContext({
        viewport: { width: 800, height: 500 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await withBackups(page, name, restore);
      await cardAction(page, name, restore, true);
      // The longest rows: a day's copy and the store as it was before the restore.
      await expect(page.locator('.restore-list [role="option"]')).toHaveCount(2);
      expect(await overflowing(page, '.restore-dialog'), `${locale} text must fit`).toEqual([]);
      boxes.push({
        window: await box(page, '.restore-dialog'),
        list: await box(page, '.restore-list'),
        actions: await box(page, '.restore-dialog .dialog-actions'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['window', 'list', 'actions'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

/** The longest place a layout test chooses: a share's deep folder. */
const PLACE = '/Volumes/Резервные копии на сетевом диске/Gexogon/Каждый день';

for (const deviceScaleFactor of [1, 2]) {
  test(`the second place's question and its «Настройки» keep their frame in RU and EN @${deviceScaleFactor}x (10 §3.5)`, async ({
    browser,
  }) => {
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 800, height: 500 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto(`/?plain&secondPlace&pick=${encodeURIComponent(PLACE)}`);
      await expect(page.locator('#second-ask-title')).toBeVisible();
      expect(await overflowing(page, '.update-dialog'), `${locale} text must fit`).toEqual([]);
      const ask = {
        window: await box(page, '.update-dialog'),
        actions: await box(page, '.update-dialog .dialog-actions'),
      };
      await page.keyboard.press('Enter');
      await expect(page.locator('#second-ask-title')).toHaveCount(0);
      await page.locator('.tabbar-settings').click();
      await expect(page.locator('.settings-place')).toHaveText(PLACE);
      expect(await overflowing(page, '.settings'), `${locale} settings must fit`).toEqual([]);
      boxes.push({
        ...ask,
        settings: await box(page, '.settings'),
        copies: await box(page, '.settings-copies .ins-fields'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['window', 'actions', 'settings', 'copies'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`a failed window's screen keeps its frame in RU and EN @${deviceScaleFactor}x (NFR-80)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    const name = 'Нода с очень длинным именем, которое не влезет в заголовок окна';
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 800, height: 500 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Сбои');
      await createNode(page, 420, 300, name);
      await select(page, name);
      await page.evaluate(() => window.__strataWs?.faultWindow('note'));
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Enter');
      const failed = page.locator('.window-failed');
      await expect(failed).toBeVisible();
      // It takes the focus the window would have had: `Enter` closes it.
      await expect(failed.locator('.dialog-actions .is-default')).toBeFocused();
      expect(await overflowing(page, '.window-failed'), `${locale} text must fit`).toEqual([]);
      boxes.push({
        window: await box(page, '.window-failed'),
        text: await box(page, '.window-failed-text'),
        actions: await box(page, '.window-failed .dialog-actions'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['window', 'text', 'actions'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`a content window's title and the dock keep their boxes in RU and EN @${deviceScaleFactor}x (06 §2.2)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Окна');
      await createNode(page, 420, 300, 'Черновик с длинным именем, которое не влезет в заголовок');
      await select(page, 'Черновик с длинным именем, которое не влезет в заголовок');
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Control+Enter');
      const win = page.locator('.note-window');
      await expect(win).toHaveAttribute('data-mode', 'pinned');
      await expect(win.locator('.window-tool')).toHaveCount(3);
      expect(await overflowing(page, '.note-window .window-title'), `${locale} title`).toEqual([]);
      const parts = async () => ({
        window: await box(page, '.note-window'),
        plate: await box(page, '.note-window .window-title'),
        tools: await box(page, '.note-window .window-tools'),
        name: await box(page, '.note-window h2'),
      });
      const active = await parts();
      // Esc: the keys on the canvas, the plate inactive (07 §8.1) — the
      // 50 % pattern, the text muted — and nothing moves.
      await page.keyboard.press('Escape');
      await expect(page.locator('.proto-canvas canvas').first()).toBeFocused();
      await expect
        .poll(() =>
          page
            .locator('.note-window .window-title')
            .evaluate((el) => getComputedStyle(el).backgroundImage),
        )
        .toContain('conic-gradient');
      expect(await overflowing(page, '.note-window .window-title'), `${locale} title`).toEqual([]);
      const inactive = await parts();
      for (const part of ['window', 'plate', 'tools', 'name'] as const) {
        for (const k of ['x', 'y', 'width', 'height'] as const) {
          expect(Math.abs(inactive[part][k] - active[part][k]), `${part} ${k}`).toBeLessThanOrEqual(
            0.5,
          );
        }
      }
      boxes.push(active);
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['window', 'plate', 'tools', 'name'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`▾, the canonical path and the typed path keep their boxes in RU and EN @${deviceScaleFactor}x (09 §4.3)`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Пути');
      await twoWays(page);
      await enter(page, 'Игра');
      const path = page.locator('.ws-path');
      await expect(path.locator('.ws-path-canonical')).toBeVisible();
      expect(await overflowing(page, '.ws-path'), `${locale} the path must fit`).toEqual([]);
      const bar = await box(page, '.ws-path-box');
      const canonical = await box(page, '.ws-path-canonical');
      // ▾ after the root, over the path.
      await path.locator('.ws-path-root + li .ws-path-more').click();
      const menu = page.locator('.path-menu');
      await expect(menu.locator('.tab-menu-row')).toHaveCount(2);
      expect(await overflowing(page, '.path-menu'), `${locale} ▾ must fit`).toEqual([]);
      const list = await box(page, '.path-menu');
      expect(list.y + list.height).toBeLessThanOrEqual(bar.y);
      expect(list.width).toBeLessThanOrEqual((await chWidth(page, 40)) + 2);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(path.locator('.ws-path-root + li .ws-path-more')).toBeFocused();
      // The field with a segment that names nothing and the name offered.
      await path.locator('[aria-current="location"]').click();
      await page.keyboard.type('/Проекты/Игры');
      await page.keyboard.press('Enter');
      await expect(path.locator('.ws-path-input')).toHaveAttribute('aria-invalid', 'true');
      await expect(page.locator('.path-answer .tab-menu-row')).toHaveCount(1);
      expect(await overflowing(page, '.ws-path'), `${locale} the field must fit`).toEqual([]);
      boxes.push({
        bar,
        canonical,
        list,
        field: await box(page, '.ws-path-input'),
        answer: await box(page, '.path-answer'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['bar', 'canonical', 'list', 'field', 'answer'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const { viewport, deviceScaleFactor } of LAYOUTS.filter((l) => l.deviceScaleFactor !== 1.5)) {
  test(`the minimap keeps its size in RU and EN at ${viewport.width}×${viewport.height} @${deviceScaleFactor}x (06 §10.3)`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({ viewport, deviceScaleFactor, locale });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Карта');
      await createNode(page, 400, 300, 'Север');
      await createNode(page, 700, 450, 'Юг');
      // Nothing chosen: the panel, which follows the core, has closed.
      await expect(page.locator('.workspace')).toHaveAttribute('data-panel', 'closed');
      const map = page.locator('.canvas-minimap');
      await expect(map).toBeHidden();
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('KeyO');
      await expect(map).toBeVisible();
      const b = await box(page, '.canvas-minimap');
      // 200 × 150 px inside its frame, at the canvas's bottom right.
      expect(Math.round(b.width)).toBeGreaterThanOrEqual(200);
      expect(Math.round(b.height)).toBeGreaterThanOrEqual(150);
      const canvas = await box(page, '.proto-canvas');
      expect(b.x + b.width).toBeLessThanOrEqual(canvas.x + canvas.width);
      expect(b.y + b.height).toBeLessThanOrEqual(canvas.y + canvas.height);
      // With a node chosen the panel opens: the minimap keeps left of it.
      await select(page, 'Север');
      const panel = await box(page, '.ws-inspector');
      const beside = await box(page, '.canvas-minimap');
      expect(beside.x + beside.width).toBeLessThanOrEqual(panel.x);
      boxes.push({ alone: b, beside });
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('KeyO');
      await expect(map).toBeHidden();
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['alone', 'beside'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const { viewport, deviceScaleFactor } of LAYOUTS.filter((l) => l.deviceScaleFactor !== 1.5)) {
  test(`«Настройки» keep their size in RU and EN at ${viewport.width}×${viewport.height} @${deviceScaleFactor}x`, async ({
    browser,
  }) => {
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({ viewport, deviceScaleFactor, locale });
      const page = await context.newPage();
      await page.goto('/?plain');
      await expect(page.locator('.home-empty')).toBeVisible();
      await page.locator('.tabbar-settings').click();
      await expect(page.locator('.settings')).toBeVisible();
      expect(await overflowing(page, '.settings, .tabbar'), `${locale} text must fit`).toEqual([]);
      boxes.push({
        window: await box(page, '.settings'),
        page: await box(page, '.settings-page'),
        fields: await box(page, '.settings section:nth-of-type(2) .ins-fields'),
        gear: await box(page, '.tabbar-settings'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['window', 'page', 'fields', 'gear'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`a board's widgets keep their size in RU and EN @${deviceScaleFactor}x (ADR-0006 item 4)`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Виджеты');
      await page.mouse.move(460, 300);
      await page.keyboard.press('Tab');
      await page.keyboard.type(locale === 'ru-RU' ? 'доска' : 'board');
      const kind = page.locator('.tab-menu-label', { hasText: /^(Доска|Board)$/ });
      await page.locator('.tab-menu-row', { has: kind }).first().click();
      await page.keyboard.type('Идеи');
      await page.keyboard.press('Enter');
      await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
      await settled(page);
      await select(page, 'Идеи');
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Enter');
      const win = page.locator('.board-window');
      await expect(win.locator('.excalidraw')).toBeVisible({ timeout: 30_000 });
      await win.locator('.board-widget-add[data-widget="todo"]').click();
      await expect(win.locator('.board-widget[data-widget="todo"]')).toBeVisible();
      expect(await overflowing(page, '.board-window'), `${locale} the board must fit`).toEqual([]);
      boxes.push({
        tools: await box(page, '.board-window .board-tools'),
        add: await box(page, '.board-window .board-widget-add[data-widget="note"]'),
        todo: await box(page, '.board-window .board-widget[data-widget="todo"]'),
        first: await box(page, '.board-window .board-todo-first'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['tools', 'add', 'todo', 'first'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`«Добро пожаловать» keeps its size in RU and EN @${deviceScaleFactor}x (06 §17.2)`, async ({
    browser,
  }) => {
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      // A first start: nothing said yet, the welcome greets it.
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
        storageState: { cookies: [], origins: [] },
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      const welcome = page.locator('.welcome-window');
      await expect(welcome).toBeVisible();
      expect(await overflowing(page, '.welcome-window'), `${locale} the welcome must fit`).toEqual(
        [],
      );
      boxes.push({
        window: await box(page, '.welcome-window'),
        steps: await box(page, '.welcome-window .help-rows'),
        first: await box(page, '.welcome-window .help-row:first-child dt'),
        actions: await box(page, '.welcome-window .welcome-actions'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['window', 'steps', 'first', 'actions'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

test.describe('the welcome window', () => {
  // A first start in Russian: nothing said to the welcome yet.
  test.use({ locale: 'ru-RU', storageState: { cookies: [], origins: [] } });

  test('greets each start until told not to; «Все клавиши…», «Настройки» and its command reach it (06 §17.2)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    const welcome = page.locator('.welcome-window');
    await expect(welcome.locator('h1')).toHaveText('Добро пожаловать в Gexogon');
    // One window creates and finds: a row for the keys of each.
    const step = (name: string) =>
      welcome.locator('.help-row', { has: page.getByText(name, { exact: true }) }).locator('dd');
    await expect(welcome.locator('.help-row dt').first()).toHaveText('Создать ноду');
    await expect(step('Создать ноду')).toHaveText('Tab · двойной клик по пустому');
    await expect(step('Поиск')).toHaveText(/^(Ctrl|⌘)\+F · (Ctrl|⌘)\+O · (Ctrl|⌘)\+P$/);
    await expect(welcome.getByText('К ближайшей ноде', { exact: true })).toBeVisible();
    await expect(welcome.getByRole('button', { name: 'Начать' })).toBeFocused();
    // «Все клавиши…»: the whole table over it; Esc closes the table only.
    await welcome.getByRole('button', { name: 'Все клавиши…' }).click();
    const keys = page.locator('.help-window');
    await expect(keys.locator('h1')).toHaveText('Клавиши');
    await keys.press('Escape');
    await expect(keys).toHaveCount(0);
    await expect(welcome).toBeVisible();
    // «Начать» closes it; the next start greets again.
    await welcome.getByRole('button', { name: 'Начать' }).click();
    await expect(welcome).toHaveCount(0);
    await page.reload();
    await expect(welcome).toBeVisible();
    // «Показывать при запуске» off: the next start has none.
    const again = welcome.getByRole('checkbox', { name: 'Показывать при запуске' });
    await expect(again).toBeChecked();
    await again.uncheck();
    await welcome.press('Escape');
    await expect(welcome).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.home-new')).toBeVisible();
    await expect(welcome).toHaveCount(0);
    // «Настройки» → «Приветствие» keeps the answer and gives it back.
    await page.locator('.tabbar-settings').click();
    const row = page.getByRole('combobox', { name: 'Приветствие' });
    await expect(row).toHaveValue('hide');
    await row.selectOption('show');
    await page.reload();
    await expect(welcome).toBeVisible();
    await welcome.getByRole('button', { name: 'Начать' }).click();
    // In a workspace: its command opens it, and the canvas keeps no keys under it.
    await createWorkspace(page, 'Приветствие');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+p');
    await page.locator('.search-window input').fill('приветствие');
    await page.keyboard.press('Enter');
    await expect(welcome).toBeVisible();
    await expect(welcome.getByRole('button', { name: 'Начать' })).toBeFocused();
    // Tab goes round inside the window; the canvas keeps no keys under it.
    await page.keyboard.press('Tab');
    await expect(welcome.getByRole('button', { name: 'Закрыть' })).toBeFocused();
    await expect(page.locator('.tab-menu')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(welcome.getByRole('button', { name: 'Начать' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(welcome).toHaveCount(0);
  });
});

for (const deviceScaleFactor of [1, 2]) {
  test(`the readable mode keeps the windows whole and their size in RU and EN @${deviceScaleFactor}x (07 §11.4)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      // «Как в системе» by default: the system asks for more contrast.
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
        contrast: 'more',
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await expect(page.locator('html')).toHaveAttribute('data-readable', 'true');
      await page.locator('.tabbar-settings').click();
      await expect(page.locator('.settings')).toBeVisible();
      expect(await overflowing(page, '.settings, .tabbar'), `${locale} «Настройки»`).toEqual([]);
      const settings = await box(page, '.settings');
      const fields = await box(page, '.settings section:nth-of-type(2) .ins-fields');
      await page.locator('.tabbar-settings').click();
      await createWorkspace(page, 'Читаемость');
      await createNode(page, 460, 300, 'Карта');
      await select(page, 'Карта');
      await page.keyboard.press('KeyZ');
      await expect(page.locator('.icon-palette .icon-cell')).toHaveCount(200);
      await page.keyboard.type(locale === 'ru-RU' ? 'бриллиант' : 'flask');
      await expect(page.locator('.icon-palette .icon-cell').first()).toHaveClass(/is-current/);
      expect(await overflowing(page, '.icon-palette'), `${locale} «Иконка и размер»`).toEqual([]);
      const palette = await box(page, '.icon-palette');
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Shift+Slash');
      await expect(page.locator('.help-window')).toBeVisible();
      expect(await overflowing(page, '.help-window'), `${locale} «Клавиши»`).toEqual([]);
      const help = await box(page, '.help-window');
      boxes.push({ settings, fields, palette, help });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['settings', 'fields', 'palette', 'help'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const { viewport, deviceScaleFactor } of LAYOUTS.filter(
  (l) => l.deviceScaleFactor % 1 === 0,
)) {
  test(`the search window stands in the middle and keeps its frame, whatever it shows, in RU and EN at ${viewport.width}×${viewport.height} @${deviceScaleFactor}x (09 §3)`, async ({
    browser,
  }, info) => {
    test.setTimeout(120_000);
    type Frame = Awaited<ReturnType<typeof box>>;
    const sides: Record<string, Frame>[] = [];
    for (const [locale, folder] of [
      ['ru-RU', 'Папка'],
      ['en-US', 'Folder'],
    ] as const) {
      const context = await browser.newContext({ viewport, deviceScaleFactor, locale });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Поиск');
      await diveInto(page, folder, 'Уровни, локации и всё, что между ними');
      const mid = { x: viewport.width * 0.6, y: viewport.height * 0.5 };
      await createNode(page, mid.x, mid.y, 'Мельница за туманным лесом у самой реки');
      await settled(page);
      const win = page.locator('.search-window');
      const input = win.locator('input');
      const frames: Record<string, Frame> = {};
      /** The window in this state: its text whole, itself on the screen. */
      const seen = async (state: string) => {
        expect(await overflowing(page, '.search-window'), `${locale} ${state}`).toEqual([]);
        const b = await box(page, '.search-window');
        expect(b.y + b.height, `${locale} ${state}`).toBeLessThanOrEqual(viewport.height);
        frames[state] = b;
        await win.screenshot({ path: info.outputPath(`${locale}-${state}.png`) });
      };
      await page.keyboard.press('Control+f');
      await expect(input).toBeFocused();
      await seen('nodes');
      await input.fill('мельн');
      // The node, then the note one would make of the query.
      await expect(win.locator('.tab-menu-row')).toHaveCount(2);
      await expect(win.locator('.tab-menu-header')).toHaveCount(2);
      await seen('found');
      // `Ctrl+P` in the same window; «удалить» needs a node chosen: grey, with the reason.
      await page.keyboard.press('Control+p');
      await input.fill('');
      await expect(win.locator('.tab-menu-header').first()).toBeVisible();
      await seen('commands');
      await input.fill('удалить');
      await expect(win.locator('.tab-menu-row.is-unavailable').first()).toBeVisible();
      await seen('grey');
      await input.fill('/');
      await expect(win.locator('.tab-menu-row')).toHaveCount(1);
      await seen('path');
      await input.press('Escape');
      await expect(win).toHaveCount(0);
      await page.mouse.move(mid.x, mid.y);
      await page.keyboard.press('Tab');
      await expect(win.locator('.tab-menu-row')).toHaveCount(7);
      await seen('create');
      // The note just made stays chosen: the line says a wire goes from it, the
      // row of another node that `Enter` ties it (06 §5.3).
      await input.fill('Звук');
      await input.press('Enter');
      await expect(win).toHaveCount(0);
      await page.keyboard.press('Tab');
      await input.fill('мельн');
      await expect(win.locator('.tab-menu-row')).toHaveCount(2);
      await input.press('ArrowDown');
      await expect(win.locator('.tab-menu-target')).toBeVisible();
      await expect(win.locator('.tab-menu-row.is-current button')).toHaveCount(2);
      await seen('wire');
      await input.press('Escape');
      // On the star map the same window (08 §6.1).
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('KeyM');
      await expect(page.locator('.workspace')).toHaveAttribute('data-view', '3d', {
        timeout: 30_000,
      });
      await page.keyboard.press('Control+f');
      await input.fill('мельнциа');
      await expect(win.locator('.tab-menu-row')).toHaveCount(1);
      await seen('map');
      await input.fill('ъъъъъъ');
      await expect(win.locator('.tab-menu-empty')).toBeVisible();
      await seen('nothing');
      sides.push(frames);
      await context.close();
    }
    const [ru, en] = sides as [Record<string, Frame>, Record<string, Frame>];
    const first = ru.nodes as Frame;
    expect(Math.abs(first.x + first.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(1);
    for (const [state, a] of Object.entries(ru)) {
      const b = en[state] as Frame;
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(
          Math.abs(b[k] - a[k]),
          `${state} ${k}: RU ${a[k]} vs EN ${b[k]}`,
        ).toBeLessThanOrEqual(0.5);
      }
      // Only its foot moves: the field stays where one types.
      for (const k of ['x', 'y', 'width'] as const) {
        expect(Math.abs(a[k] - first[k]), `${state} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`the list behind «↗N» keeps its size in RU and EN @${deviceScaleFactor}x (06 §14)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Связи');
      const idea = await linkedAway(page, ELEVEN);
      await openExternal(page, idea, 12);
      const list = page.locator('.ext-list');
      await expect(list.locator('.ext-origin').first()).not.toHaveText('');
      expect(await overflowing(page, '.ext-list'), `${locale} the list must fit`).toEqual([]);
      const footer = await box(page, '.ext-list .ext-footer');
      // Past ten nodes «Показать все здесь» asks first, in the same footer.
      await list.locator('.ext-footer button').click();
      await expect(list.locator('.ext-ask')).toBeVisible();
      expect(await overflowing(page, '.ext-list'), `${locale} the question must fit`).toEqual([]);
      const asking = await box(page, '.ext-list .ext-footer');
      await expect(page.locator('.ws-inspector')).toBeVisible();
      const panel = await box(page, '.ws-inspector');
      const shown = await box(page, '.ext-list');
      expect(shown.x + shown.width, 'left of the panel').toBeLessThanOrEqual(panel.x);
      boxes.push({
        list: await box(page, '.ext-list'),
        row: await box(page, '.ext-list .tab-menu-row:first-child'),
        path: await box(page, '.ext-list .tab-menu-row:first-child .ext-path'),
        origin: await box(page, '.ext-list .tab-menu-row:first-child .ext-origin'),
        footer,
        asking,
      });
      await page.keyboard.press('Escape');
      await expect(list).toHaveCount(0);
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['list', 'row', 'path', 'origin', 'footer', 'asking'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`two canvases keep their frames in RU and EN @${deviceScaleFactor}x (06 §10.4, ADR-0015)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const [locale, folder] of [
      ['ru-RU', 'Папка'],
      ['en-US', 'Folder'],
    ] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Два холста');
      await diveInto(page, folder, 'Уровни, локации и всё, что между ними, до самого конца пути');
      await settled(page);
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Control+Backslash');
      await expect(page.locator('.workspace')).toHaveAttribute('data-active', 'second');
      // The active canvas's path in its corner, the other's way in words under its own.
      await expect(page.locator('.ws-path[data-pane="second"]')).toBeVisible();
      await expect(page.locator('.ws-path-beside[data-pane="first"]')).toBeVisible();
      expect(
        await overflowing(page, '.ws-path, .ws-path-beside'),
        `${locale} the paths must fit`,
      ).toEqual([]);
      boxes.push({
        first: await box(page, '.proto-canvas[data-pane="first"]'),
        second: await box(page, '.proto-canvas[data-pane="second"]'),
        bar: await box(page, '.ws-split'),
        path: await box(page, '.ws-path[data-pane="second"]'),
        beside: await box(page, '.ws-path-beside'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['first', 'second', 'bar', 'path', 'beside'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
    // Halves: the boundary between them, the beside label inside the first.
    expect(Math.abs(ru.first.width - ru.second.width)).toBeLessThanOrEqual(1);
    expect(ru.beside.x + ru.beside.width).toBeLessThanOrEqual(ru.first.x + ru.first.width);
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`the icon palette keeps its size in RU and EN @${deviceScaleFactor}x (07 §6.3)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Иконки');
      await createNode(page, 460, 300, 'Карта');
      // One's own icon in the workspace: the groups «Свои» and «Пресеты» have their names.
      await giveOwnIcon(page, await idOf(page, 'Карта'), await discPng(page));
      await select(page, 'Карта');
      await page.keyboard.press('KeyZ');
      const palette = page.locator('.icon-palette');
      await expect(palette.locator('.icon-cell')).toHaveCount(201);
      await expect(palette.locator('.icon-group-name')).toHaveCount(2);
      expect(await overflowing(page, '.icon-palette'), `${locale} the groups must fit`).toEqual([]);
      const groups = {
        ownGroup: await box(page, '.icon-palette .icon-group:first-child .icon-group-name'),
        presetGroup: await box(page, '.icon-palette .icon-group:last-child .icon-group-name'),
        firstPreset: await box(page, '.icon-palette .icon-group:last-child .icon-cell:first-child'),
      };
      // The longest name under the keys: «Кольцо с бриллиантом» / «Round-bottom flask».
      await page.keyboard.type(locale === 'ru-RU' ? 'бриллиант' : 'flask');
      await expect(palette.locator('.icon-cell').first()).toHaveClass(/is-current/);
      expect(await overflowing(page, '.icon-palette'), `${locale} the palette must fit`).toEqual(
        [],
      );
      boxes.push({
        palette: await box(page, '.icon-palette'),
        cell: await box(page, '.icon-palette .icon-cells > .icon-cell:first-child'),
        footer: await box(page, '.icon-palette .icon-palette-footer'),
        kind: await box(page, '.icon-palette .icon-palette-top button:not(.icon-own)'),
        own: await box(page, '.icon-palette .icon-own'),
        auto: await box(page, '.icon-palette .icon-size-choice.is-auto'),
        xl: await box(page, '.icon-palette .icon-size-choice:last-child'),
        ...groups,
      });
      await page.keyboard.press('Escape');
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of [
      'palette',
      'cell',
      'footer',
      'kind',
      'own',
      'auto',
      'xl',
      'ownGroup',
      'presetGroup',
      'firstPreset',
    ] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });

  test(`«Своя иконка» keeps its size in RU and EN @${deviceScaleFactor}x (07 §6.4–6.5)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Иконки');
      await createNode(page, 460, 300, 'Карта');
      await select(page, 'Карта');
      const png = await page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 64;
        c.height = 48;
        const g = c.getContext('2d') as CanvasRenderingContext2D;
        g.fillStyle = '#f0f0f0';
        g.fillRect(0, 0, 64, 48);
        g.fillStyle = '#303030';
        g.fillRect(16, 8, 32, 32);
        return c.toDataURL('image/png').split(',')[1] ?? '';
      });
      await page.keyboard.press('KeyZ');
      const chooser = page.waitForEvent('filechooser');
      await page.locator('.icon-palette .icon-own').click();
      await (await chooser).setFiles({
        name: 'a-picture-with-a-rather-long-name-of-its-own.png',
        mimeType: 'image/png',
        buffer: Buffer.from(png, 'base64'),
      });
      const dialog = page.locator('.own-icon-dialog');
      await expect(dialog).toBeVisible();
      // The longest mode by hand: «Силуэт» / «Silhouette»; the longest background,
      // «Только прозрачное» / «Transparent only»; the eraser on.
      await dialog.locator('.own-mode[data-mode="silhouette"]').click();
      await dialog.locator('.own-mode[data-background="alpha"]').click();
      await dialog.locator('.own-eraser').click();
      await expect(dialog.locator('.own-eraser')).toHaveAttribute('aria-pressed', 'true');
      expect(await overflowing(page, '.own-icon-dialog'), `${locale} the dialog must fit`).toEqual(
        [],
      );
      boxes.push({
        dialog: await box(page, '.own-icon-dialog'),
        previews: await box(page, '.own-icon-dialog .own-previews'),
        original: await box(page, '.own-icon-dialog .own-original'),
        modes: await box(page, '.own-icon-dialog .own-modes:not(.own-backgrounds)'),
        first: await box(page, '.own-icon-dialog .own-mode[data-mode="engraving"]'),
        last: await box(page, '.own-icon-dialog .own-mode[data-mode="as-is"]'),
        slider: await box(page, '.own-icon-dialog .own-threshold'),
        backgrounds: await box(page, '.own-icon-dialog .own-backgrounds'),
        alpha: await box(page, '.own-icon-dialog .own-mode[data-background="alpha"]'),
        eraser: await box(page, '.own-icon-dialog .own-eraser'),
        actions: await box(page, '.own-icon-dialog .own-actions'),
      });
      await page.keyboard.press('Escape');
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of [
      'dialog',
      'previews',
      'original',
      'modes',
      'first',
      'last',
      'slider',
      'backgrounds',
      'alpha',
      'eraser',
      'actions',
    ] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });

  test(`the colour palette keeps its size in RU and EN @${deviceScaleFactor}x (06 §2.1)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Цвета');
      await createNode(page, 460, 300, 'Карта');
      await select(page, 'Карта');
      await page.keyboard.press('KeyC');
      const palette = page.locator('.color-palette');
      await expect(palette.locator('.color-cell')).toHaveCount(9);
      expect(await overflowing(page, '.color-palette'), `${locale} the palette must fit`).toEqual(
        [],
      );
      boxes.push({
        palette: await box(page, '.color-palette'),
        header: await box(page, '.color-palette .tab-menu-header'),
        none: await box(page, '.color-palette .color-cell.is-none'),
        last: await box(page, '.color-palette .color-cell:last-child'),
      });
      await page.keyboard.press('Escape');
      await expect(palette).toHaveCount(0);
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    // The glyph-free cells are squares; RU and EN draw the same boxes.
    expect(ru.none.width).toBe(ru.none.height);
    for (const part of ['palette', 'header', 'none', 'last'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });

  test(`the info card keeps its size in RU and EN @${deviceScaleFactor}x (06 §4.4)`, async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const boxes = [];
    const main = 'Сценарий финальной битвы с боссом';
    // Seven neighbours of long names (B1): one input, six outputs — the count
    // rides the label, every name in the value (☑ Q-08-18).
    const before = 'Раскадровка второго акта перед битвой';
    const after = [
      'Музыкальная тема финального сражения',
      'Анимации удара, уклонения и блока',
      'Звуковые эффекты тронного зала',
      'Освещение арены в третьей фазе',
      'Диалоги перед боем с боссом',
      'Плейтест боссфайта на сложности «Кошмар»',
    ];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Справка');
      await createNode(page, 460, 300, main);
      await createNode(page, 160, 300, before);
      for (const [i, name] of after.entries()) await createNode(page, 900, 120 + i * 90, name);
      await connect(page, before, main);
      for (const name of after) await connect(page, main, name);
      await expect.poll(async () => (await graphNow(page)).edges.length).toBe(7);
      const p = await at(page, main);
      await page.mouse.move(p.x, p.y);
      await page.keyboard.press('Shift+KeyI');
      const card = page.locator('.ws-info-card');
      // No «+N» plate: the count rides the label, every name in the value
      // with the full list in its tooltip (08 §6.2, ☑ Q-08-18).
      await expect(card.locator('.map-card-rest')).toHaveCount(0);
      await expect(card.locator('.map-card-label').last()).toHaveText(
        locale === 'ru-RU' ? 'Выходы · 6' : 'Outputs · 6',
      );
      await expect(card.locator('.map-card-value').last()).toHaveAttribute(
        'title',
        [...after].sort().join(', '),
      );
      expect(await overflowing(page, '.ws-info-card'), `${locale} the card must fit`).toEqual([]);
      boxes.push({
        card: await box(page, '.ws-info-card'),
        title: await box(page, '.ws-info-card .map-card-title'),
        label: await box(page, '.ws-info-card .map-card-label:first-of-type'),
        value: await box(page, '.ws-info-card .map-card-value:last-of-type'),
      });
      await card.locator('.window-close').click();
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['card', 'title', 'label', 'value'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });

  test(`«Клавиши» keep their size in RU and EN @${deviceScaleFactor}x (06 §17)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Клавиши');
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Shift+Slash');
      const help = page.locator('.help-window');
      await expect(help).toBeVisible();
      await expect(help.locator('.help-group')).toHaveCount(8);
      expect(await overflowing(page, '.help-window'), `${locale} the keys must fit`).toEqual([]);
      boxes.push({
        window: await box(page, '.help-window'),
        heading: await box(page, '.help-window .help-group:first-child .ins-heading'),
        what: await box(page, '.help-window .help-group:first-child .help-row:first-child dt'),
        keys: await box(page, '.help-window .help-group:first-child .help-row:first-child dd'),
      });
      await page.keyboard.press('Escape');
      await expect(help).toHaveCount(0);
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['window', 'heading', 'what', 'keys'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });

  test(`«Где размещена» and «Удалить везде?» keep their size in RU and EN @${deviceScaleFactor}x (06 §12.2–12.3)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Появления');
      await appearing(page);
      // A wire from it: the dialog says it hides with the node (06 §12.3).
      // Made on the canvas, not under the panel: the camera stays where it is.
      await select(page, 'Референсы');
      await createNode(page, 700, 640, 'Сценарий');
      await select(page, 'Референсы');
      const places = page.locator('.ws-inspector .ins-places');
      await expect(places.locator('li')).toHaveCount(2);
      // Chosen again after a name typed: no window opened, the text is in the panel.
      await expect(page.locator('.note-window')).toHaveCount(0);
      expect(await overflowing(page, '.ws-inspector'), `${locale} the panel must fit`).toEqual([]);
      const section = await box(page, '.ws-inspector .ins-places');
      const row = await box(page, '.ws-inspector .ins-places li:last-child');
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Shift+Delete');
      const dialog = page.locator('.delete-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('.delete-wires')).toHaveText(
        locale === 'ru-RU'
          ? '1 нить скроется до возврата из корзины'
          : '1 wire hides until restored from the trash',
      );
      expect(await overflowing(page, '.delete-dialog'), `${locale} the dialog must fit`).toEqual(
        [],
      );
      boxes.push({
        section,
        row,
        dialog: await box(page, '.delete-dialog'),
        list: await box(page, '.delete-dialog .delete-list'),
      });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['section', 'row', 'dialog', 'list'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`the moves' menu, «⊘ Нода уже здесь» and «⊘» in «Ноды» fit in RU and EN @${deviceScaleFactor}x (06 §12.1)`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Перенос');
      await makeFolder(page, 'Архив', 520, 320);
      await createNode(page, 760, 480, 'Эскиз');
      // The node's menu with a copy waiting: cut, copy, duplicate, paste, as an appearance, wrap,
      // icon, colour; its path and a [[link]] to the clipboard (09 §4.6).
      await select(page, 'Эскиз');
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Control+c');
      const sketch = await at(page, 'Эскиз');
      await page.mouse.click(sketch.x, sketch.y, { button: 'right' });
      const menu = page.locator('.context-menu');
      await expect(menu.locator('.context-menu-row')).toHaveCount(16);
      expect(await overflowing(page, '.context-menu'), `${locale} the menu must fit`).toEqual([]);
      expect((await box(page, '.context-menu')).width).toBeLessThanOrEqual(
        (await chWidth(page, 40)) + 2,
      );
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      // An appearance dragged away from any folder: «⊘ Нода уже здесь» by the cursor.
      const mods = ['Alt', 'ControlOrMeta', 'Shift'];
      for (const m of mods) await page.keyboard.down(m);
      await page.mouse.move(sketch.x, sketch.y);
      await page.mouse.down();
      await page.mouse.move(sketch.x + 60, sketch.y + 40, { steps: 6 });
      const note = page.locator('.ws-cursor-note');
      await expect(note).toBeVisible();
      // The note follows the pointer a frame behind (WebKit coalesces the
      // moves): measured once it stands where the cursor was let rest.
      await expect
        .poll(() =>
          note.evaluate(
            (el, at) => {
              const s = (el as HTMLElement).style;
              return Math.max(
                Math.abs(Number.parseFloat(s.left) - at.x),
                Math.abs(Number.parseFloat(s.top) - at.y),
              );
            },
            { x: sketch.x + 60, y: sketch.y + 40 },
          ),
        )
        .toBeLessThanOrEqual(1);
      expect(await overflowing(page, '.ws-cursor-note'), `${locale} the note must fit`).toEqual([]);
      const glyph = await box(page, '.ws-cursor-note .kind-icon');
      const shown = await box(page, '.ws-cursor-note');
      await page.mouse.up();
      for (const m of [...mods].reverse()) await page.keyboard.up(m);
      await expect(note).toHaveCount(0);
      // «Архив» dragged onto itself in «Ноды»: «⊘» on its row, the drop moves nothing.
      const row = page.locator('.layer-row', { hasText: 'Архив' });
      const name = await box(page, '.layer-row:has-text("Архив") .layer-name');
      await page.mouse.move(name.x + 20, name.y + name.height / 2);
      await page.mouse.down();
      await page.mouse.move(name.x + 60, name.y + name.height / 2, { steps: 4 });
      await expect(row).toHaveClass(/is-refused/);
      boxes.push({
        glyph,
        note: { ...shown, width: 0 },
        row: await box(page, '.layer-row.is-refused'),
        forbid: await box(page, '.layer-row.is-refused .layer-forbid .kind-icon'),
      });
      await page.mouse.up();
      await expect(row).not.toHaveClass(/is-refused/);
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    // The glyphs are 16u in both languages; the note grows only to the right.
    expect(ru.glyph.width).toBe(ru.glyph.height);
    for (const part of ['glyph', 'note', 'row', 'forbid'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`an asset's viewer keeps its size in RU and EN @${deviceScaleFactor}x (06 §13.4)`, async ({
    browser,
  }) => {
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Звук');
      await dropMade(page, 'wav', 'Запись с очень длинным именем для проверки окна просмотра');
      await expect.poll(async () => (await graphNow(page)).names).toHaveLength(1);
      await settled(page);
      // The window opens on the side with room: the panel must be there first.
      await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText(/^Запись/);
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Enter');
      await expect(page.locator('.asset-window audio')).toBeVisible();
      expect(await overflowing(page, '.asset-window'), `${locale} text must fit`).toEqual([]);
      boxes.push({
        window: await box(page, '.asset-window'),
        body: await box(page, '.asset-body'),
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['window', 'body'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`«Фон» keeps its size in RU and EN and in both scopes @${deviceScaleFactor}x (07 §7.4, ☑ B5)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Фоны');
      // In a folder: the row of scopes on top (☑ B5).
      await makeFolder(page, 'Папка', 640, 400);
      await enter(page, 'Папка');
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Control+p');
      await page.locator('.search-window input').fill('background');
      await page.keyboard.press('Enter');
      const palette = page.locator('.bg-palette');
      await expect(palette).toBeVisible();
      await expect(palette.locator('.bg-scope label')).toHaveCount(2);
      expect(await overflowing(page, '.bg-palette'), `${locale} «Фон» must fit`).toEqual([]);
      const whole = await box(page, '.bg-palette');
      // The folder's own scope adds «Как у пространства»: the frame stays.
      await palette.locator('.bg-scope label').first().click();
      await expect(palette.locator('.bg-cell')).toHaveCount(6);
      expect(await overflowing(page, '.bg-palette'), `${locale} «Фон» must fit`).toEqual([]);
      const own = await box(page, '.bg-palette');
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(own[k] - whole[k]), `${locale} ${k} by the scope`).toBeLessThanOrEqual(0.5);
      }
      boxes.push({ palette: whole, scope: await box(page, '.bg-scope') });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['palette', 'scope'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

/**
 * The dots as drawn (07 §7.2, ☑ B4): the frame read back from WebGL with
 * them less the frame without, each dot's middle by its weight, in device
 * px. At `zoom` with the camera at `x`, `y` (world units), then panned by
 * `dx`, `dy` CSS px: how far the middles are off the grid, how unevenly
 * they are spaced in a row, how far a pan moved them from where it should.
 */
const dotsDrawn = (page: Page, zoom: number, x: number, y: number, dx: number, dy: number) =>
  page.evaluate(
    ({ zoom, x, y, dx, dy }) => {
      type Grid = { mesh: { visible: boolean }; uniforms: { uniforms: Record<string, unknown> } };
      const v = (window.__strataWs as WsHook).view as unknown as {
        app: {
          render(): void;
          screen: { width: number; height: number };
          renderer: { gl: WebGL2RenderingContext };
        };
        camera: { x: number; y: number; zoom: number };
        background: {
          dots: Grid;
          setDots(dots: number): void;
          follow(cam: unknown, w: number, h: number): void;
        };
        invalidate(): void;
      };
      const { app, camera: cam, background: bg } = v;
      const gl = app.renderer.gl;
      const W = gl.drawingBufferWidth;
      const H = gl.drawingBufferHeight;
      const sw = app.screen.width;
      const sh = app.screen.height;
      const sx = W / sw;
      const sy = H / sh;
      // «Яркие»: a dot's weight well above the frame's 8-bit steps.
      bg.setDots(0.8);
      const frame = () => {
        bg.follow(cam, sw, sh);
        app.render();
        const px = new Uint8Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px;
      };
      type Dot = { X: number; Y: number; w: number; cx: number; cy: number };
      const shot = () => {
        const a = frame();
        bg.dots.mesh.visible = false;
        const b = frame();
        bg.dots.mesh.visible = true;
        const u = bg.dots.uniforms.uniforms;
        const pitch = u.dotPitch as number;
        const [ox, oy] = Array.from(u.dotOrigin as Float32Array) as [number, number];
        const side = u.dotSide as number;
        // Green, the rows from the top.
        const at = (i: number, j: number) => {
          const k = ((H - 1 - j) * W + i) * 4 + 1;
          return Math.max(0, (a[k] as number) - (b[k] as number));
        };
        const R = Math.ceil(side / 2) + 2;
        const dots: Dot[] = [];
        for (let m = Math.ceil(-oy / pitch); ; m++) {
          const Y = (oy + m * pitch) * sy;
          if (Y > H - R - 2) break;
          if (Y < R + 1) continue;
          for (let n = Math.ceil(-ox / pitch); ; n++) {
            const X = (ox + n * pitch) * sx;
            if (X > W - R - 2) break;
            if (X < R + 1) continue;
            let w = 0;
            let mx = 0;
            let my = 0;
            for (let j = Math.floor(Y - R); j <= Math.ceil(Y + R); j++) {
              for (let i = Math.floor(X - R); i <= Math.ceil(X + R); i++) {
                const d = at(i, j);
                w += d;
                mx += d * (i + 0.5);
                my += d * (j + 0.5);
              }
            }
            if (w > 0) dots.push({ X, Y, w, cx: mx / w, cy: my / w });
          }
        }
        // The faint level between the clear points is left out.
        const top = Math.max(...dots.map((d) => d.w));
        return { pitch: pitch * sx, dots: dots.filter((d) => d.w > 0.3 * top) };
      };
      cam.zoom = zoom;
      cam.x = x;
      cam.y = y;
      const still = shot();
      cam.x = x + dx / zoom;
      cam.y = y + dy / zoom;
      const moved = shot();
      v.invalidate();
      let off = 0;
      for (const d of still.dots) off = Math.max(off, Math.abs(d.cx - d.X), Math.abs(d.cy - d.Y));
      let gap = 0;
      const rows = new Map<number, Dot[]>();
      for (const d of still.dots) {
        const k = Math.round(d.Y * 8);
        rows.set(k, [...(rows.get(k) ?? []), d]);
      }
      for (const row of rows.values()) {
        row.sort((p, q) => p.X - q.X);
        for (let i = 1; i < row.length; i++) {
          const p = row[i - 1] as Dot;
          const q = row[i] as Dot;
          const steps = Math.round((q.X - p.X) / still.pitch);
          gap = Math.max(gap, Math.abs(q.cx - p.cx - steps * still.pitch));
        }
      }
      let jump = 0;
      let matched = 0;
      const ex = -dx * sx;
      const ey = -dy * sy;
      for (const d of still.dots) {
        const e = moved.dots.find(
          (q) => Math.abs(q.cx - (d.cx + ex)) < 1 && Math.abs(q.cy - (d.cy + ey)) < 1,
        );
        if (!e) continue;
        matched++;
        jump = Math.max(jump, Math.abs(e.cx - d.cx - ex), Math.abs(e.cy - d.cy - ey));
      }
      return { dots: still.dots.length, matched, pitch: still.pitch, off, gap, jump };
    },
    { zoom, x, y, dx, dy },
  );

for (const deviceScaleFactor of [1, 1.25, 1.5, 2]) {
  test(`the dots stand evenly at a fractional step and pan without a jump @${deviceScaleFactor}x (07 §7.2, ☑ B4)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor,
    });
    const page = await context.newPage();
    // The full Scene: the dots are drawn.
    await page.goto('/');
    await createWorkspace(page, 'Ровные точки');
    for (const zoom of [0.83, 1.37]) {
      // Far from the world's origin, a pan of fractions of a pixel.
      const r = await dotsDrawn(page, zoom, 12345.678, -9876.543, 0.37, 0.21);
      console.log(`dots @${deviceScaleFactor}x, zoom ${zoom}: ${JSON.stringify(r)}`);
      expect(r.dots, `zoom ${zoom}: dots measured`).toBeGreaterThan(100);
      expect(r.matched, `zoom ${zoom}: dots found after the pan`).toBeGreaterThan(r.dots * 0.9);
      // Each dot's middle on its point of the grid, the step even, a pan
      // moving every dot by the pan: no pixel snapped to.
      expect(r.off, `zoom ${zoom}: off the grid, device px`).toBeLessThan(0.15);
      expect(r.gap, `zoom ${zoom}: the step uneven by, device px`).toBeLessThan(0.25);
      expect(r.jump, `zoom ${zoom}: a pan off by, device px`).toBeLessThan(0.15);
    }
    await context.close();
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`the updates' question and offer keep their size in RU and EN @${deviceScaleFactor}x (NFR-89, NFR-94)`, async ({
    browser,
  }) => {
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      // A build with a channel and a newer version on it; nothing answered yet.
      await page.goto('/?updates&update=9.9.9');
      const dialog = page.locator('.update-dialog');
      await expect(dialog).toBeVisible();
      expect(await overflowing(page, '.update-dialog'), `${locale} the question must fit`).toEqual(
        [],
      );
      const ask = await box(page, '.update-dialog');
      await dialog.locator('.dialog-actions button').last().click();
      await expect(dialog.locator('h2')).toHaveText(/9\.9\.9/);
      expect(await overflowing(page, '.update-dialog'), `${locale} the offer must fit`).toEqual([]);
      boxes.push({ ask, offer: await box(page, '.update-dialog') });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['ask', 'offer'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test(`the trash's row and «Очистить корзину?» keep their size in RU and EN @${deviceScaleFactor}x (06 §12.4)`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await page.goto('/?plain');
      await createWorkspace(page, 'Корзина');
      await createNode(page, 500, 300, 'Черновик');
      await select(page, 'Черновик');
      await page.keyboard.press('Delete');
      await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '0');
      await expect(page.locator('.layers-foot')).toBeVisible();
      expect(await overflowing(page, '.layers-foot'), `${locale} the row must fit`).toEqual([]);
      const row = await box(page, '.layers-trash summary');
      const button = await box(page, '.layers-trash-empty');
      // One middle in a row (owner, 2026-10-24); the button's right edge on «Вернуть»'s.
      expect(Math.abs(button.y + button.height / 2 - (row.y + row.height / 2))).toBeLessThanOrEqual(
        0.5,
      );
      await page.locator('.layers-trash summary').click();
      const restore = await box(page, '.layers-trash li button');
      expect(Math.abs(button.x + button.width - (restore.x + restore.width))).toBeLessThanOrEqual(
        0.5,
      );
      // The restore button is a 24u icon button, as wide as «Очистить
      // корзину», and the row steps 32u like .layer-row (06 §12.4).
      expect(Math.abs(restore.width - button.width)).toBeLessThanOrEqual(0.5);
      const trashRow = await box(page, '.layers-trash li');
      expect(Math.abs(trashRow.height - 32)).toBeLessThanOrEqual(0.5);
      await page.locator('.layers-trash-empty').click();
      const dialog = page.locator('.empty-trash-dialog');
      await expect(dialog).toBeVisible();
      expect(
        await overflowing(page, '.empty-trash-dialog'),
        `${locale} the dialog must fit`,
      ).toEqual([]);
      boxes.push({
        foot: await box(page, '.layers-foot'),
        row,
        button,
        dialog: await box(page, '.empty-trash-dialog'),
        lines: await box(page, '#empty-trash-text'),
        actions: await box(page, '.empty-trash-dialog .dialog-actions'),
      });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['foot', 'row', 'button', 'dialog', 'lines', 'actions'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

test.describe('a workspace on the core', () => {
  test.use({ viewport: { width: 1280, height: 800 }, locale: 'ru-RU' });

  test('the path goes the way one came: the entry path, U, ▾, a typed path, «Скопировать путь» (05 §9.3, 09 §4.3–4.6)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Пути');
    await twoWays(page);
    const path = page.locator('.ws-path');
    const here = path.locator('[aria-current="location"]');
    // Into «Игра» through its appearance: the path is the way one came, the
    // shortcut by «Игра»; the canonical path grey under it, ⌂ by it.
    await enter(page, 'Игра');
    await expect(here).toContainText('Игра');
    await expect(path.getByRole('button', { name: 'Фильм', exact: true })).toBeVisible();
    await expect(here).toHaveAttribute('data-appearance', 'true');
    const canonical = path.locator('.ws-path-canonical');
    await expect(canonical).toHaveText('/Проекты/Игра');
    // The right button by «Игра»: «Также в: /Проекты», its other placement —
    // not «Фильм», the way one came; it goes there that way, and back.
    const alsoIn = (where: string) =>
      page.locator('.context-menu .context-menu-label', { hasText: `Также в: ${where}` });
    await here.click({ button: 'right' });
    await expect(alsoIn('/Фильм')).toHaveCount(0);
    await alsoIn('/Проекты').click();
    await expect(canonical).toHaveCount(0);
    await expect(path.getByRole('button', { name: 'Проекты', exact: true })).toBeVisible();
    await expect(here).not.toHaveAttribute('data-appearance', 'true');
    await here.click({ button: 'right' });
    await expect(alsoIn('/Проекты')).toHaveCount(0);
    await alsoIn('/Фильм').click();
    await expect(here).toHaveAttribute('data-appearance', 'true');
    await expect(canonical).toHaveText('/Проекты/Игра');
    // `U` goes back the way one came, not to the canonical «Проекты».
    await leave(page);
    await expect(here).toContainText('Фильм');
    await expect(canonical).toHaveCount(0);
    // ▾ after the root: the networks there, the recently visited first, the one
    // on the path marked; its triangle again closes it.
    const rootMore = path.getByRole('button', { name: 'Сети в «Пути»' });
    await rootMore.click();
    const menu = page.locator('.path-menu');
    await expect(menu.locator('.tab-menu-label')).toHaveText(['Фильм', 'Проекты']);
    await expect(menu.locator('.is-chosen')).toHaveText('Фильм');
    await rootMore.click();
    await expect(menu).toHaveCount(0);
    await rootMore.click();
    await expect(menu).toBeVisible();
    // Typing filters by the search engine's ranking; Enter goes there.
    await page.keyboard.type('проек');
    await expect(menu.locator('.tab-menu-label')).toHaveText(['Проекты']);
    await page.keyboard.press('Enter');
    await expect(here).toContainText('Проекты');
    await expect(menu).toHaveCount(0);
    // ▾ after the last: «Игра», lying here by its primary placement.
    await path.getByRole('button', { name: 'Сети в «Проекты»' }).click();
    await expect(menu.locator('.tab-menu-label')).toHaveText(['Игра']);
    await menu.locator('.tab-menu-row').first().click();
    await expect(here).toContainText('Игра');
    await expect(canonical).toHaveCount(0);
    // A click on the network one is in: the field, the canonical path chosen.
    await here.click();
    const field = path.locator('.ws-path-input');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('/Проекты/Игра');
    expect(
      await field.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd]),
    ).toEqual([0, '/Проекты/Игра'.length]);
    // Case and `ё` aside, by any placement (09 §4.2): through «Фильм».
    await page.keyboard.type('/фильм/ИГРА');
    await page.keyboard.press('Enter');
    await expect(field).toHaveCount(0);
    await expect(path.getByRole('button', { name: 'Фильм', exact: true })).toBeVisible();
    await expect(canonical).toHaveText('/Проекты/Игра');
    // A segment that names nothing: the dashed field, the segment chosen, the
    // nearest name offered; Enter takes it and goes.
    await here.click();
    await page.keyboard.type('/Проекты/Игры');
    await page.keyboard.press('Enter');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(
      await field.evaluate((el: HTMLInputElement) =>
        el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0),
      ),
    ).toBe('Игры');
    const answer = path.locator('.path-answer');
    await expect(answer.locator('.tab-menu-label').first()).toHaveText('Игра');
    await page.keyboard.press('Enter');
    await expect(field).toHaveCount(0);
    await expect(here).toContainText('Игра');
    await expect(canonical).toHaveCount(0);
    // `Esc` gives the path back.
    await here.click();
    await page.keyboard.type('/Фильм');
    await page.keyboard.press('Escape');
    await expect(field).toHaveCount(0);
    await expect(here).toContainText('Игра');
    // The right button: the canonical path to the clipboard, said by a toast;
    // «Скопировать путь захода» only where the way one came is another; the
    // other placement of «Игра» as «Также в».
    await here.click({ button: 'right' });
    const ctx = page.locator('.context-menu');
    await expect(ctx.locator('.context-menu-label')).toHaveText([
      'Скопировать путь',
      'Скопировать как [[ссылку]]',
      'Также в: /Фильм',
      'Ввести путь',
    ]);
    await ctx.getByText('Скопировать путь', { exact: true }).click();
    await expect(page.locator('.toast', { hasText: 'Скопировано: /Проекты/Игра' })).toBeVisible();
    // The command «Ввести путь» at the root, where the path is not shown.
    await path.getByRole('button', { name: 'Пути', exact: true }).click();
    await expect(path.locator('ol')).toHaveCount(0);
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+p');
    await page.keyboard.type('ввести путь');
    await expect(page.locator('.search-window .tab-menu-row.is-current')).toContainText(
      'Ввести путь',
    );
    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('/');
    await page.keyboard.type('Фильм/Игра');
    await page.keyboard.press('Enter');
    await expect(here).toContainText('Игра');
    await expect(path.getByRole('button', { name: 'Фильм', exact: true })).toBeVisible();
  });

  test('Ctrl+O takes a path: the core resolves it from the entry path, Tab completes, a path ending in / lists what lies there (09 §2.1, §4.4)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Пути');
    await twoWays(page);
    // In «Игра», come to through «Фильм».
    await enter(page, 'Игра');
    const goto = page.locator('.search-window');
    const input = goto.locator('input');
    const rows = goto.locator('.tab-menu-label');
    const here = page.locator('.ws-path [aria-current="location"]');
    await page.keyboard.press('Control+o');
    // `..` goes back the way one came: «Фильм», not the canonical «Проекты».
    await page.keyboard.type('..');
    await expect(rows).toHaveText(['Фильм']);
    // A path that ends with `/` lists what lies in its network, by name.
    await input.fill('/');
    await expect(rows).toHaveText(['Проекты', 'Фильм']);
    // Tab puts the row's name in, `/` after a network.
    await page.keyboard.press('Tab');
    await expect(input).toHaveValue('/Проекты/');
    await expect(rows).toHaveText(['Игра']);
    // A segment typed in part: the nearest names; Enter puts the name there,
    // the path is asked again and goes — «Игра» chosen in «Проекты».
    await page.keyboard.type('иг');
    await expect(rows).toHaveText(['Игра']);
    await page.keyboard.press('Enter');
    await expect(goto).toHaveCount(0);
    await expect(here).toContainText('Проекты');
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Игра');
    // A segment that names nothing and nothing near: said in the list.
    await page.keyboard.press('Control+o');
    await page.keyboard.type('/Проекты/Ъ');
    await expect(goto.locator('.tab-menu-empty')).toHaveText('Не найдено: «Ъ»');
    // Shift+Enter goes into a network, by the way the path went.
    await input.fill('/Фильм/Игра');
    await expect(rows).toHaveText(['Игра']);
    await page.keyboard.press('Shift+Enter');
    await expect(goto).toHaveCount(0);
    await expect(here).toContainText('Игра');
    await expect(
      page.locator('.ws-path').getByRole('button', { name: 'Фильм', exact: true }),
    ).toBeVisible();
  });

  test('F6 takes the focus through the areas of the screen, Shift+F6 back (06 §1.1, §17)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Области');
    await makeFolder(page, 'Архив', 420, 300);
    await enter(page, 'Архив');
    await createNode(page, 500, 360, 'Черновик');
    await select(page, 'Черновик');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(page.locator('.note-window .cm-content')).toBeFocused();
    const area = () =>
      page.evaluate(() => {
        const a = document.activeElement;
        if (a?.closest('.ws-layers')) return 'layers';
        if (a?.tagName === 'CANVAS') return 'canvas';
        if (a?.closest('.ws-path')) return 'path';
        if (a?.closest('.note-window')) return 'note';
        if (a?.closest('.ws-inspector')) return 'panel';
        return a?.tagName ?? 'none';
      });
    // In reading order: «Ноды», the canvas, the path, the window, the panel.
    for (const next of ['panel', 'layers', 'canvas', 'path', 'note']) {
      await page.keyboard.press('F6');
      expect(await area()).toBe(next);
    }
    await page.keyboard.press('Shift+F6');
    expect(await area()).toBe('path');
    // «Ноды» take it on the network one is in.
    await page.keyboard.press('Shift+F6');
    await page.keyboard.press('Shift+F6');
    await expect(page.locator('.layer-row.is-here .layer-name')).toBeFocused();
    // The command «Следующая область» does what F6 does.
    await page.keyboard.press('Control+p');
    await page.keyboard.type('следующая область');
    await expect(page.locator('.search-window .tab-menu-row.is-current')).toContainText(
      'Следующая область',
    );
    await page.keyboard.press('Enter');
    // `Enter` may be ahead of the engine: the window waits for its answer (09 §3.2).
    await expect.poll(area).toBe('path');
    // `Tab` on the path's button goes on through the Chrome: the Tab menu is
    // the canvas's key, not the button's (06 §1.1).
    const focused = () => page.evaluate(() => document.activeElement?.outerHTML ?? '');
    const before = await focused();
    await page.keyboard.press('Tab');
    await expect(page.locator('.tab-menu')).toHaveCount(0);
    expect(await focused()).not.toBe(before);
  });

  test('Enter on the row of the network on the canvas gives it the keys: no load, no step back (06 §1.1, 09 §6.1)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Здесь');
    await makeFolder(page, 'Архив', 420, 300);
    await enter(page, 'Архив');
    const ws = page.locator('.workspace');
    const back = page.getByRole('button', { name: 'Назад (Alt+←)' });
    const archive = await page.evaluate(() => window.__strataWs?.net());
    // The canvas's graph now: a load would make another.
    await page.evaluate(() => {
      (window as unknown as { graphBefore?: unknown }).graphBefore = window.__strataWs?.graph();
    });
    // Shift+F6 from the canvas: «Ноды», on the row of «Архив».
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Shift+F6');
    const row = page.locator('.layer-row.is-here .layer-name');
    await expect(row).toBeFocused();
    await expect(row).toContainText('Архив');
    // Enter: the keys to the canvas, still in «Архив», nothing loaded again.
    await page.keyboard.press('Enter');
    await expect(page.locator('.proto-canvas canvas').first()).toBeFocused();
    await expect(ws).toHaveAttribute('data-depth', '2');
    expect(await page.evaluate(() => window.__strataWs?.net())).toBe(archive);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { graphBefore?: unknown }).graphBefore ===
          window.__strataWs?.graph(),
      ),
    ).toBe(true);
    // The history is as before: Alt+← goes to the root, and no further.
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(ws).toHaveAttribute('data-depth', '1');
    await expect(back).toBeDisabled();
  });

  test('a content window docks right, goes over the canvas and back, stays through a dive (06 §2.2, §13.1)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Окна');
    await createNode(page, 420, 300, 'Черновик');
    // Left of where the dock reaches once widened.
    await makeFolder(page, 'Архив', 320, 520);
    const win = page.locator('.note-window');
    const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(1.5);
    // Ctrl+Enter: docked right, from the top to the bottom, left of the panel.
    await select(page, 'Черновик');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+Enter');
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await expect(win.locator('.cm-content')).toBeFocused();
    const screen = await box(page, '.workspace');
    let w = await box(page, '.note-window');
    const panel = await box(page, '.ws-inspector');
    near(w.x + w.width, panel.x);
    near(w.y, screen.y);
    near(w.y + w.height, screen.y + screen.height);
    // Nothing chosen, the panel closes: the dock takes the screen's right edge.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.locator('.workspace')).toHaveAttribute('data-panel', 'closed');
    w = await box(page, '.note-window');
    near(w.x + w.width, screen.x + screen.width);
    // Its edge dragged: wider, and the device keeps the width (05 §13); the
    // canvas keeps 320 px at least.
    const edge = await box(page, '.note-window .dock-edge');
    await page.mouse.move(edge.x + edge.width / 2, edge.y + 200);
    await page.mouse.down();
    await page.mouse.move(edge.x + edge.width / 2 - 100, edge.y + 200, { steps: 5 });
    await page.mouse.up();
    const wider = await box(page, '.note-window');
    near(wider.width, w.width + 100);
    near(wider.x + wider.width, screen.x + screen.width);
    await expect
      .poll(() => page.evaluate(() => Number(localStorage.getItem('strata.dock'))))
      .toBe(Math.round(wider.width));
    // The edge's arrows, 64 px a step with Shift, are the edge's: the canvas
    // does not pan with them (06 §1.1).
    const camera = () =>
      page.evaluate(() => {
        const c = window.__strataWs?.view.camera as unknown as { x: number; y: number };
        return { x: c.x, y: c.y };
      });
    const seen = await camera();
    await page.locator('.note-window .dock-edge').focus();
    await page.keyboard.press('Shift+ArrowLeft');
    near((await box(page, '.note-window')).width, wider.width + 64);
    expect(await camera()).toEqual(seen);
    await page.keyboard.press('Shift+ArrowRight');
    near((await box(page, '.note-window')).width, wider.width);
    // □: over the whole canvas, from «Ноды» to the edge; Esc — back docked.
    await win.getByRole('button', { name: 'На весь экран · Shift+Enter' }).click();
    await expect(win).toHaveAttribute('data-mode', 'full');
    w = await box(page, '.note-window');
    const layers = await box(page, '.ws-layers');
    near(w.x, layers.x + layers.width);
    near(w.x + w.width, screen.x + screen.width);
    await page.keyboard.press('Escape');
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    // Bound to its node, not to the network: it stays through a dive.
    await enter(page, 'Архив');
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await expect(win.locator('h2')).toHaveText('Черновик');
    // ◎: back to its bubble — the network it lies in, chosen there.
    await win.getByRole('button', { name: 'Показать на холсте' }).click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Черновик');
    // ▭ again: floating beside its bubble.
    await win.getByRole('button', { name: 'Открепить' }).click();
    await expect(win).toHaveAttribute('data-mode', 'float');
    await win.locator('.window-close').click();
    await expect(win).toHaveCount(0);
    // Shift+Enter: over the canvas at once.
    await select(page, 'Черновик');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Shift+Enter');
    await expect(win).toHaveAttribute('data-mode', 'full');
    await win.getByRole('button', { name: 'Восстановить · Esc' }).click();
    await expect(win).toHaveAttribute('data-mode', 'float');
    // The dock holds one window: a board docked sends the note back to float.
    await win.getByRole('button', { name: 'Закрепить справа · Ctrl+Enter' }).click();
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await page.mouse.move(460, 600);
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Tab');
    await page.keyboard.type('доска');
    const kind = page.locator('.tab-menu-label', { hasText: /^(Доска|Board)$/ });
    await page.locator('.tab-menu-row', { has: kind }).first().click();
    await page.keyboard.type('Идеи');
    await page.keyboard.press('Enter');
    await settled(page);
    await select(page, 'Идеи');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('.board-window')).toHaveAttribute('data-mode', 'pinned');
    await expect(win).toHaveAttribute('data-mode', 'float');
  });

  test('the checklist of milestone 1A', async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await expect(page.locator('.home-empty')).toBeVisible();
    await createWorkspace(page, 'Игра');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');

    // Nodes through Tab, a wire between them.
    await createNode(page, 400, 300, 'Сценарий');
    await createNode(page, 700, 300, 'Цель');
    await createNode(page, 550, 520, 'Уровни');
    const a = await at(page, 'Сценарий');
    const b = await at(page, 'Цель');
    // From the port ring just outside the bubble (06 §1.3): a wire.
    const r = await page.evaluate(
      (id) => {
        const ws = window.__strataWs as WsHook;
        const p = ws.view.nodeAt(id);
        return p ? p.r * (ws.view.camera as unknown as { zoom: number }).zoom : 20;
      },
      await idOf(page, 'Сценарий'),
    );
    const ring = Math.max(8, 0.25 * r);
    await page.mouse.move(a.x, a.y + Math.max(r, 12) + ring / 2);
    await page.mouse.down();
    await page.mouse.move((a.x + b.x) / 2, a.y + 60, { steps: 10 });
    await page.mouse.move(b.x, b.y, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Сценарий→Цель']);

    // Every step undoes and comes back.
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await graphNow(page)).edges).toEqual([]);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Сценарий→Цель']);

    // A network: the first kind of the Tab menu, named right away (06 §5.5).
    await page.mouse.move(900, 520);
    await page.keyboard.press('Tab');
    await expect(page.locator('.tab-menu')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '4');
    await expect(page.locator('.name-input')).toBeVisible();
    await page.keyboard.type('Глава 1');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await graphNow(page)).names).toContain('Глава 1');

    // Into the network and out (06 §1.4).
    await select(page, 'Глава 1');
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '2');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '0');
    await createNode(page, 600, 400, 'Внутри');
    await page.keyboard.press('KeyU');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '4');
    // Undo reaches the step made inside, from outside: the session's history.
    await page.keyboard.press('Control+z');
    await settled(page);
    await select(page, 'Глава 1');
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '0');
    await page.keyboard.press('Control+Shift+z');
    await settled(page);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    await page.keyboard.press('KeyU');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '4');

    // A note in Russian; its [[link]] becomes a wire, written by the core.
    await select(page, 'Уровни');
    await page.keyboard.press('Enter');
    const editor = page.locator('.note-window .cm-content');
    await expect(editor).toBeVisible();
    await editor.click();
    await expect(editor).toBeFocused();
    // At a person's pace: keys faster than WebKit reads an empty line's DOM
    // left the caret before the first letter on CI (run #66).
    await page.keyboard.type('Ёлки-палки, см. [[Цель]]', { delay: 30 });
    await expect
      .poll(async () => (await graphNow(page)).edges)
      .toEqual(['Сценарий→Цель', 'Уровни→Цель']);
    await page.locator('.note-window .window-close').click();

    // Into the trash and back, with its wire.
    await select(page, 'Сценарий');
    await page.keyboard.press('Delete');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '3');
    await settled(page);
    // The trash is the foot of «Слои».
    await page.locator('.layers-trash summary').click();
    await expect(page.locator('.layers-trash li')).toHaveCount(1);
    await page.locator('.layers-trash button').click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '4');
    await expect
      .poll(async () => (await graphNow(page)).edges)
      .toEqual(['Сценарий→Цель', 'Уровни→Цель']);

    // A restart: everything in place, the note's text too.
    await settled(page);
    const before = await graphNow(page);
    await page.reload();
    await expect(page.locator('.home-card')).toHaveCount(1);
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '4');
    expect(await graphNow(page)).toEqual(before);
    await select(page, 'Уровни');
    await page.keyboard.press('Enter');
    await expect(page.locator('.note-window .cm-content')).toContainText('Ёлки-палки');
  });

  test('workspaces are renamed and deleted from the home screen', async ({ page }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Работа');
    await page.getByRole('button', { name: 'Главная' }).click();
    await createWorkspace(page, 'Личное');
    await page.getByRole('button', { name: 'Главная' }).click();
    await expect(page.locator('.home-name')).toHaveText(['Личное', 'Работа']);
    // The card has a picture of the canvas once the workspace was open.
    await expect(page.locator('.home-preview img')).toHaveCount(2);

    await cardAction(page, 'Работа', 'Переименовать');
    await page.locator('.dialog .field').fill('Работа 2026');
    await page.locator('.dialog button[type="submit"]').click();
    await expect(page.locator('.home-name')).toHaveText(['Личное', 'Работа 2026']);

    await cardAction(page, 'Личное', 'Удалить', true);
    await expect(page.locator('.dialog')).toContainText('из этого браузера');
    await page.locator('.dialog button.is-default').click();
    await expect(page.locator('.home-name')).toHaveText(['Работа 2026']);

    await page.reload();
    await expect(page.locator('.home-name')).toHaveText(['Работа 2026']);
    await page.locator('.home-open').click();
    await expect(page.locator('.tab.is-active')).toHaveText('Работа 2026');
  });

  test('«История изменений» reverts a changeset as a step of undo and refuses one a later change stands on (06 §1.2)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Журнал');
    await createNode(page, 500, 300, 'Первая');
    await createNode(page, 760, 420, 'Вторая');
    await settled(page);
    await openHistory(page, 'История изменений');
    const win = page.locator('.history-window');
    const rows = win.getByRole('option');
    // The newest first: the second node, the first, the workspace's own making.
    await expect(rows.first().locator('.history-who')).toHaveText('Вы');
    await expect(rows.last().locator('.history-what')).toHaveText('Создание пространства');
    await expect(rows.last().locator('.history-who')).toHaveText('Gexogon');
    // The workspace's making cannot go back: the button says why.
    await rows.last().click();
    const revert = win.getByRole('button', { name: 'Откатить' });
    await expect(revert).toHaveAttribute('aria-disabled', 'true');
    await expect(revert).toHaveAttribute('title', 'Создание пространства не откатывается');
    // The first node's making, two steps back: taken back alone.
    const id = await rows.filter({ hasText: 'Первая' }).first().getAttribute('data-id');
    const first = win.locator(`[data-id="${id}"]`);
    await first.click();
    await revert.click();
    await expect(win.locator('.history-result')).toHaveText('Откачено полностью');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Вторая']);
    // The revert on top, the row grey; `Ctrl+Z` takes the revert back.
    await expect(rows.first().locator('.history-what')).toHaveText(/^Откат: /);
    await expect(first).toHaveClass(/is-reverted/);
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Вторая', 'Первая']);
    await settled(page);

    // A wire to the first node since: its making cannot go back.
    await connect(page, 'Вторая', 'Первая');
    await settled(page);
    await openHistory(page, 'История изменений');
    // `Ctrl+Z` of the revert: an undo of it.
    await expect(rows.nth(1).locator('.history-what')).toHaveText(/^Отмена: Откат: /);
    const made = rows.filter({ hasText: 'Первая' }).last();
    await made.click();
    await revert.click();
    await expect(win.locator('.history-result')).toHaveText(
      'На нём стоят более поздние изменения: сначала откатите их',
    );
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Вторая', 'Первая']);
    // «Показать» goes to its node.
    await win.getByRole('button', { name: 'Показать' }).click();
    await expect(win).toHaveCount(0);
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Первая');
  });

  test('«Очистить корзину» lets the whole trash go for good, outside undo (06 §12.4, 10 §10.4)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Очистка');
    await createNode(page, 500, 300, 'Ушла');
    await createNode(page, 760, 420, 'Осталась');
    await createNode(page, 620, 560, 'Черновик');
    await select(page, 'Ушла');
    await page.keyboard.press('Delete');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
    await settled(page);
    const foot = page.locator('.layers-foot');
    const summary = foot.locator('summary');
    await expect(summary).toHaveText('Корзина (1)');
    // `Ctrl+O` finds it in the trash for now.
    const goto = page.locator('.search-window');
    await page.keyboard.press('Control+o');
    await goto.locator('input').fill('ушла');
    await expect(goto.locator('.tab-menu-header')).toHaveText(['В корзине', 'Создать']);
    await goto.locator('input').press('Escape');

    // The dialog says how many go; «Отмена» has the focus, `Enter` on it takes nothing.
    const empty = foot.getByRole('button', { name: 'Очистить корзину' });
    await empty.click();
    const dialog = page.getByRole('alertdialog', { name: 'Очистить корзину?' });
    const cancel = dialog.getByRole('button', { name: 'Отмена', exact: true });
    const confirm = dialog.getByRole('button', { name: 'Очистить', exact: true });
    await expect(dialog.locator('.empty-trash-line')).toHaveText(['1 нода удалится навсегда']);
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(empty).toBeFocused();
    await expect(summary).toHaveText('Корзина (1)');
    // `Esc` takes nothing either; the row's menu opens the dialog too.
    await summary.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Очистить корзину…' }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(summary).toHaveText('Корзина (1)');
    // One more to the trash, its toast with «Отменить» fresh, its note's
    // window open: the window closes with its node at the trash (06 §2.2).
    // `Tab` goes round inside the dialog (06 §1.1).
    await select(page, 'Черновик');
    await page.keyboard.press('Enter');
    const noteWindow = page.locator('.note-window');
    await expect(noteWindow.locator('.cm-content')).toBeVisible();
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Delete');
    await expect(summary).toHaveText('Корзина (2)');
    await expect(noteWindow).toHaveCount(0);
    const undoToast = page.locator('.toasts').getByRole('button', { name: 'Отменить' });
    await expect(undoToast.last()).toBeVisible();
    await empty.click();
    await expect(dialog.locator('.empty-trash-line').first()).toHaveText(
      '2 ноды удалятся навсегда',
    );
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(cancel).toBeFocused();

    // «Очистить»: the trash goes, and every step of undo with it (05 §11) —
    // the trashing's toast offers no undo any more.
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    await expect(foot).toHaveCount(0);
    await expect(
      page.locator('.tabbar-tools').getByRole('button', { name: 'Отменить', exact: true }),
    ).toBeDisabled();
    await expect(undoToast).toHaveCount(0);
    // No window of what went is left; the core refused nothing.
    await expect(noteWindow).toHaveCount(0);
    await expect(page.locator('.toast', { hasText: 'Ядро не приняло шаг' })).toHaveCount(0);
    // `Ctrl+O` has nothing in the trash: «Создать» alone, a group without its header.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+o');
    await goto.locator('input').fill('ушла');
    await expect(goto.locator('.tab-menu-label')).toHaveText(['Заметка «ушла»']);
    await expect(goto.locator('.tab-menu-header')).toHaveCount(0);
    await goto.locator('input').press('Escape');
    // The journal: the user's purge, which no revert brings back (10 §10.4).
    await openHistory(page, 'История изменений');
    const win = page.locator('.history-window');
    const purge = win.getByRole('option').filter({ hasText: 'Очистка корзины' });
    await expect(purge.locator('.history-who')).toHaveText('Вы');
    await purge.click();
    const revert = win.getByRole('button', { name: 'Откатить' });
    await expect(revert).toHaveAttribute('aria-disabled', 'true');
    await expect(revert).toHaveAttribute('title', 'Удалённое навсегда не возвращается');
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);

    // A restart: the trash is still empty.
    await settled(page);
    await page.reload();
    await expect(page.locator('.home-card')).toHaveCount(1);
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    expect((await graphNow(page)).names).toEqual(['Осталась']);
    await expect(page.locator('.layers-foot')).toHaveCount(0);
  });

  test('a window that fails shows its own error, and the canvas works on (NFR-80)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Сбои');
    await createNode(page, 420, 300, 'Черновик');
    await select(page, 'Черновик');
    // The note's window fails at its render, once.
    await page.evaluate(() => window.__strataWs?.faultWindow('note'));
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    const failed = page.getByRole('alertdialog', { name: 'Черновик' });
    // What happened, and the error itself in the tooltip, for a bug report.
    await expect(failed).toHaveAccessibleDescription('Окно дало сбой');
    await expect(failed.locator('.window-failed-text')).toHaveAttribute(
      'title',
      'a fault injected into the note window',
    );
    // The canvas, its keys and its core work on.
    await failed.getByRole('button', { name: 'Закрыть' }).click();
    await createNode(page, 700, 420, 'После сбоя');
    expect((await graphNow(page)).names).toEqual(['После сбоя', 'Черновик']);
    // «Повторить» mounts the window anew: it opens.
    await page.evaluate(() => window.__strataWs?.faultWindow('note'));
    await select(page, 'Черновик');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await failed.getByRole('button', { name: 'Повторить' }).click();
    await expect(page.locator('.note-window .cm-content')).toBeVisible();
  });

  test('the second place is asked once at the start and changed in «Настройки» (10 §3.5, NFR-73)', async ({
    page,
  }) => {
    await page.goto(`/?plain&secondPlace&pick=${encodeURIComponent('/Volumes/Копии')}`);
    const ask = page.getByRole('alertdialog', { name: 'Дублировать копии?' });
    await expect(ask).toHaveAccessibleDescription('Другой диск или сетевая папка');
    // «Не сейчас» answers it too: nothing chosen, nothing asked again.
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await page.locator('.tabbar-settings').click();
    const copies = page.locator('.settings-copies');
    await expect(copies.locator('.settings-place')).toHaveText('Не выбрано');
    await expect(copies.getByRole('button', { name: 'Убрать' })).toHaveCount(0);
    // «Выбрать…» — the system's folder picker; «Убрать» — none again.
    await copies.getByRole('button', { name: 'Выбрать…' }).click();
    await expect(copies.locator('.settings-place')).toHaveText('/Volumes/Копии');
    await copies.getByRole('button', { name: 'Убрать' }).click();
    await expect(copies.locator('.settings-place')).toHaveText('Не выбрано');
    await page.keyboard.press('Escape');
    // The second place's copies beside the folder's in «Восстановить из копии».
    await withBackups(page, 'Копии', 'Восстановить из копии…');
    await page.locator('.tabbar-settings').click();
    await copies.getByRole('button', { name: 'Выбрать…' }).click();
    await expect(copies.locator('.settings-place')).toHaveText('/Volumes/Копии');
    await page.keyboard.press('Escape');
    await cardAction(page, 'Копии', 'Восстановить из копии…', true);
    const rows = page.locator('.restore-list [role="option"]');
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: ', второе место' })).toHaveCount(1);
    expect(await overflowing(page, '.restore-dialog')).toEqual([]);
  });

  test('the second place is chosen at the first start with its default button (10 §3.5)', async ({
    page,
  }) => {
    await page.goto(`/?plain&secondPlace&pick=${encodeURIComponent('/Volumes/Копии')}`);
    const ask = page.getByRole('alertdialog', { name: 'Дублировать копии?' });
    await expect(ask.getByRole('button', { name: 'Выбрать папку…' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(ask).toHaveCount(0);
    await page.locator('.tabbar-settings').click();
    await expect(page.locator('.settings-copies .settings-place')).toHaveText('/Volumes/Копии');
  });

  test('the canvas draws again after its WebGL context is lost and restored (NFR-80)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Контекст');
    await createNode(page, 500, 320, 'Первая');
    await createNode(page, 700, 420, 'Вторая');
    await settled(page);
    // The gecko walks on its own over the canvas: out of the picture compared.
    await page.addStyleTag({ content: '[data-gecko-layer] { visibility: hidden }' });
    const canvas = page.locator('.proto-canvas canvas').first();
    const before = await still(canvas);
    await loseContext(page, '2d');
    // The same scene drawn again.
    await expect
      .poll(async () => (await canvas.screenshot()).equals(before), { timeout: 10_000 })
      .toBe(true);
    // And it goes on: a node made after it is drawn.
    await createNode(page, 600, 240, 'Третья');
    expect((await graphNow(page)).names).toEqual(['Вторая', 'Первая', 'Третья']);
  });

  test('the star map draws again after its WebGL context is lost and restored (NFR-80)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Карта');
    await createNode(page, 500, 320, 'Первая');
    await createNode(page, 700, 420, 'Вторая');
    await settled(page);
    const ws = page.locator('.workspace');
    const toggle = page.getByRole('button', { name: 'Холст или звёздная карта (M)' });
    await toggle.click();
    await expect(ws).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
    await page.addStyleTag({ content: '[data-gecko-layer] { visibility: hidden }' });
    const map = page.locator('canvas.proto-map');
    const before = await still(map);
    await loseContext(page, '3d');
    // Said, and the same scene drawn again (08 §7.4).
    await expect(
      page.locator('.toast', { hasText: 'Звёздная карта перезапускается: сбой графики' }),
    ).toBeVisible();
    await expect
      .poll(async () => (await map.screenshot()).equals(before), { timeout: 10_000 })
      .toBe(true);
    // And it goes on: back to the canvas.
    await toggle.click();
    await expect(ws).toHaveAttribute('data-view', '2d', { timeout: 30_000 });
  });

  test('a damaged store is not opened and offers its copies (NFR-76)', async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Порча');
    await createNode(page, 600, 400, 'Уцелевшая');
    await settled(page);
    // Its tab closed and the workspace opened again: today's copy.
    const close = page.getByRole('button', { name: 'Закрыть «Порча»' });
    await close.click();
    await openCard(page);
    await close.click();
    await expect(page.locator('.home-card')).toHaveCount(1);
    // The store's bytes spoilt, as by a failing disk.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((ok, fail) => {
        const r = indexedDB.open('strata');
        r.onsuccess = () => ok(r.result);
        r.onerror = () => fail(r.error);
      });
      const t = db.transaction('kv', 'readwrite');
      const kv = t.objectStore('kv');
      const keys = await new Promise<IDBValidKey[]>((ok) => {
        const r = kv.getAllKeys();
        r.onsuccess = () => ok(r.result);
      });
      const key = keys.find((k) => String(k).startsWith('ws:'));
      if (key === undefined) throw new Error('no store');
      kv.put(new TextEncoder().encode('not a store'), key);
      await new Promise((done) => {
        t.oncomplete = done;
      });
      db.close();
    });
    // Not opened: said so, and the copies are a button away.
    await page.locator('.home-open').click();
    await expect(page.locator('.home-error')).toHaveText(
      'Не получилось: хранилище пространства повреждено',
    );
    await page
      .locator('.home-error-line')
      .getByRole('button', { name: 'Восстановить из копии…' })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Восстановить «Порча»' });
    await expect(dialog.getByRole('option')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Уцелевшая']);
  });

  test('a workspace comes back from a copy, and the restore can be taken back (10 §3.5)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Копии');
    await createNode(page, 600, 400, 'До копии');
    await settled(page);
    // Made today: no copy yet.
    await page.getByRole('button', { name: 'Главная' }).click();
    await cardAction(page, 'Копии', 'Восстановить из копии…', true);
    const dialog = page.getByRole('dialog', { name: 'Восстановить «Копии»' });
    await expect(dialog.locator('.tab-menu-empty')).toHaveText('Копий пока нет');
    await expect(dialog.getByRole('button', { name: 'Восстановить' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // Its tab closed, opened again: the opening makes the day's copy.
    await openCard(page);
    await page.getByRole('button', { name: 'Закрыть «Копии»' }).click();
    await openCard(page);
    await createNode(page, 700, 300, 'После копии');
    await settled(page);
    await page.getByRole('button', { name: 'Главная' }).click();
    await cardAction(page, 'Копии', 'Восстановить из копии…', true);
    const rows = dialog.getByRole('option');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveText(/^Копия за \d\d\/\d\d\/\d{4}$/);
    await expect(rows.first()).toHaveAttribute('aria-selected', 'true');
    // `Enter` in the list: the workspace becomes the copy and opens.
    await page.keyboard.press('Enter');
    await expect(page.locator('.tab.is-active')).toHaveText('Копии');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['До копии']);

    // The store as it was is the newest copy: restoring it takes the restore back.
    await page.getByRole('button', { name: 'Главная' }).click();
    await cardAction(page, 'Копии', 'Восстановить из копии…', true);
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveText(/^До восстановления \d\d\/\d\d\/\d{4} \d\d:\d\d$/);
    await expect(rows.nth(1)).toHaveText(/^Копия за /);
    await rows.nth(1).click();
    await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
    await rows.nth(0).click();
    await dialog.getByRole('button', { name: 'Восстановить' }).click();
    await expect
      .poll(async () => (await graphNow(page)).names)
      .toEqual(['До копии', 'После копии']);
  });

  test('a workspace goes out as .strata.zip and comes back as a copy', async ({ page }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Архив');
    await createNode(page, 600, 400, 'Нода');
    await settled(page);
    await page.getByRole('button', { name: 'Главная' }).click();
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      cardAction(page, 'Архив', 'Экспорт', true),
    ]);
    expect(file.suggestedFilename()).toBe('Архив.strata.zip');
    await expect(page.locator('.home-note')).toContainText('Архив.strata.zip');
    // This browser has the workspace: the archive opens as a copy.
    // «Импорт» in the bar: this browser has the workspace, so it opens as a copy.
    await page.locator('input[type="file"][accept*="zip"]').setInputFiles(await file.path());
    await expect(page.locator('.workspace')).toBeVisible();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    expect((await graphNow(page)).names).toEqual(['Нода']);
    await page.getByRole('button', { name: 'Главная' }).click();
    await expect(page.locator('.home-name')).toHaveText(['Архив', 'Архив']);
  });

  test('workspaces open in tabs; the logo goes home', async ({ page }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Первое');
    await expect(page.locator('.tab')).toHaveText(['Первое']);
    // «+» right after the last tab: a new workspace in a new tab.
    await page.locator('.tab-new').click();
    await expect(page.locator('.tab')).toHaveText(['Первое', 'Без названия']);
    await expect(page.locator('.tab.is-active')).toHaveText('Без названия');
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await createNode(page, 600, 400, 'Во второй');
    // Switching tabs keeps each workspace's own canvas.
    await page.locator('.tab', { hasText: 'Первое' }).locator('.tab-name').click();
    await expect(page.locator('.tab.is-active')).toHaveText('Первое');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '0');
    await page.locator('.tab', { hasText: 'Без названия' }).locator('.tab-name').click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    // Its undo came back with it (05 §11): the node made before the switch goes.
    await page.keyboard.press('Control+z');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '0');
    await page.keyboard.press('Control+Shift+z');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    // The logo: home, with both cards; the tabs stay.
    await page.getByRole('button', { name: 'Главная' }).click();
    await expect(page.locator('.home-card')).toHaveCount(2);
    await expect(page.locator('.tab')).toHaveCount(2);
    // Closing the open tab moves to its neighbour; the last one goes home.
    await page.locator('.tab', { hasText: 'Первое' }).locator('.tab-name').click();
    await page.getByRole('button', { name: 'Закрыть «Первое»' }).click();
    await expect(page.locator('.tab.is-active')).toHaveText('Без названия');
    await page.getByRole('button', { name: 'Закрыть «Без названия»' }).click();
    await expect(page.locator('.home-card')).toHaveCount(2);
    await expect(page.locator('.tab')).toHaveCount(0);
  });

  test('a task: its fields, people, description and subtasks by wires (05 §4.3, ADR-0010)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Проекты');
    // A task from the Tab menu, named at once.
    await page.mouse.move(640, 400);
    await page.keyboard.press('Tab');
    await page.keyboard.type('задача');
    await page.locator('.tab-menu-row', { hasText: 'Задача' }).first().click();
    await expect(page.locator('.name-input')).toBeVisible();
    await page.keyboard.type('Боёвка');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Боёвка']);
    const id = await idOf(page, 'Боёвка');
    await settled(page);
    // Its kind's colour.
    expect(await page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.color, id)).toBe(
      3,
    );
    await select(page, 'Боёвка');
    const panel = page.locator('.ws-inspector');
    await expect(panel).toBeVisible();
    await panel.getByLabel('Статус').selectOption('doing');
    // The day as RU reads it (✅ Q-06-23): day first.
    const deadline = panel.getByLabel('Дедлайн', { exact: true });
    await deadline.fill('01/12/2026');
    await deadline.press('Enter');
    const attrs = () =>
      page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.attrs ?? {}, id);
    await expect.poll(attrs).toMatchObject({ status: 'doing', deadline: '2026-12-01' });
    // A field is a step of the same undo as the canvas.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await attrs()).deadline).toBeUndefined();
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(async () => (await attrs()).deadline).toBe('2026-12-01');
    // People: a new one, assigned at once.
    await panel.getByLabel('Добавить…').first().selectOption('+');
    await panel.getByLabel('Имя человека').fill('Антон');
    await panel.getByLabel('Имя человека').press('Enter');
    await expect(panel.locator('.ins-chip')).toHaveText(['Антон']);
    // The description: Markdown in the task's own document, no hint in it.
    await expect(panel.locator('.ins-description .cm-placeholder')).toHaveCount(0);
    await panel.locator('.ins-description .cm-content').click();
    await page.keyboard.type('**Удар** и _отдача_');
    // Subtasks: tasks beside it, wired from it; one done — «1 из 2».
    const sub = panel.getByLabel('Новая подзадача');
    await sub.fill('Анимации');
    await sub.press('Enter');
    await expect(panel.locator('.ins-tree .ins-row')).toHaveCount(1);
    await sub.fill('Хитбоксы');
    await sub.press('Enter');
    await expect(panel.locator('.ins-tree .ins-row')).toHaveCount(2);
    await expect
      .poll(async () => (await graphNow(page)).edges)
      .toEqual(['Боёвка→Анимации', 'Боёвка→Хитбоксы']);
    await panel.locator('.ins-tree .ins-row input').first().check();
    await expect(panel.locator('.ins-progress')).toHaveText('1 из 2');
    // The bubble's arc follows the tick (05 §6.4); undo takes back both.
    const fold = () =>
      page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.fold ?? null, id);
    await expect.poll(fold).toMatchObject({ done: 1, total: 2 });
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect(panel.locator('.ins-tree .ins-row input').first()).not.toBeChecked();
    await expect.poll(fold).toMatchObject({ done: 0, total: 2 });
    await page.keyboard.press('Control+Shift+z');
    await expect(panel.locator('.ins-tree .ins-row input').first()).toBeChecked();
    await expect.poll(fold).toMatchObject({ done: 1, total: 2 });
    // Esc takes the typing back: no subtask.
    await sub.fill('Лишнее');
    await sub.press('Escape');
    await expect(sub).toHaveValue('');
    await expect(panel.locator('.ins-tree .ins-row')).toHaveCount(2);
    // One does not dive into a task (ADR-0010): nothing offers it, and a double
    // click in «Слои» or Enter on the canvas asks the core for no network of it
    // (the core refuses one: that would surface as a page error).
    await expect(panel.locator('.ins-show')).toHaveCount(0);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // On the icon: a double click on the name renames (owner 2026-11-15).
    await page
      .locator('.layer-name', { hasText: 'Боёвка' })
      .locator('.icon, .kind-icon')
      .first()
      .dblclick();
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await settled(page);
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
    await expect(panel.locator('.ins-title-name')).toHaveText('Боёвка');
    await expect(page.locator('.layer-name', { hasText: 'Проекты' })).toHaveCount(0);
    expect(errors).toEqual([]);
    // The right button: «Выполнено», and no «Открыть».
    const p = await at(page, 'Боёвка');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Открыть' })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Выполнено' }).click();
    await expect.poll(async () => (await attrs()).status).toBe('done');
    // A project is a task one dives into; its new task goes inside.
    await page.mouse.move(400, 300);
    await page.keyboard.press('Tab');
    await page.keyboard.type('проект');
    await page.locator('.tab-menu-row', { hasText: 'Проект' }).first().click();
    await page.keyboard.type('Срез');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await graphNow(page)).names).toContain('Срез');
    await settled(page);
    await select(page, 'Срез');
    const inside = panel.getByLabel('Новая задача');
    await inside.fill('Меню');
    await inside.press('Enter');
    await expect(panel.locator('.ins-tree .ins-row')).toHaveText(['Меню']);
    await expect(inside).toHaveValue('');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '2');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Меню']);
    await page.keyboard.press('KeyU');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
    // The description is there after a restart.
    await settled(page);
    await page.reload();
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await select(page, 'Боёвка');
    await expect(page.locator('.ins-description .cm-content')).toContainText('Удар');
  });

  test('a list: items with ticks, nested, in its panel (05 §4.2, 06 §13.1)', async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Дом');
    await openList(page, 'Список', 'Покупки');
    const panel = page.locator('.ws-inspector');
    // A list has no window: its panel is the list.
    await expect(panel.locator('.ins-show')).toHaveCount(0);
    // The new item's field: Enter adds an item and stays for the next.
    await page.keyboard.type('Хлеб');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Молоко');
    await page.keyboard.press('Enter');
    await expect.poll(() => outline(page)).toEqual(['[ ] Хлеб', '[ ] Молоко']);
    await expect(panel.locator('.list-new')).toBeFocused();
    // Enter at the end of an item: a new one below; Tab nests it.
    await panel.locator('.list-text').first().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Белый');
    await page.keyboard.press('Tab');
    await expect.poll(() => outline(page)).toEqual(['[ ] Хлеб', '  [ ] Белый', '[ ] Молоко']);
    // Keys typed into the list stay there: the canvas has made no node.
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    // Ticks: a click and Ctrl+Enter; the heading and the bubble count them.
    await panel.locator('.ins-tick').nth(1).check();
    await expect(panel.locator('.ins-progress')).toHaveText('1 из 3');
    // Typing merges into one step for a second (10 §9): the next tick is a step of its own.
    await page.waitForTimeout(1_100);
    await panel.locator('.list-text').nth(2).click();
    await page.keyboard.press('Control+Enter');
    await expect(panel.locator('.ins-progress')).toHaveText('2 из 3');
    const id = await idOf(page, 'Покупки');
    const fold = () =>
      page.evaluate((id) => {
        const f = window.__strataWs?.graph()?.nodes.get(id) as { fold?: unknown } | undefined;
        return f?.fold;
      }, id);
    await expect.poll(fold).toMatchObject({ done: 2, total: 3 });
    // The list's own undo, not the canvas's.
    await page.keyboard.press('Control+z');
    await expect.poll(() => outline(page)).toEqual(['[ ] Хлеб', '  [x] Белый', '[ ] Молоко']);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => outline(page)).toEqual(['[ ] Хлеб', '  [x] Белый', '[x] Молоко']);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    // Alt+↑ moves an item among its siblings.
    await page.keyboard.press('Alt+ArrowUp');
    await expect.poll(() => outline(page)).toEqual(['[x] Молоко', '[ ] Хлеб', '  [x] Белый']);
    // Enter on an empty nested item steps it out; Backspace at the start joins it up.
    await panel.locator('.list-text').nth(2).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect
      .poll(() => outline(page))
      .toEqual(['[x] Молоко', '[ ] Хлеб', '  [x] Белый', '  [ ] ']);
    await page.keyboard.press('Enter');
    await expect
      .poll(() => outline(page))
      .toEqual(['[x] Молоко', '[ ] Хлеб', '  [x] Белый', '[ ] ']);
    await page.keyboard.press('Backspace');
    await expect.poll(() => outline(page)).toEqual(['[x] Молоко', '[ ] Хлеб', '  [x] Белый']);
    await expect(panel.locator('.list-text').nth(2)).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => outline(page)).toEqual(['[x] Молоко', '[ ] Хлеб', '[x] Белый']);
    // The right button: the same, as words.
    await panel.locator('.list-text').nth(2).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Вложить' }).click();
    await expect.poll(() => outline(page)).toEqual(['[x] Молоко', '[ ] Хлеб', '  [x] Белый']);
    // Esc: the canvas gets the keyboard back; a click selects, Enter opens again.
    await page.keyboard.press('Escape');
    await expect(panel.locator('.list-text').nth(2)).not.toBeFocused();
    await select(page, 'Покупки');
    await settled(page);
    await expect(panel.locator('.list-new')).not.toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panel.locator('.list-new')).toBeFocused();
    await page.keyboard.press('Escape');
    // A restart: the items from the core, the ticks on the bubble.
    await settled(page);
    await page.reload();
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await expect.poll(fold).toMatchObject({ done: 2, total: 3 });
    await select(page, 'Покупки');
    await expect.poll(() => outline(page)).toEqual(['[x] Молоко', '[ ] Хлеб', '  [x] Белый']);
    await expect(panel.locator('.ins-progress')).toHaveText('2 из 3');
  });

  test('a picture dropped on the canvas is an asset with the picture in its body', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Ассеты');
    await page.evaluate(async () => {
      // A small PNG, made here: 8 × 8 of one colour.
      const c = document.createElement('canvas');
      c.width = 8;
      c.height = 8;
      const g = c.getContext('2d');
      if (g) {
        g.fillStyle = '#b6f36b';
        g.fillRect(0, 0, 8, 8);
      }
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob as Blob], 'Скетч.png', { type: 'image/png' }));
      document.querySelector('.proto-canvas')?.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: dt,
          clientX: 600,
          clientY: 400,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Скетч']);
    const id = await idOf(page, 'Скетч');
    await expect
      .poll(() => page.evaluate((id) => window.__strataWs?.view.hasPicture(id) ?? false, id))
      .toBe(true);
    expect(
      await page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.attrs.mime, id),
    ).toBe('image/png');
    await select(page, 'Скетч');
    await expect(page.locator('.ins-asset img')).toBeVisible();
  });

  test('a sound dropped on the canvas plays in its panel: the CSP lets blob media in', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Звук');
    await dropMade(page, 'wav', 'Тишина');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Тишина']);
    await settled(page);
    await select(page, 'Тишина');
    const audio = page.locator('.ins-asset audio');
    await expect(audio).toBeVisible();
    // HAVE_METADATA: the desktop's CSP (served by the preview too) let it load.
    await expect
      .poll(() => audio.evaluate((a: HTMLAudioElement) => a.error?.code ?? a.readyState))
      .toBeGreaterThanOrEqual(1);
    expect(await audio.evaluate((a: HTMLAudioElement) => a.error)).toBeNull();
  });

  test('an asset opens large in its viewer: a picture, a sound, a PDF (06 §13.4)', async ({
    page,
  }) => {
    // The WebView's own PDF viewer (WebView2, WKWebView): a frame.
    await page.addInitScript(() =>
      Object.defineProperty(Navigator.prototype, 'pdfViewerEnabled', { get: () => true }),
    );
    await page.goto('/?plain');
    await createWorkspace(page, 'Просмотр');
    const blocked: string[] = [];
    await page.exposeFunction('cspBlocked', (what: string) => blocked.push(what));
    await page.evaluate(() =>
      document.addEventListener('securitypolicyviolation', (e) =>
        (window as unknown as { cspBlocked: (w: string) => void }).cspBlocked(
          `${e.violatedDirective} ${e.blockedURI}`,
        ),
      ),
    );
    const win = page.locator('.asset-window');
    const open = async (name: string) => {
      await settled(page);
      await select(page, name);
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Enter');
      await expect(win).toBeVisible();
      await expect(win.locator('h2')).toHaveText(name);
    };
    // A picture to its size; the panel does not show it twice.
    await dropMade(page, 'png', 'Скетч');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Скетч']);
    await open('Скетч');
    await expect(win).toHaveAttribute('data-type', 'image');
    await expect
      .poll(() => win.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth))
      .toBe(160);
    await expect(page.locator('.ins-asset img')).toHaveCount(0);
    // Opened, the viewer has the keys; Esc closes it, floating, the node
    // still chosen: the panel shows the picture again, Enter brings it back.
    await expect(win).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.proto-canvas canvas').first()).toBeFocused();
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Скетч');
    await expect(page.locator('.ins-asset img')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(win).toBeFocused();
    await win.locator('img').click();
    await expect(win).toBeFocused();
    await win.locator('.window-close').click();
    await expect(win).toHaveCount(0);
    // «Открыть» in its menu too, for the mouse alone.
    const sketch = await at(page, 'Скетч');
    await page.mouse.click(sketch.x, sketch.y, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Открыть' }).click();
    await expect(win).toBeFocused();
    await win.locator('.window-close').click();
    await expect(win).toHaveCount(0);
    // A sound plays in the viewer.
    await dropMade(page, 'wav', 'Тишина', 420, 300);
    await expect.poll(async () => (await graphNow(page)).names).toContain('Тишина');
    await open('Тишина');
    await expect(win).toHaveAttribute('data-type', 'audio');
    const audio = win.locator('audio');
    await expect
      .poll(() => audio.evaluate((a: HTMLAudioElement) => a.error?.code ?? a.readyState))
      .toBeGreaterThanOrEqual(1);
    expect(await audio.evaluate((a: HTMLAudioElement) => a.error)).toBeNull();
    await win.locator('.window-close').click();
    // A PDF in the WebView's own viewer, at the board's share of the canvas.
    await dropMade(page, 'pdf', 'Смета', 780, 300);
    await expect.poll(async () => (await graphNow(page)).names).toContain('Смета');
    await open('Смета');
    await expect(win).toHaveAttribute('data-type', 'pdf');
    await expect(win.locator('iframe')).toHaveAttribute('src', /^blob:/);
    // As large as a board's window, not a place beside the bubble: 80 % of
    // the canvas one sees, between «Ноды» and the open properties panel.
    const layers = await box(page, '.ws-layers');
    const panel = await box(page, '.ws-inspector');
    const from = layers.x + layers.width;
    const room = panel.x - from;
    const w = await box(page, '.asset-window');
    expect(Math.abs(w.width - room * 0.8)).toBeLessThanOrEqual(2);
    expect(Math.abs(w.x - (from + room * 0.1))).toBeLessThanOrEqual(2);
    // The desktop's CSP, served by the preview too, let the media and the frame in.
    expect(blocked).toEqual([]);
  });

  test("the viewer follows its node's file: replaced in the panel, the replacement undone (06 §13.4)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Замена');
    await dropMade(page, 'png', 'Скетч');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Скетч']);
    await settled(page);
    await select(page, 'Скетч');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    const win = page.locator('.asset-window');
    const width = () => win.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth);
    await expect.poll(width).toBe(160);
    // Another picture chosen in the panel: the open viewer shows it, no Enter needed.
    const file = page.locator('.ws-inspector input[type="file"]');
    await file.setInputFiles({
      name: 'disc.png',
      mimeType: 'image/png',
      buffer: Buffer.from(await discPng(page), 'base64'),
    });
    await expect.poll(width).toBe(96);
    // Undone: the first picture again.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect.poll(width).toBe(160);
    await expect(win).toHaveAttribute('data-type', 'image');
    // A file with nothing to view large: the viewer closes, the node stays chosen.
    await file.setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('просто текст'),
    });
    await expect(win).toHaveCount(0);
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Скетч');
  });

  test('a floating window moves by its title and sizes by its edges, kept for its node; a picture zooms and pans (owner 2026-11-15)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Рамки');
    await dropMade(page, 'png', 'Скетч');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Скетч']);
    await settled(page);
    await select(page, 'Скетч');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    const win = page.locator('.asset-window');
    await expect(win).toBeVisible();
    const view = win.locator('.picture-view');
    await expect(view).toHaveAttribute('data-zoom', '1.00');
    // The wheel zooms at the cursor; a drag pans the zoomed picture.
    const pic = await box(page, '.asset-window .picture-view');
    await page.mouse.move(pic.x + pic.width / 2, pic.y + pic.height / 2);
    await page.mouse.wheel(0, -400);
    await expect
      .poll(async () => Number(await view.getAttribute('data-zoom')))
      .toBeGreaterThan(1.5);
    const shift = () =>
      win.locator('.picture-img').evaluate((i) => (i as HTMLElement).style.transform);
    const before = await shift();
    await page.mouse.down();
    await page.mouse.move(pic.x + pic.width / 2 + 30, pic.y + pic.height / 2 + 20, { steps: 5 });
    await page.mouse.up();
    expect(await shift()).not.toBe(before);
    // `0` fits it again; a double click zooms in there, another — back.
    await page.keyboard.press('0');
    await expect(view).toHaveAttribute('data-zoom', '1.00');
    await page.mouse.dblclick(pic.x + pic.width / 2, pic.y + pic.height / 2);
    await expect(view).toHaveAttribute('data-zoom', '3.00');
    await page.mouse.dblclick(pic.x + pic.width / 2, pic.y + pic.height / 2);
    await expect(view).toHaveAttribute('data-zoom', '1.00');
    // The title plate moves the window.
    const at = await box(page, '.asset-window');
    const title = await box(page, '.asset-window .window-title h2');
    await page.mouse.move(title.x + 10, title.y + title.height / 2);
    await page.mouse.down();
    await page.mouse.move(title.x - 50, title.y + title.height / 2 + 60, { steps: 6 });
    await page.mouse.up();
    const moved = await box(page, '.asset-window');
    expect(Math.abs(moved.x - (at.x - 60))).toBeLessThanOrEqual(1);
    expect(Math.abs(moved.y - (at.y + 60))).toBeLessThanOrEqual(1);
    // The corner sizes it; the picture fits the new room.
    const corner = await box(page, '.asset-window .window-grip[data-edge="se"]');
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
    await page.mouse.down();
    await page.mouse.move(corner.x + corner.width / 2 + 120, corner.y + corner.height / 2 + 90, {
      steps: 6,
    });
    await page.mouse.up();
    const sized = await box(page, '.asset-window');
    expect(Math.abs(sized.width - (moved.width + 120))).toBeLessThanOrEqual(1);
    expect(Math.abs(sized.height - (moved.height + 90))).toBeLessThanOrEqual(1);
    await expect(win).toHaveAttribute('data-framed', 'true');
    // A double click on the plate: over the canvas and back to the frame.
    await page.mouse.dblclick(title.x - 40, sized.y + title.height / 2);
    await expect(win).toHaveAttribute('data-mode', 'full');
    await win.locator('.window-title h2').dblclick();
    await expect(win).toHaveAttribute('data-mode', 'float');
    expect(await box(page, '.asset-window')).toEqual(sized);
    // Closed and opened again: the node's frame is kept on the device.
    await win.locator('.window-close').click();
    await expect(win).toHaveCount(0);
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(win).toBeVisible();
    expect(await box(page, '.asset-window')).toEqual(sized);
  });

  test('where the WebView has no PDF viewer, pdf.js draws the pages (☑ Q-06-24)', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    // WebKitGTK and a browser without the viewer.
    await page.addInitScript(() =>
      Object.defineProperty(Navigator.prototype, 'pdfViewerEnabled', { get: () => false }),
    );
    await page.goto('/?plain');
    await createWorkspace(page, 'Сметы');
    const blocked: string[] = [];
    page.on('console', (m) => {
      if (/Content Security Policy|Refused to/i.test(m.text())) blocked.push(m.text());
    });
    const win = page.locator('.asset-window');
    const open = async (name: string) => {
      await settled(page);
      await select(page, name);
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Enter');
      await expect(win).toBeVisible();
    };
    await dropMade(page, 'pdf', 'Смета', 780, 300);
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Смета']);
    await open('Смета');
    await expect(win).toHaveAttribute('data-type', 'pdf');
    await expect(win.locator('iframe')).toHaveCount(0);
    // Both pages, each at the window's width, square as the sheet; drawn.
    const pages = win.locator('.pdf-page');
    await expect(pages).toHaveCount(2);
    await expect(pages.first()).toHaveAttribute('data-drawn', 'true', { timeout: 15_000 });
    const sheet = await box(page, '.pdf-page:first-child');
    expect(Math.abs(sheet.width - sheet.height)).toBeLessThanOrEqual(1);
    const view = await box(page, '.pdf-view');
    expect(sheet.width).toBeGreaterThan(view.width * 0.8);
    // The green square in the middle, white at the corner.
    const colour = (fx: number, fy: number) =>
      pages.first().evaluate(
        (c: HTMLCanvasElement, [fx, fy]) => {
          const px = c.getContext('2d')?.getImageData(c.width * fx, c.height * fy, 1, 1).data;
          return px ? ([px[0] ?? 0, px[1] ?? 0, px[2] ?? 0] as const) : null;
        },
        [fx, fy] as const,
      );
    const [r, g, b] = (await colour(0.5, 0.5)) ?? [0, 0, 0];
    expect(g).toBeGreaterThan(200);
    expect(r).toBeLessThan(g);
    expect(b).toBeLessThan(150);
    expect(await colour(0.02, 0.02)).toEqual([255, 255, 255]);
    // The keys scroll the pages once they have the focus; Esc closes the window.
    await win.locator('.pdf-view').focus();
    await page.keyboard.press('End');
    await expect(pages.last()).toHaveAttribute('data-drawn', 'true');
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.proto-canvas canvas').first()).toBeFocused();
    // A file that is no PDF says so in the window, on one line.
    await dropMade(page, 'broken-pdf', 'Обрывок', 420, 300);
    await expect.poll(async () => (await graphNow(page)).names).toContain('Обрывок');
    await open('Обрывок');
    await expect(win.locator('.pdf-failed')).toHaveText('PDF не открылся');
    expect(await overflowing(page, '.asset-window')).toEqual([]);
    expect(blocked).toEqual([]);
  });

  test('the panel closes by its ×; its eye shows; a late answer does not bring it back', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Панель');
    await createNode(page, 500, 300, 'Черновик');
    await settled(page);
    await select(page, 'Черновик');
    const panel = page.locator('.ws-inspector');
    // The eye in the title plate shows what opens: a note in its window.
    await panel.getByRole('button', { name: 'Показать' }).click();
    await expect(page.locator('.note-window')).toBeVisible();
    await page.locator('.note-window .window-close').click();
    // ×: nothing selected, no panel, the keys back on the canvas.
    await panel.getByRole('button', { name: 'Закрыть панель' }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator('.proto-canvas canvas').first()).toBeFocused();
    // The core holds the node's answer back, as a large file over IPC did:
    // a click elsewhere comes first, and the late answer is dropped.
    await page.evaluate(() => {
      const ws = window.__strataWs as unknown as {
        core: { node(id: string): Promise<unknown> };
      };
      const node = ws.core.node.bind(ws.core);
      ws.core.node = async (id: string) => {
        await new Promise((done) => setTimeout(done, 800));
        return node(id);
      };
    });
    const p = await at(page, 'Черновик');
    await page.mouse.click(p.x, p.y);
    // Past the panel's debounce (120 ms): the request is out.
    await page.waitForTimeout(250);
    await page.mouse.click(300, 650);
    await page.waitForTimeout(1200);
    await expect(panel).toHaveCount(0);
  });

  test('a link dropped on the canvas is a link asset; a link typed with no scheme is kept', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Ссылки');
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/uri-list', '# a comment\r\nhttps://example.org/a');
      document.querySelector('.proto-canvas')?.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: dt,
          clientX: 600,
          clientY: 400,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['example.org']);
    const id = await idOf(page, 'example.org');
    const url = () =>
      page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.attrs.url, id);
    expect(await url()).toBe('https://example.org/a');
    await settled(page);
    await select(page, 'example.org');
    const field = page.locator('.ws-inspector').getByLabel('Ссылка', { exact: true });
    await expect(field).toHaveValue('https://example.org/a');
    // Esc takes the typing back; «example.com/page» gets its scheme.
    await field.fill('что-то не то');
    await field.press('Escape');
    await expect(field).toHaveValue('https://example.org/a');
    await field.fill('example.com/page');
    await field.press('Enter');
    await expect.poll(url).toBe('https://example.com/page');
    await expect(page.locator('.toast', { hasText: 'Ядро не приняло' })).toHaveCount(0);
  });

  test('Ctrl+V on the canvas: a link, a note from text with its body, a picture (13 §3.9)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Буфер');
    await page.mouse.move(600, 400);
    const paste = (text: string | null, png = false) =>
      page.evaluate(
        async ([text, png]) => {
          const dt = new DataTransfer();
          if (text !== null) dt.setData('text/plain', text);
          if (png) {
            const c = document.createElement('canvas');
            c.width = 32;
            c.height = 24;
            const g = c.getContext('2d') as CanvasRenderingContext2D;
            g.fillStyle = '#3c6';
            g.fillRect(0, 0, 32, 24);
            const blob = await new Promise<Blob>((done) =>
              c.toBlob((b) => done(b as Blob), 'image/png'),
            );
            dt.items.add(new File([blob], 'image.png', { type: 'image/png' }));
          }
          const target = document.activeElement ?? document.body;
          target.dispatchEvent(
            new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
          );
        },
        [text, png] as const,
      );
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    // A link: a link asset named by its host.
    await paste('  https://example.org/a?b=1  ');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['example.org']);
    const attr = (name: string, key: string) =>
      idOf(page, name).then((id) =>
        page.evaluate(
          ([id, key]) =>
            (
              window.__strataWs?.graph()?.nodes.get(id)?.attrs as
                | Record<string, unknown>
                | undefined
            )?.[key],
          [id, key] as const,
        ),
      );
    expect(await attr('example.org', 'url')).toBe('https://example.org/a?b=1');
    // Text: a note with the text inside as it came (owner 2026-11-15), named
    // by the start of its first line; its links become wires.
    await page.mouse.move(400, 300);
    await paste('Хлеб');
    await expect.poll(async () => (await graphNow(page)).names).toContain('Хлеб');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(page.locator('.note-window .cm-content')).toHaveText('Хлеб');
    await page.locator('.note-window .window-close').click();
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.mouse.move(800, 300);
    await paste('# Покупки\n\nкупить [[Хлеб]]\nи молоко');
    await expect.poll(async () => (await graphNow(page)).names).toContain('Покупки');
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Покупки→Хлеб']);
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Покупки');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    // The live preview hides the marks off the caret's line: the words, in order.
    await expect(page.locator('.note-window .cm-content')).toHaveText(
      /Покупки.*купить.*Хлеб.*и молоко/,
    );
    await page.locator('.note-window .window-close').click();
    // A picture: an asset with the picture in its body; one step of undo.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.mouse.move(600, 550);
    await paste(null, true);
    await expect.poll(async () => (await graphNow(page)).names).toContain('image');
    const pic = await idOf(page, 'image');
    expect(await attr('image', 'mime')).toBe('image/png');
    await expect
      .poll(() => page.evaluate((id) => window.__strataWs?.view.hasPicture(id) ?? false, pic))
      .toBe(true);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await graphNow(page)).names).not.toContain('image');
    // In a field the text is the field's: no node.
    await settled(page);
    await select(page, 'example.org');
    const field = page.locator('.ws-inspector').getByLabel('Ссылка', { exact: true });
    await field.focus();
    const before = (await graphNow(page)).names;
    await paste('Не нода');
    await settled(page);
    expect((await graphNow(page)).names).toEqual(before);
    await expect(page.locator('.toast', { hasText: 'Ядро не приняло' })).toHaveCount(0);
  });

  test("a paste in a note's window is the note's, over a selection too: no node on the canvas, in each mode and on the second canvas (13 §3.9)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Две заметки');
    // Apart: the window of the one covers none of the other.
    await createNode(page, 520, 600, 'Альфа');
    await createNode(page, 520, 180, 'Бета');
    const win = page.locator('.note-window');
    const editor = win.locator('.cm-content');
    const pasted = async (text: string) => {
      await expect(editor).toHaveText(text);
      await settled(page);
      expect((await graphNow(page)).names).toEqual(['Альфа', 'Бета']);
    };
    /** All of the note's text, `was`, selected and `text` pasted over it. */
    const overAll = async (was: string, text: string) => {
      await page.keyboard.press('ControlOrMeta+a');
      await expect(editor.locator('.cm-st-selected')).toHaveText(was);
      await pasteInNote(page, text);
      await pasted(text);
    };
    // At the caret of the empty note.
    await select(page, 'Бета');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(editor).toBeFocused();
    await pasteInNote(page, 'Хлеб');
    await pasted('Хлеб');
    await win.locator('.window-close').click();
    // Over the whole text, the window opened each way: `Enter`, docked, over
    // the canvas, two clicks (06 §13.1).
    const ways = ['Enter', 'Control+Enter', 'Shift+Enter', 'dblclick'] as const;
    for (const [i, way] of ways.entries()) {
      if (way === 'dblclick') {
        const b = await at(page, 'Бета');
        await page.mouse.dblclick(b.x, b.y);
      } else {
        await select(page, 'Бета');
        await page.evaluate(() => window.__strataWs?.view.canvas.focus());
        await page.keyboard.press(way);
      }
      await expect(win.locator('h2')).toHaveText('Бета');
      await expect(editor).toBeFocused();
      await overAll(i === 0 ? 'Хлеб' : `Хлеб ${i - 1}`, `Хлеб ${i}`);
      await win.locator('.window-close').click();
      await expect(win).toHaveCount(0);
    }
    // In a window of the second canvas (ADR-0015) as well.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+Backslash');
    await expect(page.locator('.workspace')).toHaveAttribute('data-active', 'second');
    const b = await atIn(page, 'second', 'Бета');
    await page.mouse.dblclick(b.x, b.y);
    await expect(win.locator('h2')).toHaveText('Бета');
    await expect(editor).toBeFocused();
    await overAll('Хлеб 3', 'Сыр');
    expect((await panesNow(page)).second).toEqual(['Альфа', 'Бета']);
  });

  test('text copied from one note into another by the keys goes in there, no third note; on the canvas the keys make it a note (13 §3.9)', async ({
    page,
    browserName,
  }) => {
    // The keys copy and paste through the browser's own clipboard, tried in
    // Chromium only; in WebKit the test above stands for this one.
    test.skip(browserName !== 'chromium', "the browser's clipboard by the keys: Chromium");
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Из заметки в заметку');
    await createNode(page, 520, 600, 'Альфа');
    await createNode(page, 520, 180, 'Бета');
    const win = page.locator('.note-window');
    const editor = win.locator('.cm-content');
    // «Бета» has a line of its own, «Альфа» the text to copy.
    for (const [name, text] of [
      ['Бета', 'старая строка'],
      ['Альфа', 'Хлеб и молоко'],
    ] as const) {
      await select(page, name);
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Enter');
      await expect(win.locator('h2')).toHaveText(name);
      await expect(editor).toBeFocused();
      await page.keyboard.type(text);
    }
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+c');
    // Over all of «Бета»'s text, its window opened by two clicks.
    const b = await at(page, 'Бета');
    await page.mouse.dblclick(b.x, b.y);
    await expect(win.locator('h2')).toHaveText('Бета');
    await expect(editor).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await expect(editor.locator('.cm-st-selected')).toHaveText('старая строка');
    await page.keyboard.press('ControlOrMeta+v');
    await expect(editor).toHaveText('Хлеб и молоко');
    await settled(page);
    expect((await graphNow(page)).names).toEqual(['Альфа', 'Бета']);
    // The canvas chosen, the same keys: a note of the text.
    await win.locator('.window-close').click();
    await page.mouse.click(820, 400);
    await page.keyboard.press('ControlOrMeta+v');
    await expect
      .poll(async () => (await graphNow(page)).names)
      .toEqual(['Альфа', 'Бета', 'Хлеб и молоко']);
  });

  test("a paste while a note's window waits for its text goes into the note, not on the canvas; the canvas keys wait too (06 §13.1, 13 §3.9)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Ранняя вставка');
    await holdDocs(page);
    await createNode(page, 420, 600, 'Альфа');
    await createNode(page, 520, 180, 'Бета');
    await createNode(page, 900, 420, 'Гамма');
    await settled(page);
    const [alpha, beta, gamma] = [
      await idOf(page, 'Альфа'),
      await idOf(page, 'Бета'),
      await idOf(page, 'Гамма'),
    ];
    const win = page.locator('.note-window');
    const editor = win.locator('.cm-content');
    // «Альфа» chosen: its panel asks for the text as well, and waits too.
    await select(page, 'Альфа');
    const asked = await heldCalls(page, alpha);
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    // At once: `Delete`, then a paste the engine sends to the page's body —
    // a frame with the focus holds no selection. In this order: a note the
    // paste made on the canvas would be chosen, and `Delete` would take it.
    await page.keyboard.press('Delete');
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'Хлеб');
      document.body.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    });
    // Nothing on the canvas: no note of the paste, «Альфа» in place.
    await settled(page);
    expect((await graphNow(page)).names).toEqual(['Альфа', 'Бета', 'Гамма']);
    // The window is there before its text: its title, no editor, the keys.
    await expect(win.locator('h2')).toHaveText('Альфа');
    await expect(editor).toHaveCount(0);
    await expect(win).toBeFocused();
    // Its document is the core's answer, asked for after `Enter`.
    expect(await heldCalls(page, alpha)).toBeGreaterThan(asked);
    const frame = await win.boundingBox();
    // The text comes: the paste is in it, the keys are the editor's, the
    // window stays where it was.
    await letDoc(page, alpha, 'go');
    await expect(editor).toHaveText('Хлеб');
    await expect(editor).toBeFocused();
    expect(await win.boundingBox()).toEqual(frame);
    await settled(page);
    expect((await graphNow(page)).names).toEqual(['Альфа', 'Бета', 'Гамма']);
    await win.locator('.window-close').click();
    await expect(win).toHaveCount(0);

    // `Esc` while it waits closes it; the text that comes later opens none.
    await select(page, 'Бета');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(win.locator('h2')).toHaveText('Бета');
    await expect(win).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await letDoc(page, beta, 'go');
    // The panel, still on «Бета», shows the text: it has come.
    await expect(page.locator('.ws-inspector .ins-description .cm-content')).toBeVisible();
    await settled(page);
    await expect(win).toHaveCount(0);

    // Refused: no window, a toast says why. Two clicks open it before the
    // panel asks for the text: the window's ask is the one refused.
    const g = await at(page, 'Гамма');
    await page.mouse.dblclick(g.x, g.y);
    await expect(win.locator('h2')).toHaveText('Гамма');
    await letDoc(page, gamma, 'refuse');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.toast', { hasText: 'Ядро не приняло' })).toBeVisible();

    // The pasted text is the note's in the core: after a restart, there.
    await settled(page);
    await page.reload();
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await select(page, 'Альфа');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(editor).toHaveText('Хлеб');
  });

  test("a paste by the keys while a note's window waits for its text: the copied nodes stay put, the clipboard's text goes into the note (13 §3.9)", async ({
    page,
    browserName,
  }) => {
    // The browser's own clipboard by the keys, as in the test above it.
    test.skip(browserName !== 'chromium', "the browser's clipboard by the keys: Chromium");
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Буфер нод');
    await holdDocs(page);
    await createNode(page, 420, 600, 'Альфа');
    await createNode(page, 760, 300, 'Бета');
    await settled(page);
    // «Бета» in the buffer of nodes, «Сыр» in the system's clipboard.
    await select(page, 'Бета');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('ControlOrMeta+c');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => navigator.clipboard.writeText('Сыр'));
    const alpha = await idOf(page, 'Альфа');
    await select(page, 'Альфа');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+v');
    // Neither a copy of «Бета» nor a note «Сыр» on the canvas.
    await settled(page);
    expect((await graphNow(page)).names).toEqual(['Альфа', 'Бета']);
    const win = page.locator('.note-window');
    await expect(win.locator('h2')).toHaveText('Альфа');
    await expect(win).toBeFocused();
    await letDoc(page, alpha, 'go');
    await expect(win.locator('.cm-content')).toHaveText('Сыр');
    await settled(page);
    expect((await graphNow(page)).names).toEqual(['Альфа', 'Бета']);
  });

  test("a paste while a board's window waits for its document goes into the board, one step, not on the canvas (06 §13.1, 13 §3.9)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Ранняя доска');
    await holdDocs(page);
    const makeBoard = async (x: number, y: number, name: string) => {
      await page.mouse.move(x, y);
      await page.keyboard.press('Tab');
      await page.keyboard.type('доска');
      const kind = page.locator('.tab-menu-label', { hasText: /^(Доска|Board)$/ });
      await page.locator('.tab-menu-row', { has: kind }).first().click();
      await page.keyboard.type(name);
      await page.keyboard.press('Enter');
      await settled(page);
      await page.keyboard.press('Escape');
      return idOf(page, name);
    };
    const ideas = await makeBoard(460, 400, 'Идеи');
    const plans = await makeBoard(860, 400, 'Планы');
    await select(page, 'Идеи');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    // At once, two pastes the engine sends to the page's body: a text, a picture.
    await page.evaluate(async () => {
      const send = (dt: DataTransfer) =>
        document.body.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
        );
      const text = new DataTransfer();
      text.setData('text/plain', 'Хлеб');
      send(text);
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = 120;
      const g = c.getContext('2d') as CanvasRenderingContext2D;
      g.fillStyle = '#b6f36b';
      g.fillRect(0, 0, 160, 120);
      const blob = await new Promise<Blob>((done) => c.toBlob((b) => done(b as Blob), 'image/png'));
      const picture = new DataTransfer();
      picture.items.add(new File([blob], 'кадр.png', { type: 'image/png' }));
      send(picture);
    });
    // Nothing on the canvas.
    await settled(page);
    expect((await graphNow(page)).names).toEqual(['Идеи', 'Планы']);
    // The window is there before its document, the keys its own.
    const win = page.locator('.board-window');
    const scene = win.locator('.excalidraw');
    await expect(win).toBeVisible();
    await expect(scene).toHaveCount(0);
    await expect(win).toBeFocused();
    // The document comes: the pastes are a text and a picture on the board,
    // the keys the scene's.
    await letDoc(page, ideas, 'go');
    await expect(scene).toBeVisible({ timeout: 30_000 });
    const pasted = () =>
      page.evaluate(() =>
        (window.__strataWs?.board?.elements() ?? [])
          .filter((e) => e.type === 'text' || e.type === 'image')
          .map((e) => (e.type === 'text' ? (e.text ?? '') : e.type)),
      );
    await expect.poll(pasted, { timeout: 10_000 }).toEqual(['Хлеб', 'image']);
    await expect(scene).toBeFocused();
    // Each paste is one step of the board's undo; redo brings them back.
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(pasted).toEqual(['Хлеб']);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(pasted).toEqual([]);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(pasted).toEqual(['Хлеб']);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(pasted).toEqual(['Хлеб', 'image']);
    expect((await graphNow(page)).names).toEqual(['Идеи', 'Планы']);
    await win.locator('.window-close').click();
    await expect(win).toHaveCount(0);

    // Refused: no window, a toast says why, the canvas has its keys back.
    await select(page, 'Планы');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(win).toBeFocused();
    await letDoc(page, plans, 'refuse');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.toast', { hasText: 'Ядро не приняло' })).toBeVisible();
    expect(
      await page.evaluate(() => document.activeElement === window.__strataWs?.view.canvas),
    ).toBe(true);

    // What was pasted is the board's document's: after a restart, there.
    await settled(page);
    await page.reload();
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await select(page, 'Идеи');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect.poll(pasted, { timeout: 30_000 }).toEqual(['Хлеб', 'image']);
  });

  test('the star map navigates the whole space: a search, Enter, a click, I and U (08 §10)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Карта');
    const ws = page.locator('.workspace');
    // A folder with a note inside, and a note beside it at the root.
    await page.mouse.move(500, 300);
    await page.keyboard.press('Tab');
    await page.keyboard.type('папка');
    await page.locator('.tab-menu-row', { hasText: 'Папка' }).first().click();
    await page.keyboard.type('Арт');
    await page.keyboard.press('Enter');
    await settled(page);
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-depth', '2');
    await createNode(page, 640, 400, 'Эскиз');
    await page.keyboard.press('KeyU');
    await expect(ws).toHaveAttribute('data-depth', '1');
    await createNode(page, 800, 500, 'Идея');
    await settled(page);
    const map = () => page.evaluate(() => window.__strataWs?.map());
    const toMap = async () => {
      await page.getByRole('button', { name: 'Холст или звёздная карта (M)' }).click();
      await expect(ws).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
    };
    const ids = () =>
      page.evaluate(() => {
        const m = window.__strataWs?.map();
        return { art: m?.idNamed('Арт'), idea: m?.idNamed('Идея'), sketch: m?.idNamed('Эскиз') };
      });
    // Ctrl+O names the whole space; Enter flies to the star and selects it.
    await toMap();
    expect(await map()).not.toBeNull();
    await page.keyboard.press('Control+o');
    const search = page.locator('.search-window input');
    await expect(search).toBeFocused();
    await search.fill('Эскиз');
    await search.press('Enter');
    await expect(page.locator('.search-window')).toHaveCount(0);
    const known = await ids();
    expect(known.sketch).toBeTruthy();
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.map()?.selectedId()))
      .toBe(known.sketch);
    // The flight's target has its full card (08 §6.2): its name is said there, not twice.
    await expect(page.locator('.map-card.is-full .map-card-name')).toHaveText('Эскиз');
    await expect(page.locator('.proto-map-label:not(.is-hover)')).toBeHidden();
    // Enter on a note: its window over the map, the map stays (08 §6.3).
    await page.keyboard.press('Enter');
    await expect(page.locator('.note-window h2')).toHaveText('Эскиз');
    await expect(ws).toHaveAttribute('data-view', '3d');
    // The search opens from its text here too, and gives the keys back (06 §1.1).
    const overMap = page.locator('.note-window .cm-content');
    await overMap.click();
    await page.keyboard.press('ControlOrMeta+o');
    await expect(page.locator('.search-window input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.search-window')).toHaveCount(0);
    await expect(overMap).toBeFocused();
    await expect(ws).toHaveAttribute('data-view', '3d');
    await page.locator('.note-window .window-close').click();
    await expect(page.locator('.note-window')).toHaveCount(0);
    // M with the star selected: back in 2D, in «Арт», with «Эскиз» selected.
    await page.keyboard.press('KeyM');
    await expect(ws).toHaveAttribute('data-view', '2d', { timeout: 30_000 });
    await expect(ws).toHaveAttribute('data-depth', '2');
    await expect(page.locator('.ins-title-name')).toHaveText('Эскиз');
    // A click on a star goes to it in 2D: «Идея» at the root.
    await toMap();
    const at = await page.evaluate(
      (id) => window.__strataWs?.map()?.screenOf(id ?? '') ?? null,
      known.idea,
    );
    expect(at).not.toBeNull();
    await page.mouse.click(at?.x ?? 0, at?.y ?? 0);
    await expect(ws).toHaveAttribute('data-view', '2d', { timeout: 30_000 });
    await expect(ws).toHaveAttribute('data-depth', '1');
    await expect(page.locator('.ins-title-name')).toHaveText('Идея');
    // I into the folder's cluster, U back to the space.
    await toMap();
    await page.keyboard.press('Control+o');
    await page.locator('.search-window input').fill('Арт');
    await page.locator('.search-window input').press('Enter');
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.map()?.selectedId()))
      .toBe(known.art);
    await page.keyboard.press('KeyI');
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.map()?.focusId()))
      .toBe(known.art);
    await page.keyboard.press('KeyU');
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.map()?.focusId()))
      .not.toBe(known.art);
  });

  test('Tab from outside the canvas puts the node beside, not on top (review 2026-10-24)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Рядом');
    const mid = await page.evaluate(() => {
      const ws = window.__strataWs;
      const r = ws?.view.canvas.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 0, y: 0 };
    });
    await createNode(page, mid.x, mid.y, 'Первая');
    // Nothing selected, the cursor over «Ноды», the keys still the canvas's.
    await page.keyboard.press('Escape');
    await page.locator('.layers-title').hover();
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Tab');
    await expect(page.locator('.tab-menu')).toBeVisible();
    await page.keyboard.type('Вторая');
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
    const gap = await page.evaluate(() => {
      const nodes = [...(window.__strataWs?.graph()?.nodes.values() ?? [])] as unknown as {
        x: number;
        y: number;
      }[];
      const [a, b] = nodes;
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    });
    expect(gap).toBeGreaterThan(60);
  });

  test('a subtask tick takes a click 4 px outside its square (WCAG 2.5.8)', async ({ page }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Цели');
    await createTask(page, 'Главная');
    const panel = page.locator('.ws-inspector');
    const sub = panel.getByLabel('Новая подзадача');
    await sub.fill('Шаг');
    await sub.press('Enter');
    const tick = panel.locator('.ins-tree .ins-tick').first();
    const b = await tick.boundingBox();
    expect(b).not.toBeNull();
    await page.mouse.click((b?.x ?? 0) - 4, (b?.y ?? 0) + (b?.height ?? 0) / 2);
    await expect(tick).toBeChecked();
  });

  test('a task becomes a project, a project a folder or a task (05 §4.2)', async ({ page }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Виды');
    await createTask(page, 'Сюжет');
    const kind = () =>
      page.evaluate(() => {
        const g = window.__strataWs?.graph();
        return [...(g?.nodes.values() ?? [])].find((n) => n.name === 'Сюжет')?.kind;
      });
    const menu = async (item: string) => {
      const p = await at(page, 'Сюжет');
      await page.mouse.click(p.x, p.y, { button: 'right' });
      await page.getByRole('menuitem', { name: item }).click();
    };
    // No «Открыть» for a task: it becomes a project to be dived into.
    await menu('Сделать проектом');
    await expect.poll(kind).toBe('project');
    await select(page, 'Сюжет');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '2');
    await page.keyboard.press('KeyU');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
    await menu('Сделать папкой');
    await expect.poll(kind).toBe('network');
    await menu('Сделать проектом');
    await expect.poll(kind).toBe('project');
    // Empty inside: a project can be a task again.
    await menu('Сделать задачей');
    await expect.poll(kind).toBe('task');
  });

  test("a network keeps its wires' style in the core: Shift+S and the menu (06 §6.2)", async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Нити');
    const shape = () => page.evaluate(() => window.__strataWs?.graph()?.wireShape);
    expect(await shape()).toBe('bezier');
    await page.mouse.move(640, 400);
    await page.keyboard.press('Shift+S');
    expect(await shape()).toBe('kinetic');
    // The right button on the bare canvas: the three styles, the one the
    // wires have ticked, Shift+S by the one after it.
    await page.mouse.click(640, 400, { button: 'right' });
    const style = (name: string) => page.getByRole('menuitemradio', { name });
    await expect(style('Кинетические нити')).toHaveAttribute('aria-checked', 'true');
    await expect(style('Нити Безье')).toHaveAttribute('aria-checked', 'false');
    await expect(style('Прямые нити')).toContainText('Shift+S');
    await style('Прямые нити').click();
    expect(await shape()).toBe('straight');
    // One step of undo each.
    await page.keyboard.press('Control+z');
    expect(await shape()).toBe('kinetic');
    await page.keyboard.press('Control+Shift+z');
    expect(await shape()).toBe('straight');
    await settled(page);
    await page.reload();
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    expect(await shape()).toBe('straight');
  });

  test('R and E flag the node under the cursor, Q no longer; a template is copied from Tab (05 §7, 06 §8, ADR-0014)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Флаги');
    await createNode(page, 500, 300, 'Баг');
    await createNode(page, 800, 300, 'Шаги');
    const flags = (name: string) =>
      page.evaluate((name) => {
        const g = window.__strataWs?.graph();
        const all = [...(g?.nodes.values() ?? [])].filter((x) => x.name === name);
        return all.map((n) => [n.key, n.template].map((f) => (f ? 1 : 0)).join(''));
      }, name);
    const bug = await at(page, 'Баг');
    await page.mouse.move(bug.x, bug.y);
    await page.keyboard.press('KeyR');
    expect(await flags('Баг')).toEqual(['10']);
    await page.keyboard.press('KeyR');
    expect(await flags('Баг')).toEqual(['00']);
    // Each switch is one step of undo.
    await page.keyboard.press('Control+z');
    expect(await flags('Баг')).toEqual(['10']);
    // «Пауза» is a task's status now (ADR-0014): `Q` sets nothing.
    await page.keyboard.press('KeyQ');
    await page.keyboard.press('KeyE');
    expect(await flags('Баг')).toEqual(['11']);

    // Nothing under the cursor: the selection; one lacks the flag — all get it.
    await page.keyboard.press('Control+a');
    await page.mouse.move(650, 600);
    await page.keyboard.press('KeyR');
    expect([...(await flags('Баг')), ...(await flags('Шаги'))]).toEqual(['11', '10']);

    // The right button's menu ticks the flags the node has; no «Пауза» in it.
    await page.keyboard.press('Escape');
    const steps = await at(page, 'Шаги');
    await page.mouse.click(steps.x, steps.y, { button: 'right' });
    await expect(page.getByRole('menuitemcheckbox', { name: 'Ключевая' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(page.getByRole('menuitemcheckbox', { name: 'Пауза' })).toHaveCount(0);
    // What a flag does is in its tooltip (owner 2026-11-15 asked what E is).
    await expect(
      page.getByRole('menuitemcheckbox', { name: 'Шаблон' }).locator('.context-menu-label'),
    ).toHaveAttribute('title', /«Шаблоны»/);
    await page.keyboard.press('Escape');

    // The template after `Tab`: its copy keeps its flags but «Шаблон».
    await page.mouse.move(650, 600);
    await page.keyboard.press('Tab');
    await expect(page.locator('.tab-menu-header', { hasText: 'Шаблоны' })).toBeVisible();
    await page.keyboard.type('Баг');
    await page.locator('.tab-menu-row', { hasText: 'Баг' }).first().click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '3');
    expect((await flags('Баг')).sort()).toEqual(['10', '11']);
    await settled(page);
    await page.keyboard.press('Control+z');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
  });

  test('«Приостановлено»: a task’s status in the panel dims its bubble and keeps it out of the roll-up; nothing shows over a bubble on hover (ADR-0014)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Пауза');
    // A task from the Tab menu, named at once.
    await page.mouse.move(640, 400);
    await page.keyboard.press('Tab');
    await page.keyboard.type('задача');
    await page.locator('.tab-menu-row', { hasText: 'Задача' }).first().click();
    await expect(page.locator('.name-input')).toBeVisible();
    await page.keyboard.type('Мультиплеер');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Мультиплеер']);
    const id = await idOf(page, 'Мультиплеер');
    await settled(page);
    await select(page, 'Мультиплеер');
    const panel = page.locator('.ws-inspector');
    await expect(panel).toBeVisible();
    // The status's list has it after «В работе», not final.
    const status = panel.getByLabel('Статус');
    const options = await status.locator('option').allTextContents();
    expect(options.indexOf('Приостановлено')).toBe(options.indexOf('В работе') + 1);
    await status.selectOption('paused');
    const state = () =>
      page.evaluate(async (id) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        return {
          canvas: ws.graph()?.nodes.get(id)?.status,
          core: (await ws.core.node(id)).status,
        };
      }, id);
    await expect.poll(state).toEqual({ canvas: 'paused', core: 'paused' });
    // One step of undo, as any field.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect.poll(state).toEqual({ canvas: 'open', core: undefined });
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(state).toEqual({ canvas: 'paused', core: 'paused' });
    // Kept: the network read again from the core.
    await page.reload();
    await page.locator('.home-open').click();
    await page.waitForFunction((id) => window.__strataWs?.graph()?.nodes.has(id) ?? false, id);
    await expect.poll(state).toEqual({ canvas: 'paused', core: 'paused' });
    // No buttons over a bubble the cursor rests on (the ring went, ADR-0014):
    // a click just above it falls on the empty canvas and clears the selection.
    const p = await at(page, 'Мультиплеер');
    await select(page, 'Мультиплеер');
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(400);
    const r = await page.evaluate((id) => {
      const ws = window.__strataWs as WsHook;
      const n = ws.view.nodeAt(id);
      return n ? n.r * ws.view.camera.zoom : 0;
    }, id);
    await page.mouse.click(p.x, p.y - r - 30);
    expect(await page.evaluate(() => window.__strataWs?.editor()?.selected ?? [])).toEqual([]);
  });

  test('Ctrl+O goes to a node anywhere with a flight; Shift+Enter opens; the trash gives back (09 §3.4)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Переход');
    const ws = page.locator('.workspace');
    await diveInto(page, 'Папка', 'Уровни');
    await createNode(page, 500, 300, 'Мельница');
    await settled(page);
    await page.keyboard.press('KeyU');
    await expect(ws).toHaveAttribute('data-depth', '1');
    const goto = page.locator('.search-window');
    const first = goto.locator('.tab-menu-row').first();
    await page.keyboard.press('Control+o');
    await goto.locator('input').fill('мельн');
    // The node first, where it lies on the right; «Создать» after it.
    await expect(first.locator('.tab-menu-label')).toHaveText('Мельница');
    await expect(first.locator('.tab-menu-detail')).toHaveText(/Уровни$/);
    await goto.locator('input').press('Enter');
    await expect(goto).toHaveCount(0);
    // Its network on the canvas, the node selected at the flight's end.
    await expect(ws).toHaveAttribute('data-depth', '2');
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Мельница');
    // An empty query offers the nodes visited last, but not the one chosen: one is there.
    await page.keyboard.press('Control+o');
    await expect(first).toHaveAttribute('data-row', 'command');
    await expect(goto.getByText('Мельница')).toHaveCount(0);
    await goto.locator('input').press('Escape');
    await page.keyboard.press('KeyU');
    await expect(ws).toHaveAttribute('data-depth', '1');
    await page.keyboard.press('Control+o');
    await expect(first).toContainText('Мельница');
    await goto.locator('input').press('Enter');
    await expect(ws).toHaveAttribute('data-depth', '2');
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Мельница');
    // A node in the trash is found too and comes back.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Delete');
    await expect(ws).toHaveAttribute('data-nodes', '0');
    await expect(page.locator('.layers-trash')).toBeVisible();
    await page.keyboard.press('Control+o');
    await goto.locator('input').fill('мельн');
    await expect(goto.locator('.tab-menu-header')).toHaveText(['В корзине', 'Создать']);
    await goto.locator('input').press('Enter');
    await expect(ws).toHaveAttribute('data-nodes', '1');
    // Shift+Enter opens: into a folder.
    await page.keyboard.press('KeyU');
    await expect(ws).toHaveAttribute('data-depth', '1');
    await page.keyboard.press('Control+o');
    await goto.locator('input').fill('уровни');
    await expect(first.locator('.tab-menu-label')).toHaveText('Уровни');
    await goto.locator('input').press('Shift+Enter');
    await expect(ws).toHaveAttribute('data-depth', '2');
  });

  test('one window in the middle of the screen for every key, the gecko and «Ноды»; Esc gives the keys back (✅ owner 2026-12-22, 09 §3.1)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Одно окно');
    await createNode(page, 500, 360, 'Мельница');
    const win = page.locator('.search-window');
    const input = win.locator('input');
    const canvas = page.locator('.proto-canvas canvas').first();
    const nodes = 'Найти ноду, команду или создать новую';
    const ways: [string, () => Promise<void>, string][] = [
      ['Ctrl+F', () => page.keyboard.press('Control+f'), nodes],
      ['Ctrl+O', () => page.keyboard.press('Control+o'), nodes],
      ['Ctrl+P', () => page.keyboard.press('Control+p'), 'Найти команду или ноду'],
      ['Tab', () => page.keyboard.press('Tab'), 'Имя новой ноды или поиск'],
      ['double click', () => page.mouse.dblclick(900, 620), 'Имя новой ноды или поиск'],
      ['the gecko', () => page.locator('[data-gecko-actor]').click(), nodes],
      ['«Ноды»', () => page.locator('.layers-search').click(), nodes],
    ];
    const spots: string[] = [];
    for (const [how, open, asks] of ways) {
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.mouse.move(900, 620);
      await open();
      await expect(win, how).toHaveCount(1);
      await expect(input, how).toBeFocused();
      await expect(input, how).toHaveAttribute('placeholder', asks);
      const b = await box(page, '.search-window');
      expect(Math.abs(b.x + b.width / 2 - 640), how).toBeLessThanOrEqual(1);
      spots.push([b.x, b.y, b.width].join(' '));
      await page.keyboard.press('Escape');
      await expect(win, how).toHaveCount(0);
      await expect(canvas, how).toBeFocused();
    }
    expect(new Set(spots).size, spots.join(' | ')).toBe(1);
    // A press beside it closes it and does nothing under it.
    await page.keyboard.press('Control+f');
    await page.mouse.click(900, 740);
    await expect(win).toHaveCount(0);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
  });

  test('Ctrl+F, Ctrl+O and Ctrl+P in the open window say what goes first; the query stays, chosen to be typed over (09 §3.1)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Что первым');
    await createNode(page, 500, 360, 'Отменить встречу');
    await createNode(page, 760, 460, 'Мельница');
    const win = page.locator('.search-window');
    const input = win.locator('input');
    const first = win.locator('.tab-menu-row').first();
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+f');
    await page.keyboard.type('отмен');
    await expect(first.locator('.tab-menu-label')).toHaveText('Отменить встречу');
    // There is a step to undo: its command goes first after `Ctrl+P`.
    await page.keyboard.press('Control+p');
    await expect(first.locator('.tab-menu-label')).toHaveText('Отменить');
    await expect(first.locator('.search-tail')).toHaveText('Ctrl+Z');
    await expect(win).toHaveCount(1);
    await expect(input).toHaveValue('отмен');
    await page.keyboard.press('Control+o');
    await expect(first.locator('.tab-menu-label')).toHaveText('Отменить встречу');
    await page.keyboard.type('мельн');
    await expect(input).toHaveValue('мельн');
    await expect(first.locator('.tab-menu-label')).toHaveText('Мельница');
    await page.keyboard.press('Escape');
    // From `Tab` the same: the node before «Создать», and nothing is made.
    await page.mouse.move(420, 620);
    await page.keyboard.press('Tab');
    await page.keyboard.type('мельн');
    await expect(first).toContainText('Заметка «мельн»');
    await page.keyboard.press('Control+f');
    await expect(first.locator('.tab-menu-label')).toHaveText('Мельница');
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    expect((await graphNow(page)).names).toEqual(['Мельница', 'Отменить встречу']);
  });

  test('Ctrl+F, Ctrl+O and Ctrl+P open the window from a note, a field of the panel and a board; Esc gives the keys back there (06 §1.1, 09 §3.1)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const files: string[] = [];
    page.on('filechooser', () => files.push('chooser'));
    await page.goto('/?plain');
    await createWorkspace(page, 'Отовсюду');
    await createNode(page, 430, 300, 'Черновик');
    await createNode(page, 430, 560, 'доска: Эскиз');
    await createTask(page, 'Записать звук');
    const win = page.locator('.search-window');
    const input = win.locator('input');
    const keys = [
      ['f', 'Найти ноду, команду или создать новую'],
      ['o', 'Найти ноду, команду или создать новую'],
      ['p', 'Найти команду или ноду'],
    ] as const;
    /** Each key opens the window from `at`, and `Esc` leaves the keys there. */
    const opensFrom = async (at: Locator) => {
      for (const [key, ask] of keys) {
        await expect(at).toBeFocused();
        await page.keyboard.press(`ControlOrMeta+${key}`);
        await expect(input).toBeFocused();
        await expect(input).toHaveAttribute('placeholder', ask);
        await page.keyboard.press('Escape');
        await expect(win).toHaveCount(0);
      }
      await expect(at).toBeFocused();
    };
    // A field of the panel: what was typed stays, and is typed on.
    const about = page.locator('.ws-inspector .ins-description .cm-content');
    await about.click();
    await page.keyboard.type('Дождь');
    await opensFrom(about);
    await page.keyboard.type(' и ветер');
    await expect(about).toHaveText('Дождь и ветер');
    // A note: its window stays under the search, `Esc` closes one at a time.
    await select(page, 'Черновик');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    const text = page.locator('.note-window .cm-content');
    await expect(text).toBeFocused();
    await page.keyboard.type('Река');
    await opensFrom(text);
    await page.keyboard.type(' течёт');
    await expect(text).toHaveText('Река течёт');
    if (process.platform === 'darwin') {
      // On a Mac `Ctrl+F` moves the caret in a text, as everywhere there.
      await page.keyboard.press('Control+f');
      await expect(win).toHaveCount(0);
      await expect(text).toBeFocused();
    }
    // What is chosen has the keys on the canvas, not the note one came from.
    await page.keyboard.press('ControlOrMeta+o');
    await page.keyboard.type('эскиз');
    await page.keyboard.press('Enter');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.proto-canvas canvas').first()).toBeFocused();
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Эскиз');
    // A board: Excalidraw's «open» asks for no file, its «find» takes nothing.
    await page.keyboard.press('Enter');
    const board = page.locator('.board-window .excalidraw').first();
    await expect(board).toBeVisible({ timeout: 30_000 });
    await board
      .locator('canvas')
      .last()
      .click({ position: { x: 120, y: 120 } });
    await opensFrom(board);
    await expect(page.locator('.board-window')).toHaveCount(1);
    expect(files).toEqual([]);
    // A palette's own field keeps the keys: the search does not open over it.
    await page.keyboard.press('Escape');
    await expect(page.locator('.board-window')).toHaveCount(0);
    await page.keyboard.press('KeyZ');
    const icons = page.getByRole('dialog').locator('input').first();
    await expect(icons).toBeFocused();
    await page.keyboard.press('ControlOrMeta+o');
    await expect(win).toHaveCount(0);
    await expect(icons).toBeFocused();
  });

  test('what the search opens is over the window it was asked from; from a window over the whole canvas it goes where one sees it (06 §2.2, 09 §3.2)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Сверху');
    await createNode(page, 430, 560, 'доска: Эскиз');
    await createNode(page, 560, 420, 'Черновик');
    const note = page.locator('.note-window');
    const board = page.locator('.board-window');
    const search = page.locator('.search-window');
    /** The window on top where the note and the board overlap, and a point of the note beside the board. */
    const stack = () =>
      page.evaluate(() => {
        const rect = (q: string) => (document.querySelector(q) as Element).getBoundingClientRect();
        const n = rect('.note-window');
        const b = rect('.board-window');
        const x = (Math.max(n.left, b.left) + Math.min(n.right, b.right)) / 2;
        const y = (Math.max(n.top, b.top) + Math.min(n.bottom, b.bottom)) / 2;
        const top = document.elementFromPoint(x, y)?.closest('.note-window, .board-window');
        return {
          top: top?.classList.contains('note-window') ? 'note' : top ? 'board' : 'none',
          beside: { x: (n.left + n.right) / 2, y: (b.bottom + n.bottom) / 2 },
          below: n.bottom - b.bottom,
        };
      });
    await select(page, 'Черновик');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(note.locator('.cm-content')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+o');
    await page.keyboard.type('эскиз');
    await page.keyboard.press('Shift+Enter');
    await expect(board.locator('.excalidraw').first()).toBeVisible({ timeout: 30_000 });
    await expect(note).toHaveCount(1);
    await expect.poll(async () => (await stack()).top).toBe('board');
    // A press on the note beneath brings it up again.
    const { beside, below } = await stack();
    expect(below).toBeGreaterThan(8);
    await page.mouse.click(beside.x, beside.y);
    await expect.poll(async () => (await stack()).top).toBe('note');
    // The note over the whole canvas: the search goes to the board's bubble, and the canvas is seen.
    await note.getByRole('button', { name: 'На весь экран · Shift+Enter' }).click();
    await expect(note).toHaveAttribute('data-mode', 'full');
    await note.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+o');
    await page.keyboard.type('эскиз');
    await page.keyboard.press('Enter');
    await expect(search).toHaveCount(0);
    await expect(note).toHaveAttribute('data-mode', 'float');
    await expect(page.locator('.proto-canvas canvas').first()).toBeFocused();
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Эскиз');
  });

  test('Tab wires a node to the selection, Ctrl+O goes to it: the key says what goes first and what Enter does (09 §3.1–3.2)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Связать или перейти');
    const ws = page.locator('.workspace');
    await makeFolder(page, 'Архив', 420, 300);
    await enter(page, 'Архив');
    await createNode(page, 560, 360, 'Мельница');
    await leave(page);
    await createNode(page, 820, 460, 'Дневник');
    await settled(page);
    const menu = page.locator('.search-window');
    const rows = menu.locator('.tab-menu-row');
    const mill = rows.filter({ hasText: 'Мельница' });
    // `Tab`, nothing selected: «Создать» first, the node below, where it lies
    // on its right.
    await page.mouse.move(300, 600);
    await page.keyboard.press('Tab');
    await page.keyboard.type('мельн');
    await expect(rows.first()).toContainText('Заметка «мельн»');
    await expect(mill.locator('.tab-menu-detail')).toHaveText(/Архив$/);
    // Nothing to wire it from: the node is gone to, as `Ctrl+O` does; nothing made.
    const from = menu.locator('.tab-menu-target');
    const acts = mill.locator('.search-act');
    await expect(from).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(acts).toHaveText(['Открыть', 'Показать здесь']);
    await mill.click();
    await expect(menu).toHaveCount(0);
    await expect(ws).toHaveAttribute('data-depth', '2');
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Мельница');
    await expect(ws).toHaveAttribute('data-nodes', '1');
    // A node selected: the same row is its appearance here, wired from it (05 §5, 06 §5.3).
    await leave(page);
    await select(page, 'Дневник');
    await page.keyboard.press('Tab');
    // The window says so: from what under its field, in the row what `Enter` does.
    await expect(from).toHaveText('Нить от «Дневник»');
    await page.keyboard.type('мельн');
    await expect(rows.first()).toContainText('Заметка «мельн»');
    await page.keyboard.press('ArrowDown');
    await expect(acts).toHaveText(['Связать', 'Открыть']);
    await expect(acts.first()).toHaveAttribute('title', 'Связать · Enter');
    await acts.first().click();
    await expect(ws).toHaveAttribute('data-nodes', '3');
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Дневник→Мельница']);
    // `Shift+Tab`: a sibling, wired from the same node.
    await select(page, 'Мельница');
    await page.keyboard.press('Shift+Tab');
    await expect(from).toHaveText('Нить от «Дневник»');
    await page.keyboard.press('Escape');
    // `Ctrl+O`: the nodes first, «Создать» after them.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+o');
    await expect(menu.locator('input')).toBeFocused();
    await page.keyboard.type('мельн');
    await expect(menu.locator('.tab-menu-header')).toHaveText(['Ноды', 'Создать']);
    await expect(rows.first().locator('.tab-menu-label')).toHaveText('Мельница');
    await expect(rows.first().locator('.tab-menu-detail')).toHaveText('на этом холсте');
    await expect(from).toHaveCount(0);
    // A note made from it stands in the middle of the canvas, wired from nothing.
    await menu.locator('input').fill('Идея');
    await expect(rows.first()).toContainText('Заметка «Идея»');
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-nodes', '4');
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Дневник→Мельница']);
  });

  test('«назад» with nowhere to go back to is grey and first: Enter undoes nothing (09 §3.5)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Назад некуда');
    const ws = page.locator('.workspace');
    await createNode(page, 420, 600, 'Мельница');
    await createNode(page, 700, 600, 'Дневник');
    const win = page.locator('.search-window');
    const first = win.locator('.tab-menu-row').first();
    await page.keyboard.press('Control+f');
    await page.keyboard.type('назад');
    await expect(first).toHaveClass(/is-unavailable/);
    await expect(first.locator('.tab-menu-label')).toHaveText('Назад');
    await expect(first.locator('.tab-menu-detail')).toHaveText('Назад некуда');
    // The window stays with its reason; the last step is not taken back.
    await page.keyboard.press('Enter');
    await expect(win).toHaveCount(1);
    await expect(ws).toHaveAttribute('data-nodes', '2');
    await page.keyboard.press('Escape');
    // Somewhere to go: the same word goes there.
    await makeFolder(page, 'Архив', 560, 720);
    await enter(page, 'Архив');
    await page.keyboard.press('Control+f');
    await page.keyboard.type('назад');
    await expect(first).not.toHaveClass(/is-unavailable/);
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-depth', '1');
    await expect(ws).toHaveAttribute('data-nodes', '3');
  });

  test('a list longer than its rows says how many more, «Ещё N» shows them by the keys and the mouse (09 §3.2)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Длинный список');
    const ws = page.locator('.workspace');
    await createNode(page, 600, 420, 'Дождь');
    // Sixteen of them: all chosen and copied, four times.
    for (const n of [2, 4, 8, 16]) {
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+d');
      await expect(ws).toHaveAttribute('data-nodes', String(n));
    }
    await settled(page);
    const win = page.locator('.search-window');
    const nodes = win.locator('[data-row="node"]');
    const more = win.locator('[data-row="more"]');
    const current = win.locator('.tab-menu-row.is-current');
    await page.keyboard.press('Control+f');
    await page.keyboard.type('дождь');
    await expect(nodes).toHaveCount(10);
    await expect(more).toHaveText('Ещё 6');
    // From the foot up: «Выделить на холсте», then it.
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(current).toHaveText('Ещё 6');
    await page.keyboard.press('Enter');
    // The window stays, on the first of the rows it was in place of.
    await expect(nodes).toHaveCount(16);
    await expect(more).toHaveCount(0);
    await expect(nodes.nth(10)).toHaveClass(/is-current/);
    await expect(win.locator('input')).toBeFocused();
    // Another query begins with the first rows again; the mouse does the same.
    await win.locator('input').fill('дожд');
    await expect(nodes).toHaveCount(10);
    await more.click();
    await expect(nodes).toHaveCount(16);
    // A path's list too (09 §4.4): what lies in the network it names.
    await win.locator('input').fill('/');
    await expect(nodes).toHaveCount(12);
    await expect(more).toHaveText('Ещё 4');
    // `Tab` completes a name, and this row has none.
    await page.keyboard.press('ArrowUp');
    await expect(current).toHaveText('Ещё 4');
    await page.keyboard.press('Tab');
    await expect(win.locator('input')).toHaveValue('/');
    await page.keyboard.press('Enter');
    await expect(nodes).toHaveCount(16);
  });

  test('a third click on what a double click opened chooses nothing and closes nothing (06 §5.1, 09 §3.2)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Лишний щелчок');
    const ws = page.locator('.workspace');
    const win = page.locator('.search-window');
    /** One more click of the series, as the browser counts it. */
    const again = async (n: number) => {
      await page.mouse.down({ clickCount: n });
      await page.mouse.up({ clickCount: n });
    };
    // The window comes up under the pointer, a row of «Создать» right there.
    await page.mouse.dblclick(640, 262);
    await expect(win.locator('.tab-menu-row')).toHaveCount(7);
    expect(
      await page.evaluate(
        () => document.elementFromPoint(640, 262)?.closest('.tab-menu-row') !== null,
      ),
    ).toBe(true);
    await again(3);
    await again(4);
    await expect(win).toHaveCount(1);
    await expect(ws).toHaveAttribute('data-nodes', '0');
    await page.keyboard.press('Escape');
    // Beside the window the third click would close it at once.
    await page.mouse.dblclick(1100, 320);
    await expect(win).toHaveCount(1);
    await again(3);
    await expect(win).toHaveCount(1);
    await expect(win.locator('input')).toBeFocused();
    // A click of its own is a choice, though the mouse has not moved since.
    await page.keyboard.press('Escape');
    await page.mouse.dblclick(640, 262);
    await expect(win.locator('.tab-menu-row')).toHaveCount(7);
    await again(1);
    await expect(win).toHaveCount(0);
    await expect(ws).toHaveAttribute('data-nodes', '1');
  });

  test('a double click on a row is one choice: the canvas under the window gets none of it (09 §3.2)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Двойной щелчок');
    const ws = page.locator('.workspace');
    const win = page.locator('.search-window');
    await createNode(page, 420, 640, 'Мельница');
    await expect(page.locator('.ws-inspector')).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('мельн');
    const row = win.locator('.tab-menu-row').first();
    await expect(row).toContainText('Мельница');
    const at = await row.boundingBox();
    if (!at) throw new Error('no row');
    const [x, y] = [at.x + 200, at.y + at.height / 2];
    await page.mouse.dblclick(x, y);
    await expect(win).toHaveCount(0);
    await expect(page.locator('.ws-inspector')).toContainText('Мельница');
    // The series is over: a click there is the canvas's own again.
    await page.waitForTimeout(600);
    await expect(page.locator('.ws-inspector')).toHaveCount(1);
    await expect(ws).toHaveAttribute('data-nodes', '1');
    await page.mouse.click(640, 700);
    await expect(page.locator('.ws-inspector')).toHaveCount(0);
  });

  test('Ctrl+\\ opens a second canvas beside the first: its own network, the active one framed; a bubble dropped on it moves there, Alt+Ctrl+Shift places an appearance, Ctrl+Z takes it back in both (☑ Q-06-27, ADR-0015)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Два холста');
    const ws = page.locator('.workspace');
    await makeFolder(page, 'Архив', 420, 300);
    await createNode(page, 700, 460, 'Мельница');
    await createNode(page, 560, 560, 'Дневник');
    await settled(page);
    const root = (await panesNow(page)).nets[0];
    // The second canvas: the same network, active, framed.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+Backslash');
    await expect(ws).toHaveAttribute('data-split', 'on');
    await expect(ws).toHaveAttribute('data-active', 'second');
    await expect(page.locator('.proto-canvas[data-pane="second"]')).toHaveClass(/is-active/);
    await expect.poll(async () => (await panesNow(page)).nets).toEqual([root, root]);
    // Into «Архив» there; the first canvas stays at the root.
    const archive = await atIn(page, 'second', 'Архив');
    await page.mouse.click(archive.x, archive.y);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await panesNow(page)).second).toEqual([]);
    expect((await panesNow(page)).first).toEqual(['Архив', 'Дневник', 'Мельница']);
    await expect(ws).toHaveAttribute('data-depth', '2');
    // The other canvas's way, in words, under its corner: a click makes it active.
    await expect(page.locator('.ws-path-beside')).toHaveCount(0);
    // A bubble of the first canvas dropped on the second: it moves into «Архив».
    const mill = await atIn(page, 'first', 'Мельница');
    const into = await page.locator('.proto-canvas[data-pane="second"]').boundingBox();
    if (!into) throw new Error('no second canvas');
    const drop = { x: into.x + into.width / 3, y: into.y + into.height / 2 };
    await page.mouse.move(mill.x, mill.y);
    await page.mouse.down();
    await page.mouse.move(mill.x + 30, mill.y + 10, { steps: 4 });
    await page.mouse.move(drop.x, drop.y, { steps: 12 });
    await page.mouse.up();
    await expect.poll(async () => (await panesNow(page)).second).toEqual(['Мельница']);
    expect(await panesNow(page)).toMatchObject({
      active: 'second',
      first: ['Архив', 'Дневник'],
    });
    expect(await parentOf(page, 'Мельница')).toBe('Архив');
    expect(await page.evaluate(() => window.__strataWs?.editor()?.selected.length)).toBe(1);
    // One step: undo takes it back on both canvases.
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await panesNow(page)).second).toEqual([]);
    await expect
      .poll(async () => (await panesNow(page)).first)
      .toEqual(['Архив', 'Дневник', 'Мельница']);
    // `Alt+Ctrl+Shift`: an appearance there, the node stays here too (05 §5).
    const diary = await atIn(page, 'first', 'Дневник');
    await page.keyboard.down('Alt');
    await page.keyboard.down('Control');
    await page.keyboard.down('Shift');
    await page.mouse.move(diary.x, diary.y);
    await page.mouse.down();
    await page.mouse.move(diary.x + 30, diary.y + 10, { steps: 4 });
    await page.mouse.move(drop.x, drop.y, { steps: 12 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await page.keyboard.up('Control');
    await page.keyboard.up('Alt');
    await expect.poll(async () => (await panesNow(page)).second).toEqual(['Дневник']);
    expect((await panesNow(page)).first).toEqual(['Архив', 'Дневник', 'Мельница']);
    const diaryId = await idOf(page, 'Дневник');
    await expect.poll(() => placement(page, diaryId)).toEqual({ appearance: true, places: 2 });
    // A folder may not go into itself (05 §14 rule 5): «⊘» by the cursor, nothing moves.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    const folder = await atIn(page, 'first', 'Архив');
    await page.mouse.move(folder.x, folder.y);
    await page.mouse.down();
    await page.mouse.move(folder.x + 30, folder.y + 10, { steps: 4 });
    await page.mouse.move(drop.x, drop.y, { steps: 12 });
    await expect(page.locator('.ws-cursor-note')).toHaveText('Папка не ляжет сама в себя');
    await page.mouse.up();
    await expect(page.locator('.ws-cursor-note')).toHaveCount(0);
    expect(await parentOf(page, 'Архив')).toBe('Два холста');
    // The keys are the active canvas's: `U` there goes up there only. (The
    // panel open for «Архив» covers the second canvas's right part.)
    await page.mouse.click(into.x + 40, into.y + 40);
    await expect(ws).toHaveAttribute('data-active', 'second');
    await page.keyboard.press('KeyU');
    await expect.poll(async () => (await panesNow(page)).nets).toEqual([root, root]);
    // The search window stands in the middle of the screen whichever canvas is
    // active (✅ owner 2026-12-22); what it makes goes to the active one.
    const second = await box(page, '.proto-canvas[data-pane="second"]');
    const win = page.locator('.search-window');
    for (const key of ['Tab', 'Control+o', 'Control+p', 'Control+f']) {
      await page.mouse.move(second.x + second.width / 2, second.y + 160);
      await page.keyboard.press(key);
      const b = await box(page, '.search-window');
      expect(Math.abs(b.x + b.width / 2 - 640), key).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await expect(win, key).toHaveCount(0);
    }
    await expect(ws).toHaveAttribute('data-active', 'second');
    // `Ctrl+\` closes it; it opens again where it was.
    await page.keyboard.press('Control+Backslash');
    await expect(ws).toHaveAttribute('data-split', 'off');
    await expect(page.locator('.proto-canvas[data-pane="second"]')).toHaveCount(0);
    await expect(ws).toHaveAttribute('data-active', 'first');
  });

  test('the canvas beside follows a background set on the other, its undo too; making a canvas active fades in no ground of before (07 §7.4, ADR-0015, ☑ B5)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // The full Scene: the grounds are painted.
    await page.goto('/');
    await createWorkspace(page, 'Два фона');
    const ws = page.locator('.workspace');
    await makeFolder(page, 'Папка', 420, 300);
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+Backslash');
    await expect(ws).toHaveAttribute('data-active', 'second');
    // The second canvas into «Папка», which shows the workspace's background.
    const folder = await atIn(page, 'second', 'Папка');
    await page.mouse.click(folder.x, folder.y);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await panesNow(page)).second).toEqual([]);
    /** The source of the ground painted on each canvas. */
    const grounds = () =>
      page.evaluate(() => {
        const ps = (window.__strataWs as WsHook).panes();
        const source = (p: PaneHook | null) =>
          (/"source":"([^"]+)"/.exec(p?.ground ?? '') ?? [])[1] ?? null;
        return [source(ps.first), source(ps.second)];
      });
    await expect.poll(grounds).toEqual(['preset:fog', 'preset:fog']);
    // The first canvas active, at the root: «Фон…» → «Сумерки». The second
    // follows without a click.
    const first = await box(page, '.proto-canvas[data-pane="first"]');
    await page.mouse.click(first.x + 60, first.y + first.height - 80);
    await expect(ws).toHaveAttribute('data-active', 'first');
    await page.mouse.click(first.x + 60, first.y + first.height - 80, { button: 'right' });
    await page.locator('.context-menu').getByText('Фон…', { exact: true }).click();
    await page.locator('.bg-palette').getByRole('option', { name: 'Сумерки' }).click();
    await expect.poll(grounds).toEqual(['preset:dusk', 'preset:dusk']);
    // Each canvas made active in turn right after the step: no ground fades
    // in on either, the old one least of all (the step's own crossfade over first).
    type Layer = { state(): { fading: boolean } };
    const fadingNow = () =>
      page.evaluate(() => {
        const ps = (window.__strataWs as WsHook).panes();
        return [ps.first, ps.second].map(
          (p) =>
            (p?.view as unknown as { background: Layer } | undefined)?.background.state().fading,
        );
      });
    await expect.poll(fadingNow).toEqual([false, false]);
    const fades = page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const ps = (window.__strataWs as WsHook).panes();
          const layers = [ps.first, ps.second].map(
            (p) => (p?.view as unknown as { background: Layer } | undefined)?.background,
          );
          let saw = false;
          const t0 = performance.now();
          const tick = () => {
            if (layers.some((l) => l?.state().fading)) saw = true;
            if (performance.now() - t0 > 3000) resolve(saw);
            else requestAnimationFrame(tick);
          };
          tick();
        }),
    );
    const second = await box(page, '.proto-canvas[data-pane="second"]');
    await page.mouse.click(second.x + 60, second.y + 60);
    await expect(ws).toHaveAttribute('data-active', 'second');
    await page.mouse.click(first.x + 60, first.y + first.height - 80);
    await expect(ws).toHaveAttribute('data-active', 'first');
    expect(await fades).toBe(false);
    expect(await grounds()).toEqual(['preset:dusk', 'preset:dusk']);
    await expect(ws).toHaveAttribute('data-background', 'preset:dusk');
    // Its undo on the first: the second back too; and its redo.
    await page.keyboard.press('Control+z');
    await expect.poll(grounds).toEqual(['preset:fog', 'preset:fog']);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(grounds).toEqual(['preset:dusk', 'preset:dusk']);
  });

  test('M on a split screen: the second canvas goes first, the star map opens from the first (ADR-0015)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Карта');
    await createNode(page, 600, 400, 'Звезда');
    await settled(page);
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+Backslash');
    const ws = page.locator('.workspace');
    await expect(ws).toHaveAttribute('data-active', 'second');
    await page.keyboard.press('KeyM');
    await expect(ws).toHaveAttribute('data-split', 'off');
    await expect(ws).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
  });

  test('Ctrl+F finds nodes and commands in one list: the matches light up, «Выделить на холсте» takes them all, Esc gives back (09 §3.2–3.3)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Найти');
    await createTask(page, 'Анимация удара');
    await createNode(page, 900, 250, 'Аниматик');
    await createNode(page, 900, 550, 'Звук');
    await select(page, 'Звук');
    const names = (of: 'lit' | 'selected') =>
      page.evaluate((of) => {
        const ws = window.__strataWs;
        const g = ws?.graph();
        const ids = of === 'lit' ? ws?.view.lens : ws?.editor()?.selected;
        return ids ? [...ids].map((id) => g?.nodes.get(id)?.name).sort() : null;
      }, of);
    const win = page.locator('.search-window');
    const field = win.locator('input');
    const labels = win.locator('.tab-menu-label');
    const current = win.locator('.tab-menu-row.is-current .tab-menu-label');
    // A mask, then a kind too, as in Houdini Find: the rest dims (07 §4.5).
    await page.keyboard.press('Control+f');
    await field.fill('аним*');
    await expect(labels).toHaveText(['Выделить на холсте 2 ноды', 'Анимация удара', 'Аниматик']);
    // The lens follows the rows' render: an effect after it (WebKit under load).
    await expect.poll(() => names('lit')).toEqual(['Аниматик', 'Анимация удара']);
    await field.fill('аним* @задача');
    await expect(labels).toHaveText(['Анимация удара']);
    await expect.poll(() => names('lit')).toEqual(['Анимация удара']);
    // Esc: the selection as it was, nothing dimmed.
    await field.press('Escape');
    await expect(win).toHaveCount(0);
    expect(await names('selected')).toEqual(['Звук']);
    await expect.poll(() => names('lit')).toBeNull();
    // A filter's first row takes every match on the canvas.
    await page.keyboard.press('Control+f');
    await field.fill('аним*');
    await expect(current).toHaveText('Выделить на холсте 2 ноды');
    await field.press('Enter');
    await expect(win).toHaveCount(0);
    expect(await names('selected')).toEqual(['Аниматик', 'Анимация удара']);
    await expect.poll(() => names('lit')).toBeNull();
    // A typo still finds the node meant; Enter goes to it.
    await page.keyboard.press('Control+f');
    await field.fill('анимцаия');
    await expect(current).toHaveText('Анимация удара');
    await field.press('Enter');
    await expect(win).toHaveCount(0);
    await expect.poll(() => names('selected')).toEqual(['Анимация удара']);
    // A command in plain words runs from the same list.
    await page.keyboard.press('Control+f');
    await field.fill('покрасить');
    await expect(current).toHaveText('Цвет ноды');
    await field.press('Enter');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.color-palette')).toBeVisible();
  });

  test('«Ноды» have the search at their top: its button opens the window, the tree stays whole (09 §3.1)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Поиск в «Нодах»');
    await diveInto(page, 'Папка', 'Уровни');
    await createNode(page, 500, 300, 'Мельница');
    await createNode(page, 800, 300, 'Река');
    await settled(page);
    const rows = page.locator('.ws-layers .layer-label');
    await expect(rows).toHaveText(['Уровни', 'Мельница', 'Река']);
    const button = page.locator('.ws-layers').getByRole('button', { name: 'Поиск', exact: true });
    const win = page.locator('.search-window');
    await button.click();
    await expect(win.locator('input')).toBeFocused();
    // The other keyboard layout finds too (09 §2.4).
    await page.keyboard.type('vtkmybwf');
    await expect(win.locator('.tab-menu-row.is-current .tab-menu-label')).toHaveText('Мельница');
    await expect(rows).toHaveText(['Уровни', 'Мельница', 'Река']);
    await page.keyboard.press('Enter');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Мельница');
    // Reached by the keys, the button has them back after `Esc` (06 §1.1).
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(win.locator('input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  test('a [[link]] to no node is a ghost: a click makes the note, Shift+click its kind (05 §8.5, 06 §14)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Призраки');
    await createNode(page, 500, 360, 'Дневник');
    const ghosts = () =>
      page.evaluate(() =>
        [...(window.__strataWs?.graph()?.nodes.values() ?? [])]
          .filter((n) => n.ghostOf)
          .map((n) => n.name)
          .sort(),
      );
    await select(page, 'Дневник');
    await page.keyboard.press('Enter');
    const editor = page.locator('.note-window .cm-content');
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('Позже: [[Идея]]', { delay: 30 });
    await expect.poll(ghosts).toEqual(['Идея']);
    await page.locator('.note-window .window-close').click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    expect((await graphNow(page)).edges).toEqual(['Дневник→Идея']);

    // A ghost is not dragged: it stands by its note (06 §14).
    const id = await idOf(page, 'Идея');
    const spot = () =>
      page.evaluate((id) => {
        const n = window.__strataWs?.graph()?.nodes.get(id);
        return n ? [Math.round(n.x), Math.round(n.y)] : null;
      }, id);
    const before = await spot();
    const g = await at(page, 'Идея');
    await page.mouse.move(g.x, g.y);
    await page.mouse.down();
    await page.mouse.move(g.x + 60, g.y + 40, { steps: 5 });
    await page.mouse.up();
    expect(await spot()).toEqual(before);
    await expect.poll(ghosts).toEqual(['Идея']);

    // A click: the note in its place, the ghost's wire now the note's; undo brings it back.
    await page.mouse.click(g.x, g.y);
    await expect.poll(ghosts).toEqual([]);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
    await settled(page);
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Дневник→Идея']);
    const made = await idOf(page, 'Идея');
    expect(await page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.kind, made)).toBe(
      'note',
    );
    await page.keyboard.press('Control+z');
    await expect.poll(ghosts).toEqual(['Идея']);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    await settled(page);
    await expect.poll(ghosts).toEqual(['Идея']);

    // Shift+click: the search window with the kinds for its name.
    const q = await at(page, 'Идея');
    await page.keyboard.down('Shift');
    await page.mouse.click(q.x, q.y);
    await page.keyboard.up('Shift');
    await expect(page.locator('.tab-menu-row')).toHaveCount(7);
    await page.locator('.tab-menu-row', { hasText: 'Задача: Идея' }).click();
    await expect.poll(ghosts).toEqual([]);
    await settled(page);
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Дневник→Идея']);
    const task = await idOf(page, 'Идея');
    expect(await page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.kind, task)).toBe(
      'task',
    );
  });

  test('back, forward, ` and the quick marks go where one has been (09 §6.1–6.2, 06 §10.3)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'История');
    const depth = page.locator('.workspace');
    const back = page.getByRole('button', { name: 'Назад (Alt+←)' });
    const forward = page.getByRole('button', { name: 'Вперёд (Alt+→)' });
    await expect(back).toBeDisabled();
    await diveInto(page, 'Папка', 'Глава');
    await expect(back).toBeEnabled();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(depth).toHaveAttribute('data-depth', '1');
    await expect(forward).toBeEnabled();
    await page.keyboard.press('Alt+ArrowRight');
    await expect(depth).toHaveAttribute('data-depth', '2');
    // ` goes to the last place and back again.
    await page.keyboard.press('Backquote');
    await expect(depth).toHaveAttribute('data-depth', '1');
    await page.keyboard.press('Backquote');
    await expect(depth).toHaveAttribute('data-depth', '2');
    // The bar's buttons too.
    await back.click();
    await expect(depth).toHaveAttribute('data-depth', '1');
    await forward.click();
    await expect(depth).toHaveAttribute('data-depth', '2');

    // A quick mark: hold 1 here, go up, press 1 — back here; the right button clears it.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.down('Digit1');
    await page.waitForTimeout(700);
    await page.keyboard.up('Digit1');
    const mark = page.locator('.ws-mark');
    await expect(mark).toHaveCount(1);
    await expect(mark).toHaveAttribute(
      'title',
      'Метка 1: Глава · клик — перейти, правая кнопка — убрать',
    );
    await page.keyboard.press('KeyU');
    await expect(depth).toHaveAttribute('data-depth', '1');
    await page.keyboard.press('Digit1');
    await expect(depth).toHaveAttribute('data-depth', '2');
    await page.keyboard.press('KeyU');
    await expect(depth).toHaveAttribute('data-depth', '1');
    await mark.click();
    await expect(depth).toHaveAttribute('data-depth', '2');
    await mark.click({ button: 'right' });
    await expect(mark).toHaveCount(0);

    // The minimap: a click puts the camera there (06 §10.3).
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('KeyO');
    const mini = await box(page, '.canvas-minimap');
    const camera = () =>
      page.evaluate(() => {
        const c = window.__strataWs?.view.camera as unknown as { x: number; y: number };
        return [Math.round(c.x), Math.round(c.y)];
      });
    const before = await camera();
    await page.mouse.click(mini.x + 12, mini.y + 12);
    await expect.poll(camera).not.toEqual(before);
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('KeyO');
    await expect(page.locator('.canvas-minimap')).toBeHidden();

    // The arrows walk the canvas, PgDn and PgUp the chain (06 §10.3).
    await createNode(page, 500, 300, 'Верх');
    await createNode(page, 500, 520, 'Низ');
    await createNode(page, 800, 300, 'Справа');
    const top = await at(page, 'Верх');
    const bottom = await at(page, 'Низ');
    // A wire from «Верх» to «Низ», from the port ring just outside the bubble.
    const r = await page.evaluate(
      (id) => {
        const ws = window.__strataWs as WsHook;
        const p = ws.view.nodeAt(id);
        return p ? p.r * (ws.view.camera as unknown as { zoom: number }).zoom : 20;
      },
      await idOf(page, 'Верх'),
    );
    await page.mouse.move(top.x, top.y + Math.max(r, 12) + Math.max(8, 0.25 * r) / 2);
    await page.mouse.down();
    await page.mouse.move(top.x, (top.y + bottom.y) / 2, { steps: 10 });
    await page.mouse.move(bottom.x, bottom.y, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Верх→Низ']);
    await select(page, 'Верх');
    const selected = () =>
      page.evaluate(() => {
        const ws = window.__strataWs;
        return (ws?.editor()?.selected ?? []).map((id) => ws?.graph()?.nodes.get(id)?.name);
      });
    await page.keyboard.press('ArrowRight');
    await expect.poll(selected).toEqual(['Справа']);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(selected).toEqual(['Верх']);
    await page.keyboard.press('PageDown');
    await expect.poll(selected).toEqual(['Низ']);
    await page.keyboard.press('PageUp');
    await expect.poll(selected).toEqual(['Верх']);
    // Shift and the arrows go along wires only (owner 2026-11-15): «Справа»
    // is no neighbour of «Верх» by wire, «Низ» is; the camera stays.
    const camAt = () =>
      page.evaluate(() => {
        const c = window.__strataWs?.view.camera as unknown as { x: number; y: number };
        return { x: c.x, y: c.y };
      });
    const still = await camAt();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(selected).toEqual(['Низ']);
    await page.keyboard.press('Shift+ArrowUp');
    await expect.poll(selected).toEqual(['Верх']);
    expect(await camAt()).toEqual(still);
  });

  test("Ctrl+P: «/» goes on as a path, «?» opens the keys, what cannot run is grey with the reason, the bar's steps run (09 §3.5)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Префиксы');
    await makeFolder(page, 'Архив', 520, 320);
    await page.mouse.click(400, 650);
    const win = page.locator('.search-window');
    const input = win.locator('input');
    const current = win.locator('.tab-menu-row.is-current .tab-menu-label');
    // `/`: the same window takes a path (09 §4.4).
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+p');
    await page.keyboard.type('/Архив');
    await expect(input).toHaveValue('/Архив');
    await expect(current).toHaveText('Архив');
    await page.keyboard.press('Enter');
    await expect(win).toHaveCount(0);
    const archive = await idOf(page, 'Архив');
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.editor()?.selected))
      .toEqual([archive]);
    // `?`: «Клавиши».
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+p');
    await page.keyboard.type('?');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.help-window')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.help-window')).toHaveCount(0);
    // Nothing chosen: «Удалить» is grey, why — on its right.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+p');
    await input.fill('удалить');
    const grey = win.locator('.tab-menu-row.is-unavailable').first();
    await expect(grey).toHaveClass(/is-current/);
    await expect(grey.locator('.tab-menu-detail')).toHaveText('Ничего не выделено');
    await expect(grey).toHaveAttribute('aria-disabled', 'true');
    // It does not run, by the key or by the mouse: the window stays.
    await input.press('Enter');
    await grey.click({ force: true });
    await expect(win).toBeVisible();
    await expect(input).toBeFocused();
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    // The tab bar's steps: «Настройки».
    await input.fill('настройки');
    await expect(current).toHaveText('Настройки');
    await input.press('Enter');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.settings')).toBeVisible();
  });

  test('Ctrl+P runs a command found in either language; the last ones come first (09 §3.5)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Палитра');
    await createNode(page, 500, 360, 'Север');
    const palette = page.locator('.search-window');
    const input = palette.locator('input');
    const rows = palette.locator('.tab-menu-row');
    // A pointer resting where the rows open chooses none: the first is current.
    await page.keyboard.press('Control+p');
    const fifth = await rows.nth(4).boundingBox();
    if (!fifth) throw new Error('no fifth row');
    await input.press('Escape');
    await page.mouse.move(fifth.x + 20, fifth.y + fifth.height / 2);
    await page.keyboard.press('Control+p');
    await expect(rows.first()).toHaveClass(/is-current/);
    await expect(palette.locator('.tab-menu-row.is-current')).toHaveCount(1);
    // A move over a row makes it current.
    await page.mouse.move(fifth.x + 40, fifth.y + fifth.height / 2);
    await page.mouse.move(fifth.x + 60, fifth.y + fifth.height / 2);
    await expect(rows.nth(4)).toHaveClass(/is-current/);
    await input.press('Escape');
    await page.mouse.move(20, 780);
    // The minimap by its English name.
    await page.keyboard.press('Control+p');
    await input.fill('minimap');
    await expect(palette.locator('.tab-menu-row').first()).toContainText('Мини-карта');
    await expect(palette.locator('.tab-menu-row').first().locator('.search-tail')).toHaveText('O');
    await input.press('Enter');
    await expect(palette).toHaveCount(0);
    await expect(page.locator('.canvas-minimap')).toBeVisible();
    // Again: «Недавние» first, the minimap there; Enter at once closes it again.
    await page.keyboard.press('Control+p');
    await expect(palette.locator('.tab-menu-header').first()).toHaveText('Недавние');
    await expect(palette.locator('.tab-menu-row').first()).toContainText('Мини-карта');
    await input.press('Enter');
    await expect(page.locator('.canvas-minimap')).toBeHidden();
    // A node chosen: «Переименовать» opens its name field.
    await select(page, 'Север');
    await page.keyboard.press('Control+p');
    await input.fill('переим');
    await input.press('Enter');
    await expect(page.locator('.name-input')).toBeVisible();
    await page.keyboard.press('Escape');
    // On the star map too: the canvas's commands are not there, the map's are.
    const ws = page.locator('.workspace');
    await page.getByRole('button', { name: 'Холст или звёздная карта (M)' }).click();
    await expect(ws).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
    await page.keyboard.press('Control+p');
    await expect(input).toBeFocused();
    await expect(palette.locator('.tab-menu-row', { hasText: 'Разложить' })).toHaveCount(0);
    await input.fill('star map');
    await expect(palette.locator('.tab-menu-row').first()).toContainText('Звёздная карта');
    await input.press('Enter');
    await expect(ws).toHaveAttribute('data-view', '2d', { timeout: 30_000 });
  });

  test('Ctrl+P with a node’s name goes to the node, on the star map too: no second window (09 §3.2)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Мимо команд');
    await createNode(page, 500, 360, 'Мельница');
    await createNode(page, 760, 460, 'Дневник');
    const win = page.locator('.search-window');
    const input = win.locator('input');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+p');
    await input.fill('Мельница');
    // The combobox names its option (WCAG 4.1.2).
    const row = win.locator('.tab-menu-row.is-current');
    await expect(row).toHaveAttribute('role', 'option');
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await expect(row.locator('.tab-menu-label')).toHaveText('Мельница');
    const id = await row.getAttribute('id');
    expect(id).not.toBeNull();
    await expect(input).toHaveAttribute('role', 'combobox');
    await expect(input).toHaveAttribute('aria-expanded', 'true');
    await expect(input).toHaveAttribute('aria-activedescendant', id ?? '');
    await input.press('Enter');
    await expect(win).toHaveCount(0);
    const mill = await idOf(page, 'Мельница');
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.editor()?.selected))
      .toEqual([mill]);
    // On the star map: a click on its row flies to the star.
    const diary = await idOf(page, 'Дневник');
    const ws = page.locator('.workspace');
    await page.getByRole('button', { name: 'Холст или звёздная карта (M)' }).click();
    await expect(ws).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
    await page.keyboard.press('Control+p');
    await input.fill('Дневник');
    await expect(row.locator('.tab-menu-label')).toHaveText('Дневник');
    await row.click();
    await expect(win).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.map()?.selectedId()))
      .toBe(diary);
    await expect(ws).toHaveAttribute('data-view', '3d');
  });

  test('a rename rewrites the [[links]] that named the node, in an open note too (13 §6.5)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Переименование');
    await createNode(page, 400, 360, 'Дневник');
    await createNode(page, 800, 360, 'Цель');
    await select(page, 'Дневник');
    // Docked: the note stays open through `Esc` (06 §13.1).
    await page.keyboard.press('ControlOrMeta+Enter');
    const editor = page.locator('.note-window .cm-content');
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('См. [[Цель]]', { delay: 30 });
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Дневник→Цель']);

    // `Esc` gives the keys back to the canvas, `Ctrl+O` goes to the node
    // (the window may cover it), `F2` renames it.
    await page.keyboard.press('Escape');
    await expect(page.locator('.note-window')).toHaveAttribute('data-mode', 'pinned');
    await page.keyboard.press('Control+o');
    await page.locator('.search-window input').fill('Цель');
    await page.locator('.search-window input').press('Enter');
    const goal = await idOf(page, 'Цель');
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.editor()?.selected))
      .toEqual([goal]);
    await page.keyboard.press('F2');
    await expect(page.locator('.name-input')).toBeVisible();
    await page.keyboard.type('Миссия');
    await page.keyboard.press('Enter');
    // Live preview shows a link without its brackets.
    await expect(editor).toHaveText('См. Миссия');
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Дневник→Миссия']);

    // Undo renames back, and the text follows.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect(editor).toHaveText('См. Цель');
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Дневник→Цель']);
  });

  test('a near deadline is a dot in «Ноды» with its word (Q-07-22)', async ({ page }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Сроки');
    await createTask(page, 'Завтрашняя');
    const tomorrow = new Date(Date.now() + 86_400_000);
    const p = (n: number) => String(n).padStart(2, '0');
    const typed = `${p(tomorrow.getDate())}/${p(tomorrow.getMonth() + 1)}/${tomorrow.getFullYear()}`;
    const deadline = page.locator('.ws-inspector').getByLabel('Дедлайн', { exact: true });
    await deadline.fill(typed);
    await deadline.press('Enter');
    const dot = page.locator('.layer-name', { hasText: 'Завтрашняя' }).locator('.layer-due');
    await expect(dot).toHaveAttribute('data-due', 'soon');
    await expect(dot).toHaveAttribute('title', 'завтра');
    // Done: no dot.
    await page.locator('.ws-inspector').getByLabel('Статус').selectOption('done');
    await expect(dot).toHaveCount(0);
  });

  test('the gecko lives on the canvas and notices a new task (07 §10.4)', async ({ page }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Гекон');
    const gecko = page.locator('[data-gecko-actor]');
    await expect(gecko).toBeVisible();
    await expect(gecko).toHaveAttribute('aria-label', /^Гекон\./);
    // At home in the canvas one can see: right of «Ноды».
    const layers = await page.locator('.ws-layers').boundingBox();
    const at = await gecko.boundingBox();
    expect(at && layers && at.x >= layers.x + layers.width).toBe(true);
    await expect(gecko).toHaveAttribute('data-animation', 'idle');
    await page.mouse.move(640, 300);
    await page.keyboard.press('Tab');
    await page.keyboard.type('задача');
    await page.locator('.tab-menu-row', { hasText: 'Задача' }).first().click();
    await page.keyboard.type('Покормить');
    await page.keyboard.press('Enter');
    await expect(gecko).toHaveAttribute('data-animation', 'task-created');
  });

  test('a click on the gecko opens the search window, Alt+Enter there wires the node; the right button pets (07 §10.4, 09 §3.2)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Умный гекон');
    await createNode(page, 420, 300, 'Альфа');
    await createNode(page, 760, 300, 'Бета');
    await select(page, 'Альфа');
    const gecko = page.locator('[data-gecko-actor]');
    await expect(gecko).toBeVisible();
    // The right button pets the gecko and opens nothing.
    await gecko.click({ button: 'right' });
    await expect(gecko).toHaveAttribute('data-animation', 'pet');
    const win = page.locator('.search-window');
    await expect(win).toHaveCount(0);
    await gecko.click();
    const field = win.locator('input');
    await expect(field).toBeFocused();
    await field.fill('Бета');
    const row = win.locator('.tab-menu-row.is-current');
    await expect(row.locator('.tab-menu-label')).toHaveText('Бета');
    // What else the row does, in words on it; Alt+Enter wires «Бета» from the selected «Альфа».
    await expect(row.locator('.search-act')).toHaveText(['Открыть', 'Связать']);
    await field.press('Alt+Enter');
    await expect(win).toHaveCount(0);
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Альфа→Бета']);
    await expect(gecko).toHaveAttribute('data-animation', 'search-found');
  });

  test('nodes carry the Chrome icons, in their bodies and in «Слои» (07 §6.1)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Значки');
    await createNode(page, 640, 400, 'Идея');
    const id = await idOf(page, 'Идея');
    await expect
      .poll(() => page.evaluate((id) => window.__strataWs?.view.iconOf(id), id))
      .toBe('kind');
    const row = page.locator('.layer-name', { hasText: 'Идея' });
    await expect(row.locator('img.icon')).toHaveAttribute('src', /^data:image\/png|\.png$/);
    expect(
      await row.locator('img.icon').evaluate((img: HTMLImageElement) => img.naturalWidth),
    ).toBe(16);
  });

  test('the star map opens from the bar, not only by M (08 §7)', async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Карта');
    await createNode(page, 640, 400, 'Звезда');
    const map = page.getByRole('button', { name: 'Холст или звёздная карта (M)' });
    await expect(map).toHaveAttribute('aria-pressed', 'false');
    await map.click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-view', '3d', {
      timeout: 30_000,
    });
    await expect(map).toHaveAttribute('aria-pressed', 'true');
    await map.click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-view', '2d', {
      timeout: 10_000,
    });
    await expect(map).toHaveAttribute('aria-pressed', 'false');
  });

  test('Ctrl+F on the star map lights the matches, Enter flies to the star (08 §6.1)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Линза');
    const ws = page.locator('.workspace');
    await createNode(page, 480, 300, 'Эскиз леса');
    await createNode(page, 760, 300, 'Эскиз реки');
    await createNode(page, 620, 500, 'Идея');
    await settled(page);
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('KeyM');
    await expect(ws).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
    const map = () =>
      page.evaluate(() => {
        const m = window.__strataWs?.map();
        return {
          lens: m?.lensIds()?.sort() ?? null,
          selected: m?.selectedId() ?? null,
          forest: m?.idNamed('Эскиз леса') ?? null,
          river: m?.idNamed('Эскиз реки') ?? null,
        };
      });
    const { forest, river } = await map();
    await page.keyboard.press('Control+f');
    const win = page.locator('.search-window');
    const input = win.locator('input');
    await expect(input).toBeFocused();
    await input.fill('эскиз');
    await expect(win.locator('.tab-menu-label')).toHaveText(['Эскиз леса', 'Эскиз реки']);
    await expect.poll(async () => (await map()).lens).toEqual([forest, river].sort());
    // Esc: nothing chosen, nothing dimmed.
    await input.press('Escape');
    await expect(win).toHaveCount(0);
    await expect.poll(map).toMatchObject({ lens: null, selected: null });
    // Enter flies to the star found, the map stays.
    await page.keyboard.press('Control+f');
    await input.fill('реки');
    await expect(win.locator('.tab-menu-row.is-current .tab-menu-label')).toHaveText('Эскиз реки');
    await input.press('Enter');
    await expect(win).toHaveCount(0);
    await expect.poll(async () => (await map()).selected).toBe(river);
    await expect(ws).toHaveAttribute('data-view', '3d');
  });

  test('another tab opened under the star map comes in 2D, and M opens its own map (08 §7)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Первое');
    await createNode(page, 640, 400, 'Звезда');
    await page.locator('.tab-new').click();
    await expect(page.locator('.tab.is-active')).toHaveText('Без названия');
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await createNode(page, 640, 400, 'Комета');
    const ws = page.locator('.workspace');
    const map = page.getByRole('button', { name: 'Холст или звёздная карта (M)' });
    await map.click();
    await expect(ws).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
    await page.locator('.tab', { hasText: 'Первое' }).locator('.tab-name').click();
    await expect(page.locator('.tab.is-active')).toHaveText('Первое');
    await expect(ws).toHaveAttribute('data-view', '2d');
    await expect(map).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.proto-map')).toHaveCount(1);
    await expect(page.locator('.proto-map')).toBeHidden();
    // The keys are the canvas's again; M opens the map of this workspace.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('KeyM');
    await expect(ws).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
    const names = await page.evaluate(() => {
      const m = window.__strataWs?.map();
      return { star: m?.idNamed('Звезда') ?? null, comet: m?.idNamed('Комета') ?? null };
    });
    expect(names.star).toBeTruthy();
    expect(names.comet).toBeNull();
  });

  test('«↗N» lists the wires that leave the network; the folder gets a roll-up wire (05 §8.3, 06 §13.3, §14)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Связи');
    const idea = await linkedAway(page);
    const art = await idOf(page, 'Арт');
    // The roll-up: «Идея» — «Арт» ×1, a view only, no wire of the graph.
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.graph()?.rollups.map((r) => r.count)))
      .toEqual([1]);
    const rolled = await page.evaluate(() => window.__strataWs?.graph()?.rollups[0]);
    expect([rolled?.a, rolled?.b].sort()).toEqual([idea, art].sort());
    expect((await graphNow(page)).edges).toEqual([]);
    // A click on «↗1»: the list, the node chosen; the row — «Эскиз», «Арт», from text.
    await openExternal(page, idea);
    const list = page.locator('.ext-list');
    await expect(list).toHaveAttribute('aria-label', 'Внешние связи «Идея»');
    const row = list.locator('.tab-menu-row');
    await expect(row.locator('.tab-menu-label')).toHaveText('Эскиз');
    await expect(row.locator('.ext-path')).toHaveText('Арт');
    await expect(row.locator('.ext-origin')).toHaveText('из текста');
    await expect(row.locator('.ext-way')).toHaveAttribute('title', 'Нить выходит из «Идея»');
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Идея');
    // Beside the bubble, left of the panel: with no room right of the mark, on its left.
    const shown = await box(page, '.ext-list');
    const panel = await box(page, '.ws-inspector');
    expect(shown.x + shown.width).toBeLessThanOrEqual(panel.x);
    const bubble = await at(page, 'Идея');
    expect(shown.x + shown.width < bubble.x || shown.x > bubble.x, 'clear of the bubble').toBe(
      true,
    );
    // Esc closes it, the node stays chosen; Enter on the row goes to «Эскиз»
    // in «Арт». The list's keys are its own: the canvas neither clears the
    // choice nor opens «Идея» (06 §1.1).
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Идея');
    await openExternal(page, idea);
    await page.keyboard.press('Enter');
    await expect(list).toHaveCount(0);
    const ws = page.locator('.workspace');
    await expect(ws).toHaveAttribute('data-depth', '2');
    const sketch = await idOf(page, 'Эскиз');
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.editor()?.selected))
      .toEqual([sketch]);
    await expect(page.locator('.note-window')).toHaveCount(0);
    // Inside «Арт», «Эскиз» has its «↗1» too: «Идея» is not placed here.
    await expect
      .poll(() =>
        page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.external, sketch),
      )
      .toBe(1);
    await openExternal(page, sketch);
    await expect(list.locator('.ext-way')).toHaveAttribute('title', 'Нить входит в «Эскиз»');
    // At the root: the root by its name.
    await expect(list.locator('.ext-path')).toHaveText('Связи');
  });

  test('«Показать здесь» places the other end beside the node; «Показать все здесь» asks past ten (06 §14)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Связи');
    const ws = page.locator('.workspace');
    const idea = await linkedAway(page);
    const sketch = await idOf(page, 'Эскиз').catch(() => null);
    expect(sketch, '«Эскиз» lies in «Арт», not here').toBeNull();
    // The row's shortcut: an appearance of «Эскиз» below «Идея», the wire shows.
    await openExternal(page, idea);
    const list = page.locator('.ext-list');
    const show = list.getByRole('button', { name: 'Показать здесь «Эскиз» (Alt+Enter)' });
    await expect(list.locator('.ext-footer'), 'one end: no «Показать все»').toHaveCount(0);
    await show.click();
    await expect(list).toHaveCount(0);
    await expect(ws).toHaveAttribute('data-nodes', '3');
    expect((await graphNow(page)).edges).toEqual(['Идея→Эскиз']);
    const placed = await idOf(page, 'Эскиз');
    await expect.poll(() => placement(page, placed)).toEqual({ appearance: true, places: 2 });
    const [from, to] = [await at(page, 'Идея'), await at(page, 'Эскиз')];
    expect(to.y, 'an output goes below').toBeGreaterThan(from.y);
    await expect
      .poll(() => page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.external, idea))
      .toBe(0);
    // One step: undo takes it away; `Alt+Enter` on the row shows it again.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-nodes', '2');
    await openExternal(page, idea);
    await page.keyboard.press('Alt+Enter');
    await expect(ws).toHaveAttribute('data-nodes', '3');
  });

  test('«Показать здесь» offers no network this one lies inside (05 §5 rule 4, 06 §14)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Связи');
    const ws = page.locator('.workspace');
    await linkedAway(page);
    // Inside «Арт», «Эскиз» links back to «Арт» itself.
    await select(page, 'Арт');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-depth', '2');
    await select(page, 'Эскиз');
    await page.keyboard.press('Enter');
    const editor = page.locator('.note-window .cm-content');
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('Для [[Арт]]', { delay: 20 });
    await page.locator('.note-window .window-close').click();
    const sketch = await idOf(page, 'Эскиз');
    await expect
      .poll(() =>
        page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.external, sketch),
      )
      .toBe(2);
    await openExternal(page, sketch, 2);
    const list = page.locator('.ext-list');
    // «Арт» would lie in itself: its shortcut is off and says why; one end left, no «Показать все».
    const art = list.locator('.tab-menu-row', { hasText: 'Арт' }).locator('.ext-show');
    await expect(art).toBeDisabled();
    await expect(art).toHaveAttribute('title', '«Арт» не положить сюда: эта сеть лежит внутри неё');
    await expect(list.locator('.ext-footer')).toHaveCount(0);
    await list.getByRole('button', { name: 'Показать здесь «Идея» (Alt+Enter)' }).click();
    await expect(list).toHaveCount(0);
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Идея', 'Эскиз']);
  });

  test('Z: the icon palette finds a preset in either language and gives it in one step (07 §6.3, ☑ Q-07-21)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Иконки');
    await createNode(page, 460, 300, 'Карта');
    await createNode(page, 700, 420, 'План');
    const [map, plan] = [await idOf(page, 'Карта'), await idOf(page, 'План')];
    await settled(page);
    expect(await iconState(page, map)).toEqual({ shows: 'kind', icon: null, core: null });
    // At the node under the cursor: every preset, the first one's author below.
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    const palette = page.locator('.icon-palette');
    await expect(palette).toBeVisible();
    await expect(palette.locator('.icon-cell')).toHaveCount(200);
    await expect(palette.locator('.icon-palette-by')).toHaveText(
      'Открытая книга · © Lorc, CC BY 3.0',
    );
    await expect(palette.getByRole('button', { name: 'Значок вида' })).toBeDisabled();
    // By a word in Russian: Enter gives it, the kind's glyph is the body no more.
    await page.keyboard.type('компас');
    const compass = palette.locator('.icon-cell[data-icon="lorc/compass"]');
    await expect(compass).toHaveClass(/is-current/);
    await expect(palette.locator('.icon-palette-by')).toHaveText('Компас · © Lorc, CC BY 3.0');
    await page.keyboard.press('Enter');
    await expect(palette).toHaveCount(0);
    await expect
      .poll(() => iconState(page, map))
      .toEqual({
        shows: 'preset',
        icon: 'game-icons/lorc/compass',
        core: 'game-icons/lorc/compass',
      });
    // One step of undo.
    await page.keyboard.press('Control+z');
    await expect
      .poll(() => iconState(page, map))
      .toEqual({ shows: 'kind', icon: null, core: null });
    // Both nodes, by a word in English; the arrows move along the grid.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+a');
    await page.keyboard.press('KeyZ');
    await page.keyboard.type('owl');
    await expect(palette.locator('.icon-cell').first()).toHaveAttribute('data-icon', 'lorc/owl');
    await page.keyboard.press('Enter');
    for (const id of [map, plan]) {
      await expect.poll(async () => (await iconState(page, id)).core).toBe('game-icons/lorc/owl');
    }
    // A node's own preset is pressed in and under the keys; «Значок вида» takes it back.
    await select(page, 'План');
    await page.keyboard.press('KeyZ');
    const owl = palette.locator('.icon-cell[data-icon="lorc/owl"]');
    await expect(owl).toHaveClass(/is-chosen/);
    await expect(owl).toHaveClass(/is-current/);
    await page.keyboard.press('ArrowRight');
    await expect(owl).not.toHaveClass(/is-current/);
    await palette.getByRole('button', { name: 'Значок вида' }).click();
    await expect(palette).toHaveCount(0);
    await expect
      .poll(() => iconState(page, plan))
      .toEqual({ shows: 'kind', icon: null, core: null });
    expect((await iconState(page, map)).core).toBe('game-icons/lorc/owl');
    // Esc takes nothing; nothing found says so.
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    await page.keyboard.type('щщщщ');
    await expect(palette.locator('.icon-none')).toHaveText('Ничего не найдено');
    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
    expect((await iconState(page, map)).core).toBe('game-icons/lorc/owl');
  });

  test('«Режим читаемости»: as the system asks, or by hand; no pixel fonts, the canvas follows (07 §11.4)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await expect(page.locator('.tabbar')).toBeVisible();
    const html = page.locator('html');
    // «Как в системе» by default: off while the system asks nothing.
    await expect(html).toHaveAttribute('data-readable', 'false');
    const type = () =>
      page.evaluate(() => {
        const s = getComputedStyle(document.querySelector('.tabbar') as Element);
        return { family: s.fontFamily, size: Number.parseFloat(s.fontSize) };
      });
    expect((await type()).family).toContain('Departure Mono');
    await createWorkspace(page, 'Читаемость');
    const readable = () => page.evaluate(() => window.__strataWs?.view.readable ?? null);
    expect(await readable()).toBe(false);
    // The system asks for more contrast, or forces its colours: on.
    await page.emulateMedia({ contrast: 'more' });
    await expect(html).toHaveAttribute('data-readable', 'true');
    await expect.poll(readable).toBe(true);
    const on = await type();
    expect(on.family).toContain('JetBrains Mono');
    expect(on.size).toBeGreaterThanOrEqual(14);
    // Phosphor's line drawings instead of the pixel icons, on the nodes too.
    await expect(page.locator('.tabbar .kind-icon.is-line').first()).toBeVisible();
    await expect(page.locator('.tabbar img.icon')).toHaveCount(0);
    await page.emulateMedia({ contrast: 'no-preference' });
    await expect(html).toHaveAttribute('data-readable', 'false');
    await page.emulateMedia({ forcedColors: 'active' });
    await expect(html).toHaveAttribute('data-readable', 'true');
    // The system's colours take the Chrome; icons keep the text's colour.
    const forced = await page.evaluate(() => {
      const icon = document.querySelector('.tabbar .kind-icon') as Element;
      return {
        // WebKit has the media query but not the property.
        known: CSS.supports('forced-color-adjust', 'none'),
        adjust: getComputedStyle(icon).getPropertyValue('forced-color-adjust'),
      };
    });
    if (forced.known) expect(forced.adjust).toBe('none');
    await page.emulateMedia({ forcedColors: 'none' });
    await expect(html).toHaveAttribute('data-readable', 'false');
    // By hand in «Настройки»; kept on the device.
    await page.locator('.tabbar-settings').click();
    const row = page.getByRole('combobox', { name: 'Режим читаемости' });
    await expect(row).toHaveValue('system');
    await row.selectOption('on');
    await expect(html).toHaveAttribute('data-readable', 'true');
    await page.locator('.tabbar-settings').click();
    await expect.poll(readable).toBe(true);
    await page.reload();
    await expect(html).toHaveAttribute('data-readable', 'true');
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    expect(await readable()).toBe(true);
    // «Выключен» wins over the system's asking.
    await page.emulateMedia({ contrast: 'more' });
    await page.locator('.tabbar-settings').click();
    await row.selectOption('off');
    await expect(html).toHaveAttribute('data-readable', 'false');
    await page.locator('.tabbar-settings').click();
    await expect.poll(readable).toBe(false);
    expect((await type()).family).toContain('Departure Mono');
    await expect(page.locator('.tabbar .kind-icon.is-line')).toHaveCount(0);
  });

  test("Z: one's own icon from the disk, brought to the canvas's style in one step (07 §6.4–6.6)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Свои иконки');
    await createNode(page, 460, 300, 'Карта');
    const map = await idOf(page, 'Карта');
    await settled(page);
    // A dark figure on white: «Гравюра» floods the white from the corners.
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 96;
      c.height = 96;
      const g = c.getContext('2d') as CanvasRenderingContext2D;
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, 96, 96);
      g.fillStyle = '#202020';
      g.beginPath();
      g.arc(48, 48, 30, 0, Math.PI * 2);
      g.fill();
      return c.toDataURL('image/png').split(',')[1] ?? '';
    });
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    const palette = page.locator('.icon-palette');
    const own = palette.getByRole('button', { name: 'Своя иконка…' });
    await expect(own).toHaveAttribute('aria-pressed', 'false');
    // A file that is no picture says so and gives nothing.
    let chooser = page.waitForEvent('filechooser');
    await own.click();
    await (await chooser).setFiles({
      name: 'заметки.png',
      mimeType: 'image/png',
      buffer: Buffer.from('не картинка'),
    });
    await expect(
      page.locator('.toast', { hasText: 'Картинку «заметки.png» не прочитать' }),
    ).toBeVisible();
    const dialog = page.locator('.own-icon-dialog');
    await expect(dialog).toHaveCount(0);
    // A picture: the dialog, «Как есть» by default (☑ Q-07-24): no threshold of its own.
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    chooser = page.waitForEvent('filechooser');
    await own.click();
    await (await chooser).setFiles({
      name: 'компас.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    });
    await expect(palette).toHaveCount(0);
    await expect(dialog.locator('h2')).toHaveText('Своя иконка');
    const mode = (name: string) => dialog.getByRole('button', { name, exact: true });
    const auto = dialog.getByRole('checkbox', { name: 'Авто' });
    const slider = dialog.getByRole('slider', { name: 'Порог' });
    await expect(mode('Как есть')).toHaveAttribute('aria-pressed', 'true');
    await expect(auto).toBeChecked();
    await expect(slider).toBeDisabled();
    await expect(dialog.locator('.own-bubble')).toHaveCount(3);
    await expect(dialog.locator('.own-original')).toHaveAttribute('title', 'компас.png');
    // Nothing is given before «Готово».
    expect((await iconState(page, map)).core).toBeNull();
    await dialog.getByRole('button', { name: 'Готово' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await iconState(page, map)).shows).toBe('own');
    const first = (await iconState(page, map)).core ?? '';
    expect(first).toMatch(/^asset\/[0-9a-f]{64}\/as-is$/);
    const sha = first.split('/')[1];
    // One step of undo, one of redo.
    await page.keyboard.press('Control+z');
    await expect
      .poll(() => iconState(page, map))
      .toEqual({ shows: 'kind', icon: null, core: null });
    await page.keyboard.press('Control+Shift+z');
    await expect
      .poll(() => iconState(page, map))
      .toEqual({ shows: 'own', icon: first, core: first });
    // The node's own icon is pressed in, and the button restyles it from the stored original.
    await page.keyboard.press('KeyZ');
    await expect(own).toHaveAttribute('aria-pressed', 'true');
    await own.click();
    await expect(dialog.locator('.own-original')).toBeVisible();
    await mode('Пиксель').click();
    await expect(mode('Пиксель')).toHaveAttribute('aria-pressed', 'true');
    await expect(mode('Как есть')).toHaveAttribute('aria-pressed', 'false');
    await auto.uncheck();
    await expect(slider).toBeEnabled();
    await slider.fill('90');
    await dialog.getByRole('checkbox', { name: 'Инвертировать' }).check();
    // Enter outside the buttons is «Готово».
    await slider.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => iconState(page, map))
      .toEqual({
        shows: 'own',
        icon: `asset/${sha}/pixel/t90/i`,
        core: `asset/${sha}/pixel/t90/i`,
      });
    // «Силуэт» has no threshold; Esc takes nothing.
    await page.keyboard.press('KeyZ');
    await own.click();
    await mode('Силуэт').click();
    await expect(auto).toBeDisabled();
    await expect(slider).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect((await iconState(page, map)).core).toBe(`asset/${sha}/pixel/t90/i`);
    // «Значок вида» takes it back.
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    await palette.getByRole('button', { name: 'Значок вида' }).click();
    await expect
      .poll(() => iconState(page, map))
      .toEqual({ shows: 'kind', icon: null, core: null });
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await iconState(page, map)).shows).toBe('own');
    // It comes back with the workspace: the mask is made again from the original.
    await page.reload();
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await expect
      .poll(() => iconState(page, map))
      .toEqual({
        shows: 'own',
        icon: `asset/${sha}/pixel/t90/i`,
        core: `asset/${sha}/pixel/t90/i`,
      });
  });

  test('«Своя иконка»: the background — «Только прозрачное», the eraser and its undo (07 §6.4, S10 step 3)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Фон иконки');
    await createNode(page, 460, 300, 'Карта');
    const map = await idOf(page, 'Карта');
    await settled(page);
    const png = await discPng(page);
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    const chooser = page.waitForEvent('filechooser');
    await page.locator('.icon-palette .icon-own').click();
    await (await chooser).setFiles({
      name: 'диск.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    });
    const dialog = page.locator('.own-icon-dialog');
    const background = (b: string) => dialog.locator(`.own-mode[data-background="${b}"]`);
    const eraser = dialog.getByRole('button', { name: 'Ластик' });
    await expect(background('auto')).toHaveAttribute('aria-pressed', 'true');
    await expect(eraser).toHaveAttribute('aria-pressed', 'false');
    // «Только прозрачное»: no flood from the corners, the original's own picture.
    await background('alpha').click();
    await expect(background('alpha')).toHaveAttribute('aria-pressed', 'true');
    await dialog.getByRole('button', { name: 'Готово' }).click();
    await expect.poll(async () => (await iconState(page, map)).core).toMatch(/\/as-is\/a$/);
    const plain = (await iconState(page, map)).core ?? '';
    const sha = plain.split('/')[1] ?? '';
    // The node's own icon opens with its background; the eraser rubs a stroke out.
    await page.keyboard.press('KeyZ');
    await page.locator('.icon-palette .icon-own').click();
    await expect(background('alpha')).toHaveAttribute('aria-pressed', 'true');
    await background('auto').click();
    await eraser.click();
    await expect(eraser).toHaveAttribute('aria-pressed', 'true');
    const rub = async () => {
      const b = await box(page, '.own-icon-dialog .own-original');
      await page.mouse.move(b.x + b.width * 0.2, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2, { steps: 6 });
      await page.mouse.up();
    };
    await rub();
    await expect(dialog.locator('.own-brush')).toBeVisible();
    // `Ctrl+Z` takes the stroke back, not the workspace's step; `Ctrl+Shift+Z` gives it again.
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+Shift+z');
    expect((await iconState(page, map)).core).toBe(plain);
    await dialog.getByRole('button', { name: 'Готово' }).click();
    await expect(dialog).toHaveCount(0);
    // The picture as the eraser left it is a picture of its own: a PNG, the background in its alpha.
    await expect.poll(async () => (await iconState(page, map)).core).not.toBe(plain);
    const rubbed = (await iconState(page, map)).core ?? '';
    expect(rubbed).toMatch(/^asset\/[0-9a-f]{64}\/as-is\/a$/);
    const baked = rubbed.split('/')[1] ?? '';
    expect(baked).not.toBe(sha);
    const head = await page.evaluate(
      async (id) => [...(await (window.__strataWs as WsHook).core.asset(id)).slice(0, 4)],
      baked,
    );
    expect(head).toEqual([0x89, 0x50, 0x4e, 0x47]);
    await expect.poll(async () => (await iconState(page, map)).shows).toBe('own');
    // A stroke taken back leaves nothing to bake: the picture stays the one it was.
    await page.keyboard.press('KeyZ');
    await page.locator('.icon-palette .icon-own').click();
    await eraser.click();
    await rub();
    await page.keyboard.press('Control+z');
    await dialog.getByRole('button', { name: 'Готово' }).click();
    await expect(dialog).toHaveCount(0);
    expect((await iconState(page, map)).core).toBe(rubbed);
    // One step of undo for each «Готово».
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await iconState(page, map)).core).toBe(plain);
  });

  test("Z: `Ctrl+Enter` makes the icon the kind's, for every node of the kind (05 §4.1, S10 step 5)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Иконка вида');
    await createNode(page, 460, 300, 'Карта');
    await createNode(page, 760, 420, 'План');
    await createTask(page, 'Дело');
    const [map, plan, job] = [
      await idOf(page, 'Карта'),
      await idOf(page, 'План'),
      await idOf(page, 'Дело'),
    ];
    const kindIcons = () =>
      page.evaluate(async () => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        return (await ws.core.view(ws.net())).kind_icons ?? {};
      });
    const shows = async (id: string) => (await iconState(page, id)).shows;
    // «План» has a preset of its own; `Ctrl+Enter` on «Карта» gives the notes' kind the compass.
    await select(page, 'План');
    await page.keyboard.press('KeyZ');
    const palette = page.locator('.icon-palette');
    await palette.locator('.icon-cell[data-icon="lorc/owl"]').click();
    await expect.poll(() => iconState(page, plan)).toMatchObject({ core: 'game-icons/lorc/owl' });
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    await expect(palette.getByRole('combobox', { name: 'Найти иконку' })).toHaveAttribute(
      'title',
      /Ctrl\+Enter — для всего вида/,
    );
    await page.keyboard.type('компас');
    await expect(palette.locator('.icon-cell').first()).toHaveAttribute(
      'data-icon',
      'lorc/compass',
    );
    await page.keyboard.press('Control+Enter');
    await expect(palette).toHaveCount(0);
    await expect.poll(kindIcons).toEqual({ note: 'game-icons/lorc/compass' });
    // Every note shows it, its own icon none; «План» keeps its own; the task its kind's glyph.
    await expect
      .poll(() => iconState(page, map))
      .toEqual({ shows: 'preset', icon: null, core: null });
    expect(await iconState(page, plan)).toMatchObject({
      shows: 'preset',
      core: 'game-icons/lorc/owl',
    });
    expect(await shows(job)).toBe('kind');
    // The palette shows the kind's icon pressed in for a node with none of its own.
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    await expect(palette.locator('.icon-cell[data-icon="lorc/compass"]')).toHaveClass(/is-chosen/);
    await expect(palette.locator('.icon-cell[data-icon="lorc/compass"]')).toHaveClass(/is-current/);
    // `Ctrl`+click on a cell with «План» chosen: its own owl goes, it shows the kind's too.
    await page.keyboard.press('Escape');
    await select(page, 'План');
    await page.keyboard.press('KeyZ');
    await palette
      .locator('.icon-cell[data-icon="lorc/eyeball"]')
      .click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(kindIcons).toEqual({ note: 'game-icons/lorc/eyeball' });
    await expect
      .poll(() => iconState(page, plan))
      .toEqual({ shows: 'preset', icon: null, core: null });
    // One step of undo: the compass and «План»'s owl come back together.
    await page.keyboard.press('Control+z');
    await expect.poll(kindIcons).toEqual({ note: 'game-icons/lorc/compass' });
    await expect.poll(async () => (await iconState(page, plan)).core).toBe('game-icons/lorc/owl');
    // `Ctrl`+click on «Значок вида» gives the kind its glyph back.
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    await palette
      .getByRole('button', { name: 'Значок вида' })
      .click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(kindIcons).toEqual({});
    await expect.poll(() => shows(map)).toBe('kind');
    // It comes back with the workspace.
    await page.keyboard.press('Control+z');
    await expect.poll(kindIcons).toEqual({ note: 'game-icons/lorc/compass' });
    await page.reload();
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await expect.poll(() => shows(map)).toBe('preset');
  });

  test("Z: an emoji of the query becomes one's own icon; `Ctrl+Enter` in «Своя иконка» gives it to the kind (07 §6.4, S10 steps 1, 5)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Эмодзи');
    await createNode(page, 460, 300, 'Карта');
    await createNode(page, 760, 420, 'План');
    const [map, plan] = [await idOf(page, 'Карта'), await idOf(page, 'План')];
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    const palette = page.locator('.icon-palette');
    // An emoji typed or picked from the system's panel: a cell of its own, first under the keys.
    await page.keyboard.insertText('сова 🦉');
    const owl = palette.locator('.icon-cell[data-emoji="🦉"]');
    await expect(owl).toHaveCount(1);
    await expect(owl).toHaveClass(/is-current/);
    await expect(palette.locator('.icon-palette-by')).toHaveText('🦉 · эмодзи системы');
    // With a preset found by the words too, each group has its name.
    await expect(palette.locator('.icon-group-name')).toHaveText(['Эмодзи', 'Пресеты']);
    await page.keyboard.press('Enter');
    await expect(palette).toHaveCount(0);
    const dialog = page.locator('.own-icon-dialog');
    await expect(dialog.locator('.own-original')).toHaveAttribute('title', '🦉');
    expect((await iconState(page, map)).core).toBeNull();
    // `Ctrl+Enter`: the picture of the emoji is the kind's icon; every note shows it.
    await page.keyboard.press('Control+Enter');
    await expect(dialog).toHaveCount(0);
    const kinds = () =>
      page.evaluate(async () => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        return (await ws.core.view(ws.net())).kind_icons ?? {};
      });
    await expect
      .poll(async () => (await kinds()).note ?? '')
      .toMatch(/^asset\/[0-9a-f]{64}\/as-is$/);
    const ref = (await kinds()).note ?? '';
    // Stored as a picture: a PNG, the same on every device.
    const head = await page.evaluate(
      async (sha) => [...(await (window.__strataWs as WsHook).core.asset(sha)).slice(0, 4)],
      ref.split('/')[1] ?? '',
    );
    expect(head).toEqual([0x89, 0x50, 0x4e, 0x47]);
    for (const id of [map, plan]) {
      await expect
        .poll(() => iconState(page, id))
        .toEqual({ shows: 'own', icon: null, core: null });
    }
    // The palette offers it among «Свои».
    await select(page, 'План');
    await page.keyboard.press('KeyZ');
    await expect(palette.locator(`.icon-cell[data-own="${ref}"]`)).toHaveClass(/is-chosen/);
  });

  test("Z: «Свои» — the workspace's own icons first; a picture dropped on the palette (07 §6.4–6.5)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Свои в палитре');
    await createNode(page, 460, 300, 'Карта');
    await createNode(page, 760, 420, 'План');
    const [map, plan] = [await idOf(page, 'Карта'), await idOf(page, 'План')];
    await settled(page);
    const png = await discPng(page);
    // «Карта» has one's own icon; the palette offers it to «План».
    const ref = await giveOwnIcon(page, map, png);
    await expect.poll(async () => (await iconState(page, map)).core).toBe(ref);
    expect(await page.evaluate(() => (window.__strataWs as WsHook).core.ownIcons())).toEqual([ref]);
    await select(page, 'План');
    await page.keyboard.press('KeyZ');
    const palette = page.locator('.icon-palette');
    const groups = palette.locator('.icon-group-name');
    await expect(groups).toHaveText(['Свои', 'Пресеты']);
    const own = palette.locator(`.icon-cell[data-own="${ref}"]`);
    await expect(own).toHaveCount(1);
    await expect(palette.locator('.icon-cell')).toHaveCount(201);
    // Its mask, drawn in the cell's ink; the first under the keys, its style below.
    await expect(own.locator('.icon-own-mask')).toHaveAttribute(
      'style',
      /--glyph: url\("data:image\/png/,
    );
    await expect(own).toHaveClass(/is-current/);
    // The icon came by `giveOwnIcon`, in «Гравюра» by name, whatever the default.
    await expect(palette.locator('.icon-palette-by')).toHaveText('Своя иконка · Гравюра');
    // The arrows go by rows across the groups: down to the first preset, up again.
    await page.keyboard.press('ArrowDown');
    await expect(palette.locator('.icon-cell').nth(1)).toHaveClass(/is-current/);
    await expect(palette.locator('.icon-palette-by')).toHaveText(/ · © .+, CC BY 3\.0$/);
    await page.keyboard.press('ArrowUp');
    await expect(own).toHaveClass(/is-current/);
    // A query finds presets only: no groups then.
    await page.keyboard.type('компас');
    await expect(groups).toHaveCount(0);
    await expect(own).toHaveCount(0);
    await page.keyboard.press('Escape');
    // `Enter` gives it, one step of undo.
    await page.keyboard.press('KeyZ');
    await expect(own).toHaveClass(/is-current/);
    await page.keyboard.press('Enter');
    await expect(palette).toHaveCount(0);
    await expect.poll(() => iconState(page, plan)).toEqual({ shows: 'own', icon: ref, core: ref });
    // The node's own is pressed in, as a preset is.
    await page.keyboard.press('KeyZ');
    await expect(own).toHaveClass(/is-chosen/);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await expect
      .poll(() => iconState(page, plan))
      .toEqual({ shows: 'kind', icon: null, core: null });
    // A picture dropped on the palette: «Своя иконка» with it; nothing is given before «Готово».
    await page.keyboard.press('KeyZ');
    await expect(palette).toBeVisible();
    await page.evaluate((b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'план.png', { type: 'image/png' }));
      const el = document.querySelector('.icon-palette');
      for (const type of ['dragenter', 'dragover', 'drop']) {
        el?.dispatchEvent(
          new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
        );
      }
    }, png);
    const dialog = page.locator('.own-icon-dialog');
    await expect(dialog.locator('.own-original')).toHaveAttribute('title', 'план.png');
    await expect(palette).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect((await iconState(page, plan)).core).toBeNull();
    // A file let go where nothing takes it is refused, not opened in place of the app.
    const refused = await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['x'], 'x.png', { type: 'image/png' }));
      dt.dropEffect = 'copy';
      const over = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true });
      document.querySelector('.ws-panel-probe')?.dispatchEvent(over);
      return { prevented: over.defaultPrevented, effect: dt.dropEffect };
    });
    expect(refused).toEqual({ prevented: true, effect: 'none' });
    // So is a picture dragged from a browser — a link, not a file; a field
    // still takes a link or text typed in by the drop.
    const link = await page.evaluate(() => {
      const drag = (target: Element | null, type: string) => {
        const dt = new DataTransfer();
        dt.setData('text/uri-list', 'https://example.com/cat.png');
        dt.setData('text/plain', 'https://example.com/cat.png');
        const e = new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true });
        target?.dispatchEvent(e);
        return e.defaultPrevented;
      };
      const field = document.createElement('input');
      document.body.append(field);
      const probe = document.querySelector('.ws-panel-probe');
      const out = {
        over: drag(probe, 'dragover'),
        drop: drag(probe, 'drop'),
        field: drag(field, 'dragover'),
      };
      field.remove();
      return out;
    });
    expect(link).toEqual({ over: true, drop: true, field: false });
  });

  test('Z: a bubble takes a size by hand here and the rules back, one step each (06 §4.2)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Размеры');
    await createNode(page, 460, 300, 'Карта');
    await createNode(page, 760, 420, 'План');
    const [map, plan] = [await idOf(page, 'Карта'), await idOf(page, 'План')];
    // By the rules a note is S: 32, the radius 16.
    expect(await sizeState(page, map)).toEqual({ r: 16, size: null, core: null });
    await select(page, 'Карта');
    await page.keyboard.press('KeyZ');
    const palette = page.locator('.icon-palette');
    const choice = (name: string) =>
      palette.locator('.icon-size').getByRole('button', { name, exact: true });
    await expect(choice('Авто')).toHaveAttribute('aria-pressed', 'true');
    await expect(choice('L')).toHaveAttribute('aria-pressed', 'false');
    await expect(choice('L')).toHaveAttribute('title', 'Крупный — 72');
    await choice('L').click();
    await expect(palette).toHaveCount(0);
    await expect.poll(() => sizeState(page, map)).toEqual({ r: 36, size: 'l', core: 'l' });
    // The node's own is pressed in next time.
    await page.keyboard.press('KeyZ');
    await expect(choice('L')).toHaveAttribute('aria-pressed', 'true');
    await expect(choice('Авто')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Escape');
    // One step of undo.
    await page.keyboard.press('Control+z');
    await expect.poll(() => sizeState(page, map)).toEqual({ r: 16, size: null, core: null });
    // Both, by the menu's «Иконка и размер…»; «Авто» takes one back.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+a');
    const p = await at(page, 'План');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Иконка и размер…' }).click();
    await choice('XL').click();
    for (const id of [map, plan]) {
      await expect.poll(() => sizeState(page, id)).toEqual({ r: 54, size: 'xl', core: 'xl' });
    }
    await select(page, 'План');
    await page.keyboard.press('KeyZ');
    await choice('Авто').click();
    await expect.poll(() => sizeState(page, plan)).toEqual({ r: 16, size: null, core: null });
    expect((await sizeState(page, map)).core).toBe('xl');
    // A copy keeps its size, `Ctrl+D` and `Alt`+drag alike (06 §12.1).
    await select(page, 'Карта');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+d');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '3');
    const copies = () =>
      page.evaluate(async (orig) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const view = await ws.core.view(ws.net());
        return view.nodes
          .filter((n) => n.name === 'Карта' && n.id !== orig)
          .map((n) => n.size ?? null);
      }, map);
    await expect.poll(copies).toEqual(['xl']);
    const from = await at(page, 'План');
    await page.keyboard.down('Alt');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 8, from.y + 8, { steps: 2 });
    await page.mouse.move(from.x + 200, from.y + 120, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '4');
    await expect
      .poll(async () => (await graphNow(page)).names.filter((n) => n === 'План').length)
      .toBe(2);
  });

  test("a board's [[links]] are its wires and ghosts; a rename rewrites them (13 §2.8, §6.5)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Доски');
    await createNode(page, 760, 520, 'Цель');
    // A board through the Tab menu, named at once.
    await page.mouse.move(460, 300);
    await page.keyboard.press('Tab');
    await page.keyboard.type('доска');
    const kind = page.locator('.tab-menu-label', { hasText: /^(Доска|Board)$/ });
    await page.locator('.tab-menu-row', { has: kind }).first().click();
    await page.keyboard.type('Идеи');
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
    await settled(page);
    await select(page, 'Идеи');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    const win = page.locator('.board-window');
    await expect(win.locator('.excalidraw')).toBeVisible({ timeout: 30_000 });
    // Text on the board: its links are wires and ghosts as a note's are.
    await win.locator('.board-tools label', { has: page.locator('input[value="text"]') }).click();
    const stage = await box(page, '.board-stage');
    await page.mouse.click(stage.x + stage.width * 0.4, stage.y + stage.height * 0.4);
    await expect(win.locator('textarea')).toBeFocused();
    await page.keyboard.type('См. [[Цель]] и [[Нигде]]');
    await page.keyboard.press('Escape');
    await expect
      .poll(async () => (await graphNow(page)).edges, { timeout: 15_000 })
      .toContain('Идеи→Цель');
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...(window.__strataWs?.graph()?.nodes.values() ?? [])]
            .filter((n) => n.ghostOf !== null)
            .map((n) => n.name),
        ),
      )
      .toEqual(['Нигде']);
    // A rename says the new name on the open board, the wire kept.
    const goal = await idOf(page, 'Цель');
    await page.evaluate((id) => {
      window.__strataWs
        ?.graph()
        ?.transaction({ key: 't.rename' }, (tx) =>
          (tx as { rename(id: string, name: string): void }).rename(id, 'Миссия'),
        );
    }, goal);
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              window.__strataWs?.board
                ?.elements()
                .filter((e) => e.type === 'text')
                .map((e) => e.originalText ?? e.text) ?? [],
          ),
        { timeout: 15_000 },
      )
      .toEqual(['См. [[Миссия]] и [[Нигде]]']);
    await expect.poll(async () => (await graphNow(page)).edges).toContain('Идеи→Миссия');
  });

  test('`Tab` on a board: a widget or a picture under the pointer (06 §5.1)', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Вставка на доску');
    await page.mouse.move(460, 300);
    await page.keyboard.press('Tab');
    await page.keyboard.type('доска');
    const kind = page.locator('.tab-menu-label', { hasText: /^(Доска|Board)$/ });
    await page.locator('.tab-menu-row', { has: kind }).first().click();
    await page.keyboard.type('Идеи');
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    await settled(page);
    const open = async () => {
      await select(page, 'Идеи');
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Enter');
      await expect(page.locator('.board-window .excalidraw')).toBeVisible({ timeout: 30_000 });
    };
    await open();
    const win = page.locator('.board-window');
    const elements = () =>
      page.evaluate(() => window.__strataWs?.board?.elements().map((e) => e.type) ?? []);
    const stage = await box(page, '.board-window .board-stage');
    const at = { x: stage.x + stage.width * 0.3, y: stage.y + stage.height * 0.4 };
    // The pointer on the board, a click on its bare paper: the board has the keys.
    await page.mouse.click(at.x, at.y);
    await page.keyboard.press('Tab');
    const menu = page.locator('.context-menu');
    await expect(menu.getByRole('menuitem')).toHaveText(['Заметка', 'To-do', 'Картинка…']);
    await menu.getByRole('menuitem', { name: 'Заметка' }).click();
    await expect(menu).toHaveCount(0);
    // The widget stands under the pointer, let in at once.
    const note = win.locator('.board-widget[data-widget="note"]');
    await expect(note).toBeVisible();
    const b = await box(page, '.board-window .board-widget[data-widget="note"]');
    expect(at.x).toBeGreaterThan(b.x);
    expect(at.x).toBeLessThan(b.x + b.width);
    expect(at.y).toBeGreaterThan(b.y);
    expect(at.y).toBeLessThan(b.y + b.height);
    // A picture: chosen from the disk, it goes where the menu was.
    const elsewhere = { x: stage.x + stage.width * 0.75, y: stage.y + stage.height * 0.7 };
    await page.mouse.click(elsewhere.x, elsewhere.y);
    await page.keyboard.press('Tab');
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 80;
      c.height = 60;
      const g = c.getContext('2d') as CanvasRenderingContext2D;
      g.fillStyle = '#b6f36b';
      g.fillRect(0, 0, 80, 60);
      return c.toDataURL('image/png').split(',')[1] ?? '';
    });
    const chooser = page.waitForEvent('filechooser');
    await menu.getByRole('menuitem', { name: 'Картинка…' }).click();
    await (await chooser).setFiles({
      name: 'лист.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    });
    await expect.poll(elements).toEqual(['embeddable', 'image']);
    // Kept in the board's document: closed and opened again, both are there.
    await win.locator('.window-close').click();
    await expect(win).toHaveCount(0);
    await open();
    await expect.poll(elements).toEqual(['embeddable', 'image']);
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.board?.files().length ?? 0))
      .toBe(1);
    // «Картинка…» on the toolbar: the chooser, the picture in the middle of the view.
    const fromBar = page.waitForEvent('filechooser');
    await win.getByRole('button', { name: 'Картинка…' }).click();
    await (await fromBar).setFiles({
      name: 'второй.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    });
    await expect.poll(elements).toEqual(['embeddable', 'image', 'image']);
    // A picture dragged out of a browser is a link: a browser page cannot
    // load it (Q-13-17) — it says so, and nothing is put on the board.
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/uri-list', 'https://example.com/cat.png');
      dt.setData('text/html', '<img src="https://example.com/cat.png">');
      const stage = document.querySelector('.board-window .board-stage') as HTMLElement;
      const r = stage.getBoundingClientRect();
      for (const type of ['dragover', 'drop']) {
        stage.dispatchEvent(
          new DragEvent(type, {
            dataTransfer: dt,
            bubbles: true,
            cancelable: true,
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height / 2,
          }),
        );
      }
    });
    await expect(page.locator('.toast')).toContainText(
      'В браузере картинку по ссылке не загрузить',
    );
    await expect.poll(elements).toEqual(['embeddable', 'image', 'image']);
  });

  test('widgets on a board: «Заметка» and «To-do» keep what is written, their [[links]] are wires (ADR-0006 item 4)', async ({
    page,
    browserName,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Виджеты');
    await createNode(page, 760, 520, 'Цель');
    await page.mouse.move(460, 300);
    await page.keyboard.press('Tab');
    await page.keyboard.type('доска');
    const kind = page.locator('.tab-menu-label', { hasText: /^(Доска|Board)$/ });
    await page.locator('.tab-menu-row', { has: kind }).first().click();
    await page.keyboard.type('Идеи');
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
    await settled(page);
    const open = async () => {
      await select(page, 'Идеи');
      await page.evaluate(() => window.__strataWs?.view.canvas.focus());
      await page.keyboard.press('Enter');
      await expect(page.locator('.board-window .excalidraw')).toBeVisible({ timeout: 30_000 });
    };
    await open();
    const win = page.locator('.board-window');
    // «Заметка»: an embeddable with Strata's face, in the middle of the view.
    await win.getByRole('button', { name: 'Заметка' }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__strataWs?.board
              ?.elements()
              .filter((e) => e.type === 'embeddable')
              .map((e) => String(e.link ?? '').split('/')[3]) ?? [],
        ),
      )
      .toEqual(['widget']);
    const note = win.locator('.board-widget[data-widget="note"] textarea');
    await expect(note).toBeVisible();
    await note.fill('План: [[Цель]]');
    await expect
      .poll(async () => (await graphNow(page)).edges, { timeout: 15_000 })
      .toContain('Идеи→Цель');
    // In the field U is a letter, not the way out of the board (06 §13.2).
    await note.click();
    await page.keyboard.press('End');
    await page.keyboard.press('KeyU');
    await expect(note).toHaveValue('План: [[Цель]]u');
    await expect(win).toBeVisible();
    await page.keyboard.press('Backspace');
    await expect(note).toHaveValue('План: [[Цель]]');
    // Esc lets the field go, the keys to the board's scene, the window stays.
    // The note stays chosen there — Excalidraw's canvas takes the first
    // click on a widget — so the next Esc is Excalidraw's, as after its own
    // text; then nothing is chosen, and Esc closes the floating window (06 §13.2).
    const busy = () => page.evaluate(() => window.__strataWs?.board?.busy());
    await page.keyboard.press('Escape');
    await expect(win.locator('.excalidraw')).toBeFocused();
    await expect(win).toBeVisible();
    expect(await busy()).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(busy).toBe(false);
    await expect(win).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.proto-canvas canvas').first()).toBeFocused();
    await open();
    // «To-do»: a first item, Enter adds the next, a tick.
    await win.getByRole('button', { name: 'To-do' }).click();
    const todo = win.locator('.board-widget[data-widget="todo"]');
    await expect(todo).toBeVisible();
    await todo.getByRole('button', { name: 'Первый пункт' }).click();
    const first = todo.getByRole('textbox', { name: 'Пункт 1' });
    await expect(first).toBeVisible();
    await first.click();
    await first.fill('Молоко');
    await first.press('Enter');
    const second = todo.getByRole('textbox', { name: 'Пункт 2' });
    await expect(second).toBeFocused();
    await second.fill('Хлеб');
    // Without the mouse (06 §19): Shift+Tab — the item's box, a letter there
    // picks no tool; Tab — on to its text, not to the board's menu (06 §5.1).
    const tab = tabKey(browserName);
    await page.keyboard.press(`Shift+${tab}`);
    await expect(todo.getByRole('checkbox', { name: 'Сделано: Хлеб' })).toBeFocused();
    await page.keyboard.press('t');
    await expect(win.locator('.board-tools input[value="selection"]')).toBeChecked();
    await page.keyboard.press(tab);
    await expect(second).toBeFocused();
    await expect(page.locator('.context-menu')).toHaveCount(0);
    await todo.getByRole('checkbox', { name: 'Сделано: Молоко' }).check();
    // Closed and opened again: all of it kept in the board's document.
    await win.locator('.window-close').click();
    await expect(win).toHaveCount(0);
    await open();
    await expect(win.locator('.board-widget[data-widget="note"] textarea')).toHaveValue(
      'План: [[Цель]]',
    );
    const again = win.locator('.board-widget[data-widget="todo"]');
    await expect(again.getByRole('textbox', { name: 'Пункт 1' })).toHaveValue('Молоко');
    await expect(again.getByRole('textbox', { name: 'Пункт 2' })).toHaveValue('Хлеб');
    await expect(again.getByRole('checkbox', { name: 'Сделано: Молоко' })).toBeChecked();
    // From a box `U` leaves the board, as from its paper (06 §13.2).
    await again.getByRole('checkbox', { name: 'Сделано: Молоко' }).focus();
    await page.keyboard.press('KeyU');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.proto-canvas canvas').first()).toBeFocused();
  });

  test('eight wires seen here make a bubble a step larger (06 §4.2)', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Узлы');
    // With nothing chosen a node goes under the cursor (each `createNode`
    // ends with Esc): a chosen node would make it a child, placed beside
    // the last one (06 §5.4), the camera following it under the panel.
    await createNode(page, 480, 220, 'Узел');
    for (let i = 0; i < 8; i++) {
      await createNode(page, 340 + 80 * (i % 4), i < 4 ? 420 : 520, `Н${i + 1}`);
    }
    const hub = await idOf(page, 'Узел');
    const radius = () =>
      page.evaluate(async (id) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        return ws.view.nodeAt(id)?.r ?? null;
      }, hub);
    const wire = (to: string) =>
      page.evaluate(
        ([from, to]) => {
          window.__strataWs
            ?.graph()
            ?.transaction({ key: 't.wire' }, (tx) =>
              (tx as { connect(a: string, b: string): boolean }).connect(from, to),
            );
        },
        [hub, to] as const,
      );
    for (let i = 1; i <= 7; i++) await wire(await idOf(page, `Н${i}`));
    expect(await radius(), 'seven wires: S').toBe(16);
    await wire(await idOf(page, 'Н8'));
    expect((await graphNow(page)).edges.filter((e) => e.startsWith('Узел→'))).toHaveLength(8);
    await expect.poll(radius).toBe(24);
    // One step of undo takes the eighth wire away, and the bubble back to S.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect.poll(radius).toBe(16);
  });

  test('two clicks with a key between them are two clicks, not a double click (06 §5)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Клики');
    await createNode(page, 460, 300, 'Идея');
    const p = await at(page, 'Идея');
    // At once, as fast as a double click: the key between makes them two.
    await page.mouse.click(p.x, p.y);
    await page.keyboard.press('Escape');
    await page.mouse.click(p.x, p.y);
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Идея');
    await expect(page.locator('.note-window')).toHaveCount(0);
    // A double click still opens the note.
    await page.mouse.dblclick(p.x, p.y);
    await expect(page.locator('.note-window')).toBeVisible();
  });

  test("«Ноды» frame a node's icon in its colour and give colours too, to a node elsewhere as well (owner 2026-11-15)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Цвета слоёв');
    await createNode(page, 460, 300, 'Эскиз');
    await makeFolder(page, 'Архив', 760, 420);
    await select(page, 'Архив');
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '2');
    await createNode(page, 560, 380, 'Черновик');
    await page.keyboard.press('KeyU');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
    await settled(page);
    const icon = (name: string) =>
      page.locator('.layer-row', { hasText: name }).locator('.layer-icon');
    const palette = page.locator('.color-palette');
    // A colour given on the canvas frames the row's icon.
    await select(page, 'Эскиз');
    await page.keyboard.press('KeyC');
    await page.keyboard.press('3');
    await expect(icon('Эскиз')).toHaveAttribute('data-color', '2');
    await expect(icon('Архив')).not.toHaveAttribute('data-color', /./);
    // The row's menu: «Цвет…» opens the palette, a click gives the colour.
    await page.locator('.layer-row', { hasText: 'Архив' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Цвет…' }).click();
    await expect(palette).toBeVisible();
    await palette.locator('.color-cell').nth(6).click();
    await expect(icon('Архив')).toHaveAttribute('data-color', '5');
    // `C` on the row of a node in another network: through the core.
    await page.locator('.layer-row', { hasText: 'Черновик' }).locator('.layer-name').focus();
    await page.keyboard.press('KeyC');
    await expect(palette).toBeVisible();
    await page.keyboard.press('1');
    await expect(icon('Черновик')).toHaveAttribute('data-color', '0');
    const draft = await page.evaluate(async () => {
      const ws = window.__strataWs as WsHook;
      const item = (await ws.core.tree()).find((i) => i.name === 'Черновик');
      return item ? (await ws.core.node(item.id)).color : null;
    });
    expect(draft).toBe(0);
    // `0` takes it away; the frame goes.
    await page.keyboard.press('KeyC');
    await page.keyboard.press('0');
    await expect(icon('Черновик')).not.toHaveAttribute('data-color', /./);
  });

  test('a double click on a name renames: on the canvas and in «Ноды» (owner 2026-11-15)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Имена');
    await createNode(page, 460, 300, 'Идея');
    await createNode(page, 760, 420, 'План');
    await settled(page);
    const labelOf = (name: string) =>
      idOf(page, name).then((id) =>
        page.evaluate((id) => {
          const ws = window.__strataWs;
          const at = ws?.view.labelOf(id);
          const r = ws?.view.canvas.getBoundingClientRect();
          return at && r ? { x: r.left + at.x, y: r.top + at.y } : null;
        }, id),
      );
    // On the canvas: a click on the label selects its node, a double click renames.
    await select(page, 'План');
    const label = await labelOf('Идея');
    if (!label) throw new Error('no label of «Идея»');
    await page.mouse.click(label.x, label.y);
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Идея');
    await page.waitForTimeout(500);
    await page.mouse.dblclick(label.x, label.y);
    const field = page.locator('input.name-input');
    await expect(field).toHaveValue('Идея');
    await expect(page.locator('.tab-menu')).toHaveCount(0);
    await field.fill('Замысел');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['План', 'Замысел'].sort());
    // In «Ноды»: a double click on the name types it in place; Esc keeps the old one.
    const row = page.locator('.layer-row', { hasText: 'План' });
    await row.locator('.layer-label').dblclick();
    const edit = page.locator('.ws-layers input.layer-edit');
    await expect(edit).toBeFocused();
    await expect(edit).toHaveValue('План');
    await edit.press('Escape');
    await expect(edit).toHaveCount(0);
    await row.locator('.layer-label').dblclick();
    await edit.fill('Маршрут');
    await edit.press('Enter');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Замысел', 'Маршрут']);
    await expect(page.locator('.layer-row', { hasText: 'Маршрут' })).toBeVisible();
    // F2 on a row does the same; each rename is one step.
    await page.locator('.layer-row', { hasText: 'Маршрут' }).locator('.layer-name').focus();
    await page.keyboard.press('F2');
    await expect(edit).toBeFocused();
    await edit.press('Escape');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['План', 'Замысел'].sort());
  });

  test('Alt+drag copies in the core: the copy keeps its fields and size after a reload (06 §12.1)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Копии');
    await createNode(page, 460, 300, 'Эскиз');
    const sketch = await idOf(page, 'Эскиз');
    await select(page, 'Эскиз');
    await page.keyboard.press('KeyZ');
    await page.locator('.icon-size').getByRole('button', { name: 'L', exact: true }).click();
    await expect.poll(() => sizeState(page, sketch)).toEqual({ r: 36, size: 'l', core: 'l' });
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('KeyR');
    const ws = page.locator('.workspace');
    const altDrag = async () => {
      const from = await at(page, 'Эскиз');
      await page.keyboard.down('Alt');
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 8, from.y + 8, { steps: 2 });
      await page.mouse.move(from.x + 240, from.y + 160, { steps: 8 });
      await page.mouse.up();
      await page.keyboard.up('Alt');
      await expect(ws).toHaveAttribute('data-nodes', '2');
      await settled(page);
    };
    // One step of undo takes the copy back whole, the drag with it.
    await altDrag();
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-nodes', '1');
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const w = window.__strataWs as WsHook;
          await w.settled();
          return (await w.core.view(w.net())).nodes.length;
        }),
      )
      .toBe(1);
    await select(page, 'Эскиз');
    await altDrag();
    const copy = await page.evaluate((orig) => {
      const g = window.__strataWs?.graph();
      return [...(g?.nodes.values() ?? [])].find((n) => n.name === 'Эскиз' && n.id !== orig)?.id;
    }, sketch);
    if (!copy) throw new Error('no copy');
    await expect.poll(() => sizeState(page, copy)).toEqual({ r: 36, size: 'l', core: 'l' });
    // The network read again from the core: the copy is still key and large.
    await page.reload();
    await expect(page.locator('.home-card')).toHaveCount(1);
    await page.locator('.home-open').click();
    await page.waitForFunction((id) => window.__strataWs?.graph()?.nodes.has(id) ?? false, copy);
    await expect.poll(() => sizeState(page, copy)).toEqual({ r: 36, size: 'l', core: 'l' });
    expect(await page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.key, copy)).toBe(
      true,
    );
  });

  test('«Показать все здесь» asks first past ten nodes (06 §14)', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Связи');
    const ws = page.locator('.workspace');
    const idea = await linkedAway(page, ELEVEN);
    await openExternal(page, idea, 12);
    const list = page.locator('.ext-list');
    await list.getByRole('button', { name: 'Показать все здесь' }).click();
    await expect(list.locator('.ext-ask')).toHaveText('Показать здесь 12 нод?');
    // «Отмена» takes the question back, nothing is shown.
    await list.getByRole('button', { name: 'Отмена' }).click();
    await expect(list.locator('.ext-ask')).toHaveCount(0);
    await expect(ws).toHaveAttribute('data-nodes', '2');
    await list.getByRole('button', { name: 'Показать все здесь' }).click();
    await list.getByRole('button', { name: 'Показать', exact: true }).click();
    await expect(list).toHaveCount(0);
    await expect(ws).toHaveAttribute('data-nodes', '14');
    // Never on each other: every two bubbles apart.
    const spots = await page.evaluate(() =>
      [...(window.__strataWs?.graph()?.nodes.values() ?? [])].map((n) => [n.x, n.y] as const),
    );
    for (const [i, a] of spots.entries()) {
      for (const b of spots.slice(i + 1)) {
        expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(40);
      }
    }
  });

  test('an appearance: Tab places a node of another network, the panel says where it lies (05 §5, 06 §12.2)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Карта');
    const ws = page.locator('.workspace');
    const refs = await appearing(page);
    // A click in the middle of the bubble selects it: its marks' targets stop
    // short of it (owner, 2026-10-28), so the keyboard stays on the canvas.
    await page.keyboard.press('Escape');
    const middle = await at(page, 'Референсы');
    await page.mouse.click(middle.x, middle.y);
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Референсы');
    await expect(page.locator('.ws-inspector .ins-places li')).toHaveCount(2);
    expect(await page.evaluate(() => document.activeElement?.closest('.ins-places') === null)).toBe(
      true,
    );
    // The house and the × keep a column each in every row, empty where a row has no such step.
    for (const cell of [3, 4]) {
      const xs = await page
        .locator(`.ws-inspector .ins-places li > :nth-child(${cell})`)
        .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
      expect(new Set(xs).size, `column ${cell}`).toBe(1);
    }
    // A click on the shortcut on the bubble: «Где размещена» with the keyboard.
    await page.mouse.click(400, 650);
    await page.keyboard.press('Escape');
    await clickMark(page, refs, 'places');
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Референсы');
    await expect(page.locator('.ws-inspector .ins-places .ins-link').first()).toBeFocused();
    const rows = page.locator('.ws-inspector .ins-places li');
    // ⌂ «Игра» first, the root — here, going nowhere.
    await expect(rows.locator('.ins-link')).toHaveText(['Игра', 'Карта']);
    await expect(rows.nth(0).locator('[role="img"]')).toHaveAttribute(
      'aria-label',
      'Основное размещение',
    );
    await expect(rows.nth(1).locator('.ins-link')).toBeDisabled();
    // «Сделать основным»: the root is its home now, «Игра» an appearance.
    await rows.nth(1).getByRole('button', { name: 'Сделать основным: Карта' }).click();
    await expect(page.locator('.toast', { hasText: 'Основным стало Карта' })).toBeVisible();
    await expect.poll(() => placement(page, refs)).toEqual({ appearance: false, places: 2 });
    await expect(rows.locator('.ins-link')).toHaveText(['Карта', 'Игра']);
    // «Убрать отсюда» (Delete): it stays in «Игра», its primary again.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Delete');
    await expect(ws).toHaveAttribute('data-nodes', '1');
    await expect(page.locator('.toast', { hasText: 'Убрано отсюда: 1 нода' })).toBeVisible();
    await select(page, 'Игра');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-depth', '2');
    await expect.poll(() => placement(page, refs)).toEqual({ appearance: false, places: 1 });
    // One place: no section, the path in the corner says it.
    await select(page, 'Референсы');
    await expect(page.locator('.ws-inspector .ins-places')).toHaveCount(0);
  });

  test('removing asks first when it takes more than one sees (05 §5, 06 §12.3)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Карта');
    const ws = page.locator('.workspace');
    const refs = await appearing(page);
    const dialog = page.locator('.delete-dialog');
    // «Удалить везде» of a node placed twice: both places, ⌂ the primary.
    await select(page, 'Референсы');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Shift+Delete');
    await expect(dialog.locator('h2')).toHaveText('Удалить везде?');
    await expect(dialog.locator('.dialog-text').first()).toHaveText(
      '«Референсы» размещена в 2 сетях:',
    );
    await expect(dialog.locator('.delete-row')).toHaveText(['Игра', 'Карта']);
    await dialog.getByRole('button', { name: 'Отмена' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(ws).toHaveAttribute('data-nodes', '2');
    // A folder to the trash: what lies elsewhere too stays there.
    await select(page, 'Игра');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Delete');
    await expect(dialog.locator('h2')).toHaveText('В корзину?');
    await expect(dialog.locator('.dialog-text')).toHaveText([
      '1 нода внутри размещена ещё где-то и останется там:',
    ]);
    await expect(dialog.locator('.delete-row')).toHaveText(['Референсы · Карта']);
    await dialog.getByRole('button', { name: 'В корзину' }).click();
    await expect(ws).toHaveAttribute('data-nodes', '1');
    await expect.poll(() => placement(page, refs)).toEqual({ appearance: false, places: 1 });
    // One place left: «Удалить везде» asks nothing.
    await select(page, 'Референсы');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Shift+Delete');
    await expect(ws).toHaveAttribute('data-nodes', '0');
    await expect(dialog).toHaveCount(0);
    // «Игра» went alone, «Референсы» after it: one node each.
    await expect(page.locator('.toast', { hasText: 'В корзине: 1 нода' })).toHaveCount(2);
  });

  test('Ctrl+X → Ctrl+V moves a node into another network, Esc takes the cut back; one undo (05 §5, 06 §12.1)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Перенос');
    const ws = page.locator('.workspace');
    await makeFolder(page, 'Архив', 520, 320);
    await createNode(page, 760, 480, 'Эскиз');
    const sketch = await idOf(page, 'Эскиз');
    // Cut: half seen with its mark until the paste; `Esc` takes it back.
    await select(page, 'Эскиз');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+x');
    await expect.poll(() => cutNow(page)).toEqual([sketch]);
    expect((await graphNow(page)).names).toEqual(['Архив', 'Эскиз']);
    await page.keyboard.press('Escape');
    await expect.poll(() => cutNow(page)).toEqual([]);
    // Nothing waits for a paste now: `Ctrl+V` makes nothing of the nodes.
    await emptyClipboard(page);
    await page.keyboard.press('Control+v');
    await settled(page);
    expect((await graphNow(page)).names).toEqual(['Архив', 'Эскиз']);
    // Cut again, into «Архив», `Ctrl+V`: the same node, its placement moved.
    // (A click away first: two clicks on the bubble would be a double click.)
    await page.mouse.click(400, 650);
    await select(page, 'Эскиз');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+x');
    await expect.poll(() => cutNow(page)).toEqual([sketch]);
    await enter(page, 'Архив');
    await expect.poll(() => cutNow(page)).toEqual([]);
    await page.mouse.move(700, 400);
    await page.keyboard.press('Control+v');
    await expect(ws).toHaveAttribute('data-nodes', '1');
    expect(await idOf(page, 'Эскиз')).toBe(sketch);
    await expect.poll(() => parentOf(page, 'Эскиз')).toBe('Архив');
    await expect
      .poll(() => page.evaluate(() => window.__strataWs?.editor()?.selected))
      .toEqual([sketch]);
    // The cut is done: another `Ctrl+V` moves nothing.
    await page.keyboard.press('Control+v');
    await settled(page);
    await expect(ws).toHaveAttribute('data-nodes', '1');
    // One step of undo brings it back to the root.
    await leave(page);
    await expect(ws).toHaveAttribute('data-nodes', '1');
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-nodes', '2');
    await expect.poll(() => parentOf(page, 'Эскиз')).toBe('Перенос');
  });

  test('the star map draws a reflection of an appearance; a click on it goes to the node in that network (08 §2.3)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Отражения');
    const ws = page.locator('.workspace');
    await makeFolder(page, 'Архив', 520, 320);
    await createNode(page, 760, 480, 'Эскиз');
    const sketch = await idOf(page, 'Эскиз');
    // An appearance of «Эскиз» in «Архив».
    await select(page, 'Эскиз');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+c');
    await enter(page, 'Архив');
    await page.mouse.move(640, 400);
    await page.keyboard.press('Control+Shift+v');
    await expect(ws).toHaveAttribute('data-nodes', '1');
    await leave(page);
    await settled(page);
    const archive = await idOf(page, 'Архив');
    // On the map: one reflection, of «Эскиз», in «Архив».
    await page.getByRole('button', { name: 'Холст или звёздная карта (M)' }).click();
    await expect(ws).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
    const reflections = () =>
      page.evaluate(() => {
        const m = window.__strataWs?.map() as unknown as {
          reflections(): { id: string; net: string; x: number; y: number }[];
        } | null;
        return m?.reflections() ?? [];
      });
    await expect
      .poll(async () => (await reflections()).map((r) => [r.id, r.net]))
      .toEqual([[sketch, archive]]);
    // Flown near «Архив»: the shortcut's mark by the ring, as in 2D (06 §12.2).
    await page.keyboard.press('Control+o');
    await page.locator('.search-window input').fill('Архив');
    await page.locator('.search-window input').press('Enter');
    await expect(page.locator('.proto-map-pin.is-shortcut:not([hidden])')).toHaveCount(1, {
      timeout: 10_000,
    });
    await page.keyboard.press('Escape');
    // Over it: «Эскиз ×2» by the ring, then the card «Также в» (08 §2.3, §6.2).
    const [ring] = await reflections();
    await page.mouse.move(ring?.x ?? 0, ring?.y ?? 0);
    await expect(page.locator('.proto-map-label.is-hover')).toHaveText('Эскиз ×2');
    await expect(
      page.locator('.map-card.is-full .map-card-label', { hasText: 'Также в' }),
    ).toBeVisible();
    // The card closed, a click on the ring: «Эскиз» in 2D, in «Архив» — not
    // at the root, its primary.
    await page.keyboard.press('Escape');
    await expect(page.locator('.map-card.is-full')).toHaveCount(0);
    // The map settles after the flight: the ring where it is once still.
    await expect
      .poll(() =>
        page.evaluate(
          () => (window.__strataWs?.map() as unknown as { still: boolean } | null)?.still,
        ),
      )
      .toBe(true);
    const now = (await reflections())[0];
    await page.mouse.click(now?.x ?? 0, now?.y ?? 0);
    await expect(ws).toHaveAttribute('data-view', '2d', { timeout: 30_000 });
    await expect(ws).toHaveAttribute('data-depth', '2');
    await expect(page.locator('.ins-title-name')).toHaveText('Эскиз');
  });

  test('Ctrl+C → Ctrl+V copies, Ctrl+Shift+V places an appearance; «Нода уже здесь», «Нода уже была здесь» (05 §5, 06 §12.1)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Копии');
    const ws = page.locator('.workspace');
    await makeFolder(page, 'Архив', 520, 320);
    await createNode(page, 760, 480, 'Эскиз');
    const sketch = await idOf(page, 'Эскиз');
    await select(page, 'Эскиз');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+c');
    // A copy is not cut: nothing is half seen.
    expect(await cutNow(page)).toEqual([]);
    // Here it lies already: no appearance, the toast says so.
    await page.keyboard.press('Control+Shift+v');
    await expect(page.locator('.toast', { hasText: 'Нода уже здесь' })).toBeVisible();
    await expect(ws).toHaveAttribute('data-nodes', '2');
    // `Ctrl+V` of a copy: a new node of the same name beside, one step.
    await page.mouse.move(900, 300);
    await page.keyboard.press('Control+v');
    await expect(ws).toHaveAttribute('data-nodes', '3');
    expect(await named(page, 'Эскиз')).toBe(2);
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-nodes', '2');
    // Its command pastes an appearance too, in «Архив».
    await enter(page, 'Архив');
    await page.keyboard.press('Control+p');
    await page.locator('.search-window input').fill('появление');
    await expect(page.locator('.search-window .tab-menu-row.is-current')).toContainText(
      'Вставить как появление',
    );
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-nodes', '1');
    expect(await idOf(page, 'Эскиз')).toBe(sketch);
    await expect.poll(() => placement(page, sketch)).toEqual({ appearance: true, places: 2 });
    // Cut at the root and pasted where it lies already: one placement left, the toast says so.
    await leave(page);
    await select(page, 'Эскиз');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+x');
    await enter(page, 'Архив');
    await page.keyboard.press('Control+v');
    await expect(page.locator('.toast', { hasText: 'Нода уже была здесь' })).toBeVisible();
    await expect.poll(() => placement(page, sketch)).toEqual({ appearance: false, places: 1 });
    await expect(ws).toHaveAttribute('data-nodes', '1');
    // One step of undo: both placements again.
    await page.keyboard.press('Control+z');
    await expect.poll(() => placement(page, sketch)).toEqual({ appearance: true, places: 2 });
  });

  test('Ctrl+D puts a copy beside, shifted by 24, one step; the menu and the palette have it (06 §12.1)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Дубли');
    const ws = page.locator('.workspace');
    await createNode(page, 760, 480, 'Эскиз');
    const sketch = await idOf(page, 'Эскиз');
    await select(page, 'Эскиз');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+d');
    await expect(ws).toHaveAttribute('data-nodes', '2');
    expect(await named(page, 'Эскиз')).toBe(2);
    // The copy, 24 to the right and down of its original, is the one chosen.
    const spots = await page.evaluate((orig) => {
      const ws = window.__strataWs;
      const g = ws?.graph();
      const nodes = [...(g?.nodes.values() ?? [])].filter((n) => n.name === 'Эскиз');
      const a = nodes.find((n) => n.id === orig);
      const b = nodes.find((n) => n.id !== orig);
      return {
        dx: (b?.x ?? 0) - (a?.x ?? 0),
        dy: (b?.y ?? 0) - (a?.y ?? 0),
        chosen: ws?.editor()?.selected ?? [],
        copy: b?.id,
      };
    }, sketch);
    expect([spots.dx, spots.dy]).toEqual([24, 24]);
    expect(spots.chosen).toEqual([spots.copy]);
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-nodes', '1');
    // The menu by the right button has it, with its key, and so does the search window.
    const at0 = await at(page, 'Эскиз');
    await page.mouse.click(at0.x, at0.y, { button: 'right' });
    await page.getByRole('menuitem', { name: /Дублировать/ }).click();
    await expect(ws).toHaveAttribute('data-nodes', '2');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+p');
    await page.locator('.search-window input').fill('дублировать');
    await expect(page.locator('.search-window .tab-menu-row.is-current')).toContainText(
      'Дублировать',
    );
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-nodes', '3');
  });

  test('a drag held 500 ms on a folder: inside, Alt — a copy, Alt+Ctrl+Shift — an appearance (06 §12.1)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Броски');
    const ws = page.locator('.workspace');
    await makeFolder(page, 'Архив', 520, 320);
    await createNode(page, 820, 480, 'Эскиз');
    await createNode(page, 900, 300, 'Палитра');
    const sketch = await idOf(page, 'Эскиз');
    // A pass over the bubble does not drop inside: it is a move.
    await dragOnto(page, 'Палитра', 'Архив', [], 0);
    await expect(ws).toHaveAttribute('data-nodes', '3');
    await page.keyboard.press('Control+z');
    await settled(page);
    // Held: «Эскиз» goes inside «Архив».
    await dragOnto(page, 'Эскиз', 'Архив');
    await expect(ws).toHaveAttribute('data-nodes', '2');
    await expect.poll(() => parentOf(page, 'Эскиз')).toBe('Архив');
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-nodes', '3');
    await expect.poll(() => parentOf(page, 'Эскиз')).toBe('Броски');
    // `Alt`: a copy goes inside, the node stays; one step of undo.
    await dragOnto(page, 'Палитра', 'Архив', ['Alt']);
    await expect.poll(() => named(page, 'Палитра')).toBe(2);
    await expect(ws).toHaveAttribute('data-nodes', '3');
    await page.keyboard.press('Control+z');
    await expect.poll(() => named(page, 'Палитра')).toBe(1);
    // `Alt+Ctrl+Shift`: an appearance inside, the node stays where it was.
    const mods = ['Alt', 'ControlOrMeta', 'Shift'];
    await dragOnto(page, 'Эскиз', 'Архив', mods);
    await expect.poll(() => placement(page, sketch)).toEqual({ appearance: false, places: 2 });
    await expect(ws).toHaveAttribute('data-nodes', '3');
    // Away from a folder's bubble an appearance cannot be: «⊘ Нода уже здесь»,
    // and the gesture is a plain drag.
    const from = await at(page, 'Палитра');
    for (const m of mods) await page.keyboard.down(m);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y + 60, { steps: 6 });
    const note = page.locator('.ws-cursor-note');
    await expect(note).toHaveText('Нода уже здесь');
    await expect(note.locator('.kind-icon')).toBeVisible();
    await page.mouse.up();
    for (const m of [...mods].reverse()) await page.keyboard.up(m);
    await expect(note).toHaveCount(0);
    await settled(page);
    await expect.poll(() => named(page, 'Палитра')).toBe(1);
    const moved = await at(page, 'Палитра');
    expect(Math.round(moved.x - from.x)).toBe(40);
  });

  test('the word by the cursor stands where the cursor is, moved before the word was drawn (06 §12.1)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Курсор');
    await createNode(page, 760, 480, 'Эскиз');
    const from = await at(page, 'Эскиз');
    const to = { x: from.x + 60, y: from.y + 40 };
    const mods = ['Alt', 'ControlOrMeta', 'Shift'];
    for (const m of mods) await page.keyboard.down(m);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    // Six moves in one task: the word is asked for at the first and drawn
    // after the last, as a WebKit under load coalesces them (run 118).
    await page.evaluate(
      ({ from, to }) => {
        const canvas = (window.__strataWs as WsHook).view.canvas;
        for (let i = 1; i <= 6; i++) {
          canvas.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              clientX: from.x + ((to.x - from.x) * i) / 6,
              clientY: from.y + ((to.y - from.y) * i) / 6,
              pointerId: 1,
              pointerType: 'mouse',
              isPrimary: true,
              buttons: 1,
            }),
          );
        }
      },
      { from, to },
    );
    const note = page.locator('.ws-cursor-note');
    await expect(note).toHaveText('Нода уже здесь');
    const off = await note.evaluate((el, at) => {
      const s = (el as HTMLElement).style;
      return Math.max(
        Math.abs(Number.parseFloat(s.left) - at.x),
        Math.abs(Number.parseFloat(s.top) - at.y),
      );
    }, to);
    expect(off).toBeLessThanOrEqual(1);
    await page.mouse.up();
    for (const m of [...mods].reverse()) await page.keyboard.up(m);
    await expect(note).toHaveCount(0);
  });

  test('a network the core does not give says why; the canvas stays on the one it had', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Отказ');
    await makeFolder(page, 'Архив', 520, 320);
    const archive = await idOf(page, 'Архив');
    // The core cannot give «Архив», as with a store it cannot read.
    await page.evaluate((id) => {
      const core = (window.__strataWs as WsHook).core;
      const view = core.view.bind(core);
      core.view = (net) => (net === id ? Promise.reject(new Error('диск недоступен')) : view(net));
    }, archive);
    await select(page, 'Архив');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Enter');
    await expect(
      page.locator('.toast', { hasText: 'Сеть не открылась: диск недоступен' }),
    ).toBeVisible();
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
  });

  test("a gesture's keys are a word by the cursor while it lasts: J, Y (☑ Q-06-5)", async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Подсказки');
    await createNode(page, 420, 300, 'Один');
    const hint = page.locator('.ws-cursor-note[data-kind="hint"]');
    // Resting on a bubble says nothing: no status line (owner, 2026-10-24).
    const one = await at(page, 'Один');
    await page.mouse.move(one.x, one.y);
    await expect(hint).toHaveCount(0);
    // `J` held and a stroke: what the stroke does, beside the cursor, while it lasts.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.mouse.move(300, 520);
    await page.keyboard.down('j');
    await page.mouse.down();
    await page.mouse.move(340, 540, { steps: 4 });
    await expect(hint).toHaveText('Ведите через баблы — связать цепочкой · Esc');
    const b = await box(page, '.ws-cursor-note[data-kind="hint"]');
    expect(b.x).toBeGreaterThan(340);
    expect(b.y).toBeGreaterThan(540);
    await page.mouse.up();
    await page.keyboard.up('j');
    await expect(hint).toHaveCount(0);
    // `Y`: the scissors.
    await page.keyboard.down('y');
    await page.mouse.down();
    await page.mouse.move(380, 560, { steps: 4 });
    await expect(hint).toHaveText('Ведите через нити — разрезать · Esc');
    await page.mouse.up();
    await page.keyboard.up('y');
    await expect(hint).toHaveCount(0);
    // «Настройки»: the hints off — the stroke goes without its word.
    const gear = page.locator('.tabbar-settings');
    await gear.click();
    await page.getByRole('combobox', { name: 'Подсказки жестов' }).selectOption('hide');
    await gear.click();
    await expect(page.locator('.settings')).toHaveCount(0);
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.mouse.move(300, 520);
    await page.keyboard.down('j');
    await page.mouse.down();
    await page.mouse.move(340, 540, { steps: 4 });
    await expect(page.locator('.ws-cursor-note')).toHaveCount(0);
    await page.mouse.up();
    await page.keyboard.up('j');
  });

  test('the canvas keys of 06 §17: J chains, Alt+click a branch, Alt+PgDn a wire, Ctrl+arrows, S, I', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Клавиши');
    const ws = page.locator('.workspace');
    await createNode(page, 420, 300, 'Альфа');
    await createNode(page, 620, 380, 'Бета');
    await createNode(page, 820, 300, 'Гамма');
    const edges = async () => (await graphNow(page)).edges.sort();
    const selected = () =>
      page.evaluate(() => {
        const ws = window.__strataWs as WsHook;
        const g = ws.graph();
        return (ws.editor()?.selected ?? []).map((id) => g?.nodes.get(id)?.name).sort();
      });
    const a = await at(page, 'Альфа');
    const b = await at(page, 'Бета');
    const c = await at(page, 'Гамма');
    /** Held `J`, a stroke from left of «Альфа» through the three, to right of «Гамма». */
    const chain = async (giveUp = false) => {
      await page.mouse.move(a.x - 40, a.y);
      await page.keyboard.down('j');
      await page.mouse.down();
      for (const p of [a, b, c, { x: c.x + 40, y: c.y }]) {
        await page.mouse.move(p.x, p.y, { steps: 8 });
      }
      if (giveUp) await page.keyboard.press('Escape');
      await page.mouse.up();
      await page.keyboard.up('j');
      await settled(page);
    };
    // `J` and a stroke (06 §6.1): a chain in the order it reached them, one step.
    await chain();
    await expect(ws).toHaveAttribute('data-wires', '2');
    expect(await edges()).toEqual(['Альфа→Бета', 'Бета→Гамма']);
    // Again: the wires are there, none is made twice.
    await chain();
    expect(await edges()).toEqual(['Альфа→Бета', 'Бета→Гамма']);
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-wires', '0');
    // Esc in the middle of the stroke makes none.
    await chain(true);
    await expect(ws).toHaveAttribute('data-wires', '0');
    await page.keyboard.press('Control+Shift+z');
    await expect(ws).toHaveAttribute('data-wires', '2');
    // A branch (06 §11): Alt+Shift — up the stream, Alt+Ctrl — down.
    await page.keyboard.down('Alt');
    await page.keyboard.down('Shift');
    await page.mouse.click(c.x, c.y);
    await page.keyboard.up('Shift');
    await page.keyboard.up('Alt');
    expect(await selected()).toEqual(['Альфа', 'Бета', 'Гамма']);
    await page.keyboard.down('Alt');
    await page.keyboard.down('ControlOrMeta');
    await page.mouse.click(b.x, b.y);
    await page.keyboard.up('ControlOrMeta');
    await page.keyboard.up('Alt');
    expect(await selected()).toEqual(['Бета', 'Гамма']);
    // Alt+PgDn (06 §6.1): the outgoing wire of the current node; Delete takes the wire.
    await select(page, 'Альфа');
    await page.keyboard.press('Alt+PageDown');
    expect(await selected()).toEqual([]);
    await page.keyboard.press('Delete');
    await settled(page);
    expect(await edges()).toEqual(['Бета→Гамма']);
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-wires', '2');
    // Ctrl+arrows move the selection a grid step, with Shift four units, one step each.
    await select(page, 'Гамма');
    const gamma = await idOf(page, 'Гамма');
    const spot = () =>
      page.evaluate(async (id) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const n = ws.graph()?.nodes.get(id);
        return { x: n?.x, y: n?.y };
      }, gamma);
    const from = await spot();
    await page.keyboard.press('ControlOrMeta+ArrowRight');
    await page.keyboard.press('ControlOrMeta+Shift+ArrowDown');
    expect(await spot()).toEqual({ x: (from.x ?? 0) + 24, y: (from.y ?? 0) + 4 });
    await page.keyboard.press('Control+z');
    expect(await spot()).toEqual({ x: (from.x ?? 0) + 24, y: from.y });
    await page.keyboard.press('Control+z');
    expect(await spot()).toEqual(from);
    // `S` held: a drag from a bubble is a marquee, nothing moves (06 §11).
    const before = await graphNow(page);
    await page.mouse.move(a.x, a.y);
    await page.keyboard.down('s');
    await page.mouse.down();
    await page.mouse.move(b.x + 40, b.y + 40, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('s');
    expect(await selected()).toEqual(['Альфа', 'Бета']);
    expect(await spot()).toEqual(from);
    expect((await graphNow(page)).edges).toEqual(before.edges);
    // `I` dives in as Enter does (06 §10.1).
    await makeFolder(page, 'Ящик', 640, 560);
    await select(page, 'Ящик');
    await page.keyboard.press('KeyI');
    await expect(ws).toHaveAttribute('data-depth', '2');
    await page.keyboard.press('KeyU');
    await expect(ws).toHaveAttribute('data-depth', '1');
  });

  test('Esc leaves a window: the editor first, then a floating one closes, a docked one gives back the keys (06 §13.1)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Выход');
    await createNode(page, 420, 300, 'Черновик');
    const win = page.locator('.note-window');
    const editor = win.locator('.cm-content');
    const canvas = page.locator('.proto-canvas canvas').first();
    const title = page.locator('.ws-inspector .ins-title-name');
    const plate = win.locator('.window-title');
    const pattern = () => plate.evaluate((el) => getComputedStyle(el).backgroundImage);
    await select(page, 'Черновик');
    await page.keyboard.press('Enter');
    await expect(editor).toBeFocused();
    // Floating, its × says that Esc closes it too.
    await expect(win.locator('.window-close')).toHaveAttribute('title', 'Закрыть заметку · Esc');
    await page.keyboard.type('Первая строка');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowLeft');
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('строка');
    // Esc drops the editor's selection first, the window stays.
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('');
    await expect(editor).toBeFocused();
    // Esc again: the window closes, the keys are the canvas's, the note still chosen.
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await expect(canvas).toBeFocused();
    await expect(title).toHaveText('Черновик');
    // Enter opens it again, the text kept.
    await page.keyboard.press('Enter');
    await expect(editor).toBeFocused();
    await expect(editor).toHaveText('Первая строка');
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    // The panel's text (the note's window closed): Esc after its selection
    // gives the keys back to the canvas, the node still chosen (06 §1.1).
    const text = page.locator('.ws-inspector .ins-description .cm-content');
    await text.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Escape');
    await expect(text).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(canvas).toBeFocused();
    await expect(title).toHaveText('Черновик');
    // Docked: Esc gives the keys back, the window stays, its title plate
    // inactive (07 §8.1); Enter on its node puts the cursor back, docked still.
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await expect(editor).toBeFocused();
    await expect(win.locator('.window-close')).toHaveAttribute('title', 'Закрыть заметку');
    expect(await pattern()).toBe('none');
    await page.keyboard.press('Escape');
    await expect(canvas).toBeFocused();
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await expect.poll(pattern).toContain('conic-gradient');
    await page.keyboard.press('Enter');
    await expect(editor).toBeFocused();
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await expect.poll(pattern).toBe('none');
    // Esc from a button of its title: the keys back, the node still chosen.
    await win.getByRole('button', { name: 'Показать на холсте' }).focus();
    await page.keyboard.press('Escape');
    await expect(canvas).toBeFocused();
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await expect(title).toHaveText('Черновик');
    // Over the canvas: Esc back docked; floating again, Esc from × closes it.
    await page.keyboard.press('Shift+Enter');
    await expect(win).toHaveAttribute('data-mode', 'full');
    await page.keyboard.press('Escape');
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await win.getByRole('button', { name: 'Открепить' }).click();
    await expect(win).toHaveAttribute('data-mode', 'float');
    await win.locator('.window-close').focus();
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await expect(title).toHaveText('Черновик');
  });

  test('a board gives back the keys by Esc once Excalidraw has nothing to drop, and by U (06 §13.1–13.2)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Доска и Esc');
    await page.mouse.move(460, 300);
    await page.keyboard.press('Tab');
    await page.keyboard.type('доска');
    const kind = page.locator('.tab-menu-label', { hasText: /^(Доска|Board)$/ });
    await page.locator('.tab-menu-row', { has: kind }).first().click();
    await page.keyboard.type('Идеи');
    await page.keyboard.press('Enter');
    await settled(page);
    const win = page.locator('.board-window');
    const scene = win.locator('.excalidraw');
    const canvas = page.locator('.proto-canvas canvas').first();
    const busy = () => page.evaluate(() => window.__strataWs?.board?.busy());
    // Enter on the board just made: its window, the keys in its scene.
    await page.keyboard.press('Enter');
    await expect(scene).toBeVisible({ timeout: 30_000 });
    await expect(scene).toBeFocused();
    // A text typed: Esc ends it (Excalidraw's), the next Esc drops what is
    // chosen; the board stays until Excalidraw has nothing to drop.
    await win.locator('.board-tools label', { has: page.locator('input[value="text"]') }).click();
    const stage = await box(page, '.board-window .board-stage');
    await page.mouse.click(stage.x + stage.width * 0.4, stage.y + stage.height * 0.4);
    await expect(win.locator('textarea')).toBeFocused();
    await page.keyboard.type('Утро');
    await page.keyboard.press('Escape');
    await expect(win.locator('textarea')).toHaveCount(0);
    await page.keyboard.press('v');
    await page.keyboard.press('ControlOrMeta+a');
    await expect.poll(busy).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(busy).toBe(false);
    await expect(win).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await expect(canvas).toBeFocused();
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Идеи');
    // U leaves it too; docked, it stays, and Enter gives it the keys again.
    await page.keyboard.press('Enter');
    await expect(scene).toBeFocused({ timeout: 30_000 });
    await page.keyboard.press('KeyU');
    await expect(win).toHaveCount(0);
    await expect(canvas).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await expect(scene).toBeFocused({ timeout: 30_000 });
    await page.keyboard.press('KeyU');
    await expect(canvas).toBeFocused();
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await page.keyboard.press('Enter');
    await expect(scene).toBeFocused();
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    // From its toolbar too: a tool picked, Esc gives the keys back.
    await win.locator('.board-tools label', { has: page.locator('input[value="hand"]') }).click();
    await page.keyboard.press('Escape');
    await expect(canvas).toBeFocused();
    await expect(win).toHaveAttribute('data-mode', 'pinned');
  });

  test('without the mouse: a note made, opened, left and found again by the keys alone (06 §19)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Без мыши');
    const ws = page.locator('.workspace');
    const win = page.locator('.note-window');
    const editor = win.locator('.cm-content');
    const canvas = page.locator('.proto-canvas canvas').first();
    const title = page.locator('.ws-inspector .ins-title-name');
    // Tab, a name, Enter: a note, chosen. Enter: its window, the keys in it.
    await page.keyboard.press('Tab');
    await page.keyboard.type('Идея');
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-nodes', '1');
    await page.keyboard.press('Enter');
    await expect(editor).toBeFocused();
    await page.keyboard.type('Первая мысль');
    // Esc: the window closes, the keys are the canvas's, the note still chosen.
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await expect(canvas).toBeFocused();
    await expect(title).toHaveText('Идея');
    // Tab from it: the next note, wired; PgUp back up the chain; Enter — its text.
    await page.keyboard.press('Tab');
    await page.keyboard.type('Вторая');
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-wires', '1');
    await page.keyboard.press('PageUp');
    await expect(title).toHaveText('Идея');
    await page.keyboard.press('Enter');
    await expect(editor).toHaveText('Первая мысль');
    // Docked, Esc leaves it open; Enter takes the keys back into it.
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await page.keyboard.press('Escape');
    await expect(canvas).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(editor).toBeFocused();
    await expect(win).toHaveAttribute('data-mode', 'pinned');
  });

  test('a node chosen without a click is current: its panel, Enter, I, F2; after Esc only P (06 §11)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Текущая');
    await createNode(page, 420, 300, 'Эскиз неба');
    await createNode(page, 760, 300, 'Эскиз моря');
    await settled(page);
    const canvas = page.locator('.proto-canvas canvas').first();
    const title = page.locator('.ws-inspector .ins-title-name');
    const win = page.locator('.note-window');
    /** The note `name` opened in its window, closed by its ×: the keys back on the canvas. */
    const opened = async (name: string) => {
      await expect(win.locator('h2')).toHaveText(name);
      await win.locator('.window-close').click();
      await expect(win).toHaveCount(0);
    };
    // «Эскиз неба» clicked, then a marquee round «Эскиз моря» alone: that one
    // is current — its panel; Enter, I and F2 take it, not the one clicked.
    await select(page, 'Эскиз неба');
    const sea = await at(page, 'Эскиз моря');
    await page.mouse.move(sea.x - 80, sea.y - 80);
    await page.mouse.down();
    await page.mouse.move(sea.x + 80, sea.y + 80, { steps: 8 });
    await page.mouse.up();
    await expect(title).toHaveText('Эскиз моря');
    await page.keyboard.press('Enter');
    await opened('Эскиз моря');
    await page.keyboard.press('KeyI');
    await opened('Эскиз моря');
    await page.keyboard.press('F2');
    await expect(page.locator('.name-input')).toHaveValue('Эскиз моря');
    await page.keyboard.press('Escape');
    // Ctrl+click adds «Эскиз неба», current now; again — takes it out: the
    // node left chosen is current, its panel back.
    const sky = await at(page, 'Эскиз неба');
    await page.keyboard.down('ControlOrMeta');
    await page.mouse.click(sky.x, sky.y);
    await expect(page.locator('.ws-inspector')).toHaveCount(0);
    await page.mouse.click(sky.x, sky.y);
    await page.keyboard.up('ControlOrMeta');
    await expect(title).toHaveText('Эскиз моря');
    await page.keyboard.press('Enter');
    await opened('Эскиз моря');
    // Esc: nothing chosen — Enter, I and F2 do nothing; P brings the panel back.
    await page.keyboard.press('Escape');
    await expect(page.locator('.ws-inspector')).toHaveCount(0);
    for (const key of ['Enter', 'KeyI', 'F2']) await page.keyboard.press(key);
    await page.keyboard.press('KeyP');
    await expect(title).toHaveText('Эскиз моря');
    await expect(win).toHaveCount(0);
    await expect(page.locator('.name-input')).toHaveCount(0);
    // Ctrl+F: Enter chooses the node found, the keys go back to the canvas.
    const search = page.locator('.search-window');
    const field = search.locator('input');
    const found = search.locator('.tab-menu-row.is-current .tab-menu-label');
    await page.keyboard.press('Control+f');
    await field.fill('Эскиз неба');
    await expect(found).toHaveText('Эскиз неба');
    await field.press('Enter');
    await expect(search).toHaveCount(0);
    await page.keyboard.press('Enter');
    await opened('Эскиз неба');
    // A row of «Ноды» (06 §17): a click chooses its node, Enter opens it —
    // the row's own key where the click gives it the focus, the canvas's
    // where it does not (WKWebView); F2 on the row is the row's field alone.
    const row = page.locator('.ws-layers .layer-name', { hasText: 'Эскиз моря' });
    await row.click();
    await expect(title).toHaveText('Эскиз моря');
    await page.keyboard.press('Enter');
    await opened('Эскиз моря');
    await row.focus();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    await win.locator('.window-close').click();
    await row.focus();
    await page.keyboard.press('Shift+Enter');
    await expect(win).toHaveAttribute('data-mode', 'full');
    await win.locator('.window-close').click();
    await row.focus();
    await page.keyboard.press('F2');
    await expect(page.locator('.ws-layers .layer-edit')).toBeFocused();
    await expect(page.locator('.name-input')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.ws-layers .layer-edit')).toHaveCount(0);
    // A shortcut on the row stays the canvas's: Ctrl+C copies the chosen node.
    await row.focus();
    await page.keyboard.press('Control+c');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.mouse.move(600, 560);
    await page.keyboard.press('Control+v');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '3');
    // «Поиск» of «Ноды»: the same, its button leaves the keys to the canvas.
    await page.locator('.layers-search').click();
    await field.fill('неба');
    await expect(found).toHaveText('Эскиз неба');
    await field.press('Enter');
    await expect(title).toHaveText('Эскиз неба');
    await expect(canvas).toBeFocused();
    await page.keyboard.press('Enter');
    await opened('Эскиз неба');
  });

  test('after Esc the keys start in the middle of the view, not at the node left unchosen; P brings its panel (06 §11, §10.3)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Середина');
    // Left of where the panel reaches: it may still be open from the last one.
    await createNode(page, 300, 200, 'Исток');
    await createNode(page, 520, 200, 'Сосед');
    await createNode(page, 860, 560, 'Остров');
    await connect(page, 'Остров', 'Сосед');
    await expect(page.locator('.workspace')).toHaveAttribute('data-wires', '1');
    await settled(page);
    const canvas = page.locator('.proto-canvas canvas').first();
    const title = page.locator('.ws-inspector .ins-title-name');
    const selected = () =>
      page.evaluate(() => {
        const ws = window.__strataWs;
        return (ws?.editor()?.selected ?? []).map((id) => ws?.graph()?.nodes.get(id)?.name);
      });
    // «Исток» clicked, then Esc: still current, but chosen no more.
    await select(page, 'Исток');
    await page.keyboard.press('Escape');
    await expect(page.locator('.ws-inspector')).toHaveCount(0);
    // The camera away by the middle button: «Остров» in the middle of the view.
    const island = await at(page, 'Остров');
    const c = await box(page, '.proto-canvas');
    await page.mouse.move(island.x, island.y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2, { steps: 8 });
    await page.mouse.up({ button: 'middle' });
    // A paste with the cursor off the canvas lands there too, not by «Исток» (06 §12.1).
    await page.mouse.move(c.x - 40, c.y + c.height / 2);
    const gap = await page.evaluate(
      ([a, b]) => {
        const ws = window.__strataWs as WsHook;
        const spot = ws.editor()?.pasteSpot();
        const node = (id: string) => ws.graph()?.nodes.get(id);
        const dist = (n: { x: number; y: number } | undefined) =>
          spot && n ? Math.hypot(spot.x - n.x, spot.y - n.y) : Number.NaN;
        return { island: dist(node(a)), source: dist(node(b)) };
      },
      [await idOf(page, 'Остров'), await idOf(page, 'Исток')] as const,
    );
    expect(gap.island).toBeLessThan(30);
    expect(gap.source).toBeGreaterThan(300);
    // → takes the node in the middle, not «Сосед» right of «Исток» out of sight.
    await canvas.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(selected).toEqual(['Остров']);
    // PgDn with nothing chosen: the node in the middle, not down the wire
    // of the one left unchosen, «Сосед».
    await page.keyboard.press('Escape');
    await page.keyboard.press('PageDown');
    await expect.poll(selected).toEqual(['Остров']);
    // P brings back the panel of the current node.
    await page.keyboard.press('Escape');
    await expect(page.locator('.ws-inspector')).toHaveCount(0);
    await page.keyboard.press('KeyP');
    await expect(title).toHaveText('Остров');
  });

  test('A + drag lays out the branch below or above the bubble, which stays put; one step (06 §9.1)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Ветка');
    // A chain «Корень» → «Лист 1» → «Лист 2», laid out against its stream.
    await createNode(page, 640, 560, 'Корень');
    await createNode(page, 420, 260, 'Лист 1');
    await createNode(page, 880, 300, 'Лист 2');
    const root = await at(page, 'Корень');
    const one = await at(page, 'Лист 1');
    const two = await at(page, 'Лист 2');
    await page.mouse.move(root.x, root.y);
    await page.keyboard.down('j');
    await page.mouse.down();
    for (const p of [one, two]) await page.mouse.move(p.x, p.y, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up('j');
    await expect(page.locator('.workspace')).toHaveAttribute('data-wires', '2');
    const spots = () =>
      page.evaluate(async () => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const out: Record<string, { x: number; y: number }> = {};
        for (const n of ws.graph()?.nodes.values() ?? []) out[n.name] = { x: n.x, y: n.y };
        return out;
      });
    const before = await spots();
    /** Held `A`, a drag from «name» by (dx, dy). */
    const arrange = async (name: string, dx: number, dy: number) => {
      const p = await at(page, name);
      await page.mouse.move(p.x, p.y);
      await page.keyboard.down('a');
      await page.mouse.down();
      await page.mouse.move(p.x + dx, p.y + dy, { steps: 6 });
      await page.mouse.up();
      await page.keyboard.up('a');
    };
    // Down from «Корень»: the branch below it, top to bottom; «Корень» stays.
    await arrange('Корень', 0, 80);
    await expect
      .poll(async () => {
        const s = await spots();
        return (
          (s['Лист 1']?.y ?? 0) > (s['Корень']?.y ?? 0) &&
          (s['Лист 2']?.y ?? 0) > (s['Лист 1']?.y ?? 0)
        );
      })
      .toBe(true);
    const after = await spots();
    expect(after['Корень']).toEqual(before['Корень']);
    // One step of undo takes the layout back whole; the canvas animates it home.
    await page.keyboard.press('Control+z');
    await expect.poll(spots).toEqual(before);
    await expect.poll(() => at(page, 'Лист 2')).toEqual(two);
    // Up from «Лист 2»: the branch above it; «Лист 2» stays, its feeders go above.
    await arrange('Лист 2', 0, -80);
    await expect
      .poll(async () => {
        const s = await spots();
        return (
          (s['Корень']?.y ?? 0) < (s['Лист 1']?.y ?? 0) &&
          (s['Лист 1']?.y ?? 0) < (s['Лист 2']?.y ?? 0)
        );
      })
      .toBe(true);
    expect((await spots())['Лист 2']).toEqual(before['Лист 2']);
  });

  test('C gives the nodes a colour, 0 takes it back, one step each; P opens and closes the panel (06 §2.1, §17)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Цвета');
    await createNode(page, 560, 380, 'Эскиз');
    await createNode(page, 760, 380, 'Палитра');
    const sketch = await idOf(page, 'Эскиз');
    const board = await idOf(page, 'Палитра');
    const colour = (id: string) =>
      page.evaluate(async (id) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const core = await ws.core.node(id);
        return { canvas: ws.graph()?.nodes.get(id)?.color ?? null, core: core.color ?? null };
      }, id);
    const palette = page.locator('.color-palette');
    // `C` and a digit: the colour at once, in the canvas and in the core.
    await select(page, 'Эскиз');
    await page.keyboard.press('KeyC');
    await expect(palette).toBeVisible();
    await page.keyboard.press('3');
    await expect(palette).toHaveCount(0);
    expect(await colour(sketch)).toEqual({ canvas: 2, core: 2 });
    await page.keyboard.press('Control+z');
    expect(await colour(sketch)).toEqual({ canvas: null, core: null });
    // The arrows and Enter; the palette opens on the colour the node has.
    await page.keyboard.press('KeyC');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    expect(await colour(sketch)).toEqual({ canvas: 1, core: 1 });
    await page.keyboard.press('KeyC');
    await expect(palette.locator('.color-cell.is-chosen')).toHaveAttribute(
      'aria-label',
      'Бирюзовый',
    );
    // `0` — the kind's colour back.
    await page.keyboard.press('0');
    expect(await colour(sketch)).toEqual({ canvas: null, core: null });
    // Two chosen: a click gives both the colour, one step of undo takes both back.
    await page.keyboard.press('Control+a');
    await page.keyboard.press('KeyC');
    await palette.locator('.color-cell').nth(5).click();
    expect(await colour(sketch)).toEqual({ canvas: 4, core: 4 });
    expect(await colour(board)).toEqual({ canvas: 4, core: 4 });
    await page.keyboard.press('Control+z');
    expect(await colour(sketch)).toEqual({ canvas: null, core: null });
    expect(await colour(board)).toEqual({ canvas: null, core: null });
    // `P`: the panel of the current node; again — it closes, as its × does.
    await select(page, 'Эскиз');
    await expect(page.locator('.ws-inspector')).toBeVisible();
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('KeyP');
    await expect(page.locator('.ws-inspector')).toHaveCount(0);
    await page.keyboard.press('KeyP');
    await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText('Эскиз');
  });

  test('the info card: the middle button held, 600 ms of rest, Shift+I keeps it (06 §4.4)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Справка');
    await createNode(page, 520, 380, 'Эскиз');
    await createNode(page, 760, 380, 'Палитра');
    const sketch = await at(page, 'Эскиз');
    const board = await at(page, 'Палитра');
    // A wire Эскиз → Палитра: the card names it (tester 2026-11-26, B1).
    await page.mouse.move(sketch.x - 40, sketch.y);
    await page.keyboard.down('j');
    await page.mouse.down();
    await page.mouse.move(board.x, board.y, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up('j');
    await expect(page.locator('.workspace')).toHaveAttribute('data-wires', '1');
    const card = page.locator('.ws-info-card');
    const away = { x: (sketch.x + board.x) / 2, y: sketch.y + 200 };
    // Held still: the card while the button holds, its wires by name once the core answers.
    await page.mouse.move(sketch.x, sketch.y);
    await page.mouse.down({ button: 'middle' });
    await expect(card.locator('.map-card-name')).toHaveText('Эскиз');
    await expect(card.locator('.map-card-label:text-is("Выходы") + .map-card-value')).toHaveText(
      'Палитра',
    );
    await expect(card.locator('.map-card-label', { hasText: 'Входы' })).toHaveCount(0);
    await expect(card.locator('.map-card-value', { hasText: /[←→]/ })).toHaveCount(0);
    await page.mouse.up({ button: 'middle' });
    await expect(card).toHaveCount(0);
    // A drag of the middle button is a pan: no card.
    await page.mouse.move(board.x, board.y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(board.x + 60, board.y + 30, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    await expect(card).toHaveCount(0);
    const moved = await at(page, 'Палитра');
    expect(Math.round(moved.x - board.x)).toBe(60);
    // The cursor at rest 600 ms: the card till it leaves.
    await page.mouse.move(away.x, away.y);
    await page.mouse.move(moved.x, moved.y, { steps: 4 });
    await expect(card.locator('.map-card-name')).toHaveText('Палитра');
    await expect(card.locator('.map-card-label:text-is("Входы") + .map-card-value')).toHaveText(
      'Эскиз',
    );
    await page.mouse.move(away.x, away.y, { steps: 4 });
    await expect(card).toHaveCount(0);
    // `Shift+I`: kept, with the accent's line; the cursor away, it stays; its × closes it.
    await page.mouse.move(moved.x, moved.y, { steps: 4 });
    await page.keyboard.press('Shift+KeyI');
    await expect(card).toHaveClass(/is-kept/);
    await page.mouse.move(away.x, away.y, { steps: 4 });
    await expect(card).toHaveClass(/is-kept/);
    await card.locator('.window-close').click();
    await expect(card).toHaveCount(0);
    // «Настройки»: by the middle button only — rest shows nothing.
    await page.locator('.tabbar-settings').click();
    await page.locator('.settings').getByLabel('Инфокарточка').selectOption('hold');
    await page.locator('.tabbar-settings').click();
    await expect(page.locator('.settings')).toHaveCount(0);
    await page.mouse.move(moved.x, moved.y, { steps: 4 });
    await page.waitForTimeout(900);
    await expect(card).toHaveCount(0);
  });

  test('? opens the keys; Esc, × and a press outside close them; the palette has them too (06 §17)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Клавиши');
    const help = page.locator('.help-window');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Shift+Slash');
    await expect(help).toBeVisible();
    // A gesture in words, a key as printed: «J+штрих» for the chain.
    const chain = help.locator('.help-row', { hasText: 'Цепочка' });
    await expect(chain.locator('dd')).toHaveText('J+штрих');
    // Out of a window: a floating one closes, a docked one gives the keys back (06 §13.1).
    const leave = help.locator('.help-row', { hasText: 'Из окна на холст' });
    await expect(leave.locator('dd')).toHaveText('Esc');
    // The canvas leaves the keys alone meanwhile: `L` does not lay out.
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);
    await page.keyboard.press('Shift+Slash');
    await help.locator('.window-close').click();
    await expect(help).toHaveCount(0);
    await page.keyboard.press('Shift+Slash');
    await page.mouse.click(10, 790);
    await expect(help).toHaveCount(0);
    // «Клавиши» by `Ctrl+P`.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+p');
    await page.keyboard.type('клавиши');
    await expect(page.locator('.tab-menu-row').first()).toContainText('Клавиши');
    await page.keyboard.press('Enter');
    await expect(help).toBeVisible();
  });

  test('a store kept in parts, as a large one is (V-10k), comes back after a reload', async ({
    page,
  }) => {
    // `shelfPart`: a part is 1 KiB, so every store goes in parts, not only one over 32 MiB.
    await page.goto('/?plain&shelfPart=1024');
    await createWorkspace(page, 'Части');
    await createNode(page, 640, 400, 'Эскиз');
    await settled(page);
    await page.reload();
    await expect(page.locator('.home-card', { hasText: 'Части' })).toHaveCount(1);
    await page.locator('.home-open').click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    await expect.poll(() => named(page, 'Эскиз')).toBe(1);
  });

  test('Shift+C wraps the chosen nodes in a folder, one step; several are named next (06 §13.3)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Обёртки');
    const ws = page.locator('.workspace');
    await createNode(page, 560, 320, 'Эскиз');
    await createNode(page, 760, 320, 'Палитра');
    await createNode(page, 660, 520, 'Звук');
    // Two chosen: a folder at their middle, its name typed into the same step.
    await select(page, 'Эскиз');
    const b = await at(page, 'Палитра');
    await page.keyboard.down('Shift');
    await page.mouse.click(b.x, b.y);
    await page.keyboard.up('Shift');
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Shift+c');
    const field = page.locator('input.name-input');
    await expect(field).toHaveValue('Папка');
    await field.fill('Пакет');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await graphNow(page)).names).toEqual(['Звук', 'Пакет']);
    await expect.poll(() => parentOf(page, 'Эскиз')).toBe('Пакет');
    await expect.poll(() => parentOf(page, 'Палитра')).toBe('Пакет');
    await expect(page.locator('.layer-row', { hasText: 'Пакет' })).toBeVisible();
    // One step: the wrap and its name go back together.
    await page.keyboard.press('Control+z');
    await expect
      .poll(async () => (await graphNow(page)).names)
      .toEqual(['Звук', 'Палитра', 'Эскиз']);
    // One node names its folder; from the menu by the right button.
    const sound = await at(page, 'Звук');
    await page.mouse.click(sound.x, sound.y, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Обернуть в папку' }).click();
    await expect
      .poll(async () => (await graphNow(page)).names)
      .toEqual(['Звук', 'Палитра', 'Эскиз']);
    await expect(page.locator('.name-input')).toHaveCount(0);
    // The canvas shows the same names before and after this wrap — wait for
    // the folder itself, not for the names.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            [...(window.__strataWs?.graph()?.nodes.values() ?? [])].find(
              (n) => n.kind === 'network',
            )?.name,
        ),
      )
      .toBe('Звук');
    await expect.poll(() => parentOf(page, 'Звук')).toBe('Звук');
    await expect(ws).toHaveAttribute('data-nodes', '3');
  });

  test('rows of «Ноды» dragged onto a folder move there; a folder onto one inside it is «⊘» (05 §5)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Дерево');
    const ws = page.locator('.workspace');
    await makeFolder(page, 'Архив', 520, 320);
    await createNode(page, 760, 480, 'Эскиз');
    await enter(page, 'Архив');
    await makeFolder(page, 'Внутри', 600, 400);
    await leave(page);
    const row = (name: string) => page.locator('.layer-row', { hasText: name });
    const drag = async (name: string, onto: string, drop = true) => {
      const a = await box(page, `.layer-row[data-layer="${await rowId(name)}"] .layer-name`);
      const b = await box(page, `.layer-row[data-layer="${await rowId(onto)}"] .layer-name`);
      await page.mouse.move(a.x + 20, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(a.x + 30, a.y + a.height / 2 + 6, { steps: 2 });
      await page.mouse.move(b.x + 40, b.y + b.height / 2, { steps: 6 });
      if (drop) await page.mouse.up();
    };
    const rowId = (name: string) =>
      page.evaluate(async (name) => {
        const items = await (window.__strataWs as WsHook).core.tree();
        return items.find((i) => i.name === name)?.id ?? '';
      }, name);
    // «Эскиз» onto «Архив»: it moves there, the canvas of the root lets it go.
    await drag('Эскиз', 'Архив');
    await expect.poll(() => parentOf(page, 'Эскиз')).toBe('Архив');
    await expect(ws).toHaveAttribute('data-nodes', '1');
    // «Архив» onto «Внутри», a folder inside it: «⊘», and the drop moves nothing.
    await drag('Архив', 'Внутри', false);
    await expect(row('Внутри')).toHaveClass(/is-refused/);
    await expect(row('Внутри').locator('.layer-forbid .kind-icon')).toBeVisible();
    await page.mouse.up();
    await settled(page);
    await expect(row('Внутри')).not.toHaveClass(/is-refused/);
    await expect.poll(() => parentOf(page, 'Архив')).toBe('Дерево');
    // `Esc` puts rows back mid-drag.
    await drag('Внутри', 'Архив', false);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await settled(page);
    await expect.poll(() => parentOf(page, 'Внутри')).toBe('Архив');
    // One step of undo brings «Эскиз» back.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-nodes', '2');
    await expect.poll(() => parentOf(page, 'Эскиз')).toBe('Дерево');
  });

  test('updates are asked once; «Не проверять» asks nothing, «Настройки» turn checks on (NFR-94)', async ({
    page,
  }) => {
    await page.goto('/?updates&update=9.9.9');
    const dialog = page.locator('.update-dialog');
    await expect(dialog.locator('h2')).toHaveText('Проверять обновления?');
    await expect(dialog.locator('.update-text')).toHaveText('github.com/AntonZyuzin/Strata');
    await dialog.getByRole('button', { name: 'Не проверять' }).click();
    await expect(dialog).toHaveCount(0);
    // Answered: no question at the next start, and nothing asked.
    await page.reload();
    await expect(page.locator('.home-new')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    // «Настройки»: the answer as it is, then checks at each start.
    await page.locator('.tabbar-settings').click();
    const row = page.getByRole('combobox', { name: 'Обновления' });
    await expect(row).toHaveValue('never');
    await row.selectOption('check');
    await page.reload();
    await expect(dialog.locator('h2')).toHaveText('Доступна версия 9.9.9');
    await expect(dialog.locator('.update-text')).toHaveText('Сейчас 0.0.1');
    await dialog.getByRole('button', { name: 'Позже' }).click();
    await expect(dialog).toHaveCount(0);
    // A build with no channel neither asks nor shows the row.
    await page.goto('/');
    await expect(page.locator('.home-new')).toBeVisible();
    await page.locator('.tabbar-settings').click();
    await expect(page.getByRole('combobox', { name: 'Обновления' })).toHaveCount(0);
  });

  test("a background's grain and fog are its own; a new one fades in over the old (07 §7.2, §7.4)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    // The full Scene: the background is drawn.
    await page.goto('/');
    await createWorkspace(page, 'Переходы');
    type Layer = { state(): { grain: number; fog: number; dots: number; fading: boolean } };
    const state = () =>
      page.evaluate(() =>
        ((window.__strataWs as WsHook).view as unknown as { background: Layer }).background.state(),
      );
    // «Туман» with the pipeline's numbers: grain 0.67, no fog, faint dots (07 §7.1).
    await expect.poll(state).toEqual({ grain: 0.67, fog: 0, dots: 0.4, fading: false });
    // «Сумерки» from the menu fades in over «Туман» (07 §7.4), then stays.
    const c = await box(page, '.proto-canvas');
    await page.mouse.click(c.x + 120, c.y + c.height - 120, { button: 'right' });
    await page.locator('.context-menu').getByText('Фон…', { exact: true }).click();
    const watching = page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const bg = ((window.__strataWs as WsHook).view as unknown as { background: Layer })
            .background;
          let saw = false;
          const t0 = performance.now();
          const tick = () => {
            if (bg.state().fading) saw = true;
            if (performance.now() - t0 > 3000) resolve(saw);
            else requestAnimationFrame(tick);
          };
          tick();
        }),
    );
    await page.locator('.bg-palette').getByRole('option', { name: 'Сумерки' }).click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-background', 'preset:dusk');
    expect(await watching).toBe(true);
    await expect.poll(state).toEqual({ grain: 0.67, fog: 0, dots: 0.4, fading: false });
  });

  test('the dots over a background move with the canvas; «Точки» sets them, one step, nothing baked again (07 §7.2, §7.4)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    // The full Scene: the background and its dots are drawn.
    await page.goto('/');
    await createWorkspace(page, 'Точки');
    type Layer = { state(): { dots: number; fading: boolean } };
    type Grid = { mesh: { visible: boolean }; uniforms: { uniforms: Record<string, unknown> } };
    const state = () =>
      page.evaluate(() =>
        ((window.__strataWs as WsHook).view as unknown as { background: Layer }).background.state(),
      );
    const grid = () =>
      page.evaluate(() => {
        const bg = ((window.__strataWs as WsHook).view as unknown as { background: { dots: Grid } })
          .background;
        const u = bg.dots.uniforms.uniforms;
        return {
          visible: bg.dots.mesh.visible,
          origin: Array.from(u.dotOrigin as Float32Array),
          pitch: u.dotPitch as number,
          levels: Array.from(u.dotLevels as Float32Array),
        };
      });
    /** How far `a` is from `b` modulo `period`: the origin is kept near the screen by whole periods. */
    const offPeriod = (a: number, b: number, period: number) => {
      const d = (((a - b) % period) + period) % period;
      return Math.min(d, period - d);
    };
    // Faint by default (07 §7.1), on the nudge's grid of 24 at 100 %: the
    // 24 px points faint, the 48 px ones clear, the 96 px ones full (☑ B4).
    await expect.poll(state).toMatchObject({ dots: 0.4, fading: false });
    const at100 = await grid();
    expect(at100.visible).toBe(true);
    expect(at100.pitch).toBe(24);
    expect(at100.levels[0]).toBeLessThan(0.25);
    expect(at100.levels[1]).toBeGreaterThan(0.75);
    expect(at100.levels[2]).toBe(1);
    // They move with the canvas: the wheel's zoom moves the grid's origin
    // with the world's and spreads its step with the zoom.
    const c = await box(page, '.proto-canvas');
    const before = (await grid()).origin;
    // The wheel zooms in the mouse's mode; on macOS the editor starts in the
    // trackpad's, where it pans (06 §3).
    await page.evaluate(() => {
      const ed = window.__strataWs?.editor();
      if (ed) ed.wheelMode = 'mouse';
    });
    await page.mouse.move(c.x + 200, c.y + 150);
    await page.mouse.wheel(0, -240);
    await expect.poll(async () => (await grid()).origin[0]).not.toBe(before[0]);
    const after = await grid();
    const cam = await page.evaluate(
      () =>
        (window.__strataWs as WsHook).view.camera as unknown as {
          x: number;
          y: number;
          zoom: number;
        },
    );
    expect(cam.zoom).toBeGreaterThan(1);
    expect(after.pitch).toBeCloseTo(24 * cam.zoom, 3);
    // Near the screen, by whole periods of the levels: 16 steps (float32 in the shader).
    for (const [i, world] of [-cam.x * cam.zoom, -cam.y * cam.zoom].entries()) {
      const origin = after.origin[i] as number;
      expect(origin).toBeGreaterThanOrEqual(0);
      expect(origin).toBeLessThan(16 * after.pitch + 1e-3);
      expect(offPeriod(origin, world, 16 * after.pitch)).toBeLessThan(0.01);
    }
    // «Точки» in «Фон пространства»: «Бледные» chosen; «Яркие» sets them without a crossfade.
    const palette = page.locator('.bg-palette');
    const open = async () => {
      await page.mouse.click(c.x + 120, c.y + c.height - 120, { button: 'right' });
      await page.locator('.context-menu').getByText('Фон…', { exact: true }).click();
      await expect(palette).toBeVisible();
    };
    await open();
    await expect(palette.getByRole('radio', { name: 'Бледные' })).toBeChecked();
    const watching = page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const bg = ((window.__strataWs as WsHook).view as unknown as { background: Layer })
            .background;
          let saw = false;
          const t0 = performance.now();
          const tick = () => {
            if (bg.state().fading) saw = true;
            if (performance.now() - t0 > 1500) resolve(saw);
            else requestAnimationFrame(tick);
          };
          tick();
        }),
    );
    const level = (name: string) => palette.locator('.bg-dots label', { hasText: name });
    await level('Яркие').click();
    await expect(palette).toHaveCount(0);
    await expect.poll(async () => (await state()).dots).toBe(0.8);
    expect(await watching).toBe(false);
    // One step of undo brings the faint ones back.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await state()).dots).toBe(0.4);
    // «Нет» — none; a preset chosen after keeps them so.
    await open();
    await level('Нет').click();
    await expect.poll(async () => (await state()).dots).toBe(0);
    expect((await grid()).visible).toBe(false);
    await open();
    await palette.getByRole('option', { name: 'Сумерки' }).click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-background', 'preset:dusk');
    expect((await state()).dots).toBe(0);
    await open();
    await expect(palette.getByRole('radio', { name: 'Нет' })).toBeChecked();
  });

  test('a branch from a wire makes a dot the core keeps, there after a restart (06 §6.5 «б», 05 §9.2)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Ветки');
    const c = await box(page, '.proto-canvas');
    await createNode(page, c.x + 160, c.y + 160, 'Исток');
    await createNode(page, c.x + 560, c.y + 160, 'Приёмник');
    await connect(page, 'Исток', 'Приёмник');
    await settled(page);
    const a = await at(page, 'Исток');
    const b = await at(page, 'Приёмник');
    // `Shift` and a drag from the middle of the wire to the bare canvas.
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    await page.mouse.move(mid.x, mid.y);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) {
      await page.mouse.move(mid.x, mid.y + (220 * i) / 12);
    }
    await page.mouse.up();
    await page.keyboard.up('Shift');
    const input = page.locator('.name-input');
    await expect(input).toBeVisible();
    await input.fill('Ветка');
    await input.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '3');
    await settled(page);
    const ids = {
      from: await idOf(page, 'Исток'),
      to: await idOf(page, 'Приёмник'),
      branch: await idOf(page, 'Ветка'),
    };
    const seen = () =>
      page.evaluate(async ({ from, to, branch }) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const g = ws.graph();
        const core = await ws.core.view(ws.net());
        const route = (x: string, y: string) =>
          core.edges.find((e) => e.from === x && e.to === y)?.dots ?? [];
        return {
          canvas: [g?.route(from, to) ?? [], g?.route(from, branch) ?? []],
          core: [route(from, to), route(from, branch)],
          dots: (core.dots ?? []).map((d) => d.id),
        };
      }, ids);
    const now = await seen();
    // One dot, where the wire was grabbed; both wires go through it.
    expect(now.dots.length).toBe(1);
    const dot = now.dots[0] as string;
    expect(now).toEqual({ canvas: [[dot], [dot]], core: [[dot], [dot]], dots: [dot] });
    const p = await page.evaluate((id) => {
      const ws = window.__strataWs as WsHook;
      const d = ws.graph()?.dots.get(id);
      if (!d) return null;
      const s = ws.view.camera.toScreen(d.x, d.y);
      const r = ws.view.canvas.getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    }, dot);
    expect(Math.hypot((p?.x ?? 0) - mid.x, (p?.y ?? 0) - mid.y)).toBeLessThan(6);
    // A restart: the dot and both routes come back from the core.
    await page.reload();
    await page.locator('.home-open').click();
    await page.waitForFunction(() => window.__strataWs?.graph() != null);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '3');
    expect(await seen()).toEqual(now);
    // Undo of the branch is gone with the session; a dot taken away is one step.
    await page.evaluate((id) => {
      window.__strataWs
        ?.graph()
        ?.transaction({ key: 'proto.change.dot.remove' }, (tx) =>
          (tx as { removeDot(id: string): void }).removeDot(id),
        );
    }, dot);
    expect(await seen()).toEqual({ canvas: [[], []], core: [[], []], dots: [] });
  });

  test('a wire let go on a dot is the branch from its source through it, the core keeps it; let go on a rim beside a dot, it goes to the bubble (06 §6.6, ☑ Q-06-30)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Точка-цель');
    const ws = page.locator('.workspace');
    const c = await box(page, '.proto-canvas');
    await createNode(page, c.x + 160, c.y + 160, 'Исток');
    await createNode(page, c.x + 560, c.y + 160, 'Приёмник');
    await createNode(page, c.x + 360, c.y + 420, 'Узел');
    await connect(page, 'Исток', 'Приёмник');
    await settled(page);
    const a = await at(page, 'Исток');
    const b = await at(page, 'Приёмник');
    // A dot in the middle of «Исток» → «Приёмник», `Alt`+click (06 §6.6).
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    await page.keyboard.down('Alt');
    await page.mouse.click(mid.x, mid.y);
    await page.keyboard.up('Alt');
    await page.keyboard.press('Escape');
    const ids = {
      from: await idOf(page, 'Исток'),
      to: await idOf(page, 'Приёмник'),
      node: await idOf(page, 'Узел'),
    };
    const seen = () =>
      page.evaluate(async ({ from, to, node }) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const g = ws.graph();
        const core = await ws.core.view(ws.net());
        // A wire's dots in the core; null — no such wire.
        const route = (x: string, y: string) => {
          const e = core.edges.find((e) => e.from === x && e.to === y);
          return e ? (e.dots ?? []) : null;
        };
        return {
          canvas: [g?.route(from, to) ?? [], g?.route(from, node) ?? []],
          core: [route(from, to), route(from, node)],
          dots: (core.dots ?? []).map((d) => d.id),
        };
      }, ids);
    const dot = (await seen()).dots[0] as string;
    const dotAt = () =>
      page.evaluate((id) => {
        const ws = window.__strataWs as WsHook;
        const d = ws.graph()?.dots.get(id);
        if (!d) throw new Error('no dot');
        const s = ws.view.camera.toScreen(d.x, d.y);
        const r = ws.view.canvas.getBoundingClientRect();
        return { x: r.left + s.x, y: r.top + s.y };
      }, dot);
    // A bubble's centre and radius on the page.
    const bubble = (id: string) =>
      page.evaluate((id) => {
        const ws = window.__strataWs as WsHook;
        const p = ws.view.nodeAt(id);
        if (!p) throw new Error('not drawn');
        const s = ws.view.camera.toScreen(p.x, p.y);
        const r = ws.view.canvas.getBoundingClientRect();
        return { x: r.left + s.x, y: r.top + s.y, r: p.r * ws.view.camera.zoom };
      }, id);
    // On the port ring above «Узел» (06 §1.3), a wire drawn to `to`.
    const n = await bubble(ids.node);
    const rim = { x: n.x, y: n.y - Math.max(n.r, 12) - Math.max(8, 0.25 * n.r) / 2 };
    const draw = async (to: { x: number; y: number }) => {
      await page.mouse.move(rim.x, rim.y);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) {
        await page.mouse.move(rim.x + ((to.x - rim.x) * i) / 12, rim.y + ((to.y - rim.y) * i) / 12);
      }
    };
    const hint = page.locator('.ws-cursor-note[data-kind="hint"]');
    const onDot = await dotAt();
    await draw(onDot);
    await expect(hint).toHaveText('Отпустите — ветка через точку · Esc');
    await page.mouse.up();
    // «Исток» → «Узел» through the dot, on the canvas and in the core; no note.
    await expect(page.locator('.name-input')).toHaveCount(0);
    await expect(ws).toHaveAttribute('data-nodes', '3');
    expect(await seen()).toEqual({ canvas: [[dot], [dot]], core: [[dot], [dot]], dots: [dot] });
    expect((await graphNow(page)).edges).toEqual(['Исток→Приёмник', 'Исток→Узел']);
    // One step of undo takes the branch, the dot stays on «Исток» → «Приёмник».
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Исток→Приёмник']);
    expect(await seen()).toEqual({ canvas: [[dot], []], core: [[dot], null], dots: [dot] });
    // Let go there again with the branch in place: the toast, nothing new.
    await page.keyboard.press('Control+Shift+z');
    await expect
      .poll(async () => (await graphNow(page)).edges)
      .toEqual(['Исток→Приёмник', 'Исток→Узел']);
    await draw(onDot);
    await page.mouse.up();
    await expect(page.locator('.toast', { hasText: 'Такая нить уже есть' })).toBeVisible();
    await expect(ws).toHaveAttribute('data-nodes', '3');
    expect((await graphNow(page)).edges).toEqual(['Исток→Приёмник', 'Исток→Узел']);
    // The dot dragged onto the port ring left of «Приёмник»: a wire let go
    // there lands on the bubble, as on any rim — not in the dot.
    const sink = await bubble(ids.to);
    // Whole pixels: WebKit tells the page of no others.
    const beside = {
      x: Math.round(sink.x - (sink.r * Math.sqrt(3)) / 2 - 4),
      y: Math.round(sink.y),
    };
    await page.mouse.move(onDot.x, onDot.y);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) {
      await page.mouse.move(
        onDot.x + ((beside.x - onDot.x) * i) / 12,
        onDot.y + ((beside.y - onDot.y) * i) / 12,
      );
    }
    await page.mouse.up();
    const moved = await dotAt();
    expect(Math.hypot(moved.x - beside.x, moved.y - beside.y)).toBeLessThan(1);
    await draw(beside);
    await expect(hint).toHaveText('На ноде — связь · в пустоте — заметка · Esc');
    await page.mouse.up();
    await expect(page.locator('.name-input')).toHaveCount(0);
    await expect
      .poll(async () => (await graphNow(page)).edges)
      .toEqual(['Исток→Приёмник', 'Исток→Узел', 'Узел→Приёмник']);
    await expect(ws).toHaveAttribute('data-nodes', '3');
  });

  test('Shift held while dragging moves a bubble along one axis, the core keeps it; let go halfway, it is free at once (06 §3)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'По оси');
    const c = await box(page, '.proto-canvas');
    await createNode(page, c.x + 200, c.y + 200, 'Опора');
    await createNode(page, c.x + 420, c.y + 330, 'Тянем');
    const id = await idOf(page, 'Тянем');
    const placed = () =>
      page.evaluate(async (id) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const n = ws.graph()?.nodes.get(id);
        const views = (await ws.core.view(ws.net())).nodes as {
          id: string;
          x?: number;
          y?: number;
        }[];
        const v = views.find((x) => x.id === id);
        return {
          canvas: n ? { x: n.x, y: n.y } : null,
          core: v ? { x: v.x, y: v.y } : null,
          zoom: ws.view.camera.zoom,
        };
      }, id);
    const was = await placed();
    // Sideways with `Shift`: y stays to the last bit, here and in the core.
    const p = await at(page, 'Тянем');
    await page.mouse.move(p.x, p.y);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(p.x + 12 * i, p.y + i);
    await page.mouse.up();
    await page.keyboard.up('Shift');
    const now = await placed();
    expect(now.canvas?.y).toBe(was.canvas?.y);
    expect((now.canvas?.x ?? 0) - (was.canvas?.x ?? 0)).toBeGreaterThan(100 / was.zoom);
    expect(now.core).toEqual(now.canvas);
    // `Shift` let go before the drop, the cursor still: free at once. `X`
    // held: no snapping, it lands where the cursor took it.
    const q = await at(page, 'Тянем');
    await page.mouse.move(q.x, q.y);
    await page.keyboard.down('x');
    await page.keyboard.down('Shift');
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(q.x - 6 * i, q.y + 2 * i);
    await page.keyboard.up('Shift');
    await page.mouse.up();
    await page.keyboard.up('x');
    const free = await placed();
    expect(free.canvas?.x).toBeCloseTo((now.canvas?.x ?? 0) - 60 / was.zoom, 3);
    expect(free.canvas?.y).toBeCloseTo((now.canvas?.y ?? 0) + 20 / was.zoom, 3);
    expect(free.core).toEqual(free.canvas);
  });

  test("two nodes chosen: the node's menu has the palette's lines, «Выровнять в строку» is one step of undo (06 §9.1)", async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'В строку');
    const c = await box(page, '.proto-canvas');
    await createNode(page, c.x + 200, c.y + 200, 'Левый');
    await createNode(page, c.x + 420, c.y + 330, 'Правый');
    const ids = [await idOf(page, 'Левый'), await idOf(page, 'Правый')];
    const where = () =>
      page.evaluate(async (ids) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const g = ws.graph();
        const views = (await ws.core.view(ws.net())).nodes as {
          id: string;
          x?: number;
          y?: number;
        }[];
        return {
          canvas: ids.map((id) => [g?.nodes.get(id)?.x, g?.nodes.get(id)?.y]),
          core: ids.map((id) => {
            const v = views.find((x) => x.id === id);
            return [v?.x, v?.y];
          }),
        };
      }, ids);
    const before = await where();
    const menu = page.locator('.context-menu');
    const lines = [
      'Выровнять в строку',
      'Выровнять в столбец',
      'Распределить по горизонтали',
      'Распределить по вертикали',
    ];
    // One node chosen: none of them.
    const r = await at(page, 'Правый');
    await page.mouse.click(r.x, r.y, { button: 'right' });
    await expect(menu).toBeVisible();
    for (const name of lines) await expect(menu.getByRole('menuitem', { name })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    // Both chosen, the menu of «Правый»: the row through it.
    const l = await at(page, 'Левый');
    await page.mouse.click(l.x, l.y);
    await page.keyboard.down('Shift');
    await page.mouse.click(r.x, r.y);
    await page.keyboard.up('Shift');
    await page.mouse.click(r.x, r.y, { button: 'right' });
    for (const name of lines) await expect(menu.getByRole('menuitem', { name })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Выровнять в строку' }).click();
    const row = [[before.canvas[0]?.[0], before.canvas[1]?.[1]], before.canvas[1]];
    await expect.poll(async () => (await where()).canvas).toEqual(row);
    expect((await where()).core).toEqual(row);
    // One step of undo puts «Левый» back.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await where()).canvas).toEqual(before.canvas);
    expect((await where()).core).toEqual(before.canvas);
  });

  test("a dot's menu: «Ветка…» opens «Найти или создать» and what is made goes through the dot; «Закрепить», «Удалить точку» (06 §6.6)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Меню точки');
    const ws = page.locator('.workspace');
    const c = await box(page, '.proto-canvas');
    await createNode(page, c.x + 160, c.y + 160, 'Исток');
    await createNode(page, c.x + 560, c.y + 160, 'Приёмник');
    await connect(page, 'Исток', 'Приёмник');
    await settled(page);
    const a = await at(page, 'Исток');
    const b = await at(page, 'Приёмник');
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    await page.keyboard.down('Alt');
    await page.mouse.click(mid.x, mid.y);
    await page.keyboard.up('Alt');
    const dots = () =>
      page.evaluate(async () => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const g = ws.graph();
        const pins = (ds: Iterable<{ id: string; pinned: boolean }>) =>
          [...ds].map((d) => `${d.id}:${d.pinned}`);
        return {
          canvas: pins(g?.dots.values() ?? []),
          core: pins((await ws.core.view(ws.net())).dots ?? []),
        };
      });
    const dot = ((await dots()).canvas[0] ?? '').split(':')[0] as string;
    const menu = page.locator('.context-menu');
    const open = async () => {
      await page.mouse.click(mid.x, mid.y, { button: 'right' });
      await expect(menu).toBeVisible();
    };
    // Its own menu, not the bare canvas's.
    await open();
    await expect(menu.getByRole('menuitem')).toHaveText(['Ветка…', 'Закрепить', /^Удалить точку/]);
    await menu.getByRole('menuitem', { name: 'Закрепить' }).click();
    await expect.poll(dots).toEqual({ canvas: [`${dot}:true`], core: [`${dot}:true`] });
    await open();
    await expect(menu.getByRole('menuitem', { name: 'Открепить' })).toBeVisible();
    await page.keyboard.press('Escape');
    // «Ветка…»: the window at the dot; a note made there hangs from «Исток» through it.
    await open();
    await menu.getByRole('menuitem', { name: 'Ветка…' }).click();
    await expect(page.locator('.tab-menu')).toBeVisible();
    await page.keyboard.type('Побег');
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-nodes', '3');
    await expect
      .poll(async () => (await graphNow(page)).edges)
      .toEqual(['Исток→Побег', 'Исток→Приёмник']);
    const ids = { from: await idOf(page, 'Исток'), shoot: await idOf(page, 'Побег') };
    const branch = () =>
      page.evaluate(async ({ from, shoot }) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const g = ws.graph();
        const core = await ws.core.view(ws.net());
        const d = [...(g?.dots.values() ?? [])][0];
        const n = g?.nodes.get(shoot);
        return {
          canvas: g?.route(from, shoot) ?? [],
          core: core.edges.find((e) => e.from === from && e.to === shoot)?.dots ?? [],
          below: !!d && !!n && n.y > d.y,
        };
      }, ids);
    expect(await branch()).toEqual({ canvas: [dot], core: [dot], below: true });
    // «Удалить точку»: the wires go straight, the links stay.
    await open();
    await menu.getByRole('menuitem', { name: /^Удалить точку/ }).click();
    await expect.poll(dots).toEqual({ canvas: [], core: [] });
    expect((await graphNow(page)).edges).toEqual(['Исток→Побег', 'Исток→Приёмник']);
  });

  test("a wire's menu with a dot chosen before: «Удалить нить» takes the wire, the dot stays (06 §6.6)", async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Меню нити');
    const c = await box(page, '.proto-canvas');
    await createNode(page, c.x + 160, c.y + 160, 'Исток');
    await createNode(page, c.x + 560, c.y + 160, 'Приёмник');
    await createNode(page, c.x + 160, c.y + 460, 'Третий');
    await connect(page, 'Исток', 'Приёмник');
    await connect(page, 'Исток', 'Третий');
    await settled(page);
    const a = await at(page, 'Исток');
    const b = await at(page, 'Приёмник');
    const d = await at(page, 'Третий');
    // A dot on «Исток» → «Приёмник»: `Alt`+click puts it and chooses it.
    await page.keyboard.down('Alt');
    await page.mouse.click((a.x + b.x) / 2, (a.y + b.y) / 2);
    await page.keyboard.up('Alt');
    // The other wire's menu: only that wire goes.
    await page.mouse.click((a.x + d.x) / 2, (a.y + d.y) / 2, { button: 'right' });
    await page
      .locator('.context-menu')
      .getByRole('menuitem', { name: /^Удалить нить/ })
      .click();
    await expect.poll(async () => (await graphNow(page)).edges).toEqual(['Исток→Приёмник']);
    const kept = await page.evaluate(async () => {
      const ws = window.__strataWs as WsHook;
      await ws.settled();
      return (await ws.core.view(ws.net())).edges.map((e) => e.dots?.length ?? 0);
    });
    expect(kept).toEqual([1]);
  });

  test("a background: the workspace's on the root; in a folder its own or the workspace's, by the scope; one's own picture; one step each (07 §7.4, ☑ B5)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Фоны');
    await makeFolder(page, 'Папка', 640, 400);
    const ws = page.locator('.workspace');
    const palette = page.locator('.bg-palette');
    const cells = palette.locator('.bg-cell');
    const chosen = palette.locator('.bg-cell.is-chosen');
    const scope = (name: string) => palette.getByRole('radio', { name, exact: true });
    const toScope = (name: string) => palette.locator('.bg-scope label', { hasText: name }).click();
    const open = async () => {
      const c = await box(page, '.proto-canvas');
      await page.mouse.click(c.x + 120, c.y + c.height - 120, { button: 'right' });
      await page.locator('.context-menu').getByText('Фон…', { exact: true }).click();
      await expect(palette).toBeVisible();
    };
    // The root: the workspace's background, «Туман» until chosen; no scope,
    // no «Как у пространства».
    await expect(ws).toHaveAttribute('data-background', 'preset:fog');
    await open();
    await expect(palette).toHaveAttribute('aria-label', 'Фон пространства');
    await expect(palette.locator('.bg-scope')).toHaveCount(0);
    await expect(cells).toHaveCount(5);
    await expect(chosen).toHaveAttribute('aria-label', 'Туман');
    await palette.getByRole('option', { name: 'Сумерки' }).click();
    await expect(palette).toHaveCount(0);
    await expect(ws).toHaveAttribute('data-background', 'preset:dusk');
    // A folder shows the workspace's until it has its own: the palette opens
    // at «Всё пространство», where its background comes from.
    await enter(page, 'Папка');
    await expect(ws).toHaveAttribute('data-background', 'preset:dusk');
    await open();
    await expect(palette).toHaveAttribute('aria-label', 'Фон');
    await expect(scope('Всё пространство')).toBeChecked();
    await expect(cells).toHaveCount(5);
    await expect(chosen).toHaveAttribute('aria-label', 'Сумерки');
    // «Эта папка»: «Как у пространства» comes first, chosen.
    await toScope('Эта папка');
    await expect(scope('Эта папка')).toBeChecked();
    await expect(cells).toHaveCount(6);
    await expect(chosen).toHaveAttribute('aria-label', 'Как у пространства');
    // The keys on the row: → to «Пыль», Enter — the folder's own.
    await palette.locator('.bg-row').focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect(ws).toHaveAttribute('data-background', 'preset:dust');
    await leave(page);
    await expect(ws).toHaveAttribute('data-background', 'preset:dusk');
    await enter(page, 'Папка');
    await expect(ws).toHaveAttribute('data-background', 'preset:dust');
    // Its own now: the palette opens at «Эта папка».
    await open();
    await expect(scope('Эта папка')).toBeChecked();
    await expect(chosen).toHaveAttribute('aria-label', 'Пыль');
    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
    // One step of undo, named by the folder: the workspace's again.
    await expect(page.locator('.tabbar .icon-button[aria-label^="Последний шаг"]')).toHaveAttribute(
      'aria-label',
      'Последний шаг: Фон папки «Папка»',
    );
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-background', 'preset:dusk');
    // One's own picture, from the disk: stored, set as the folder's own.
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 40;
      const g = c.getContext('2d') as CanvasRenderingContext2D;
      g.fillStyle = '#3a5a7a';
      g.fillRect(0, 0, 64, 40);
      return c.toDataURL('image/png').split(',')[1] ?? '';
    });
    await open();
    await toScope('Эта папка');
    const chooser = page.waitForEvent('filechooser');
    await palette.getByRole('option', { name: 'Своя картинка…' }).click();
    await (await chooser).setFiles({
      name: 'небо.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    });
    await expect(ws).toHaveAttribute('data-background', /^asset:[0-9a-f]{64}$/);
    // The palette's command opens it too, at the folder's own.
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+p');
    await page.locator('.search-window input').fill('фон');
    await page.keyboard.press('Enter');
    await expect(palette).toBeVisible();
    await expect(scope('Эта папка')).toBeChecked();
    await expect(chosen).toHaveAttribute('aria-label', 'Своя картинка…');
    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
  });

  test("«Всё пространство» from a folder with its own: the workspace's, that folder's own taken away, one step; another folder keeps its own (07 §7.4, ☑ B5, ☑ Q-07-6)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Охват');
    await makeFolder(page, 'Своя', 480, 300);
    await makeFolder(page, 'Общая', 780, 300);
    await makeFolder(page, 'Другая', 630, 520);
    const ws = page.locator('.workspace');
    const palette = page.locator('.bg-palette');
    const ids = {
      root: await page.evaluate(() => (window.__strataWs as WsHook).net()),
      own: await idOf(page, 'Своя'),
      shared: await idOf(page, 'Общая'),
      other: await idOf(page, 'Другая'),
    };
    /** What each network shows: its own background's source, else the workspace's; «Туман» — none. */
    const grounds = () =>
      page.evaluate(async (ids) => {
        const ws = window.__strataWs as WsHook;
        await ws.settled();
        const out: Record<string, string> = {};
        for (const [k, id] of Object.entries(ids)) {
          const v = await ws.core.view(id);
          out[k] = (v.background ?? v.workspace_background)?.source ?? 'preset:fog';
          if (v.background) out[k] += ' (own)';
        }
        return out;
      }, ids);
    const set = async (folder: string, inScope: string, preset: string) => {
      await enter(page, folder);
      const c = await box(page, '.proto-canvas');
      await page.mouse.click(c.x + 120, c.y + c.height - 120, { button: 'right' });
      await page.locator('.context-menu').getByText('Фон…', { exact: true }).click();
      await palette.locator('.bg-scope label', { hasText: inScope }).click();
      await palette.getByRole('option', { name: preset }).click();
      await expect(palette).toHaveCount(0);
    };
    await set('Другая', 'Эта папка', 'Пыль');
    await leave(page);
    await set('Своя', 'Эта папка', 'Глубина');
    await expect(ws).toHaveAttribute('data-background', 'preset:depth');
    expect(await grounds()).toEqual({
      root: 'preset:fog',
      own: 'preset:depth (own)',
      shared: 'preset:fog',
      other: 'preset:dust (own)',
    });
    // From «Своя», «Всё пространство» → «Сумерки»: the workspace's, and
    // «Своя» shows it like «Общая»; «Другая» keeps its own (☑ Q-07-6).
    const c = await box(page, '.proto-canvas');
    await page.mouse.click(c.x + 120, c.y + c.height - 120, { button: 'right' });
    await page.locator('.context-menu').getByText('Фон…', { exact: true }).click();
    await expect(palette.getByRole('radio', { name: 'Эта папка', exact: true })).toBeChecked();
    await palette.locator('.bg-scope label', { hasText: 'Всё пространство' }).click();
    await palette.getByRole('option', { name: 'Сумерки' }).click();
    await expect(ws).toHaveAttribute('data-background', 'preset:dusk');
    expect(await grounds()).toEqual({
      root: 'preset:dusk (own)',
      own: 'preset:dusk',
      shared: 'preset:dusk',
      other: 'preset:dust (own)',
    });
    // One step, named «Фон пространства»: one Ctrl+Z takes both back.
    await expect(page.locator('.tabbar .icon-button[aria-label^="Последний шаг"]')).toHaveAttribute(
      'aria-label',
      'Последний шаг: Фон пространства',
    );
    await page.evaluate(() => window.__strataWs?.view.canvas.focus());
    await page.keyboard.press('Control+z');
    await expect(ws).toHaveAttribute('data-background', 'preset:depth');
    expect(await grounds()).toEqual({
      root: 'preset:fog',
      own: 'preset:depth (own)',
      shared: 'preset:fog',
      other: 'preset:dust (own)',
    });
  });

  test('«Точки» in a folder that shows the workspace’s background are the workspace’s: the folder gets none of its own (07 §7.2, ☑ B5)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Точки папки');
    await makeFolder(page, 'Папка', 640, 400);
    const root = await page.evaluate(() => (window.__strataWs as WsHook).net());
    const folder = await idOf(page, 'Папка');
    await enter(page, 'Папка');
    const palette = page.locator('.bg-palette');
    const c = await box(page, '.proto-canvas');
    await page.mouse.click(c.x + 120, c.y + c.height - 120, { button: 'right' });
    await page.locator('.context-menu').getByText('Фон…', { exact: true }).click();
    await expect(
      palette.getByRole('radio', { name: 'Всё пространство', exact: true }),
    ).toBeChecked();
    await expect(palette.getByRole('radio', { name: 'Бледные' })).toBeChecked();
    await palette.locator('.bg-dots label', { hasText: 'Яркие' }).click();
    await expect(palette).toHaveCount(0);
    const views = () =>
      page.evaluate(
        async ({ root, folder }) => {
          const ws = window.__strataWs as WsHook;
          await ws.settled();
          const [r, f] = [await ws.core.view(root), await ws.core.view(folder)];
          return {
            root: r.background?.dots ?? null,
            folder: f.background ?? null,
            shown: f.workspace_background?.dots ?? null,
          };
        },
        { root, folder },
      );
    await expect.poll(views).toEqual({ root: 0.8, folder: null, shown: 0.8 });
  });

  test('«Настройки» are a window the gear opens, not a tab (owner, 2026-10-28)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Окно настроек');
    const gear = page.locator('.tabbar-settings');
    const win = page.locator('.settings');
    const tabs = page.locator('.tabbar .tab');
    await expect(tabs).toHaveCount(1);
    // The gear opens it under itself and stays pressed; the bar gets no tab.
    await gear.click();
    await expect(win).toBeVisible();
    await expect(win).toBeFocused();
    await expect(gear).toHaveAttribute('aria-pressed', 'true');
    await expect(tabs).toHaveCount(1);
    await expect(page.locator('.workspace')).toBeVisible();
    const g = await box(page, '.tabbar-settings');
    const w = await box(page, '.settings');
    expect(Math.abs(w.x + w.width - (g.x + g.width))).toBeLessThanOrEqual(8);
    // The gear again, Esc, its ×, a press elsewhere: each closes it.
    await gear.click();
    await expect(win).toHaveCount(0);
    await expect(gear).toHaveAttribute('aria-pressed', 'false');
    await gear.click();
    await page.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await gear.click();
    await win.getByRole('button', { name: 'Закрыть настройки' }).click();
    await expect(win).toHaveCount(0);
    await gear.click();
    await page.mouse.click(500, 500);
    await expect(win).toHaveCount(0);
  });

  test('«Привязка» in «Настройки»: to the neighbours, to the grid, or none (06 §3)', async ({
    page,
  }) => {
    await page.goto('/?plain');
    await createWorkspace(page, 'Привязка');
    const c = await box(page, '.proto-canvas');
    await createNode(page, c.x + 200, c.y + 200, 'Опора');
    await createNode(page, c.x + 420, c.y + 330, 'Тянем');
    const ids = { anchor: await idOf(page, 'Опора'), moved: await idOf(page, 'Тянем') };
    const world = (id: string) =>
      page.evaluate((id) => {
        const n = window.__strataWs?.graph()?.nodes.get(id);
        return n ? { x: n.x, y: n.y } : null;
      }, id);
    const dragTo = async (to: { x: number; y: number }) => {
      const p = await at(page, 'Тянем');
      await page.mouse.move(p.x, p.y);
      await page.mouse.down();
      for (let i = 1; i <= 10; i++) {
        await page.mouse.move(p.x + ((to.x - p.x) * i) / 10, p.y + ((to.y - p.y) * i) / 10);
      }
      await page.mouse.up();
      await settled(page);
    };
    const choose = async (mode: string) => {
      await page.locator('.tabbar-settings').click();
      await page.getByRole('combobox', { name: 'Привязка' }).selectOption({ label: mode });
      await page.keyboard.press('Escape');
    };
    const a = await at(page, 'Опора');
    // By default: to the neighbours — let go 4 px off its column, it takes it.
    await expect(page.locator('.tabbar-settings')).toBeVisible();
    await dragTo({ x: a.x + 4, y: a.y + 160 });
    expect((await world(ids.moved))?.x).toBe((await world(ids.anchor))?.x);
    // «Нет»: where it was let go.
    await choose('Нет');
    await dragTo({ x: a.x + 4, y: a.y + 100 });
    expect((await world(ids.moved))?.x).not.toBe((await world(ids.anchor))?.x);
    // «К сетке»: its centre on the grid of 24.
    await choose('К сетке');
    await dragTo({ x: a.x + 57, y: a.y + 133 });
    const p = await world(ids.moved);
    expect(
      [(p?.x ?? 0) % 24, (p?.y ?? 0) % 24].map(
        (v) => Math.abs(v) < 1e-9 || Math.abs(Math.abs(v) - 24) < 1e-9,
      ),
    ).toEqual([true, true]);
  });

  test('the profile and the language are kept on this device, in «Настройки»', async ({ page }) => {
    await page.goto('/?plain');
    await expect(page.locator('.home-empty')).toBeVisible();
    await page.locator('.tabbar-settings').click();
    const field = page.locator('.settings').getByLabel('Имя', { exact: true });
    await field.fill('Антон');
    await field.press('Enter');
    // Written to this device before the reload.
    await expect(page.locator('.settings')).toHaveAttribute('data-profile', 'Антон');
    await page.locator('.settings .segmented label', { hasText: 'EN' }).click();
    await page.reload();
    await expect(page.locator('.home-new')).toHaveText('New workspace');
    await page.locator('.tabbar-settings').click();
    await expect(page.locator('.settings').getByLabel('Name', { exact: true })).toHaveValue(
      'Антон',
    );
  });

  test('dates read as «Настройки» say: the language, or the form chosen (✅ Q-06-23)', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto('/?plain');
    await createWorkspace(page, 'Сроки');
    await createTask(page, 'Релиз');
    const panel = page.locator('.ws-inspector');
    const deadline = panel.getByLabel('Дедлайн', { exact: true });
    // RU: day first, a time on a 24-hour clock; stored as the model has it.
    await deadline.fill('26/10/2026 18:30');
    await deadline.press('Enter');
    const id = await idOf(page, 'Релиз');
    await expect
      .poll(() => page.evaluate((id) => window.__strataWs?.graph()?.nodes.get(id)?.attrs, id))
      .toMatchObject({ deadline: '2026-10-26T18:30' });
    await expect(deadline).toHaveValue('26/10/2026 18:30');
    // Not a day: a dashed frame, nothing written.
    await deadline.fill('31/02/2026');
    await deadline.press('Enter');
    await expect(deadline).toHaveAttribute('aria-invalid', 'true');
    await deadline.press('Escape');
    await expect(deadline).toHaveValue('26/10/2026 18:30');
    // Another form and a 12-hour clock: the same deadline reads anew.
    await page.locator('.tabbar-settings').click();
    await page.locator('.settings').getByLabel('Формат даты').selectOption('ymd-');
    await page.locator('.settings').getByLabel('Время', { exact: true }).selectOption('12');
    await page.locator('.tab-name', { hasText: 'Сроки' }).click();
    await expect(page.locator('.settings')).toHaveCount(0);
    await expect(deadline).toHaveValue('2026-10-26 6:30 PM');
    // EN as the language, its own forms: month first.
    await page.locator('.tabbar-settings').click();
    await page.locator('.settings').getByLabel('Формат даты').selectOption('auto');
    await page.locator('.settings').getByLabel('Время', { exact: true }).selectOption('auto');
    await page.locator('.settings .segmented label', { hasText: 'EN' }).click();
    await page.locator('.tab-name', { hasText: 'Сроки' }).click();
    await expect(panel.getByLabel('Deadline', { exact: true })).toHaveValue('10/26/2026 6:30 PM');
  });
});
