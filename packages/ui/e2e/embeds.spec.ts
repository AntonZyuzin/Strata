import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { vsynthVault } from '../../editor/src/vsynth-vault';
import { expect, test } from './fixtures';
import { box, overflowing } from './helpers';

// Milestone A3 (spec «assets inside a note's text»): an embed of a picture —
// `![[x.png]]`, `![[x.png|300]]` — is drawn as an image under its line, a ghost
// embed keeps its text, a double click opens the asset viewer, and a dropped or
// pasted PNG becomes an asset node with a wire and an embed in the text.

interface Hook {
  graph(): {
    nodes: Map<string, { id: string; name: string; kind: string; attrs: { mime?: string } }>;
    edges(): [string, string][];
  } | null;
  view: {
    canvas: HTMLElement;
    nodeAt(id: string): { x: number; y: number } | null;
    camera: { toScreen(x: number, y: number): { x: number; y: number } };
  };
  settled(): Promise<void>;
}

/** The vault on disk, as a folder picker gives it: `…/V-synth/…`. */
function vaultDir(): string {
  const root = join(mkdtempSync(join(tmpdir(), 'strata-vsynth-')), 'V-synth');
  for (const f of vsynthVault()) {
    const path = join(root, f.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, f.bytes);
  }
  return root;
}

/** In-page access to the workspace, from the tests' side. */
const hook = (page: Page) => ({
  async graph() {
    return page.evaluate(() => {
      const g = (window as unknown as { __strataWs?: Hook }).__strataWs?.graph();
      if (!g) return null;
      return {
        nodes: [...g.nodes.values()].map((n) => ({
          id: n.id,
          name: n.name,
          kind: n.kind,
          mime: n.attrs?.mime,
        })),
        edges: g.edges(),
      };
    });
  },
  async settled() {
    await page.evaluate(() => (window as unknown as { __strataWs?: Hook }).__strataWs?.settled());
  },
});

/** Imports V-synth from the home screen and closes its report. */
async function importVault(page: Page) {
  await page.goto('/?plain');
  await expect(page.locator('.home-vault')).toBeVisible();
  await page.locator('.home-vault-input').setInputFiles(vaultDir());
  await expect(page.locator('.import-report')).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(
    () => (window as unknown as { __strataWs?: Hook }).__strataWs?.graph() != null,
  );
  await page.locator('.import-report .window-close').click();
  await expect(page.locator('.import-report')).toHaveCount(0);
}

async function graphNow(page: Page) {
  const g = await hook(page).graph();
  const nameOf = new Map((g?.nodes ?? []).map((n) => [n.id, n.name]));
  return {
    names: (g?.nodes ?? []).map((n) => n.name).sort(),
    edges: (g?.edges ?? []).map(([a, b]) => `${nameOf.get(a) ?? a}→${nameOf.get(b) ?? b}`).sort(),
  };
}

async function idOf(page: Page, name: string): Promise<string | null> {
  return page.evaluate((name) => {
    const g = (window as unknown as { __strataWs?: Hook }).__strataWs?.graph();
    return [...(g?.nodes.values() ?? [])].find((n) => n.name === name)?.id ?? null;
  }, name);
}

/** The client point of the node's bubble. */
async function at(page: Page, name: string) {
  const id = await idOf(page, name);
  const p = await page.evaluate((id) => {
    const ws = (window as unknown as { __strataWs?: Hook }).__strataWs;
    if (!id || !ws) return null;
    const where = ws.view.nodeAt(id);
    if (!where) return null;
    // The canvas starts right of «Ноды»: its points, then the page's.
    const s = ws.view.camera.toScreen(where.x, where.y);
    const r = ws.view.canvas.getBoundingClientRect();
    return { x: r.left + s.x, y: r.top + s.y };
  }, id);
  if (!p) throw new Error(`${name} is not on the canvas`);
  return p;
}

async function select(page: Page, name: string) {
  const p = await at(page, name);
  await page.mouse.click(p.x, p.y);
  await expect(page.locator('.ws-inspector .ins-title-name')).toHaveText(name);
}

