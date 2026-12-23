import { mkdirSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { box, overflowing } from './helpers';

// 06 §2.2: a content window is bound to its node — when the node goes to the
// trash by any path, its window closes, and neither «Вернуть» nor undo opens
// it again. What the window wrote last reaches the core before the step that
// takes its node away, so it is there when the node comes back.
//
// 07 §8.2–8.3: a dangerous button — «Удалить везде», «В корзину», «Очистить»
// — is a plain one with the operation's icon before its verb.

interface Hook {
  view: {
    canvas: HTMLCanvasElement;
    nodeAt(id: string): { x: number; y: number } | null;
    camera: { toScreen(x: number, y: number): { x: number; y: number } };
  };
  graph(): { nodes: Map<string, { id: string; name: string }> } | null;
  settled(): Promise<void>;
}

const names = (page: Page) =>
  page.evaluate(() => {
    const g = (window as unknown as { __strataWs?: Hook }).__strataWs?.graph();
    return [...(g?.nodes.values() ?? [])].map((n) => n.name).sort();
  });

const settled = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strataWs?: Hook }).__strataWs?.settled());

const focusCanvas = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strataWs?: Hook }).__strataWs?.view.canvas.focus());

/** Where node `name` is drawn, page points. */
const at = (page: Page, name: string) =>
  page.evaluate((name) => {
    const h = (window as unknown as { __strataWs?: Hook }).__strataWs as Hook;
    const n = [...(h.graph()?.nodes.values() ?? [])].find((x) => x.name === name);
    const p = n ? h.view.nodeAt(n.id) : null;
    if (!p) throw new Error(`no ${name} drawn`);
    const s = h.view.camera.toScreen(p.x, p.y);
    const r = h.view.canvas.getBoundingClientRect();
    return { x: r.left + s.x, y: r.top + s.y };
  }, name);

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

/** Kinds of the Tab menu a test makes: the word typed, the row's label. */
const FOLDER = { typed: 'папка', label: /^(Папка|Folder)$/ };
const BOARD = { typed: 'доска', label: /^(Доска|Board)$/ };

/** A node through the Tab menu at (x, y), named; without `kind` — a note. */
async function createNode(
  page: Page,
  x: number,
  y: number,
  name: string,
  kind?: { typed: string; label: RegExp },
) {
  const before = (await names(page)).length;
  await page.mouse.move(x, y);
  await focusCanvas(page);
  await page.keyboard.press('Tab');
  await expect(page.locator('.tab-menu')).toBeVisible();
  if (kind) {
    await page.keyboard.type(kind.typed);
    const label = page.locator('.tab-menu-label', { hasText: kind.label });
    await page.locator('.tab-menu-row', { has: label }).first().click();
    await expect(page.locator('.name-input')).toBeVisible();
  }
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', String(before + 1));
  await settled(page);
}

async function select(page: Page, name: string) {
  const p = await at(page, name);
  await page.mouse.click(p.x, p.y);
  await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText(name);
}

/** The core's refusal of a step, as a toast says it (RU). */
const refusals = (page: Page) => page.locator('.toast', { hasText: 'Ядро не приняло шаг' });

/** «Вернуть» of the trash's row named `name`, at the foot of «Ноды». */
async function restore(page: Page, name: string) {
  const trash = page.locator('.layers-trash');
  if (!(await trash.evaluate((d) => (d as HTMLDetailsElement).open))) {
    await trash.locator('summary').click();
  }
  await trash.locator('li', { hasText: name }).locator('button').click();
}

