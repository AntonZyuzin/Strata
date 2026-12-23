import type { Page } from '@playwright/test';
import { newId } from '@strata/backend';
import { expect } from './fixtures';
import { box, LAYOUTS, overflowing } from './helpers';
import {
  boardIn,
  boardShown,
  browserOf,
  call,
  join,
  newBoard,
  outside,
  PASSWORD,
  placeIn,
  plainBoard,
  test,
  texts,
  write,
} from './server';

// The networked workspace (11, ADR-0018), people at browsers of their own
// against a real `strata serve`: the way from the first start to a board
// shared, edits that meet, a link's guest, a line that breaks.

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
  // His login is in the door already; the password never is.
  await expect(b.getByLabel('Логин')).toHaveValue('boris');
  await expect(b.getByLabel('Пароль', { exact: true })).toHaveValue('');
  await b.getByLabel('Пароль', { exact: true }).fill(once);
  await b.keyboard.press('Enter');
  await expect(b.getByRole('heading', { name: 'Новый пароль' })).toBeVisible();
  await b.getByRole('textbox', { name: 'Новый пароль' }).fill(`${PASSWORD}-2`);
  await b.keyboard.press('Enter');
  // In again, where he was.
  await boardShown(b);
});

/** Whether a board of the open workspace is met where it may be: `other` is one that is. */
async function met(page: Page, board: { id: string; name: string }, other: string) {
  const canvas = (await names(page)).includes(board.name);
  const layers = await page.locator('.ws-layers').getByText(board.name, { exact: true }).count();
  await page.evaluate(() => window.__strataWs?.view.canvas.focus());
  await page.keyboard.press('ControlOrMeta+KeyF');
  const row = (name: string) =>
    page.locator('.search-window [data-row="node"]').filter({ hasText: name });
  // What is looked for first is found: then the search has read the workspace.
  await page.locator('.search-window input').fill(other);
  await expect(row(other)).toHaveCount(1);
  await page.locator('.search-window input').fill(board.name);
  await expect(row(other)).toHaveCount(0);
  const search = await row(board.name).count();
  await page.keyboard.press('Escape');
  if (await page.locator('.search-window').count()) await page.keyboard.press('Escape');
  await page.evaluate(() => window.__strataWs?.view.canvas.focus());
  await page.keyboard.press('KeyM');
  await expect(page.locator('.workspace')).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
  // In 3D (08): the space is read there, for the other one stands in it.
  const map = await page.evaluate(
    ([name, other]) => {
      const view = window.__strataWs?.map();
      if (!view?.idNamed(other)) throw new Error(`${other} is not in 3D`);
      return view.idNamed(name) !== null;
    },
    [board.name, other] as const,
  );
  await page.keyboard.press('KeyM');
  await expect(page.locator('.workspace')).toHaveAttribute('data-view', '2d', { timeout: 30_000 });
  return { canvas, layers: layers > 0, search: search > 0, map };
}

