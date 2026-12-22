import type { Page } from '@playwright/test';
import { newId } from '@strata/backend';
import { expect } from './fixtures';
import { box, LAYOUTS, overflowing } from './helpers';
import { browserOf, join, PASSWORD, type Person, type TestServer, test } from './server';

// The networked workspace (11, ADR-0018), people at browsers of their own
// against a real `strata serve`: the way from the first start to a board
// shared, edits that meet, a link's guest, a line that breaks.

/** The open board's scene (`BoardScreen.tsx`). */
interface Hooked {
  __strataBoard?: { elements(): { type: string; text?: string }[] };
}

const texts = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as Hooked).__strataBoard?.elements() ?? [])
      .map((e) => e.text ?? '')
      .filter(Boolean)
      .sort(),
  );

async function boardShown(page: Page) {
  await page.locator('.board-stage .excalidraw canvas').first().waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => (window as unknown as Hooked).__strataBoard !== undefined);
}

/** A text on the open board, typed by hand; the tool is «Выбор» after it. */
async function write(page: Page, x: number, y: number, text: string) {
  const b = await box(page, '.board-stage');
  await page.locator('.board-window').focus();
  await page.keyboard.press('KeyT');
  await page.mouse.click(b.x + x, b.y + y);
  await page.locator('.excalidraw-wysiwyg').waitFor();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await expect.poll(() => texts(page)).toContain(text);
  await page.keyboard.press('Escape');
}

/** A new board by the home's button, in a new workspace of its own. */
async function newBoard(who: Person, server: TestServer, name: string) {
  await who.page.goto(server.url);
  await who.page.getByRole('button', { name: /^(Новая доска|New board)$/ }).click();
  const dialog = who.page.getByRole('dialog');
  await dialog.locator('input.field').first().fill(name);
  await dialog.locator('button[type="submit"]').click();
  await boardShown(who.page);
  return placeIn(who.page);
}

