import type { JSHandle, Locator, Page } from '@playwright/test';
import { newId, type StatusId } from '@strata/backend';
import { expect, test } from './fixtures';
import { box, overflowing } from './helpers';

// The workspace in 3D, «Стан» (08, ADR-0020): bookcases round the space's
// core. `M` there and back, a press and its magnet, the card, the search,
// making and taking out, flags, the camera, quick marks, appearances, the
// graphics lost. On the WASM core in the browser.

/** The software WebGL of CI is slow to show a picture. */
const SLOW = process.env.CI ? 30_000 : 8_000;

// One at a time: software renderers side by side take the processor from each other.
test.describe.configure({ mode: 'default' });

interface View3d {
  state: string;
  still: boolean;
  drawn: number;
  selectedId(): string | null;
  hoveredId(): string | null;
  focusId(): string | null;
  idNamed(name: string): string | null;
  screenOf(id: string): { x: number; y: number; r: number } | null;
  flagsOf(id: string): { key: boolean; paused: boolean; template: boolean } | null;
  cameraNow(): { yaw: number; pitch: number; dist: number; x: number; y: number; z: number } | null;
}

interface Hook {
  settled(): Promise<void>;
  net(): string;
  view: { canvas: HTMLCanvasElement; camera: { x: number; y: number; zoom: number } };
  editor(): { selected: string[] } | null;
  graph(): { nodes: Map<string, { name: string; key: boolean; template: boolean }> } | null;
  core: {
    apply(ops: unknown[], label: unknown): Promise<unknown>;
    wires(): Promise<{ from: string; to: string }[]>;
  };
  map(): View3d | null;
}

/** The workspace's hook in the page: `(await hook(page)).evaluate((ws) => …)`. */
const hook = (page: Page): Promise<JSHandle<Hook>> =>
  page.evaluateHandle(() => (window as unknown as { __strataWs: Hook }).__strataWs);

type Method = {
  [K in keyof View3d]: View3d[K] extends (...a: never[]) => unknown ? K : never;
}[keyof View3d];

/** What the view answers. */
async function ask<K extends Method>(page: Page, method: K, ...args: Parameters<View3d[K]>) {
  return (await hook(page)).evaluate(
    (ws, [method, args]) => {
      const view = ws.map() as unknown as Record<string, (...a: unknown[]) => unknown> | null;
      return view?.[method]?.(...args) ?? null;
    },
    [method, args] as const,
  ) as Promise<ReturnType<View3d[K]> | null>;
}

const net = async (page: Page) => (await hook(page)).evaluate((ws) => ws.net());
const camera = async (page: Page) => {
  const c = await ask(page, 'cameraNow');
  if (!c) throw new Error('not in 3D');
  return c;
};

async function createWorkspace(page: Page, name: string) {
  await page.locator('.home-new').click();
  await page.locator('.dialog .field').fill(name);
  await page.locator('.dialog button[type="submit"]').click();
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1', { timeout: SLOW });
}

/** A node of a test's space: its kind, its name and what is in it or known of it. */
interface Seed {
  kind: 'network' | 'project' | 'task' | 'note' | 'board' | 'checklist' | 'asset';
  name: string;
  /** What lies in it. */
  has?: Seed[];
  key?: boolean;
  status?: StatusId;
  /** Days from today. */
  due?: number;
  color?: number;
  /** Names of the folders it also appears in (05 §5). */
  also?: string[];
  /** Names of the nodes it is wired to. */
  to?: string[];
}