test.describe('windows of nodes in the trash (06 §2.2)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, locale: 'ru-RU' });

  test('a note goes to the trash with `Del`: its window closes, undo brings the node and not the window', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await createWorkspace(page, 'Окна');
    await createNode(page, 520, 320, 'Черновик');
    await createNode(page, 780, 460, 'Рядом');
    await select(page, 'Черновик');
    await page.keyboard.press('Enter');
    const win = page.locator('.note-window');
    const text = win.locator('.cm-content');
    await expect(text).toBeVisible();
    await expect(win).toHaveAttribute('data-mode', 'float');
    await text.click();
    await page.keyboard.type('Первая строка', { delay: 20 });
    await settled(page);

    await focusCanvas(page);
    await page.keyboard.press('Delete');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    await expect(win).toHaveCount(0);
    // Nothing of the window reaches the core for a node it has in the trash.
    await page.waitForTimeout(400);
    await expect(refusals(page)).toHaveCount(0);

    // Undo: the node is back, the window is not.
    await focusCanvas(page);
    await page.keyboard.press('Control+z');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
    await settled(page);
    await page.waitForTimeout(300);
    await expect(win).toHaveCount(0);
    // Opened again, it has its text.
    await select(page, 'Черновик');
    await page.keyboard.press('Enter');
    await expect(text).toHaveText('Первая строка');
    await expect(refusals(page)).toHaveCount(0);
  });

  test('a docked board goes with «Удалить везде» from its menu: its window closes', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await createWorkspace(page, 'Доски');
    await createNode(page, 520, 320, 'Идеи', BOARD);
    await createNode(page, 780, 460, 'Рядом');
    await select(page, 'Идеи');
    await focusCanvas(page);
    await page.keyboard.press('Control+Enter');
    const win = page.locator('.board-window');
    await expect(win).toHaveAttribute('data-mode', 'pinned');

    const p = await at(page, 'Идеи');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Удалить везде' }).click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    await expect(win).toHaveCount(0);
    await page.waitForTimeout(400);
    await expect(refusals(page)).toHaveCount(0);

    // «Вернуть» brings the board back, not its window.
    await restore(page, 'Идеи');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
    await settled(page);
    await page.waitForTimeout(300);
    await expect(win).toHaveCount(0);
  });

  test('a folder goes to the trash with what is inside: the window of a note inside closes', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await createWorkspace(page, 'Папки');
    // Right of the middle: the note's floating window opens on the left and does not cover it.
    await createNode(page, 800, 300, 'Архив', FOLDER);
    await createNode(page, 700, 600, 'Рядом');
    await select(page, 'Архив');
    await focusCanvas(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '2');
    await createNode(page, 600, 380, 'Внутри');
    await select(page, 'Внутри');
    await page.keyboard.press('Enter');
    const win = page.locator('.note-window');
    await expect(win.locator('.cm-content')).toBeVisible();
    // Up: the window stays with its node (06 §2.2).
    await focusCanvas(page);
    await page.keyboard.press('KeyU');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
    await expect(win).toBeVisible();

    await select(page, 'Архив');
    await focusCanvas(page);
    await page.keyboard.press('Delete');
    const dialog = page.getByRole('alertdialog', { name: 'В корзину?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'В корзину', exact: true }).click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    await expect(win).toHaveCount(0);
    await page.waitForTimeout(400);
    await expect(refusals(page)).toHaveCount(0);
  });

  test('text typed a moment before `Esc` and `Del` is there after «Вернуть»', async ({ page }) => {
    test.setTimeout(60_000);
    await createWorkspace(page, 'Быстро');
    await createNode(page, 520, 320, 'Набросок');
    await createNode(page, 780, 460, 'Рядом');
    await select(page, 'Набросок');
    await focusCanvas(page);
    // Docked: `Esc` gives the keys to the canvas and leaves the window open.
    await page.keyboard.press('Control+Enter');
    const win = page.locator('.note-window');
    await expect(win).toHaveAttribute('data-mode', 'pinned');
    const text = win.locator('.cm-content');
    await text.click();
    // One input, then the keys at once: well inside the window's batch of 200 ms.
    await page.keyboard.insertText('Последнее слово');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Delete');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    await expect(win).toHaveCount(0);
    await page.waitForTimeout(400);
    await expect(refusals(page)).toHaveCount(0);

    await restore(page, 'Набросок');
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
    await settled(page);
    await select(page, 'Набросок');
    await page.keyboard.press('Enter');
    await expect(win.locator('.cm-content')).toHaveText('Последнее слово');
  });
});

/**
 * The icon and the verb of a dangerous button (07 §8.2): the icon's size in
 * device pixels over its own 16, the middles' distance, what is cut.
 */
async function dangerous(button: Locator) {
  return button.evaluate((b) => {
    const icon = b.querySelector<HTMLElement>('.icon, .kind-icon');
    const verb = b.querySelector<HTMLElement>('span:not(.kind-icon)');
    if (!icon || !verb) return null;
    const i = icon.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(verb);
    const v = range.getBoundingClientRect();
    return {
      hidden: icon.getAttribute('aria-hidden'),
      times: (i.width * devicePixelRatio) / 16,
      square: i.width === i.height,
      gap: Math.abs(i.top + i.height / 2 - (v.top + v.height / 2)),
      before: i.right <= v.left,
      cut: verb.scrollWidth > verb.clientWidth + 1 || b.scrollWidth > b.clientWidth + 1,
      height: b.getBoundingClientRect().height,
    };
  });
}

