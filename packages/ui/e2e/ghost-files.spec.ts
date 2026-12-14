import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FileChooser, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { box, LAYOUTS, overflowing } from './helpers';

// 13 §2.5, 06 §14 (A3-5): a ghost named like a file — `![[scan.png]]` with
// no such file — is a file to pick, not a note to write. A click opens the
// system's picker, and the file picked becomes the asset in the ghost's
// place, one step of undo; a cancelled pick changes nothing. The import
// report offers the same as «Выбрать файл…» (13 §3.6).

/** A picture of one pixel: what a test picks for `scan.png`. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const SHOTS = '/tmp/claude-501/shots/small-ui';

interface Hook {
  view: {
    canvas: HTMLCanvasElement;
    nodeAt(id: string): { x: number; y: number } | null;
    camera: { toScreen(x: number, y: number): { x: number; y: number } };
  };
  graph(): {
    nodes: Map<
      string,
      {
        id: string;
        name: string;
        kind: string;
        ghostOf: string | null;
        attrs: { asset?: string; mime?: string };
      }
    >;
    edges(): [string, string][];
  } | null;
  settled(): Promise<void>;
  core: {
    tree(): Promise<{ id: string; name: string; kind: string }[]>;
    node(id: string): Promise<{ kind: string; asset?: string | null; mime?: string | null }>;
    journal(): Promise<{ entries: unknown[] }>;
  };
}

const ghosts = (page: Page) =>
  page.evaluate(() =>
    [...((window as unknown as { __strataWs?: Hook }).__strataWs?.graph()?.nodes.values() ?? [])]
      .filter((n) => n.ghostOf)
      .map((n) => n.name)
      .sort(),
  );

/** The canvas's wires by the names of their ends. */
const edges = (page: Page) =>
  page.evaluate(() => {
    const g = (window as unknown as { __strataWs?: Hook }).__strataWs?.graph();
    const name = (id: string) => g?.nodes.get(id)?.name ?? id;
    return (g?.edges() ?? []).map(([a, b]) => `${name(a)}→${name(b)}`).sort();
  });

const settled = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strataWs?: Hook }).__strataWs?.settled());

const focusCanvas = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strataWs?: Hook }).__strataWs?.view.canvas.focus());

/** What the core's journal holds, to see that a step did or did not come. */
const journal = (page: Page) =>
  page.evaluate(async () =>
    JSON.stringify(
      (await (window as unknown as { __strataWs: Hook }).__strataWs.core.journal()).entries,
    ),
  );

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

/** The node named `name` on the canvas: its kind and file. */
const nodeNamed = (page: Page, name: string) =>
  page.evaluate((name) => {
    const g = (window as unknown as { __strataWs?: Hook }).__strataWs?.graph();
    const n = [...(g?.nodes.values() ?? [])].find((x) => x.name === name && !x.ghostOf);
    return n ? { id: n.id, kind: n.kind, asset: n.attrs.asset, mime: n.attrs.mime } : null;
  }, name);

/** What the core holds of node `id`: its kind and file. */
const coreNode = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const d = await (window as unknown as { __strataWs: Hook }).__strataWs.core.node(id);
    return { kind: d.kind, asset: d.asset ?? null, mime: d.mime ?? null };
  }, id);