async function openNote(page: Page, name: string) {
  await select(page, name);
  await page.evaluate(() =>
    (window as unknown as { __strataWs?: Hook }).__strataWs?.view.canvas.focus(),
  );
  await page.keyboard.press('Enter');
  await expect(page.locator('.note-window .cm-content')).toBeVisible();
}

async function settled(page: Page) {
  await hook(page).settled();
}

/** A PNG file onto `selector`: a drop, or a paste of the clipboard. */
async function pngIn(page: Page, selector: string, how: 'drop' | 'paste', name: string) {
  await page.evaluate(
    async ({ selector, how, name }) => {
      const el = document.querySelector(selector) as HTMLElement;
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 120;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      ctx.fillStyle = '#b6f36b';
      ctx.fillRect(0, 0, 160, 120);
      const blob = await new Promise<Blob>((res, rej) =>
        canvas.toBlob((b) => (b ? res(b) : rej(new Error('no blob'))), 'image/png'),
      );
      const file = new File([blob], name, { type: 'image/png' });
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      const r = el.getBoundingClientRect();
      const clientX = r.left + 40;
      const clientY = r.bottom - 10;
      const event =
        how === 'drop'
          ? new DragEvent('drop', {
              dataTransfer,
              clientX,
              clientY,
              bubbles: true,
              cancelable: true,
            })
          : new ClipboardEvent('paste', {
              clipboardData: dataTransfer,
              bubbles: true,
              cancelable: true,
            });
      el.dispatchEvent(event);
    },
    { selector, how, name },
  );
}

const noteText = (page: Page) => page.locator('.note-window .cm-content').innerText();

test.use({ locale: 'ru-RU' });