const SHOTS = '/tmp/claude-501/shots/small-ui';

for (const deviceScaleFactor of [1, 2]) {
  for (const [locale, w] of [
    [
      'ru-RU',
      {
        folder: 'папка',
        everywhere: ['Удалить везде?', 'Удалить везде'],
        trash: ['В корзину?', 'В корзину'],
        empty: ['Очистить корзину', 'Очистить корзину?', 'Очистить', 'Отмена'],
      },
    ],
    [
      'en-US',
      {
        folder: 'folder',
        everywhere: ['Delete everywhere?', 'Delete everywhere'],
        trash: ['To the trash?', 'To the trash'],
        empty: ['Empty the trash', 'Empty the trash?', 'Empty', 'Cancel'],
      },
    ],
  ] as const) {
    test.describe(`dangerous buttons @${deviceScaleFactor}x ${locale} (07 §8.2–8.3)`, () => {
      test.use({ viewport: { width: 1280, height: 800 }, locale, deviceScaleFactor });

      test('«Удалить везде», «В корзину» and «Очистить» carry the trash icon beside their verb', async ({
        page,
      }) => {
        test.setTimeout(60_000);
        mkdirSync(SHOTS, { recursive: true });
        const shot = (name: string) =>
          page.screenshot({ path: `${SHOTS}/${name}-${locale}-dpr${deviceScaleFactor}.png` });
        await createWorkspace(page, 'Кнопки');
        await createNode(page, 800, 300, 'Архив', { typed: w.folder, label: FOLDER.label });
        await select(page, 'Архив');
        await focusCanvas(page);
        await page.keyboard.press('Enter');
        await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '2');
        await createNode(page, 600, 380, 'Внутри');
        await focusCanvas(page);
        await page.keyboard.press('KeyU');
        await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');

        const check = async (dialogName: string, verb: string, name: string) => {
          const dialog = page.getByRole('alertdialog', { name: dialogName });
          await expect(dialog).toBeVisible();
          const button = dialog.getByRole('button', { name: verb, exact: true });
          const m = await dangerous(button);
          expect(m, verb).not.toBeNull();
          expect(m?.hidden).toBe('true');
          expect(Number.isInteger(m?.times) && (m?.times ?? 0) >= 1, `${verb} ×${m?.times}`).toBe(
            true,
          );
          expect(m?.square).toBe(true);
          expect(m?.gap ?? 1, `${verb}: the middles`).toBeLessThanOrEqual(0.5);
          expect(m?.before).toBe(true);
          expect(m?.cut).toBe(false);
          // The control's height, as a button without an icon beside it.
          const other = await dialog
            .getByRole('button', { name: w.empty[3], exact: true })
            .evaluate((b) => b.getBoundingClientRect().height);
          expect(m?.height).toBe(other);
          await shot(name);
          await page.keyboard.press('Escape');
          await expect(dialog).toHaveCount(0);
        };

        // A folder with a note inside: `Shift+Del` asks «Удалить везде?», `Del` «В корзину?».
        await select(page, 'Архив');
        await focusCanvas(page);
        await page.keyboard.press('Shift+Delete');
        await check(w.everywhere[0], w.everywhere[1], 'delete-everywhere');
        await focusCanvas(page);
        await page.keyboard.press('Delete');
        await check(w.trash[0], w.trash[1], 'delete-trash');

        // In the trash, then «Очистить корзину?».
        await focusCanvas(page);
        await page.keyboard.press('Delete');
        await page
          .getByRole('alertdialog', { name: w.trash[0] })
          .getByRole('button', { name: w.trash[1], exact: true })
          .click();
        await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '0');
        await page.getByRole('button', { name: w.empty[0], exact: true }).click();
        await check(w.empty[1], w.empty[2], 'empty-trash');
      });
    });
  }
}

