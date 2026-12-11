import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { box, overflowing } from './helpers';

const near = (a: number, b: number, tol = 1) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

async function createWorkspace(page: Page, name: string) {
  await page.locator('.home-new').click();
  const field = page.locator('.dialog .field');
  await field.fill(name);
  await page.locator('.dialog button[type="submit"]').click();
  await expect(page.locator('.workspace')).toBeVisible();
  await page.waitForFunction(() => window.__strataWs?.graph() != null);
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1', {
    timeout: 15_000,
  });
}

/** The canvas middle: a node made there is clicked back at the same point. */
async function canvasMiddle(page: Page) {
  const c = await box(page, '.proto-canvas[data-pane="first"]');
  return { x: Math.round(c.x + c.width / 2), y: Math.round(c.y + c.height / 2) };
}

async function makeNode(page: Page, name: string) {
  const at = await canvasMiddle(page);
  await page.mouse.move(at.x, at.y);
  await page.keyboard.press('Tab');
  await expect(page.locator('.tab-menu')).toBeVisible();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('.tab-menu')).toHaveCount(0);
  await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
  await page.keyboard.press('Escape');
  return at;
}

async function select(page: Page, at: { x: number; y: number }) {
  await page.mouse.click(at.x, at.y);
  await expect(page.locator('.ws-inspector')).toBeVisible();
}

/** The width framing keeps clear on the right: a hidden probe `box` can't measure. */
async function probeWidth(page: Page) {
  return page.locator('.ws-panel-probe').evaluate((el) => el.getBoundingClientRect().width);
}

/** A restart: the home screen, then the one workspace again. */
async function reopen(page: Page) {
  await page.reload();
  await page.locator('.home-open').click();
  await page.waitForFunction(() => window.__strataWs?.graph() != null);
}

async function stored(page: Page, key: string): Promise<unknown> {
  return page.evaluate((k) => {
    const raw = localStorage.getItem('strata.sizes');
    if (!raw) return undefined;
    const sizes = JSON.parse(raw) as Record<string, unknown>;
    return sizes[k];
  }, key);
}

test('the layers edge sizes the panel by the mouse (06 §2.1, B7)', async ({ page }) => {
  await page.goto('/');
  await createWorkspace(page, 'Ресайз');
  const edge = page.locator('.ws-layers .ws-edge');
  await expect(edge).toHaveAttribute('aria-orientation', 'vertical');
  await expect(edge).toHaveAttribute('aria-valuemin', '32');
  const start = await box(page, '.ws-layers');
  const step = start.width / 32;
  const grab = async (dx: number) => {
    const e = await box(page, '.ws-layers .ws-edge');
    const cx = e.x + e.width / 2;
    const cy = e.y + e.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + dx, cy, { steps: 5 });
    await page.mouse.up();
  };
  // 100 px right: wider by 100 in whole ch, and the canvas starts at its edge.
  await grab(100);
  const wide = await box(page, '.ws-layers');
  near(wide.width, start.width + 100, step);
  const now = Number(await edge.getAttribute('aria-valuenow'));
  expect(now).toBeGreaterThan(32);
  const canvas = await box(page, '.proto-canvas[data-pane="first"]');
  near(canvas.x, wide.x + wide.width);
  await expect.poll(() => stored(page, 'layers')).toBe(now);
  // The device keeps it.
  await reopen(page);
  const kept = await box(page, '.ws-layers');
  near(kept.width, wide.width);
  // 400 px left: never narrower than the default, 32 ch.
  await grab(-400);
  const back = await box(page, '.ws-layers');
  near(back.width, start.width);
  expect(Number(await edge.getAttribute('aria-valuenow'))).toBe(32);
  // Double click: the default again, and nothing stored.
  await grab(100);
  await edge.dblclick();
  const reset = await box(page, '.ws-layers');
  near(reset.width, start.width);
  expect(Number(await edge.getAttribute('aria-valuenow'))).toBe(32);
  expect(await stored(page, 'layers')).toBeUndefined();
});