test('another’s boards are nowhere to be found till one is shared, and then it alone', async ({
  browser,
  server,
}) => {
  test.setTimeout(120_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const { space, board: plan } = await plainBoard(ann, server, 'План');
  const secret = await boardIn(ann, server, space, 'Секрет');

  // A new account, invited nowhere: an empty home; an address known by heart
  // opens nothing, and says the same of what is closed and of what never was.
  const bob = await join(browser, server, 'Борис', 'boris');
  const { page } = bob;
  const boards = page.locator('.srv-home .srv-board-open');
  const cards = page.locator('.srv-home .home-card');
  await page.goto(server.url);
  await expect(page.getByRole('heading', { name: 'Доски' })).toBeVisible();
  await expect(boards).toHaveCount(0);
  await expect(cards).toHaveCount(0);
  const told = new Set<string>();
  for (const at of [`${space}/n/${secret}`, `${space}/n/${newId()}`, `${newId()}/n/${newId()}`]) {
    await page.goto(`${server.url}/w/${at}`);
    await page.getByRole('heading', { name: 'Доска закрыта для вас или удалена' }).waitFor();
    told.add(await page.locator('.app-body').innerText());
  }
  expect(told.size).toBe(1);
  for (const at of [space, newId()]) {
    await page.goto(`${server.url}/w/${at}`);
    await expect(page.getByRole('alert')).toHaveText('Этого больше нет, или доступ к нему закрыт');
  }

  // One board is shared: it comes to the home by itself, and nothing with it.
  await ann.ask('PUT', `/spaces/${space}/boards/${plan}/people/${bob.id}`, { role: 'viewer' });
  await expect(boards).toHaveCount(1);
  await expect(boards).toContainText('План');
  await expect(page.locator('.srv-home')).not.toContainText('Дело');
  await expect(cards).toHaveCount(0);

  // Let in to the workspace itself: still that board alone.
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'editor' });
  await expect(cards).toHaveCount(1);
  await expect(boards).toHaveCount(1);
  await page.goto(`${server.url}/w/${space}?plain`);
  await spaceShown(page);
  const closed = { id: secret, name: 'Секрет' };
  expect(await met(page, closed, 'План')).toEqual({
    canvas: false,
    layers: false,
    search: false,
    map: false,
  });

  // «Поделиться» by hand: now it is everywhere, with no reload — in 3D, where he stands, too.
  const in3d = () => page.evaluate(() => window.__strataWs?.map()?.idNamed('Секрет') ?? null);
  await page.keyboard.press('KeyM');
  await expect(page.locator('.workspace')).toHaveAttribute('data-view', '3d', { timeout: 30_000 });
  expect(await in3d()).toBeNull();
  await ann.page.goto(`${server.url}/w/${space}/n/${secret}`);
  await boardShown(ann.page);
  await ann.page.getByRole('button', { name: 'Поделиться' }).click();
  await ann.page.getByRole('combobox', { name: 'Кого пригласить' }).fill('бор');
  await ann.page.keyboard.press('Enter');
  await ann.page.getByRole('button', { name: 'Пригласить' }).click();
  await expect(ann.page.getByLabel('Роль: Борис')).toBeVisible();
  await expect.poll(in3d).toBe(secret);
  // Closed for him again, it is gone from there as it came.
  await ann.ask('DELETE', `/spaces/${space}/boards/${secret}/people/${bob.id}`);
  await expect.poll(in3d).toBeNull();
  await ann.ask('PUT', `/spaces/${space}/boards/${secret}/people/${bob.id}`, { role: 'viewer' });
  await expect.poll(in3d).toBe(secret);
  await page.keyboard.press('KeyM');
  await expect(page.locator('.workspace')).toHaveAttribute('data-view', '2d', { timeout: 30_000 });
  await expect.poll(() => names(page)).toContain('Секрет');
  expect(await met(page, closed, 'План')).toEqual({
    canvas: true,
    layers: true,
    search: true,
    map: true,
  });
});