test.describe('the dangerous dialogs’ keys (07 §8.2–8.3, ☑ Q-07-28)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, locale: 'ru-RU' });

  test('«Отмена» is the default and has the focus; `Tab` goes round inside; `Esc` and `Enter` take nothing', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await createWorkspace(page, 'Клавиши');
    await createNode(page, 800, 300, 'Архив', FOLDER);
    await select(page, 'Архив');
    await focusCanvas(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '2');
    await createNode(page, 600, 380, 'Внутри');
    await focusCanvas(page);
    await page.keyboard.press('KeyU');
    await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
    const inside = () =>
      page.evaluate(() => document.activeElement?.closest('[role="alertdialog"]') != null);

    const keys = async (open: () => Promise<void>, name: string, stays: () => Promise<void>) => {
      await open();
      const dialog = page.getByRole('alertdialog', { name });
      await expect(dialog).toBeVisible();
      const cancel = dialog.getByRole('button', { name: 'Отмена', exact: true });
      await expect(cancel).toBeFocused();
      await expect(cancel).toHaveClass(/is-default/);
      await expect(dialog.locator('.is-danger')).not.toHaveClass(/is-default/);
      // Round and round: the focus never leaves the window.
      const n = await dialog.getByRole('button').count();
      for (let i = 0; i < n * 2 + 1; i++) {
        await page.keyboard.press('Tab');
        expect(await inside(), `${name}: Tab ${i + 1}`).toBe(true);
      }
      for (let i = 0; i < n + 1; i++) {
        await page.keyboard.press('Shift+Tab');
        expect(await inside(), `${name}: Shift+Tab ${i + 1}`).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await stays();
      // A click on what is no control leaves the keys to the window.
      await open();
      await dialog.locator('.window-title').click();
      expect(await inside(), `${name}: a click on the plate`).toBe(true);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await stays();
      // `Enter` on the default takes nothing either.
      await open();
      await expect(cancel).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      await stays();
    };

    const here = async () => {
      await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    };
    await keys(
      async () => {
        await select(page, 'Архив');
        await focusCanvas(page);
        await page.keyboard.press('Shift+Delete');
      },
      'Удалить везде?',
      here,
    );
    await keys(
      async () => {
        await select(page, 'Архив');
        await focusCanvas(page);
        await page.keyboard.press('Delete');
      },
      'В корзину?',
      here,
    );

    // «Очистить корзину?» keeps what is in the trash the same way.
    await select(page, 'Архив');
    await focusCanvas(page);
    await page.keyboard.press('Delete');
    await page
      .getByRole('alertdialog', { name: 'В корзину?' })
      .getByRole('button', { name: 'В корзину', exact: true })
      .click();
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '0');
    await keys(
      async () => {
        await page.getByRole('button', { name: 'Очистить корзину', exact: true }).click();
      },
      'Очистить корзину?',
      async () => {
        await expect(page.locator('.layers-trash li', { hasText: 'Архив' })).toHaveCount(1);
      },
    );
  });
});

for (const deviceScaleFactor of [1, 2]) {
  test(`«Удалить везде?» with three buttons keeps one line and its size in RU and EN @${deviceScaleFactor}x (06 §12.3)`, async ({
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
      await createWorkspace(page, 'Две сети');
      await createNode(page, 800, 300, 'Архив', {
        typed: locale === 'ru-RU' ? 'папка' : 'folder',
        label: FOLDER.label,
      });
      // «Двойная» inside «Архив», then its appearance here (05 §5): «Найти
      // или создать» and `Alt+Enter`, as a user places it.
      await select(page, 'Архив');
      await focusCanvas(page);
      await page.keyboard.press('Enter');
      await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '2');
      await createNode(page, 600, 380, 'Двойная');
      await focusCanvas(page);
      await page.keyboard.press('KeyU');
      await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1');
      await expect(page.locator('.layer-row', { hasText: 'Двойная' }).first()).toBeVisible();
      await page.mouse.move(760, 480);
      await page.keyboard.press('Tab');
      await page.keyboard.type('Двойная');
      await page.keyboard.press('Alt+Enter');
      await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
      await select(page, 'Двойная');
      await focusCanvas(page);
      await page.keyboard.press('Shift+Delete');
      const dialog = page.locator('.delete-dialog');
      await expect(dialog.getByRole('button')).toHaveText(
        locale === 'ru-RU'
          ? ['Отмена', 'Убрать только отсюда', 'Удалить везде']
          : ['Cancel', 'Remove from here only', 'Delete everywhere'],
      );
      const tops = await dialog
        .getByRole('button')
        .evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().top)));
      expect(new Set(tops).size, `${locale}: the buttons in one line`).toBe(1);
      expect(await overflowing(page, '.delete-dialog'), `${locale} the dialog must fit`).toEqual(
        [],
      );
      boxes.push({
        dialog: await box(page, '.delete-dialog'),
        actions: await box(page, '.delete-dialog .dialog-actions'),
      });
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({
        path: `${SHOTS}/delete-three-${locale}-dpr${deviceScaleFactor}.png`,
      });
      await context.close();
    }
    const [ru, en] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    for (const part of ['dialog', 'actions'] as const) {
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(en[part][k] - ru[part][k]), `${part} ${k}`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}