test('the layers edge steps by the arrows and never robs the canvas (06 §2.1, B7)', async ({
  page,
}) => {
  await page.goto('/');
  await createWorkspace(page, 'Клавиши');
  const edge = page.locator('.ws-layers .ws-edge');
  await expect(edge).toHaveAttribute('title', /Nodes/);
  await edge.focus();
  await page.keyboard.press('ArrowRight');
  await expect(edge).toHaveAttribute('aria-valuenow', '33');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(edge).toHaveAttribute('aria-valuenow', '41');
  await page.keyboard.press('ArrowLeft');
  await expect(edge).toHaveAttribute('aria-valuenow', '40');
  await page.keyboard.press('Home');
  await expect(edge).toHaveAttribute('aria-valuenow', '32');
  await page.keyboard.press('End');
  const max = Number(await edge.getAttribute('aria-valuemax'));
  await expect(edge).toHaveAttribute('aria-valuenow', String(max));
  const screen = await box(page, '.workspace');
  const layers = await box(page, '.ws-layers');
  const left = screen.width - layers.width - (await probeWidth(page));
  expect(left).toBeGreaterThanOrEqual(319);
  // At the maximum the arrow outward stays there.
  await page.keyboard.press('ArrowRight');
  await expect(edge).toHaveAttribute('aria-valuenow', String(max));
});

test('the properties panel widens to the left (06 §2.1, B7)', async ({ page }) => {
  await page.goto('/');
  await createWorkspace(page, 'Панель');
  const at = await makeNode(page, 'Узел');
  await select(page, at);
  const edge = page.locator('.ws-inspector .ws-edge');
  await expect(edge).toHaveAttribute('aria-valuemin', '46');
  const start = await box(page, '.ws-inspector');
  const step = start.width / 46;
  const e = await box(page, '.ws-inspector .ws-edge');
  const cx = e.x + e.width / 2;
  const cy = e.y + e.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 100, cy, { steps: 5 });
  await page.mouse.up();
  const wide = await box(page, '.ws-inspector');
  near(wide.width, start.width + 100, step);
  // Framing keeps clear what the panel covers now.
  near(await probeWidth(page), wide.width);
  const now = Number(await edge.getAttribute('aria-valuenow'));
  await edge.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(edge).toHaveAttribute('aria-valuenow', String(now + 1));
  await expect.poll(() => stored(page, 'panel')).toBe(now + 1);
  // Double click: the default, and nothing kept.
  await edge.dblclick();
  await expect(edge).toHaveAttribute('aria-valuenow', '46');
  near((await box(page, '.ws-inspector')).width, start.width);
  expect(await stored(page, 'panel')).toBeUndefined();
  // A step wider and a restart: the device keeps it; the probe has the panel's width with
  // nothing selected.
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => stored(page, 'panel')).toBe(47);
  await reopen(page);
  near(await probeWidth(page), start.width + step);
});

for (const dpr of [1, 2]) {
  test.describe(`DPR ${dpr}`, () => {
    test.use({ deviceScaleFactor: dpr });
    test('both edges line up with their panels on the pixel grid (07 §8.2, B7)', async ({
      page,
    }) => {
      await page.goto('/');
      await createWorkspace(page, 'Выравнивание');
      const at = await makeNode(page, 'Узел');
      await select(page, at);
      const e = await box(page, '.ws-layers .ws-edge');
      await page.mouse.move(e.x + e.width / 2, e.y + e.height / 2);
      await page.mouse.down();
      await page.mouse.move(e.x + e.width / 2 + 100, e.y + e.height / 2, { steps: 5 });
      await page.mouse.up();
      const pe = await box(page, '.ws-inspector .ws-edge');
      await page.mouse.move(pe.x + pe.width / 2, pe.y + pe.height / 2);
      await page.mouse.down();
      await page.mouse.move(pe.x + pe.width / 2 - 100, pe.y + pe.height / 2, { steps: 5 });
      await page.mouse.up();
      // «Ноды»
      const panel = await box(page, '.ws-layers');
      const le = await box(page, '.ws-layers .ws-edge');
      near(le.y, panel.y, 0.5);
      near(le.y + le.height, panel.y + panel.height, 0.5);
      near(le.x + le.width / 2, panel.x + panel.width, 0.5);
      const right = (panel.x + panel.width) * dpr;
      expect(Math.abs(right - Math.round(right))).toBeLessThanOrEqual(0.01);
      // The properties panel.
      const props = await box(page, '.ws-inspector');
      const ie = await box(page, '.ws-inspector .ws-edge');
      near(ie.y, props.y, 0.5);
      near(ie.y + ie.height, props.y + props.height, 0.5);
      near(ie.x + ie.width / 2, props.x, 0.5);
      const left = props.x * dpr;
      expect(Math.abs(left - Math.round(left))).toBeLessThanOrEqual(0.01);
      expect(await overflowing(page, '.ws-layers')).toEqual([]);
      expect(await overflowing(page, '.ws-inspector')).toEqual([]);
    });
  });
}