test('one is invited from the keys alone; one chosen and not invited is asked about', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  await join(browser, server, 'Борис', 'boris');
  await join(browser, server, 'Борис', 'boris2');
  await newBoard(ann, server, 'План');
  const { page } = ann;
  await page.getByRole('button', { name: 'Поделиться' }).focus();
  await page.keyboard.press('Enter');
  const share = page.getByRole('dialog', { name: 'Поделиться: План' });
  const field = page.getByRole('combobox', { name: 'Кого пригласить' });
  const roles = share.getByLabel(/^Роль: Борис/);
  // Open, it waits for a name: typed at once, not one letter is lost.
  await expect(field).toBeFocused();
  await page.keyboard.type('boris');
  await expect(page.locator('.srv-people').getByRole('option')).toHaveCount(2);
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('Борис (boris)');
  await expect(roles).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(roles).toHaveCount(1);

  // The other of the name chosen and left: «Готово» asks, and does what is said.
  await field.fill('boris2');
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('Борис (boris2)');
  await share.getByRole('button', { name: 'Готово' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Пригласить: Борис (boris2)?' });
  await expect(ask).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(share).toBeVisible();
  await expect(roles).toHaveCount(1);
  await share.getByRole('button', { name: 'Готово' }).click();
  await expect(ask.getByRole('button', { name: 'Не приглашать' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(share).toHaveCount(0);
  await page.getByRole('button', { name: 'Поделиться' }).click();
  await expect(roles).toHaveCount(2);
});

test('a link is copied where the browser gives no clipboard, the keys staying in the window', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const { page } = ann;
  // As on a server by plain HTTP (11 §8): the page is no secure context there.
  await page.addInitScript(() => {
    Reflect.deleteProperty(Navigator.prototype, 'clipboard');
  });
  await newBoard(ann, server, 'План');
  await page.getByRole('button', { name: 'Поделиться' }).click();
  const share = page.getByRole('dialog', { name: 'Поделиться: План' });
  const copy = share.getByRole('button', { name: 'Копировать ссылку' });
  await copy.focus();
  await page.keyboard.press('Enter');
  await expect(share.getByRole('status')).toContainText('Скопирована');
  await expect(copy).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(share).toHaveCount(0);
});

test('one’s own board goes to the trash from the list and back; whoever looks at it is told', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { space, board } = await plainBoard(ann, server, 'План');
  await ann.ask('PUT', `/spaces/${space}/boards/${board}/people/${bob.id}`, { role: 'editor' });
  // His own in her workspace, and he is let out of it: the board stays his.
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'editor' });
  await boardIn(bob, server, space, 'Моя');
  await ann.ask('DELETE', `/spaces/${space}/members/${bob.id}`);

  const boards = (p: Page) => p.locator('.srv-home .srv-board-open');
  const act = async (p: Page, name: string) => {
    await p.getByRole('button', { name: `Действия с «${name}»` }).click();
    return p.getByRole('menuitem', { name: 'В корзину' });
  };
  await bob.page.goto(server.url);
  await expect(boards(bob.page)).toHaveCount(2);
  // One who edits a board does not take it from its owner.
  await expect(await act(bob.page, 'План')).toHaveCount(0);
  await bob.page.keyboard.press('Escape');
  await (await act(bob.page, 'Моя')).click();
  await expect(boards(bob.page)).toHaveCount(1);
  const back = bob.page.getByRole('button', { name: 'Вернуть' });
  await expect(back).toBeFocused();
  await bob.page.keyboard.press('Enter');
  await expect(boards(bob.page)).toHaveCount(2);
  await expect(bob.page.getByRole('heading', { name: 'Доски' })).toBeFocused();

  await bob.page.goto(`${server.url}/w/${space}/n/${board}`);
  await boardShown(bob.page);
  await ann.page.goto(server.url);
  await (await act(ann.page, 'План')).click();
  await expect(ann.page.getByText('Доска «План» в корзине')).toBeVisible();
  await expect(
    bob.page.getByRole('heading', { name: 'Доска закрыта для вас или удалена' }),
  ).toBeVisible();
  await expect(bob.page.locator('.board-stage')).toHaveCount(0);
});

test('a page that only looks at a board writes nothing to it, whoever draws', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const [bob, eve] = [
    await join(browser, server, 'Борис', 'boris'),
    await join(browser, server, 'Ева', 'eve'),
  ];
  const { space, board } = await newBoard(ann, server, 'План');
  const at = `${server.url}/w/${space}/n/${board}`;
  for (const [p, role] of [
    [bob, 'editor'],
    [eve, 'viewer'],
  ] as const) {
    await ann.ask('PUT', `/spaces/${space}/boards/${board}/people/${p.id}`, { role });
  }
  const pushed: string[] = [];
  eve.page.on('websocket', (w) =>
    w.on('framesent', (f) => {
      const m = JSON.parse(String(f.payload)) as { t: string; req?: { call: string } };
      if (m.req?.call === 'pushDoc') pushed.push(String(f.payload));
    }),
  );
  await bob.page.goto(at);
  await eve.page.goto(at);
  for (const p of [bob, eve]) await boardShown(p.page);
  // Two draw with no line between them: their elements come with one place in the order.
  await server.down();
  await write(ann.page, 250, 150, 'Осень');
  await write(bob.page, 550, 350, 'Зима');
  await server.up();
  await expect.poll(() => texts(eve.page), { timeout: 20_000 }).toEqual(['Зима', 'Осень']);
  await write(ann.page, 250, 450, 'Весна');
  await expect.poll(() => texts(eve.page)).toEqual(['Весна', 'Зима', 'Осень']);
  expect(pushed).toEqual([]);
  await expect(eve.page.locator('.srv-refusal')).toBeEmpty();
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

  // A viewer now: told so in the bar, and offered nothing to make.
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'viewer' });
  await expect(bob.page.getByText('Только просмотр')).toBeVisible();
  await bob.page.keyboard.press('Escape');
  await bob.page.locator('.proto-canvas').first().focus();
  await bob.page.keyboard.press('Tab');
  // Opened, it offers to find and to go, not to make.
  await expect(bob.page.locator('.search-window')).toBeVisible();
  await expect(bob.page.locator('.search-window [data-row="create"]')).toHaveCount(0);
  await expect(bob.page.locator('.search-window input')).not.toHaveAttribute(
    'placeholder',
    /новой ноды/,
  );
  await bob.page.locator('.search-window input').fill('Весна');
  await expect(bob.page.locator('.tab-menu-empty')).toBeVisible();
  await bob.page.keyboard.press('Enter');
  await bob.page.keyboard.press('Escape');
  await expect(bob.page.locator('.search-window')).toHaveCount(0);
  // By a key a step is refused, and it is said why.
  await bob.page.locator('.proto-canvas').first().focus();
  await bob.page.keyboard.press('ControlOrMeta+KeyA');
  await bob.page.keyboard.press('Delete');
  await expect(bob.page.locator('.toast')).toHaveText(['Вы здесь зритель: изменить нельзя']);
  // The menu has nothing that would be refused.
  const c = await box(bob.page, '.proto-canvas');
  await bob.page.mouse.click(c.x + 40, c.y + c.height - 40, { button: 'right' });
  await expect(bob.page.getByRole('menuitem', { name: 'Показать всё' })).toBeVisible();
  await expect(bob.page.getByRole('menuitem', { name: 'Создать…' })).toHaveCount(0);
  await bob.page.keyboard.press('Escape');
  expect(await names(bob.page)).toEqual(['Зима']);
  expect(await names(ann.page)).toEqual(['Зима']);
});

