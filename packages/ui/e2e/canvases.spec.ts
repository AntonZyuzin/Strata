import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

// B6.1 (tester report, ADR-0015): the second canvas by the mouse — «Второй
// холст» in the bare canvas's menu, «Открыть во втором холсте» of a folder's
// bubble and of its row in «Ноды»; a drop into the network both canvases show
// is a move to where it was dropped; a copy with `Alt` goes across the border.

interface Node {
  id: string;
  name: string;
  x: number;
  y: number;
}

interface PaneHook {
  view: {
    canvas: HTMLCanvasElement;
    nodeAt(id: string): { x: number; y: number } | null;
    camera: {
      toScreen(x: number, y: number): { x: number; y: number };
      toWorld(x: number, y: number): { x: number; y: number };
    };
  };
  graph: { nodes: Map<string, Node> };
  net: string;
}

interface Hook {
  view: PaneHook['view'];
  graph(): { nodes: Map<string, Node> } | null;
  panes(): { active: 'first' | 'second'; first: PaneHook | null; second: PaneHook | null };
  settled(): Promise<void>;
}

const SHOTS = '/tmp/claude-501/shots/small-ui';

const settled = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strataWs?: Hook }).__strataWs?.settled());

const focusCanvas = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strataWs?: Hook }).__strataWs?.view.canvas.focus());

/** Each canvas's names and network, and which one is active (ADR-0015). */
const panesNow = (page: Page) =>
  page.evaluate(() => {
    const ps = (window as unknown as { __strataWs: Hook }).__strataWs.panes();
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
      const p = (window as unknown as { __strataWs: Hook }).__strataWs.panes()[which];
      const n = p ? [...p.graph.nodes.values()].find((x) => x.name === name) : undefined;
      const at = n ? p?.view.nodeAt(n.id) : null;
      if (!p || !at) throw new Error(`no ${name} on the ${which} canvas`);
      const s = p.view.camera.toScreen(at.x, at.y);
      const r = p.view.canvas.getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    },
    [which, name] as const,
  );

/** Node `name` in the world of canvas `which`, and the world point under page point (x, y). */
const worldIn = (page: Page, which: 'first' | 'second', name: string, x: number, y: number) =>
  page.evaluate(
    ([which, name, x, y]) => {
      const p = (window as unknown as { __strataWs: Hook }).__strataWs.panes()[which];
      const n = p ? [...p.graph.nodes.values()].find((m) => m.name === name) : undefined;
      if (!p || !n) throw new Error(`no ${name} on the ${which} canvas`);
      const r = p.view.canvas.getBoundingClientRect();
      return { node: { x: n.x, y: n.y }, at: p.view.camera.toWorld(x - r.left, y - r.top) };
    },
    [which, name, x, y] as const,
  );

async function createWorkspace(page: Page, name: string) {
  await page.goto('/?plain');
  await page.locator('.home-new').click();
  await page.locator('.dialog .field').fill(name);
  await page.locator('.dialog button[type="submit"]').click();
  await expect(page.locator('.workspace')).toBeVisible();
  await page.waitForFunction(
    () => (window as unknown as { __strataWs?: Hook }).__strataWs?.graph() != null,
  );
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1', {
    timeout: 15_000,
  });
}

/** A node through the Tab menu at (x, y); with `folder`, a folder (05 §4.2). */
async function createNode(page: Page, x: number, y: number, name: string, folder = false) {
  const ws = page.locator('.workspace');
  const before = Number(await ws.getAttribute('data-nodes'));
  await page.mouse.move(x, y);
  await focusCanvas(page);
  await page.keyboard.press('Tab');
  await expect(page.locator('.tab-menu')).toBeVisible();
  if (folder) {
    await page.keyboard.type('папка');
    const kind = page.locator('.tab-menu-label', { hasText: /^(Папка|Folder)$/ });
    await page.locator('.tab-menu-row', { has: kind }).first().click();
    await expect(page.locator('.name-input')).toBeVisible();
  }
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(ws).toHaveAttribute('data-nodes', String(before + 1));
  await page.keyboard.press('Escape');
  await settled(page);
}

/** The right button's menu at (x, y), and its item named `label` chosen. */
async function menuItem(page: Page, x: number, y: number, label: string) {
  await page.mouse.click(x, y, { button: 'right' });
  const item = page.locator('.context-menu').getByRole('menuitem', { name: label });
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.locator('.context-menu')).toHaveCount(0);
}