/** The space filled at once, past the canvas: ids by name. */
async function fill(page: Page, name: string, seeds: Seed[]): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  const root = await (await hook(page)).evaluate((ws) => ws.net());
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const [made, rest]: [object[], object[]] = [[], []];
  const add = (list: Seed[], net: string) => {
    list.forEach((n, k) => {
      const id = newId();
      ids[n.name] = id;
      const [x, y] = [(k % 6) * 160, Math.floor(k / 6) * 140];
      made.push({ op: 'createNode', id, kind: n.kind, name: n.name, net, x, y });
      if (n.key) rest.push({ op: 'setFlag', id, flag: 'key', on: true });
      if (n.status) rest.push({ op: 'setAttr', id, key: 'status', value: n.status });
      if (n.due !== undefined) rest.push({ op: 'setAttr', id, key: 'deadline', value: day(n.due) });
      if (n.color !== undefined) rest.push({ op: 'setAttr', id, key: 'color', value: n.color });
      add(n.has ?? [], id);
    });
  };
  add(seeds, root);
  const later = (list: Seed[]) => {
    for (const n of list) {
      for (const [k, name] of (n.also ?? []).entries())
        rest.push({ op: 'place', id: ids[n.name], net: ids[name], x: 700 + k * 90, y: 600 });
      for (const name of n.to ?? []) rest.push({ op: 'connect', from: ids[n.name], to: ids[name] });
      later(n.has ?? []);
    }
  };
  later(seeds);
  await (await hook(page)).evaluate(
    async (ws, ops) => {
      await ws.core.apply(ops, { key: 'proto.change.create', params: { name: '' } });
      await ws.settled();
    },
    [...made, ...rest],
  );
  // The screen reads the space anew, as on the next day.
  await page.reload();
  await page.locator('.tab', { hasText: name }).click();
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1', { timeout: SLOW });
  return ids;
}

/** A game studio's space, as one would keep it. */
const STUDIO: Seed[] = [
  {
    kind: 'project',
    name: 'Релиз 1.0',
    key: true,
    color: 2,
    has: [
      {
        kind: 'task',
        name: 'Собрать билд',
        status: 'doing',
        due: 0,
        key: true,
        to: ['Плейтест'],
      },
      { kind: 'task', name: 'Плейтест', status: 'todo', due: 2, to: ['Итоги плейтеста'] },
      { kind: 'task', name: 'Страница в Steam', status: 'done', due: -3 },
      { kind: 'task', name: 'Локализация', status: 'todo', due: -2 },
      { kind: 'note', name: 'Итоги плейтеста' },
      { kind: 'checklist', name: 'Перед выпуском' },
      {
        kind: 'network',
        name: 'Маркетинг',
        has: [
          { kind: 'note', name: 'Пресс-релиз' },
          { kind: 'asset', name: 'Трейлер.mp4' },
          { kind: 'asset', name: 'Обложка.png' },
          { kind: 'task', name: 'Пост в канале', status: 'todo', due: 5 },
        ],
      },
    ],
  },
  {
    kind: 'network',
    name: 'Диздок',
    has: [
      { kind: 'note', name: 'Боевая система', key: true, to: ['Баланс оружия', 'Собрать билд'] },
      { kind: 'note', name: 'Баланс оружия' },
      { kind: 'note', name: 'Экономика' },
      { kind: 'board', name: 'Карта уровней' },
      {
        kind: 'network',
        name: 'Персонажи',
        has: [
          { kind: 'note', name: 'Мельник', to: ['Мельница'] },
          { kind: 'note', name: 'Кузнец' },
          { kind: 'asset', name: 'Мельник.png' },
        ],
      },
      {
        kind: 'network',
        name: 'Локации',
        has: [
          { kind: 'note', name: 'Мельница', also: ['Маркетинг'] },
          { kind: 'note', name: 'Кузница' },
          { kind: 'board', name: 'Схема деревни' },
        ],
      },
    ],
  },
  {
    kind: 'network',
    name: 'Арт',
    has: [
      { kind: 'board', name: 'Мудборд', to: ['Мельница'] },
      { kind: 'asset', name: 'Палитра.png' },
      { kind: 'asset', name: 'Гайд по стилю.pdf' },
      { kind: 'task', name: 'Анимация бега', status: 'paused' },
    ],
  },
  {
    kind: 'project',
    name: 'Сайт',
    has: [
      { kind: 'task', name: 'Вёрстка', status: 'doing' },
      { kind: 'task', name: 'Тексты', status: 'done' },
      { kind: 'note', name: 'Структура' },
    ],
  },
  {
    kind: 'network',
    name: 'Встречи',
    has: [
      { kind: 'note', name: 'Планёрка' },
      { kind: 'note', name: 'Ретро' },
    ],
  },
  { kind: 'note', name: 'Идеи' },
  { kind: 'checklist', name: 'Купить' },
  { kind: 'task', name: 'Позвонить в банк', status: 'todo', due: 1 },
];

/** `M`, and the picture stands. */
async function to3d(page: Page) {
  await (await hook(page)).evaluate(async (ws) => {
    await ws.settled();
    ws.view.canvas.focus();
  });
  await page.keyboard.press('KeyM');
  await in3d(page);
}