test('one who only looks moves nothing, and the panel and «Ноды» offer nothing to change', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { id: space } = await ann.ask<{ id: string }>('POST', '/spaces', { name: 'Дело' });
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'viewer' });
  await ann.page.goto(`${server.url}/healthz`);
  const { root } = (await call(ann.page, space, { call: 'workspace' })) as { root: string };
  const [task, part, gone] = [newId(), newId(), newId()];
  const make = (id: string, kind: string, name: string, x: number) => ({
    op: 'createNode',
    id,
    kind,
    name,
    net: root,
    x,
    y: 0,
  });
  await call(ann.page, space, {
    call: 'apply',
    ops: [
      make(task, 'task', 'Меню на осень', 0),
      make(part, 'task', 'Выбрать супы', 200),
      make(gone, 'note', 'Черновик', 400),
      { op: 'connect', from: task, to: part },
      { op: 'setAttr', id: task, key: 'status', value: 'doing' },
      { op: 'setAttr', id: task, key: 'deadline', value: '2027-03-08' },
    ],
    label: { key: 'create' },
  });
  const page = bob.page;
  await page.goto(`${server.url}/w/${space}?plain`);
  await page.waitForFunction(() => window.__strataWs?.graph()?.nodes.size === 3);

  // The bubble stays under the hand, and it is said why.
  const drawn = () =>
    page.evaluate((id) => {
      const ws = window.__strataWs;
      const at = ws?.view.nodeAt(id);
      if (!ws || !at) throw new Error('not drawn');
      const s = ws.view.camera.toScreen(at.x, at.y);
      const r = ws.view.canvas.getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    }, task);
  const from = await drawn();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 90, { steps: 6 });
  expect(await drawn()).toEqual(from);
  await page.mouse.up();
  await expect(page.locator('.toast')).toHaveText(['Вы здесь зритель: изменить нельзя']);
  expect(await drawn()).toEqual(from);

  // The panel has the values, and nothing to press but what leads elsewhere.
  await page.mouse.click(from.x, from.y);
  const panel = page.locator('.ws-inspector');
  await expect(panel.locator('.ins-fixed')).toHaveText(['В работе', '—', '08/03/2027', '—', '—']);
  const typed = 'select, input:not(:disabled), [contenteditable="true"]';
  await expect(panel.locator(typed).filter({ visible: true })).toHaveCount(0);
  // No description, no heading of one either.
  await expect(panel.locator('.ins-heading').filter({ visible: true })).toHaveText([/^Подзадачи/]);
  await expect(panel.getByRole('button')).toHaveText(['×', 'Выбрать супы']);

  // «Ноды»: a double click on a name opens, the menu has no renaming.
  const row = page.locator(`[data-layer="${task}"] .layer-name`);
  await row.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Открыть' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Переименовать' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await row.locator('.layer-label').dblclick();
  await expect(page.locator('.layer-row input')).toHaveCount(0);

  // Thrown away by another: theirs to bring back, not a viewer's.
  await call(ann.page, space, {
    call: 'apply',
    ops: [{ op: 'trash', ids: [gone] }],
    label: { key: 'delete' },
  });
  await page.waitForFunction(() => window.__strataWs?.graph()?.nodes.size === 2);
  await expect(page.locator('.layers-trash')).toHaveCount(0);

  // An editor changes them, and leaves the trash to the owner to empty.
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'editor' });
  await expect(panel.locator('select').first()).toBeVisible();
  await expect(page.locator('.layers-trash')).toBeVisible();
  await expect(page.locator('.layers-trash-empty')).toHaveCount(0);
});