function placeIn(page: Page) {
  const at = /\/w\/([^/]+)\/n\/([^/#]+)/.exec(page.url());
  if (!at) throw new Error(page.url());
  return { space: at[1] as string, board: at[2] as string };
}

/** What the server says to a call of this page's person, past the interface. */
const call = (page: Page, ws: string, req: unknown) =>
  page.evaluate(
    ({ ws, req }) =>
      new Promise<unknown>((done, fail) => {
        const s = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/sync`);
        s.onerror = () => fail(new Error('no line'));
        s.onopen = () => s.send(JSON.stringify({ t: 'hello', client: 'e2e-by-hand' }));
        s.onmessage = (e) => {
          const m = JSON.parse(String(e.data)) as { t: string; res?: unknown };
          if (m.t === 'welcome') s.send(JSON.stringify({ t: 'open', ws }));
          else if (m.t === 'opened') s.send(JSON.stringify({ t: 'call', n: 1, ws, req }));
          else if (m.t === 'answer') {
            s.close();
            done(m.res);
          }
        };
      }),
    { ws, req },
  );

/** A board made past the interface, without its scene on the screen; its id is the test's own. */
async function plainBoard(who: Person, server: TestServer, name: string) {
  const { id: space } = await who.ask<{ id: string }>('POST', '/spaces', { name: 'Дело' });
  await who.page.goto(`${server.url}/healthz`);
  const { root } = (await call(who.page, space, { call: 'workspace' })) as { root: string };
  const id = newId();
  const node = { op: 'createNode', id, kind: 'board', name, net: root, x: 0, y: 0 };
  await call(who.page, space, { call: 'apply', ops: [node], label: { key: 'create' } });
  return { space, board: id };
}

/** The names on the open workspace's canvas. */
const names = (page: Page) =>
  page.evaluate(() => [...(window.__strataWs?.graph()?.nodes.values() ?? [])].map((n) => n.name));

async function spaceShown(page: Page) {
  await page.waitForFunction(() => window.__strataWs?.graph() != null);
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1', { timeout: 15_000 });
}

/** A folder from the search window `Tab` opens, at a part of the canvas. */
async function folder(page: Page, fx: number, fy: number, name: string) {
  const c = await box(page, '.proto-canvas');
  await page.mouse.move(c.x + c.width * fx, c.y + c.height * fy);
  await page.keyboard.press('Tab');
  await expect(page.locator('.tab-menu')).toBeVisible();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  // `Enter` waits for what is found (09 §3): till then `Esc` would close it empty.
  await expect(page.locator('.tab-menu')).toHaveCount(0);
}

test('from the first start to a board shared and a password reset', async ({ browser, server }) => {
  test.setTimeout(90_000);
  const a = await browserOf(browser, server);
  await a.goto(server.url);
  await expect(a.getByRole('heading', { name: 'Первый запуск' })).toBeVisible();
  await a.getByLabel('Имя').fill('Анна');
  await a.getByLabel('Логин').fill('anna');
  await a.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  await a.getByLabel('Пароль сервера').fill('team');
  await a.getByRole('button', { name: 'Создать' }).click();
  await a.getByRole('button', { name: 'Новая доска' }).click();
  await a.getByLabel('Название').fill('План');
  await a.getByRole('button', { name: 'Создать', exact: true }).click();
  await boardShown(a);

  // The second one: the server's password is asked, a wrong one said at its field.
  const b = await browserOf(browser, server);
  await b.goto(server.url);
  await b.getByText('Регистрация', { exact: true }).click();
  await b.getByLabel('Имя').fill('Борис');
  await b.getByLabel('Логин').fill('boris');
  await b.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  const gate = b.getByLabel('Пароль сервера');
  await gate.fill('mate');
  await b.keyboard.press('Enter');
  await expect(b.getByRole('alert')).toHaveText('Неверный пароль сервера');
  await expect(gate).toBeFocused();
  await gate.fill('team');
  await b.keyboard.press('Enter');
  await expect(b.getByRole('heading', { name: 'Доски' })).toBeVisible();
  // Her board is hers alone till she opens it: he has nothing here.
  await expect(b.getByRole('button', { name: /^План/ })).toHaveCount(0);

  await a.getByRole('button', { name: 'Поделиться' }).click();
  await a.getByRole('combobox', { name: 'Кого пригласить' }).fill('бор');
  await a.keyboard.press('Enter');
  await a.getByRole('button', { name: 'Пригласить' }).click();
  await expect(a.getByLabel('Роль: Борис')).toHaveValue('commenter');
  await a.getByRole('button', { name: 'Готово' }).click();
  // It comes to his list by itself.
  await b.getByRole('button', { name: /^План/ }).click();
  await boardShown(b);
  await expect(b.getByText('Просмотр и комментарии')).toBeVisible();
  await expect(b.locator('.board-tools')).toHaveCount(0);
  await write(a, 400, 200, 'Осень');
  await expect.poll(() => texts(b)).toEqual(['Осень']);
  // The interface does not let him change it, nor does the server.
  const { space, board } = placeIn(b);
  const ops = [{ op: 'rename', id: board, name: 'Моё' }];
  expect(await call(b, space, { call: 'apply', ops, label: { key: 'x' } })).toMatchObject({
    type: 'error',
    code: 'forbidden',
  });

  // The administrator gives him a password for once; he makes his own.
  await a.getByRole('button', { name: 'Учётка: Анна' }).click();
  await a.getByText('Управление сервером…').click();
  await a.getByRole('button', { name: 'Действия: Борис' }).click();
  await a.getByText('Сбросить пароль…').click();
  await a.getByRole('button', { name: 'Сбросить', exact: true }).click();
  const once = await a.getByRole('textbox', { name: 'Временный пароль' }).inputValue();
  // He is out at once, the board with him.
  await expect(b.getByRole('button', { name: 'Войти' })).toBeVisible();
  await b.getByLabel('Логин').fill('boris');
  await b.getByLabel('Пароль', { exact: true }).fill(once);
  await b.keyboard.press('Enter');
  await expect(b.getByRole('heading', { name: 'Новый пароль' })).toBeVisible();
  await b.getByRole('textbox', { name: 'Новый пароль' }).fill(`${PASSWORD}-2`);
  await b.keyboard.press('Enter');
  await expect(b.getByRole('button', { name: /^План/ })).toBeVisible();
});

test('two edit one board: each sees the other, undo takes back only one’s own', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { space, board } = await newBoard(ann, server, 'План');
  await ann.ask('PUT', `/spaces/${space}/boards/${board}/people/${bob.id}`, { role: 'editor' });
  await bob.page.goto(`${server.url}/w/${space}/n/${board}`);
  await boardShown(bob.page);
  await write(ann.page, 300, 150, 'Осень');
  await expect.poll(() => texts(bob.page)).toEqual(['Осень']);
  await write(bob.page, 500, 300, 'Зима');
  await expect.poll(() => texts(ann.page)).toEqual(['Зима', 'Осень']);
  await ann.page.keyboard.press('ControlOrMeta+KeyZ');
  await expect.poll(() => texts(bob.page)).toEqual(['Зима']);
  await expect.poll(() => texts(ann.page)).toEqual(['Зима']);

  // Closed to him while it is open: nothing of it stays on his screen.
  await ann.ask('DELETE', `/spaces/${space}/boards/${board}/people/${bob.id}`);
  await expect(
    bob.page.getByRole('heading', { name: 'Доска закрыта для вас или удалена' }),
  ).toBeVisible();
  await expect(bob.page.locator('.excalidraw')).toHaveCount(0);
});

test('two in one workspace: steps and undo of each, a viewer changes nothing', async ({
  browser,
  server,
}) => {
  test.setTimeout(60_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { id: space } = await ann.ask<{ id: string }>('POST', '/spaces', { name: 'Дело' });
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'editor' });
  for (const p of [ann, bob]) {
    await p.page.goto(`${server.url}/w/${space}?plain`);
    await spaceShown(p.page);
  }
  await folder(ann.page, 0.3, 0.4, 'Осень');
  await expect.poll(() => names(bob.page)).toEqual(['Осень']);
  await folder(bob.page, 0.6, 0.4, 'Зима');
  await expect.poll(async () => (await names(ann.page)).sort()).toEqual(['Зима', 'Осень']);
  // Hers goes, his stays: undo is of a window.
  await ann.page.keyboard.press('Escape');
  await ann.page.keyboard.press('ControlOrMeta+KeyZ');
  await expect.poll(() => names(bob.page)).toEqual(['Зима']);
  expect(await names(ann.page)).toEqual(['Зима']);

  // A viewer now: the same key says so, and nothing comes of it.
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'viewer' });
  await bob.page.keyboard.press('Escape');
  await expect
    .poll(async () => {
      await bob.page.locator('.proto-canvas').first().focus();
      await folder(bob.page, 0.4, 0.7, 'Весна');
      await bob.page.keyboard.press('Escape');
      return bob.page.getByText('Вы здесь зритель: изменить нельзя').count();
    })
    .toBeGreaterThan(0);
  expect(await names(bob.page)).toEqual(['Зима']);
  expect(await names(ann.page)).toEqual(['Зима']);
});

test('a link opens the board to one without an account, till it is taken back', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const { space, board } = await newBoard(ann, server, 'План');
  await write(ann.page, 300, 150, 'Осень');
  const at = `/spaces/${space}/boards/${board}/link`;
  await ann.ask('PUT', at, { role: 'editor' });
  const { link } = await ann.ask<{ link: { token: string } }>(
    'GET',
    `/spaces/${space}/boards/${board}/access`,
  );
  const guest = await browserOf(browser, server);
  await guest.goto(`${server.url}/b/${link.token}`);
  await boardShown(guest);
  await expect(guest.getByText('Вы смотрите как гость')).toBeVisible();
  await expect(guest.locator('.board-tools')).toHaveCount(0);
  await expect.poll(() => texts(guest)).toEqual(['Осень']);
  await write(ann.page, 500, 300, 'Зима');
  await expect.poll(() => texts(guest)).toEqual(['Зима', 'Осень']);

  // With an account the link gives what its owner said: to edit.
  await guest.getByRole('button', { name: 'Войти' }).click();
  await expect(guest.getByText('Войдите, чтобы открыть доску «План»')).toBeVisible();
  await guest.getByText('Регистрация', { exact: true }).click();
  await guest.getByLabel('Имя').fill('Вера');
  await guest.getByLabel('Логин').fill('vera');
  await guest.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  await guest.keyboard.press('Enter');
  await boardShown(guest);
  await expect(guest.locator('.board-tools')).toBeVisible();

  await ann.ask('PUT', at, { role: null });
  await expect(
    guest.getByRole('heading', { name: 'Доска закрыта для вас или удалена' }),
  ).toBeVisible();
  const late = await browserOf(browser, server);
  await late.goto(`${server.url}/b/${link.token}`);
  await expect(late.getByText('Эта ссылка больше не работает')).toBeVisible();
  await expect(late.getByRole('button', { name: 'Войти' })).toBeVisible();
});

test('a server gone and back: what was drawn meanwhile arrives', async ({ browser, server }) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { space, board } = await newBoard(ann, server, 'План');
  await ann.ask('PUT', `/spaces/${space}/boards/${board}/people/${bob.id}`, { role: 'viewer' });
  await bob.page.goto(`${server.url}/w/${space}/n/${board}`);
  await boardShown(bob.page);
  await server.down();
  const strip = ann.page.getByRole('status').filter({ hasText: 'Нет связи' });
  await expect(strip).toBeVisible();
  await write(ann.page, 300, 150, 'Осень');
  await expect(strip).toContainText('Не отправлено: 1');
  await server.up();
  await expect(strip).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(() => texts(bob.page), { timeout: 20_000 }).toEqual(['Осень']);
});

/** What sticks out of its window's frame: a control wider than its column. */
const outside = (page: Page, scope: string) =>
  page.evaluate((scope) => {
    const out: string[] = [];
    for (const w of document.querySelectorAll(scope)) {
      const r = w.getBoundingClientRect();
      for (const el of w.querySelectorAll('button, input, select, h1, h2, p, dd, dt')) {
        const e = el.getBoundingClientRect();
        if (e.width === 0 || el.closest('.sr-only')) continue;
        if (e.right > r.right + 1 || e.left < r.left - 1) {
          out.push(`${el.tagName}.${el.className}: ${el.textContent}`);
        }
      }
    }
    return out;
  }, scope);

// A window has the same frame in both languages, nothing in it is cut or
// sticks out, and it fits the smallest window of the app (07 §8, NFR-118).
for (const { viewport, deviceScaleFactor } of LAYOUTS.filter((l) => l.deviceScaleFactor !== 1.5)) {
  test(`windows of a server ${viewport.width}×${viewport.height} @${deviceScaleFactor}`, async ({
    browser,
    server,
  }, testInfo) => {
    test.setTimeout(60_000);
    const look = { viewport, deviceScaleFactor };
    const frames = new Map<string, unknown>();
    /** One window in one language: whole, inside the screen, and as in the other one. */
    const see = async (page: Page, lang: string, name: string, scope: string, same = true) => {
      await page.locator(scope).first().waitFor();
      expect(await overflowing(page, scope), `${name} ${lang}`).toEqual([]);
      expect(await outside(page, scope), `${name} ${lang}`).toEqual([]);
      const b = await box(page, scope);
      expect(b.x, name).toBeGreaterThanOrEqual(0);
      expect(b.y, name).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, name).toBeLessThanOrEqual(viewport.width);
      expect(b.y + b.height, name).toBeLessThanOrEqual(viewport.height);
      await page.screenshot({ path: testInfo.outputPath(`${name} ${lang}.png`) });
      if (!same) return;
      const was = frames.get(name);
      if (was) expect(b, name).toEqual(was);
      else frames.set(name, b);
    };

    for (const locale of ['ru-RU', 'en-US']) {
      const door = await browserOf(browser, server, { ...look, locale });
      await door.goto(server.url);
      await see(door, locale, 'first start', '.srv-sign');
      await door.context().close();
    }
    const ann = await join(browser, server, 'Анна Константинопольская', 'anna', look);
    const bob = await join(browser, server, 'Борис', 'boris', look);
    const { space, board } = await plainBoard(ann, server, 'План запуска осенней коллекции');
    await ann.ask('PUT', `/spaces/${space}/boards/${board}/people/${bob.id}`, { role: 'editor' });
    const state = await ann.page.context().storageState();
    for (const locale of ['ru-RU', 'en-US']) {
      const ru = locale === 'ru-RU';
      const door = await browserOf(browser, server, { ...look, locale });
      await door.goto(server.url);
      await see(door, locale, 'sign in', '.srv-sign');
      await door.getByText(ru ? 'Регистрация' : 'Register', { exact: true }).click();
      await see(door, locale, 'sign up', '.srv-sign');
      await door.context().close();

      const page = await browserOf(browser, server, { ...look, locale, storageState: state });
      await page.goto(server.url);
      await page.locator('.srv-board').nth(1).waitFor();
      await see(page, locale, 'home', '.srv-home', false);
      await page
        .locator('.srv-board')
        .nth(1)
        .getByRole('button', { name: ru ? 'Поделиться' : 'Share' })
        .click();
      await expect(page.getByLabel(ru ? 'Роль: Борис' : 'Role: Борис')).toBeVisible();
      await see(page, locale, 'share', '.dialog');
      await page.keyboard.press('Escape');
      await expect(page.locator('.dialog')).toHaveCount(0);
      const account = page.locator('.srv-account');
      await account.click();
      await page.getByRole('menuitem').first().click();
      await see(page, locale, 'profile', '.dialog');
      await page.keyboard.press('Escape');
      await expect(account).toBeFocused();
      await account.click();
      await page.getByRole('menuitem').nth(1).click();
      const tabs = page.locator('.srv-admin').getByRole('tab');
      for (const [i, tab] of ['accounts', 'spaces', 'settings', 'log'].entries()) {
        await tabs.nth(i).click();
        await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
        await see(page, locale, `admin ${tab}`, '.srv-admin');
      }
      await page.context().close();
    }
  });
}