async function in3d(page: Page) {
  await expect(page.locator('.workspace')).toHaveAttribute('data-view', '3d', { timeout: SLOW });
  await still(page);
}

async function in2d(page: Page) {
  await expect(page.locator('.workspace')).toHaveAttribute('data-view', '2d', { timeout: SLOW });
}

/** Nothing flies, fades or is read any more. */
async function still(page: Page) {
  await expect
    .poll(async () => (await hook(page)).evaluate((ws) => ws.map()?.still ?? false), {
      timeout: SLOW,
    })
    .toBe(true);
}

/** Where the figure of the node named `name` is on the screen. */
async function at(page: Page, name: string) {
  const id = await ask(page, 'idNamed', name);
  const p = id ? await ask(page, 'screenOf', id) : null;
  if (!id || !p) throw new Error(`${name} is not on the picture`);
  return { id, ...p };
}

/** A press on a figure: it is chosen, the camera has come to it. */
async function press(page: Page, name: string): Promise<string> {
  const p = await at(page, name);
  await page.mouse.click(p.x, p.y);
  await expect.poll(() => ask(page, 'selectedId')).toBe(p.id);
  await still(page);
  return p.id;
}

/** `Ctrl+O`, a name, `Enter`: a flight to the node (09 §3). */
async function flyTo(page: Page, name: string): Promise<string> {
  await page.keyboard.press('ControlOrMeta+o');
  const search = page.locator('.search-window input');
  await expect(search).toBeFocused();
  await search.fill(name);
  await expect(page.locator('.search-window .tab-menu-row').first()).toContainText(name);
  await search.press('Enter');
  await expect(page.locator('.search-window')).toHaveCount(0);
  const id = await ask(page, 'idNamed', name);
  await expect.poll(() => ask(page, 'selectedId')).toBe(id);
  await still(page);
  return id as string;
}

/** A row of the card by its name. */
const row = (page: Page, name: string): Locator =>
  page.locator('.v3-card dl > div').filter({ has: page.locator('dt', { hasText: name }) });

const title = (page: Page) => page.locator('.v3-card-name');

/** A workspace with what the test needs in it, on its canvas. */
async function open(page: Page, name: string, seeds: Seed[]): Promise<Record<string, string>> {
  await page.goto('/?plain');
  await createWorkspace(page, name);
  return seeds.length ? fill(page, name, seeds) : {};
}