test('the palette grips add whole pitches of cells (07 §8.2, B11)', async ({ page }) => {
  await page.goto('/');
  await createWorkspace(page, 'Палитра');
  const at = await makeNode(page, 'Узел');
  await select(page, at);
  // It opens at the cursor and grows right and down within the canvas one sees.
  const canvas = await box(page, '.proto-canvas[data-pane="first"]');
  await page.mouse.move(canvas.x + 24, canvas.y + 24);
  await page.keyboard.press('z');
  const palette = page.locator('.icon-palette');
  await expect(palette).toBeVisible();
  const grid = () =>
    palette.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        cols: Number(s.getPropertyValue('--icon-cols')),
        rows: Number(s.getPropertyValue('--icon-rows')),
      };
    });
  const pitch = await page.evaluate(() => {
    const cell = document.querySelector('.icon-cell');
    const cells = document.querySelector('.icon-cells');
    if (!cell || !cells) return null;
    const gap = Number.parseFloat(getComputedStyle(cells).columnGap) || 0;
    return cell.getBoundingClientRect().width + gap;
  });
  expect(pitch).not.toBeNull();
  expect(pitch as number).toBeGreaterThan(0);
  expect(await grid()).toEqual({ cols: 8, rows: 5 });
  const start = await box(page, '.icon-palette');

  const se = await box(page, '.icon-palette .window-grip[data-edge="se"]');
  const cx = se.x + se.width / 2;
  const cy = se.y + se.height / 2;
  const p = pitch as number;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 3 * p, cy + 2 * p, { steps: 5 });
  await page.mouse.up();
  expect(await grid()).toEqual({ cols: 11, rows: 7 });
  const wide = await box(page, '.icon-palette');

  near(wide.width, start.width + 3 * p);
  near(wide.height, start.height + 2 * p);
  // The arrows walk the grid as it is now: down is the cell under, 11 cells on.
  await page.locator('.icon-palette input').first().focus();
  const current = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.icon-cell')].findIndex((c) =>
        c.classList.contains('is-current'),
      ),
    );
  const was = await current();
  const a = await box(page, '.icon-cell.is-current');
  await page.keyboard.press('ArrowDown');
  await expect.poll(current).toBe(was + 11);
  const b = await box(page, '.icon-cell.is-current');
  near(b.x, a.x);
  near(b.y, a.y + p);
  // Kept while closed and reopened.
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await page.keyboard.press('z');
  await expect(palette).toBeVisible();
  expect(await grid()).toEqual({ cols: 11, rows: 7 });
  expect(await stored(page, 'palette')).toBeTruthy();
  // Down past the least: the default, and nothing stored.
  const se2 = await box(page, '.icon-palette .window-grip[data-edge="se"]');
  const cx2 = se2.x + se2.width / 2;
  const cy2 = se2.y + se2.height / 2;
  await page.mouse.move(cx2, cy2);
  await page.mouse.down();
  await page.mouse.move(cx2 - 600, cy2 - 600, { steps: 5 });
  await page.mouse.up();
  expect(await grid()).toEqual({ cols: 8, rows: 5 });
  expect(await stored(page, 'palette')).toBeUndefined();
});

test.describe('ru-RU', () => {
  test.use({ locale: 'ru-RU' });
  test('the layers edge names the panel in the locale (06 §2.1, B7)', async ({ page }) => {
    await page.goto('/');
    await createWorkspace(page, 'Ноды');
    await expect(page.locator('.ws-layers .ws-edge')).toHaveAttribute('title', /Нод/);
  });
});

test('two canvases share what the panels leave (ADR-0015, 06 §2.1, B7)', async ({ page }) => {
  await page.goto('/');
  await createWorkspace(page, 'Два холста');
  await page.evaluate(() => window.__strataWs?.view.canvas.focus());
  await page.keyboard.press('Control+Backslash');
  await expect(page.locator('.workspace')).toHaveAttribute('data-active', 'second');
  const before = await box(page, '.proto-canvas[data-pane="first"]');
  const layersBefore = await box(page, '.ws-layers');
  // «Ноды» steps wider with the keyboard alone.
  const edge = page.locator('.ws-layers .ws-edge');
  await edge.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(edge).toHaveAttribute('aria-valuenow', '48');
  const layers = await box(page, '.ws-layers');
  const screen = await box(page, '.workspace');
  const first = await box(page, '.proto-canvas[data-pane="first"]');
  const second = await box(page, '.proto-canvas[data-pane="second"]');
  // The first canvas starts at the panel edge and moved by its growth.
  near(first.x, layers.x + layers.width);
  near(first.x - before.x, layers.width - layersBefore.width);
  // Both halves share what is left, up to the screen's right edge.
  near(second.x + second.width, screen.x + screen.width);
  near(first.width, second.width);
  // The second canvas is still the active one.
  await expect(page.locator('.workspace')).toHaveAttribute('data-active', 'second');
});