/** A bubble dragged from canvas `which` to page point `to`, with keys held. */
async function dragTo(
  page: Page,
  which: 'first' | 'second',
  name: string,
  to: { x: number; y: number },
  keys: string[] = [],
) {
  const from = await atIn(page, which, name);
  for (const k of keys) await page.keyboard.down(k);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + 10, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
  for (const k of [...keys].reverse()) await page.keyboard.up(k);
}

/** Labels of the open menu cut by their box. */
/**
 * The open menu's frame, and the frame of the bare canvas's fixed width
 * (36ch) in the menu's own styles: one in both languages and both states.
 */
const menuWidths = (page: Page) =>
  page.locator('.context-menu').evaluate((el) => {
    const probe = document.createElement('div');
    probe.className = 'context-menu';
    probe.style.cssText = 'width: 36ch; visibility: hidden; left: 0; top: 0';
    document.body.appendChild(probe);
    const want = probe.getBoundingClientRect().width;
    probe.remove();
    return { have: el.getBoundingClientRect().width, want };
  });

const labelsCut = (page: Page) =>
  page.$$eval('.context-menu-label, .context-menu-hint', (els) =>
    els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent ?? ''),
  );

/** The undo button of the bar, named by the last step (06 §1.2). */
const undoNamed = (page: Page, step: string) =>
  page
    .locator('.tabbar-tools')
    .getByRole('button', { name: `Последний шаг: ${step}`, exact: true });