test('the history names whose a change is; only the owner takes back another’s', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна Петрова', 'anna');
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

  const history = async (page: Page) => {
    await page.keyboard.press('ControlOrMeta+KeyP');
    await page.keyboard.type('История изменений');
    await expect(page.locator('.tab-menu-row.is-current')).toContainText('История изменений');
    await page.keyboard.press('Enter');
    await expect(page.locator('.history-window')).toBeVisible();
  };
  const row = (page: Page, name: string) =>
    page.locator('.history-row').filter({ has: page.getByText(name) });
  const revert = (page: Page) => page.getByRole('button', { name: 'Откатить' });
  await history(bob.page);
  const hers = row(bob.page, 'Осень');
  await expect(hers.locator('.history-who')).toHaveText('Анна Петрова');
  await expect(hers.locator('.history-who')).toHaveAttribute('title', 'Анна Петрова · anna');
  await hers.click();
  await expect(revert(bob.page)).toHaveAttribute('aria-disabled', 'true');
  await expect(revert(bob.page)).toHaveAttribute('title', 'Это может хозяин');
  const his = row(bob.page, 'Зима');
  await expect(his.locator('.history-who')).toHaveText('Вы');
  await his.click();
  await expect(revert(bob.page)).toHaveAttribute('aria-disabled', 'false');

  // The owner may, his as well as hers.
  await history(ann.page);
  await expect(row(ann.page, 'Зима').locator('.history-who')).toHaveText('Борис');
  await row(ann.page, 'Зима').click();
  await revert(ann.page).click();
  await expect(ann.page.locator('.history-result')).toHaveText('Откачено полностью');
  await expect.poll(() => names(bob.page)).toEqual(['Осень']);
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'viewer' });
  await expect(revert(bob.page)).toHaveAttribute('title', 'Вы здесь зритель');
});

test('another’s board on the canvas: its place is moved, its name and looks are not offered', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { space, board } = await plainBoard(ann, server, 'План');
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'editor' });
  await ann.ask('PUT', `/spaces/${space}/boards/${board}/people/${bob.id}`, { role: 'viewer' });
  const page = bob.page;
  await page.goto(`${server.url}/w/${space}?plain`);
  await spaceShown(page);
  await page.waitForFunction((id) => window.__strataWs?.graph()?.nodes.has(id), board);
  const menu = async (p: Page) => {
    const at = await p.evaluate((id) => {
      const ws = window.__strataWs;
      const n = ws?.view.nodeAt(id);
      if (!ws || !n) throw new Error('not drawn');
      const s = ws.view.camera.toScreen(n.x, n.y);
      const r = ws.view.canvas.getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    }, board);
    await p.mouse.click(at.x, at.y, { button: 'right' });
    await expect(p.getByRole('menuitem', { name: 'Открыть' })).toBeVisible();
    return p.getByRole('menu').getByRole('menuitem').allInnerTexts();
  };
  const all = (await menu(page)).join('\n');
  for (const no of ['Переименовать', 'Иконка', 'Цвет', 'Ключевая', 'Удалить везде']) {
    expect(all, no).not.toContain(no);
  }
  for (const yes of ['Вырезать', 'Копировать', 'Убрать отсюда']) expect(all).toContain(yes);
  await page.keyboard.press('Escape');
  // Out of its last place is the trash: it is said at once, and nothing is «в корзине».
  await page.locator('.proto-canvas').focus();
  await page.keyboard.press('Delete');
  await expect(page.locator('.toast')).toHaveText(['«План»: в корзину доску убирает хозяин']);
  expect(await names(page)).toEqual(['План']);

  // Its editor changes the name and the looks, and only its owner throws it away.
  await ann.ask('PUT', `/spaces/${space}/boards/${board}/people/${bob.id}`, { role: 'editor' });
  await expect(async () => {
    const now = (await menu(page)).join('\n');
    await page.keyboard.press('Escape');
    expect(now).toContain('Переименовать');
    expect(now).not.toContain('Удалить везде');
  }).toPass();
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