/** The live nodes of the core named `name`. */
const coreNamed = (page: Page, name: string) =>
  page.evaluate(
    async (name) =>
      (await (window as unknown as { __strataWs: Hook }).__strataWs.core.tree()).filter(
        (n) => n.name === name,
      ).length,
    name,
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

/** A note named `name` at (x, y), with `text` written in its window. */
async function noteWith(page: Page, x: number, y: number, name: string, text: string) {
  await page.mouse.move(x, y);
  await focusCanvas(page);
  await page.keyboard.press('Tab');
  await expect(page.locator('.tab-menu')).toBeVisible();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
  await settled(page);
  const p = await at(page, name);
  await page.mouse.click(p.x, p.y);
  await page.keyboard.press('Enter');
  const editor = page.locator('.note-window .cm-content');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type(text, { delay: 30 });
  await page.locator('.note-window .window-close').click();
  await expect(page.locator('.note-window')).toHaveCount(0);
}

test.describe('a ghost named like a file (13 §2.5, 06 §14)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, locale: 'ru-RU' });

  test('a click picks the file: its asset in the ghost’s place, one step of undo; a cancelled pick changes nothing', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await createWorkspace(page, 'Файлы');
    await noteWith(page, 520, 360, 'Дневник', 'Скан: ![[scan.png]]');
    await expect.poll(() => ghosts(page)).toEqual(['scan.png']);
    expect(await edges(page)).toEqual(['Дневник→scan.png']);
    const before = await journal(page);
    // One listener for the whole test: the pickers stay intercepted.
    const choosers: FileChooser[] = [];
    page.on('filechooser', (fc) => {
      choosers.push(fc);
    });
    const chosen = async (n: number) => {
      await expect.poll(() => choosers.length).toBe(n);
      return choosers[n - 1] as FileChooser;
    };

    // Cancelled: the ghost stays, no step, no toast.
    let g = await at(page, 'scan.png');
    await page.mouse.click(g.x, g.y);
    let fc = await chosen(1);
    expect(fc.isMultiple()).toBe(false);
    expect(await fc.element().getAttribute('accept')).toBe('.png,image/png');
    await fc.setFiles([]);
    await settled(page);
    expect(await ghosts(page)).toEqual(['scan.png']);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    expect(await journal(page)).toBe(before);
    await expect(page.locator('.toast')).toHaveCount(0);

    // Picked: the asset of that name where the ghost stood, its wire the note's.
    g = await at(page, 'scan.png');
    await page.mouse.click(g.x, g.y);
    fc = await chosen(2);
    await fc.setFiles({ name: 'scan.png', mimeType: 'image/png', buffer: PNG });
    await expect.poll(() => ghosts(page)).toEqual([]);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
    await settled(page);
    const asset = await nodeNamed(page, 'scan.png');
    expect(asset).toMatchObject({ kind: 'asset', mime: 'image/png' });
    expect(asset?.asset).toMatch(/^[0-9a-f]{64}$/);
    expect(await coreNode(page, asset?.id ?? '')).toEqual({
      kind: 'asset',
      asset: asset?.asset,
      mime: 'image/png',
    });
    await expect.poll(() => edges(page)).toEqual(['Дневник→scan.png']);
    await expect(page.locator('.toast')).toHaveCount(0);
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/ghost-file-picked.png` });

    // One undo: the ghost again, no asset.
    await focusCanvas(page);
    await page.keyboard.press('Control+z');
    await expect.poll(() => ghosts(page)).toEqual(['scan.png']);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    await settled(page);
    expect(await coreNamed(page, 'scan.png')).toBe(0);
    await expect.poll(() => ghosts(page)).toEqual(['scan.png']);
  });

  test('a note’s ghost still makes the note; Shift+click on a file’s ghost asks the kind', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await createWorkspace(page, 'Призраки файлов');
    await noteWith(page, 520, 360, 'Дневник', 'Скан ![[scan.png]] и [[Идея]]');
    await expect.poll(() => ghosts(page)).toEqual(['scan.png', 'Идея']);
    let pickers = 0;
    page.on('filechooser', () => {
      pickers++;
    });

    // Shift+click: the Tab menu with the kinds for its name, no picker.
    const s = await at(page, 'scan.png');
    await page.keyboard.down('Shift');
    await page.mouse.click(s.x, s.y);
    await page.keyboard.up('Shift');
    await expect(page.locator('.tab-menu-row')).toHaveCount(7);
    await expect(page.locator('.tab-menu-row').first()).toContainText('scan.png');
    await page.keyboard.press('Escape');
    await expect(page.locator('.tab-menu')).toHaveCount(0);

    // A name with no file's extension: the note, as before.
    const q = await at(page, 'Идея');
    await page.mouse.click(q.x, q.y);
    await expect.poll(() => ghosts(page)).toEqual(['scan.png']);
    await settled(page);
    expect((await nodeNamed(page, 'Идея'))?.kind).toBe('note');
    expect(pickers).toBe(0);
  });
});

test.describe('a file’s ghost in «Найти или создать» (13 §2.5, 09 §3.1)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, locale: 'ru-RU' });

  test('its row picks the file, as a click on the ghost does: no note «scan.png»', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await createWorkspace(page, 'Меню файлов');
    await noteWith(page, 520, 360, 'Дневник', 'Скан: ![[scan.png]]');
    await expect.poll(() => ghosts(page)).toEqual(['scan.png']);
    const before = await journal(page);
    const choosers: FileChooser[] = [];
    page.on('filechooser', (fc) => {
      choosers.push(fc);
    });
    /** «Найти или создать» at an empty spot, the ghost's row chosen by the mouse. */
    const chooseGhost = async () => {
      await page.mouse.move(900, 600);
      await focusCanvas(page);
      await page.keyboard.press('Tab');
      await expect(page.locator('.tab-menu')).toBeVisible();
      await page.keyboard.type('scan');
      await page.locator('.tab-menu-row', { hasText: 'scan.png' }).click();
      await expect(page.locator('.tab-menu')).toHaveCount(0);
    };

    // Cancelled: nothing changes.
    await chooseGhost();
    await expect.poll(() => choosers.length).toBe(1);
    expect(await (choosers[0] as FileChooser).element().getAttribute('accept')).toBe(
      '.png,image/png',
    );
    await (choosers[0] as FileChooser).setFiles([]);
    await settled(page);
    expect(await ghosts(page)).toEqual(['scan.png']);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
    expect(await journal(page)).toBe(before);

    // Picked: the asset in the ghost's place, not a note.
    await chooseGhost();
    await expect.poll(() => choosers.length).toBe(2);
    await (choosers[1] as FileChooser).setFiles({
      name: 'scan.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await expect.poll(() => ghosts(page)).toEqual([]);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '2');
    await settled(page);
    expect(await nodeNamed(page, 'scan.png')).toMatchObject({ kind: 'asset', mime: 'image/png' });
    await expect.poll(() => edges(page)).toEqual(['Дневник→scan.png']);
    await expect(page.locator('.toast')).toHaveCount(0);

    // One undo: the ghost again.
    await focusCanvas(page);
    await page.keyboard.press('Control+z');
    await expect.poll(() => ghosts(page)).toEqual(['scan.png']);
    await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
  });
});

/** A vault whose note embeds a file it lacks and links a note it lacks. */
function filesVault(): string {
  const root = join(mkdtempSync(join(tmpdir(), 'strata-ghost-files-')), 'Files');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'Note.md'), 'Scan: ![[scan.png]], then [[Missing]].\n');
  return root;
}

async function importFiles(page: Page) {
  await page.goto('/?plain');
  await expect(page.locator('.home-vault')).toBeVisible();
  await page.locator('.home-vault-input').setInputFiles(filesVault());
  await expect(page.locator('.import-report')).toBeVisible({ timeout: 60_000 });
}

const line = (page: Page, text: string) =>
  page.locator('.import-report .import-line', { hasText: text });

test.describe('the import report’s file (13 §3.6)', () => {
  test.use({ locale: 'ru-RU' });

  test('«Выбрать файл…» makes the asset of the file picked where its ghost stood', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await importFiles(page);
    await expect(line(page, '[[Missing]]').locator('.import-act')).toHaveText('Создать');
    const pick = line(page, '[[scan.png]]').getByRole('button', { name: 'Выбрать файл…' });
    await expect(pick).toHaveAttribute(
      'title',
      'Выбрать файл для «scan.png»: он станет ассетом на месте призрака',
    );
    const chooser = page.waitForEvent('filechooser');
    await pick.click();
    const fc = await chooser;
    expect(await fc.element().getAttribute('accept')).toBe('.png,image/png');
    await fc.setFiles({ name: 'scan.png', mimeType: 'image/png', buffer: PNG });
    await expect(line(page, '[[scan.png]]').locator('.import-fixed')).toBeVisible();
    await expect(line(page, '[[Missing]]').locator('.import-act')).toHaveText('Создать');
    await expect.poll(() => ghosts(page)).toEqual(['Missing']);
    await settled(page);
    const asset = await nodeNamed(page, 'scan.png');
    expect(asset).toMatchObject({ kind: 'asset', mime: 'image/png' });
    await expect.poll(() => edges(page)).toContain('Note→scan.png');
  });
});

test.describe('a fix the core refuses (13 §3.6)', () => {
  test.use({ locale: 'ru-RU' });

  test('«Выбрать файл…» refused: the toast says so, the line stays unfixed, nothing is left unhandled', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => {
      errors.push(e.message);
    });
    await importFiles(page);
    // The canvas is up, and with it the e2e hook.
    await page.waitForFunction(
      () =>
        (window as unknown as { __strataWs?: { core?: unknown } }).__strataWs?.core !== undefined,
    );
    // The store refuses the file's bytes.
    await page.evaluate(() => {
      const core = (window as unknown as { __strataWs: { core: Record<string, unknown> } })
        .__strataWs.core;
      core.putAsset = () => Promise.reject(new Error('no room for the file'));
    });
    const pick = line(page, '[[scan.png]]').getByRole('button', { name: 'Выбрать файл…' });
    const chooser = page.waitForEvent('filechooser');
    await pick.click();
    await (await chooser).setFiles({ name: 'scan.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.locator('.toast', { hasText: 'Ядро не приняло шаг' })).toContainText(
      'no room for the file',
    );
    await expect(pick).toBeVisible();
    await expect(line(page, '[[scan.png]]').locator('.import-fixed')).toHaveCount(0);
    expect(await ghosts(page)).toContain('scan.png');
    expect(errors).toEqual([]);
  });
});

for (const { viewport, deviceScaleFactor } of LAYOUTS.filter(
  (l) => l.viewport.width === 1280 && (l.deviceScaleFactor === 1 || l.deviceScaleFactor === 2),
)) {
  test(`the report’s «Выбрать файл…» keeps its size in RU and EN @${deviceScaleFactor}x`, async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const boxes = [];
    for (const locale of ['ru-RU', 'en-US']) {
      const context = await browser.newContext({ viewport, deviceScaleFactor, locale });
      const page = await context.newPage();
      await importFiles(page);
      await expect(page.locator('.import-report .import-act')).toHaveCount(2);
      await expect(line(page, '[[scan.png]]').locator('.import-act')).toHaveText(
        locale === 'ru-RU' ? 'Выбрать файл…' : 'Choose a file…',
      );
      boxes.push(await box(page, '.import-report'));
      expect(await overflowing(page, '.import-report'), `${locale} text must fit`).toEqual([]);
      // The file's line whole beside its wider fix, in either language.
      const text = line(page, '[[scan.png]]').locator('.import-text');
      expect(
        await text.evaluate((el) => el.scrollWidth <= el.clientWidth),
        `${locale}: «${await text.textContent()}» whole`,
      ).toBe(true);
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({
        path: `${SHOTS}/import-pick-${locale}-dpr${deviceScaleFactor}.png`,
      });
      await context.close();
    }
    const [ru, en] = boxes;
    for (const k of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs((en?.[k] ?? 0) - (ru?.[k] ?? 0)), `report ${k}`).toBeLessThanOrEqual(0.5);
    }
  });
}