test.describe('the second canvas by the mouse (B6.1)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, locale: 'ru-RU' });

  test('the bare canvas’s menu opens the second canvas and closes it', async ({ page }) => {
    test.setTimeout(60_000);
    await createWorkspace(page, 'Меню');
    await createNode(page, 560, 420, 'Мельница');
    const ws = page.locator('.workspace');
    const first = await page.locator('.proto-canvas[data-pane="first"]').boundingBox();
    if (!first) throw new Error('no canvas');
    await menuItem(page, first.x + 120, first.y + 120, 'Второй холст');
    await expect(ws).toHaveAttribute('data-split', 'on');
    await expect(ws).toHaveAttribute('data-active', 'second');
    await expect.poll(async () => (await panesNow(page)).second).toEqual(['Мельница']);
    // On the second canvas the item closes it.
    const second = await page.locator('.proto-canvas[data-pane="second"]').boundingBox();
    if (!second) throw new Error('no second canvas');
    await menuItem(page, second.x + 60, second.y + 120, 'Закрыть второй холст');
    await expect(ws).toHaveAttribute('data-split', 'off');
    await expect(ws).toHaveAttribute('data-active', 'first');
    await expect(page.locator('.proto-canvas[data-pane="second"]')).toHaveCount(0);
  });

  test('«Открыть во втором холсте» of a folder’s bubble and of its row in «Ноды»', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await createWorkspace(page, 'Рядом');
    await createNode(page, 460, 320, 'Архив', true);
    await createNode(page, 700, 520, 'Склад', true);
    await createNode(page, 560, 620, 'Мельница');
    const ws = page.locator('.workspace');
    const root = (await panesNow(page)).nets[0];
    const archive = await page.evaluate(
      () =>
        [
          ...((window as unknown as { __strataWs: Hook }).__strataWs.graph()?.nodes.values() ?? []),
        ].find((n) => n.name === 'Архив')?.id,
    );
    // One canvas: the folder's network opens in a second one, which is active.
    const a = await atIn(page, 'first', 'Архив');
    await menuItem(page, a.x, a.y, 'Открыть во втором холсте');
    await expect(ws).toHaveAttribute('data-split', 'on');
    await expect(ws).toHaveAttribute('data-active', 'second');
    await expect.poll(async () => (await panesNow(page)).nets).toEqual([root, archive]);
    // Its way goes through the first canvas's network.
    await expect(ws).toHaveAttribute('data-depth', '2');
    expect((await panesNow(page)).first).toEqual(['Архив', 'Мельница', 'Склад']);

    // Two canvases, the second active: the row's item names the first, which shows it.
    const row = page.locator('.ws-layers .layer-label[title="Склад"]');
    await row.click({ button: 'right' });
    await page
      .locator('.context-menu')
      .getByRole('menuitem', { name: 'Открыть в первом холсте' })
      .click();
    await expect(ws).toHaveAttribute('data-active', 'first');
    await expect.poll(async () => (await panesNow(page)).first).toEqual([]);
    expect((await panesNow(page)).nets[1]).toBe(archive);
    // The first active: the item names the second again.
    await page.locator('.ws-layers .layer-label[title="Архив"]').click({ button: 'right' });
    await expect(
      page.locator('.context-menu').getByRole('menuitem', { name: 'Открыть во втором холсте' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('a bubble dropped into the network it lies in moves there: no «уже была здесь», one step «Переместить»', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await createWorkspace(page, 'Одна сеть');
    await createNode(page, 560, 420, 'Мельница');
    await createNode(page, 700, 560, 'Дневник');
    const ws = page.locator('.workspace');
    await focusCanvas(page);
    await page.keyboard.press('Control+Backslash');
    await expect(ws).toHaveAttribute('data-active', 'second');
    const root = (await panesNow(page)).nets[0];
    await expect.poll(async () => (await panesNow(page)).nets).toEqual([root, root]);
    const second = await page.locator('.proto-canvas[data-pane="second"]').boundingBox();
    if (!second) throw new Error('no second canvas');
    const drop = { x: second.x + second.width / 3, y: second.y + second.height / 3 };
    // The world point under the drop, by the second canvas's camera before it
    // follows the node; and where the node stood.
    const target = (await worldIn(page, 'second', 'Мельница', drop.x, drop.y)).at;
    const before = await worldIn(page, 'first', 'Мельница', 0, 0);

    await dragTo(page, 'first', 'Мельница', drop);
    await expect(ws).toHaveAttribute('data-active', 'second');
    await expect
      .poll(async () => {
        const n = (await worldIn(page, 'second', 'Мельница', 0, 0)).node;
        return Math.hypot(n.x - target.x, n.y - target.y) < 2;
      })
      .toBe(true);
    expect((await panesNow(page)).first).toEqual(['Дневник', 'Мельница']);
    await expect(page.locator('.toast', { hasText: 'уже был' })).toHaveCount(0);
    await expect(undoNamed(page, 'Переместить 1 ноду')).toBeVisible();

    // One step back: where it was, on both canvases.
    await page.keyboard.press('Control+z');
    await expect
      .poll(async () => (await worldIn(page, 'first', 'Мельница', 0, 0)).node)
      .toEqual(before.node);
    await expect
      .poll(async () => (await worldIn(page, 'second', 'Мельница', 0, 0)).node)
      .toEqual(before.node);
  });

  test('`Alt` drags a copy across the border: the copy in the network beside, the original in place, one undo', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await createWorkspace(page, 'Копия');
    await createNode(page, 460, 320, 'Архив', true);
    await createNode(page, 600, 560, 'Мельница');
    const ws = page.locator('.workspace');
    const a = await atIn(page, 'first', 'Архив');
    await menuItem(page, a.x, a.y, 'Открыть во втором холсте');
    await expect.poll(async () => (await panesNow(page)).second).toEqual([]);
    const second = await page.locator('.proto-canvas[data-pane="second"]').boundingBox();
    if (!second) throw new Error('no second canvas');
    const drop = { x: second.x + second.width / 3, y: second.y + second.height / 2 };

    await dragTo(page, 'first', 'Мельница', drop, ['Alt']);
    await expect.poll(async () => (await panesNow(page)).second).toEqual(['Мельница']);
    expect((await panesNow(page)).first).toEqual(['Архив', 'Мельница']);
    await expect(ws).toHaveAttribute('data-active', 'second');
    await expect(page.locator('.toast', { hasText: 'уже был' })).toHaveCount(0);
    await expect(undoNamed(page, 'Копия 1 ноды')).toBeVisible();

    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await panesNow(page)).second).toEqual([]);
    expect((await panesNow(page)).first).toEqual(['Архив', 'Мельница']);
  });
});