test.describe('the space in 3D (08)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, locale: 'ru-RU' });
  test.describe.configure({ timeout: process.env.CI ? 150_000 : 45_000 });

  test('there and back: where one was, and where one has come (08 §7)', async ({ page }) => {
    const ids = await open(page, 'Игра', STUDIO);
    const canvas = await (await hook(page)).evaluate((ws) => ({ ...ws.view.camera }));
    // Nothing chosen on the canvas: the whole space, and the same canvas after it.
    await to3d(page);
    expect(await ask(page, 'selectedId')).toBeNull();
    await page.keyboard.press('KeyM');
    await in2d(page);
    const after = await (await hook(page)).evaluate((ws) => ({ ...ws.view.camera }));
    expect(after.zoom).toBeCloseTo(canvas.zoom, 5);
    expect(after.x).toBeCloseTo(canvas.x, 3);
    // Pressed and `M`: a folder's own canvas.
    await to3d(page);
    await press(page, 'Диздок');
    await page.keyboard.press('KeyM');
    await in2d(page);
    expect(await net(page)).toBe(ids.Диздок);
    // From there `M` leads to its bookcase; a figure on it and `M` — its canvas, the node chosen.
    await to3d(page);
    expect(await ask(page, 'selectedId')).toBe(ids.Диздок);
    await flyTo(page, 'Кузнец');
    await page.keyboard.press('KeyM');
    await in2d(page);
    expect(await net(page)).toBe(ids.Персонажи);
    expect(await (await hook(page)).evaluate((ws) => ws.editor()?.selected)).toEqual([ids.Кузнец]);
    // Chosen on the canvas, it is chosen in 3D.
    await to3d(page);
    expect(await ask(page, 'selectedId')).toBe(ids.Кузнец);
  });

  test('a press takes what is near it, the card tells of it, «Открыть» opens it (08 §5–6)', async ({
    page,
  }) => {
    const ids = await open(page, 'Игра', STUDIO);
    await to3d(page);
    await expect(page.locator('.v3-card')).toHaveCount(0);
    // A bookcase first, then a figure on its shelf, beside which the pointer is let down.
    await press(page, 'Встречи');
    await expect(title(page)).toHaveText('Встречи');
    await expect(page.locator('.v3-card-kind')).toHaveText('Папка');
    await expect(page.locator('.v3-acts button')).toHaveText(['Открыть', 'Приблизить']);
    const whole = await camera(page);
    await page.locator('.v3-acts button', { hasText: 'Приблизить' }).click();
    await still(page);
    expect((await camera(page)).dist).toBeLessThan(whole.dist * 0.8);
    // Nearer, on to its shelves; it is the folder that is chosen still.
    expect(await ask(page, 'selectedId')).toBe(ids.Встречи);
    const note = await at(page, 'Ретро');
    // Off the figure's edge by a dozen pixels: the corners have jumped to it (S12 §9.4).
    await page.mouse.move(note.x, note.y + note.r + 10);
    await expect.poll(() => ask(page, 'hoveredId')).toBe(ids.Ретро);
    await expect(page.locator('.v3-mark')).toBeVisible();
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => ask(page, 'selectedId')).toBe(ids.Ретро);
    await expect(title(page)).toHaveText('Ретро');
    // «Приблизить» is a folder's: a press has come to a figure already.
    await expect(page.locator('.v3-acts button')).toHaveText(['Открыть']);
    // A note opens over the picture, and gives it back.
    await page.locator('.v3-acts button').click();
    await expect(page.locator('.note-window h2')).toHaveText('Ретро');
    await expect(page.locator('.workspace')).toHaveAttribute('data-view', '3d');
    await page.locator('.note-window .window-close').click();
    await expect(page.locator('.note-window')).toHaveCount(0);
    // `Esc` lets go, once more — the whole space.
    await page.locator('.v3-surface').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('.v3-card')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await still(page);
    // A project's progress, and what is key in it.
    await press(page, 'Релиз 1.0');
    await expect(row(page, 'Прогресс')).toContainText('1 из 5');
    await expect(row(page, 'Ключевые')).toContainText('Собрать билд');
    // `Enter` on a folder: into its canvas.
    await page.keyboard.press('Enter');
    await in2d(page);
    expect(await net(page)).toBe(ids['Релиз 1.0']);
  });

  test('found, made beside, undone, opened: 04 S6 without the canvas', async ({ page }) => {
    const ids = await open(page, 'Игра', STUDIO);
    await to3d(page);
    // What the search finds stays bright, `Enter` flies to it (08 §6.1).
    await flyTo(page, 'Плейтест');
    await expect(title(page)).toHaveText('Плейтест');
    await expect(row(page, 'Выходы')).toContainText('Итоги плейтеста');
    await expect(row(page, 'Входы')).toContainText('Собрать билд');
    // `Tab`: beside it, wired from it (08 §6.4).
    await page.keyboard.press('Tab');
    await expect(page.locator('.tab-menu-target')).toHaveText('→ Релиз 1.0 · нить от «Плейтест»');
    await page.keyboard.type('Второй плейтест');
    await page.keyboard.press('Enter');
    await expect(page.locator('.tab-menu')).toHaveCount(0);
    await expect.poll(() => ask(page, 'idNamed', 'Второй плейтест')).not.toBeNull();
    const made = (await ask(page, 'idNamed', 'Второй плейтест')) as string;
    await expect.poll(() => ask(page, 'selectedId')).toBe(made);
    expect(await (await hook(page)).evaluate((ws) => ws.core.wires())).toContainEqual({
      from: ids.Плейтест,
      to: made,
    });
    await expect(page.locator('.workspace')).toHaveAttribute('data-view', '3d');
    // One step of undo takes it back, redo brings it.
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => ask(page, 'idNamed', 'Второй плейтест')).toBeNull();
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => ask(page, 'idNamed', 'Второй плейтест')).toBe(made);
    await expect(page.locator('.workspace')).toHaveAttribute('data-view', '3d');
    // Another name in a row of the card: a flight there.
    await flyTo(page, 'Плейтест');
    await row(page, 'Выходы').getByRole('button', { name: 'Итоги плейтеста' }).click();
    await expect.poll(() => ask(page, 'selectedId')).toBe(ids['Итоги плейтеста']);
  });

  test('flags, the menu, taking out; undo is the core’s, the canvas has read it all (08 §6)', async ({
    page,
  }) => {
    const ids = await open(page, 'Игра', STUDIO);
    await to3d(page);
    await flyTo(page, 'Ретро');
    const retro = ids.Ретро as string;
    await page.keyboard.press('KeyR');
    await expect.poll(async () => (await ask(page, 'flagsOf', retro))?.key).toBe(true);
    await expect(page.locator('.v3-state')).toHaveText('ключевая');
    // «Шаблон» has no key in 3D, `E` turns the picture: it is in the menu (✅ Q-08-22 by default).
    // What is key stands first on its shelf: the figure has moved, the camera after it.
    await still(page);
    const p = await at(page, 'Ретро');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    const menu = page.locator('.context-menu');
    await expect(menu.getByRole('menuitemcheckbox', { name: /Ключевая/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    // A press has flown to a figure already: «Приблизить» is a folder's (owner, 2026-12-22).
    await expect(menu.getByRole('menuitem', { name: /Приблизить/ })).toHaveCount(0);
    await menu.getByRole('menuitemcheckbox', { name: /Шаблон/ }).click();
    await expect.poll(async () => (await ask(page, 'flagsOf', retro))?.template).toBe(true);
    await expect(page.locator('.v3-state')).toHaveText('ключевая, шаблон');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await ask(page, 'flagsOf', retro))?.template).toBe(false);
    await flyTo(page, 'Планёрка');
    await page.keyboard.press('Delete');
    await expect.poll(() => ask(page, 'idNamed', 'Планёрка')).toBeNull();
    await expect(page.locator('.toast', { hasText: 'В корзине' })).toHaveCount(1);
    await expect(page.locator('.workspace')).toHaveAttribute('data-view', '3d');
    await flyTo(page, 'Ретро');
    await page.keyboard.press('KeyM');
    await in2d(page);
    const names = await (await hook(page)).evaluate((ws) =>
      [...(ws.graph()?.nodes.values() ?? [])].map((n) => ({ name: n.name, key: n.key })),
    );
    expect(names).toEqual([{ name: 'Ретро', key: true }]);
  });

  test('the camera: a drag, the wheel, the keys, the buttons (08 §5)', async ({ page }) => {
    await open(page, 'Игра', STUDIO);
    await to3d(page);
    const home = await camera(page);
    const pane = await box(page, '.v3-surface');
    const [cx, cy] = [pane.x + pane.width / 2, pane.y + pane.height * 0.9];
    // A drag turns the space and chooses nothing.
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 80, cy, { steps: 6 });
    await page.mouse.move(cx + 160, cy, { steps: 6 });
    await page.waitForTimeout(120);
    await page.mouse.up();
    await still(page);
    const turned = await camera(page);
    expect(turned.yaw).not.toBeCloseTo(home.yaw, 1);
    expect(await ask(page, 'selectedId')).toBeNull();
    // The wheel comes nearer, `H` shows the whole space again.
    await page.mouse.wheel(0, -400);
    await expect.poll(async () => (await camera(page)).dist).toBeLessThan(home.dist * 0.95);
    await still(page);
    await page.keyboard.press('KeyH');
    await still(page);
    expect((await camera(page)).dist).toBeCloseTo(home.dist, 1);
    expect(((await camera(page)).yaw / (2 * Math.PI)) % 1).toBeCloseTo(0, 3);
    // `E` and the button turn by one side, `Q` turns back.
    await page.keyboard.press('KeyE');
    await still(page);
    const side = (await camera(page)).yaw;
    expect(Math.abs(side)).toBeCloseTo(Math.PI / 3, 2);
    await page.keyboard.press('KeyQ');
    await still(page);
    await page.locator('.v3-controls button').nth(1).click();
    await still(page);
    expect((await camera(page)).yaw).toBeCloseTo(side, 2);
    // `W` goes ahead while it is held.
    await page.locator('.v3-surface').focus();
    const before = await camera(page);
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(300);
    await page.keyboard.up('KeyW');
    await still(page);
    const gone = await camera(page);
    expect(Math.hypot(gone.x - before.x, gone.z - before.z)).toBeGreaterThan(0.5);
    // `U` from a figure: its folder, then the whole space.
    const id = await flyTo(page, 'Кузнец');
    expect(await ask(page, 'selectedId')).toBe(id);
    await page.keyboard.press('KeyU');
    await expect(title(page)).toHaveText('Персонажи');
    await page.keyboard.press('KeyU');
    await expect(title(page)).toHaveText('Диздок');
    await page.keyboard.press('KeyU');
    await expect(page.locator('.v3-card')).toHaveCount(0);
  });

  test('an appearance stands in its folder too and leads to the other places (05 §5)', async ({
    page,
  }) => {
    const ids = await open(page, 'Игра', STUDIO);
    await to3d(page);
    await flyTo(page, 'Мельница');
    expect(await ask(page, 'focusId')).toBe(ids.Локации);
    const other = row(page, 'Также в').getByRole('button');
    await expect(other).toHaveText('Маркетинг');
    await other.click();
    await still(page);
    // The same node on another shelf: its name wears the shortcut's sign.
    expect(await ask(page, 'selectedId')).toBe(ids.Мельница);
    expect(await ask(page, 'focusId')).toBe(ids.Маркетинг);
    await expect(page.locator('.v3-name.is-chosen .is-shortcut')).toHaveCount(1);
    await expect(row(page, 'Также в').getByRole('button')).toHaveText('Локации');
    // `M`: the canvas where it appears, not where it lies.
    await page.keyboard.press('KeyM');
    await in2d(page);
    expect(await net(page)).toBe(ids.Маркетинг);
  });

  test('at rest nothing is drawn: from afar, and near a bookcase with others in the way (08 §8.1)', async ({
    page,
  }) => {
    await open(page, 'Игра', STUDIO);
    await to3d(page);
    const drawn = async () => (await hook(page)).evaluate((ws) => ws.map()?.drawn ?? -1);
    const rest = async () => {
      await still(page);
      // The Chrome tells its sizes as it comes, a frame each, late on a slow machine;
      // a view that never rests draws on and on, and this never ends.
      let from = -1;
      await expect
        .poll(
          async () => {
            const before = from;
            from = await drawn();
            return from > 0 && from === before;
          },
          { intervals: [400], timeout: SLOW },
        )
        .toBe(true);
      await page.waitForTimeout(400);
      expect(await drawn()).toBe(from);
    };
    await rest();
    for (const name of ['Собрать билд', 'Диздок', 'Сайт']) {
      await flyTo(page, name);
      await rest();
    }
  });

  test('what stands behind a bookcase is not named, the core no more than the rest (08 §2)', async ({
    page,
  }) => {
    // The biggest folder is at the back of the circle: from its far side the core is behind it.
    const notes = (n: number, name: string): Seed[] =>
      Array.from({ length: n }, (_, k) => ({ kind: 'note', name: `${name} ${k + 1}` }));
    await open(page, 'Склад', [
      { kind: 'network', name: 'Архив', has: notes(120, 'Лист') },
      ...['Почта', 'Счета', 'Планы'].map(
        (name): Seed => ({ kind: 'network', name, has: notes(6, name) }),
      ),
    ]);
    await to3d(page);
    const core = page.locator('.v3-names > :not([hidden])').filter({ hasText: /^Склад$/ });
    await expect(core).toHaveCount(1);
    for (const name of ['Лист 48', 'Лист 21', 'Лист 66']) {
      await flyTo(page, name);
      await expect(core).toHaveCount(0);
    }
    await page.keyboard.press('KeyH');
    await still(page);
    await expect(core).toHaveCount(1);
  });

  test('quick marks and the history keep places in 3D (09 §6)', async ({ page }) => {
    const ids = await open(page, 'Игра', STUDIO);
    await to3d(page);
    await flyTo(page, 'Арт');
    const marked = await camera(page);
    await page.keyboard.press('Control+2');
    await expect(page.locator('.ws-mark')).toHaveCount(1);
    await page.keyboard.press('KeyH');
    await still(page);
    expect(await ask(page, 'selectedId')).toBeNull();
    await page.keyboard.press('Digit2');
    await expect.poll(() => ask(page, 'focusId')).toBe(ids.Арт);
    await still(page);
    const back = await camera(page);
    for (const k of ['yaw', 'dist', 'x', 'z'] as const) expect(back[k]).toBeCloseTo(marked[k], 2);
    // The mark brings 3D back from the canvas too.
    await page.keyboard.press('KeyM');
    await in2d(page);
    await page.keyboard.press('Digit2');
    await in3d(page);
    await expect.poll(() => ask(page, 'focusId')).toBe(ids.Арт);
  });

  test('the kinds in the corner: a press leaves one kind bright (08 §2)', async ({ page }) => {
    await open(page, 'Игра', STUDIO);
    await to3d(page);
    const kinds = page.locator('.v3-legend button');
    const tasks = kinds.nth(2);
    await expect(tasks.locator('.v3-legend-n')).toHaveText('9');
    await tasks.click();
    await expect(tasks).toHaveAttribute('aria-pressed', 'true');
    // How many of them each bookcase holds is said over it.
    await expect(page.locator('.v3-name.is-roof', { hasText: 'Релиз 1.0 · 5' })).toHaveCount(1);
    await tasks.click();
    await expect(tasks).toHaveAttribute('aria-pressed', 'false');
  });

  test('an empty space is its core, and the first node stands by it', async ({ page }) => {
    await open(page, 'Пусто', []);
    await to3d(page);
    await expect(page.locator('.v3-name.is-roof')).toHaveText('Пусто');
    await expect(page.locator('.v3-legend')).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(page.locator('.tab-menu')).toBeVisible();
    await page.keyboard.type('Первая мысль');
    await page.keyboard.press('Enter');
    await expect.poll(() => ask(page, 'idNamed', 'Первая мысль')).not.toBeNull();
    await still(page);
    await expect(title(page)).toHaveText('Первая мысль');
    await expect(page.locator('.v3-legend-n')).toHaveText('1');
  });

  test('the graphics lost and given back: the same picture (NFR-80)', async ({ page }) => {
    await open(page, 'Игра', STUDIO);
    await to3d(page);
    const canvas = page.locator('.v3-surface > canvas');
    const before = await canvas.screenshot();
    await canvas.evaluate(async (c) => {
      const lose = (c as HTMLCanvasElement)
        .getContext('webgl2')
        ?.getExtension('WEBGL_lose_context');
      if (!lose) throw new Error('no way to lose the context');
      lose.loseContext();
      await new Promise((r) => setTimeout(r, 200));
      lose.restoreContext();
      await new Promise((r) => setTimeout(r, 300));
    });
    await expect(page.locator('.toast', { hasText: '3D перезапускается' })).toHaveCount(1);
    await expect
      .poll(async () => (await canvas.screenshot()).equals(before), { timeout: SLOW })
      .toBe(true);
    await press(page, 'Сайт');
    await expect(title(page)).toHaveText('Сайт');
  });
});