test('V-synth’s picture shows in the panel and in the note window', async ({ page }) => {
  test.setTimeout(90_000);
  await importVault(page);
  await select(page, 'Входящие');
  const inPanel = page.locator('.ins-description .cm-st-embed-image img');
  await expect(inPanel).toBeVisible();
  await expect
    .poll(async () => inPanel.first().evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await openNote(page, 'Входящие');
  // The panel's text editor is gone while the note's window is open.
  await expect(page.locator('.ins-description')).toHaveCount(0);
  const inWindow = page.locator('.note-window .cm-st-embed-image img');
  await expect(inWindow).toBeVisible();
  await expect
    .poll(async () => inWindow.first().evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  // Off the cursor the embed's source is hidden: the picture speaks for it.
  await expect(inWindow.first()).toHaveAttribute('alt', 'схема.png');
});

test('|300 gives the width, a ghost stays text, a double click opens the viewer', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await importVault(page);
  await openNote(page, 'Входящие');
  const content = page.locator('.note-window .cm-content');
  await content.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('![[схема.png|300]]');
  await page.keyboard.press('Enter');
  await page.keyboard.type('![[Нет такого.png]]');
  await page.keyboard.press('Enter');
  await page.keyboard.type('конец');
  await settled(page);
  expect(await noteText(page)).toContain('конец');
  const images = page.locator('.note-window .cm-st-embed-image img');
  await expect(images).toHaveCount(2);
  const width = async () => (await images.nth(1).boundingBox())?.width ?? 0;
  await expect.poll(width).toBeGreaterThan(0);
  expect(Math.abs((await width()) - 300)).toBeLessThanOrEqual(1);
  await expect(page.locator('.note-window .cm-st-embed-ghost')).toContainText('Нет такого.png');
  await page.locator('.note-window .cm-st-embed-image').first().dblclick();
  const viewer = page.locator('.asset-window');
  await expect(viewer).toBeVisible();
  await expect(viewer).toHaveAttribute('data-type', 'image');
  await expect(viewer.locator('h2')).toHaveText('схема.png');
});

test('a dropped PNG gets an asset and a wire beside the note; undo takes text and wire', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await importVault(page);
  await openNote(page, 'Входящие');
  await pngIn(page, '.note-window .cm-content', 'drop', 'Скетч.png');
  await expect
    .poll(async () => (await graphNow(page)).names)
    .toEqual(expect.arrayContaining(['Скетч.png']));
  const node = (await hook(page).graph())?.nodes.find((n) => n.name === 'Скетч.png');
  expect(node?.mime).toBe('image/png');
  await expect
    .poll(async () => (await graphNow(page)).edges)
    .toEqual(expect.arrayContaining(['Входящие→Скетч.png']));
  const drawn = page.locator('.note-window .cm-st-embed-image img[alt="Скетч.png"]');
  await expect(drawn).toBeVisible();
  expect(await drawn.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(160);
  await page.locator('.note-window .cm-content').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(drawn).toHaveCount(0);
  await expect
    .poll(async () => (await graphNow(page)).edges)
    .not.toEqual(expect.arrayContaining(['Входящие→Скетч.png']));
  // The asset itself stays.
  await expect
    .poll(async () => (await graphNow(page)).names)
    .toEqual(expect.arrayContaining(['Скетч.png']));
});

test('the pictures of one file share one object URL, its file read once', async ({ page }) => {
  test.setTimeout(90_000);
  await importVault(page);
  await openNote(page, 'Входящие');
  await page.locator('.note-window .cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  // Two embeds of a picture the workspace lacks yet: ghosts, no file asked for.
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('Enter');
    await page.keyboard.type('![[Скетч.png]]');
  }
  await page.keyboard.press('Enter');
  await settled(page);
  await expect(page.locator('.note-window .cm-st-embed-ghost')).toHaveCount(2);
  // The file dropped in: its embeds turn pictures together and ask for its URL at once.
  await pngIn(page, '.note-window .cm-content', 'drop', 'Скетч.png');
  const pictures = page.locator('.note-window .cm-st-embed-image img[alt="Скетч.png"]');
  await expect(pictures).toHaveCount(3);
  await expect
    .poll(() =>
      pictures.evaluateAll(
        (els) => els.filter((e) => (e as HTMLImageElement).naturalWidth > 0).length,
      ),
    )
    .toBe(3);
  const urls = await pictures.evaluateAll((els) => els.map((e) => (e as HTMLImageElement).src));
  expect(new Set(urls).size).toBe(1);
});

test('a picture pasted from the clipboard gets Obsidian’s name', async ({ page }) => {
  test.setTimeout(90_000);
  await importVault(page);
  await openNote(page, 'Входящие');
  await pngIn(page, '.note-window .cm-content', 'paste', 'image.png');
  const pastedName = async () =>
    (await graphNow(page)).names.filter((n) => /^Pasted image \d{14}\.png$/.test(n));
  await expect.poll(pastedName).not.toEqual([]);
  const pasted = (await pastedName())[0];
  await expect(page.locator(`.note-window .cm-st-embed-image img[alt="${pasted}"]`)).toBeVisible();
});

for (const locale of ['ru-RU', 'en-US']) {
  test.describe(`shots in ${locale}`, () => {
    for (const dpr of [1, 2]) {
      test.describe(`dpr ${dpr}`, () => {
        test.use({ locale, deviceScaleFactor: dpr });

        test(`the note window with a picture, ${locale} @${dpr}x`, async ({ page }) => {
          test.setTimeout(90_000);
          await importVault(page);
          await openNote(page, 'Входящие');
          // V-synth's own picture is 1 × 1: a real one for the shot.
          await pngIn(page, '.note-window .cm-content', 'drop', 'Скетч.png');
          const sel = '.note-window .cm-st-embed-image img[alt="Скетч.png"]';
          await expect
            .poll(() => page.locator(sel).evaluate((el) => (el as HTMLImageElement).naturalWidth))
            .toBe(160);
          // The window again: the picture's size is known, its box has its height before the bytes
          // come.
          await page.keyboard.press('Escape');
          await expect(page.locator('.note-window')).toHaveCount(0);
          await openNote(page, 'Входящие');
          await expect(page.locator(sel)).toHaveAttribute('height', '120');
          const first = await box(page, sel);
          await page.waitForTimeout(300);
          const again = await box(page, sel);
          // No jump: the picture keeps its place and its height.
          expect(Math.abs(again.y - first.y)).toBeLessThanOrEqual(1);
          expect(Math.abs(again.height - first.height)).toBeLessThanOrEqual(1);
          expect(first.height).toBeGreaterThan(100);
          expect(await overflowing(page, '.note-window')).toEqual([]);
          await page
            .locator('.note-window')
            .screenshot({ path: `test-results/embeds/note-${locale}-dpr${dpr}.png` });
        });
      });
    }
  });
}