// The menus with the new items keep their frames: nothing cut, RU and EN, DPR 1 and 2.
for (const deviceScaleFactor of [1, 2]) {
  for (const [locale, words] of [
    [
      'ru-RU',
      {
        second: 'Второй холст',
        close: 'Закрыть второй холст',
        beside: 'Открыть во втором холсте',
        first: 'Открыть в первом холсте',
      },
    ],
    [
      'en-US',
      {
        second: 'Second canvas',
        close: 'Close the second canvas',
        beside: 'Open in the second canvas',
        first: 'Open in the first canvas',
      },
    ],
  ] as const) {
    test.describe(`the second canvas's menus @${deviceScaleFactor}x ${locale} (B6.1)`, () => {
      test.use({ viewport: { width: 1280, height: 800 }, locale, deviceScaleFactor });

      test('the bare canvas, a folder and its row: the items fit', async ({ page }) => {
        test.setTimeout(60_000);
        mkdirSync(SHOTS, { recursive: true });
        await createWorkspace(page, 'Рамки');
        await createNode(page, 460, 320, 'Архив', true);
        const first = await page.locator('.proto-canvas[data-pane="first"]').boundingBox();
        if (!first) throw new Error('no canvas');
        const shot = (name: string) =>
          page.screenshot({ path: `${SHOTS}/${name}-${locale}-dpr${deviceScaleFactor}.png` });

        // The bare canvas.
        await page.mouse.click(first.x + 120, first.y + 120, { button: 'right' });
        const menu = page.locator('.context-menu');
        await expect(menu.getByRole('menuitem', { name: words.second })).toBeVisible();
        await expect(menu.getByRole('menuitem', { name: words.second })).toContainText('Ctrl+\\');
        expect(await labelsCut(page)).toEqual([]);
        // The frame is the fixed one, not its items' (07 §8): «Закрыть второй
        // холст» below does not widen it, nor does the language.
        const one = await menuWidths(page);
        expect(one.have).toBeCloseTo(one.want, 1);
        await shot('menu-empty');
        await page.keyboard.press('Escape');

        // A folder's bubble.
        const a = await atIn(page, 'first', 'Архив');
        await page.mouse.click(a.x, a.y, { button: 'right' });
        await expect(menu.getByRole('menuitem', { name: words.beside })).toBeVisible();
        expect(await labelsCut(page)).toEqual([]);
        await shot('menu-folder');
        await page.keyboard.press('Escape');

        // Its row in «Ноды», two canvases, the second active: «… в первом холсте».
        await focusCanvas(page);
        await page.keyboard.press('Control+Backslash');
        await expect(page.locator('.workspace')).toHaveAttribute('data-active', 'second');
        await page.locator('.ws-layers .layer-label[title="Архив"]').click({ button: 'right' });
        await expect(menu.getByRole('menuitem', { name: words.first })).toBeVisible();
        expect(await labelsCut(page)).toEqual([]);
        await shot('layers-row');
        await page.keyboard.press('Escape');

        // The bare second canvas: «Закрыть второй холст».
        const second = await page.locator('.proto-canvas[data-pane="second"]').boundingBox();
        if (!second) throw new Error('no second canvas');
        await page.mouse.click(second.x + 60, second.y + 120, { button: 'right' });
        await expect(menu.getByRole('menuitem', { name: words.close })).toBeVisible();
        expect(await labelsCut(page)).toEqual([]);
        expect((await menuWidths(page)).have).toBeCloseTo(one.have, 1);
        await shot('menu-close');
      });
    });
  }
}

for (const [locale, beside] of [
  ['ru-RU', 'Открыть во втором холсте'],
  ['en-US', 'Open in the second canvas'],
] as const) {
  test.describe(`a selection's menu in the smallest window ${locale} (B6.1)`, () => {
    // The desktop's smallest window (`tauri.conf.json`: 800×500).
    test.use({ viewport: { width: 800, height: 500 }, locale });

    test('two folders chosen: the menu fits, without the one node’s «… во втором холсте»', async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await createWorkspace(page, 'Мало места');
      await createNode(page, 300, 180, 'Архив', true);
      // A folder, not a note: a note's window would cover this small canvas.
      await createNode(page, 380, 260, 'Черновики', true);
      await focusCanvas(page);
      await page.keyboard.press('Control+a');
      // Both between the canvas's edge and the panel (`H`, 06 §10.3): the
      // panel takes 322px of the 800.
      await page.keyboard.press('KeyH');
      const free = await page.evaluate(() => {
        const c = document
          .querySelector('.proto-canvas[data-pane="first"]')
          ?.getBoundingClientRect();
        const i = document.querySelector('.ws-inspector')?.getBoundingClientRect();
        return { left: c?.left ?? 0, right: i?.left ?? c?.right ?? 0 };
      });
      await expect
        .poll(async () => {
          const at = await atIn(page, 'first', 'Архив');
          return at.x > free.left && at.x < free.right;
        }, 'Архив on the free canvas')
        .toBe(true);
      const a = await atIn(page, 'first', 'Архив');
      await page.mouse.click(a.x, a.y, { button: 'right' });
      const menu = page.locator('.context-menu');
      await expect(menu).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: beside })).toHaveCount(0);
      const b = await menu.boundingBox();
      if (!b) throw new Error('no menu');
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.y + b.height, 'the menu inside the window').toBeLessThanOrEqual(500);
    });
  });
}