for (const deviceScaleFactor of [1, 2]) {
  test(`the card, the kinds and the buttons keep their places in RU and EN @${deviceScaleFactor}x (07 §8)`, async ({
    browser,
  }) => {
    test.setTimeout(process.env.CI ? 200_000 : 60_000);
    const parts = ['.v3-card', '.v3-card header', '.v3-acts', '.v3-controls', '.v3-legend'];
    const boxes: Awaited<ReturnType<typeof box>>[][] = [];
    for (const locale of ['ru-RU', 'en-US'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor,
        locale,
      });
      const page = await context.newPage();
      await open(page, 'Игра', [
        {
          kind: 'project',
          name: 'Проект с очень длинным именем для проверки карточки в углу',
          key: true,
          has: [
            { kind: 'task', name: 'Собрать билд', status: 'doing', due: -1, key: true },
            { kind: 'note', name: 'Итоги' },
          ],
        },
        { kind: 'note', name: 'Идея' },
      ]);
      await to3d(page);
      await press(page, 'Проект с очень длинным именем для проверки карточки в углу');
      for (const part of ['.v3-card', '.v3-legend', '.v3-controls'])
        expect(await overflowing(page, part), `${locale} ${part} must fit`).toEqual([]);
      boxes.push(await Promise.all(parts.map((p) => box(page, p))));
      // A task's own rows: a status, a deadline that is past.
      await flyTo(page, 'Собрать билд');
      await expect(page.locator('.v3-due.is-overdue')).toBeVisible();
      expect(await overflowing(page, '.v3-card'), `${locale} a task's card`).toEqual([]);
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    parts.forEach((part, i) => {
      for (const k of ['x', 'y', 'width', 'height'] as const)
        expect(Math.abs((en[i]?.[k] ?? 0) - (ru[i]?.[k] ?? 9)), `${part} ${k}`).toBeLessThanOrEqual(
          0.5,
        );
    });
  });
}