test('a board come to by its link keeps its tab, though the lists asked for before it come after', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { space, board } = await plainBoard(ann, server, 'План');
  const at = `/spaces/${space}/boards/${board}/link`;
  const { token } = await ann.ask<{ token: string }>('PUT', at, { role: 'viewer' });
  let first = true;
  let late: () => void = () => undefined;
  const held = new Promise<void>((done) => {
    late = done;
  });
  await bob.page.route('**/api/v1/boards', async (route) => {
    if (!first) return route.continue();
    first = false;
    await held;
    return route.fulfill({ json: { boards: [] } });
  });
  await bob.page.goto(`${server.url}/b/${token}`);
  await boardShown(bob.page);
  const tab = bob.page.getByRole('tab', { name: 'План' });
  await expect(tab).toBeVisible();
  const came = bob.page.waitForResponse('**/api/v1/boards');
  late();
  await (await came).finished();
  // The answer is read and the bar drawn after it.
  await bob.page.waitForTimeout(300);
  await expect(tab).toBeVisible();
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

test('`Tab` goes round inside a window of a server, `Esc` gives the focus back', async ({
  browser,
  server,
}) => {
  const { page } = await join(browser, server, 'Анна', 'anna');
  await page.goto(server.url);
  const account = page.locator('.srv-account');
  await account.click();
  await page.getByRole('menuitem').first().click();
  const profile = page.getByRole('dialog', { name: 'Профиль' });
  const stops = profile.locator('button:enabled, input:enabled:not([tabindex="-1"])');
  await expect(profile.getByLabel('Имя')).toBeFocused();
  const n = await stops.count();
  // The plate's ×, three fields, two eyes, «Выйти на всех устройствах».
  expect(n).toBe(7);
  // From the name, the second stop: on to the last, then from the first.
  for (let i = 2; i < n + 2; i++) {
    await page.keyboard.press('Tab');
    await expect(stops.nth(i % n)).toBeFocused();
  }
  for (let i = n; i >= 0; i--) {
    await page.keyboard.press('Shift+Tab');
    await expect(stops.nth(i % n)).toBeFocused();
  }
  // A click on what is no control leaves the keys to the window.
  await profile.locator('.window-title h2').click();
  await page.keyboard.press('Escape');
  await expect(profile).toHaveCount(0);
  await expect(account).toBeFocused();
});

test('what a window could not do is said in it, and not there the next time', async ({
  browser,
  server,
}) => {
  const { page } = await join(browser, server, 'Анна', 'anna');
  await page.goto(server.url);
  const lists = '**/api/v1/spaces';
  await page.route(lists, (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  );
  const make = page.locator('.srv-new-space');
  await make.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Новое пространство' });
  await expect(dialog.getByLabel('Название')).toBeFocused();
  await page.keyboard.type('Дело');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Нет связи');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(make).toBeFocused();
  await expect(page.locator('.srv-home-error')).toHaveCount(0);
  await page.unroute(lists);
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toBeEmpty();
  await page.keyboard.type('Дело');
  await page.keyboard.press('Enter');
  await spaceShown(page);
  await expect(page.getByRole('tab', { name: 'Дело' })).toBeVisible();
});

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
      for (const what of ['space', 'board']) {
        await page.locator(`.srv-new-${what}`).click();
        await see(page, locale, `new ${what}`, '.dialog');
        await page.keyboard.press('Escape');
        await expect(page.locator('.dialog')).toHaveCount(0);
      }
      // What deletes is never the default: «Отмена» is, with the focus (07 §8.2).
      await page.locator('.home-card .srv-more').first().click();
      await page.getByRole('menuitem').last().click();
      const cancel = page.getByRole('alertdialog').getByRole('button').first();
      await expect(cancel).toBeFocused();
      await expect(cancel).toHaveClass(/is-default/);
      await expect(page.locator('.dialog .is-danger')).not.toHaveClass(/is-default/);
      await see(page, locale, 'delete a workspace', '.dialog');
      await page.keyboard.press('Escape');
      await expect(page.locator('.dialog')).toHaveCount(0);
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
