import { type AddressInfo, createServer, connect as dial, type Socket } from 'node:net';
import type { Locator, Page } from '@playwright/test';
import { newId } from '@strata/backend';
import { Device, test } from './device';
import { expect } from './fixtures';
import { box, LAYOUTS, overflowing } from './helpers';
import {
  boardShown,
  call,
  type Hooked,
  join,
  newBoard,
  outside,
  PASSWORD,
  type Person,
  plainBoard,
  type TestServer,
  write,
} from './server';

// One board between the computer and a server (05 §17, 06 §21, ADR-0021):
// the desktop app's page with the shell's own keeper of servers behind it,
// against a real `strata serve`.

const SLOW = process.env.CI ? 60_000 : 15_000;

/** The space in 3D, as the workspace's hook gives it. */
interface Map3d {
  still: boolean;
  idNamed(name: string): string | null;
  screenOf(id: string): { x: number; y: number } | null;
}
interface Local {
  core: {
    apply(ops: object[], label: object): Promise<unknown>;
    node(id: string): Promise<{ name: string; attrs?: Record<string, unknown> }>;
    putAsset(bytes: Uint8Array): Promise<string>;
    trash(): Promise<{ id: string; name: string }[]>;
  };
  view: {
    canvas: HTMLCanvasElement;
    camera: { toScreen(x: number, y: number): { x: number; y: number } };
    nodeAt(id: string): { x: number; y: number; r: number } | null;
  };
  net(): string;
  graph(): { nodes: Map<string, { name: string }> } | null;
  settled(): Promise<void>;
  board?: { elements(): { text?: string }[] };
  map(): Map3d;
}
type Win = Hooked & { __strataWs: Local; __strataDesk: Desk };

/** The page's half of the desktop shell (`device.ts`): what goes to a server passes here. */
interface Desk {
  request(frame: Uint8Array): Promise<Uint8Array>;
}

// A step that finds nothing to press says so, not the whole test's time later.
test.use({ actionTimeout: 15_000 });

const send = 'Перенести на сервер…';
const copy = 'Скопировать на компьютер…';
const MORE = /^Действия.*План/;
const sending = (page: Page) => page.getByRole('dialog', { name: /^На сервер: / });
const copying = (page: Page) => page.getByRole('dialog', { name: /^На компьютер: / });
const toast = (page: Page) => page.locator('.toast');
/** A window's own button; one that is not pressed yet waits for it. */
const press = (w: Locator, name: string) => w.getByRole('button', { name, exact: true }).click();

/** «Подключиться к серверу…» from the home, an account, and back to the device. */
async function known(page: Page, address: string, login: string) {
  await page.getByRole('button', { name: 'Подключиться к серверу…' }).click();
  await page.getByLabel('Адрес сервера').fill(address);
  await page.keyboard.press('Enter');
  await signIn(page, login);
  await page.locator('.srv-home').waitFor();
  await page.getByRole('button', { name: 'На этом устройстве' }).click();
  await page.locator('.home[data-profile]').waitFor();
}

async function signIn(page: Page, login: string) {
  await page.getByLabel(/^(Логин|Login)$/).fill(login);
  await page.getByLabel(/^(Пароль|Password)$/).fill(PASSWORD);
  await page.keyboard.press('Enter');
}

/** A new workspace of the device, on its canvas. */
async function workspace(page: Page, name: string) {
  await page.locator('.home-new').click();
  await page.locator('.dialog .field').fill(name);
  await page.locator('.dialog button[type="submit"]').click();
  await onCanvas(page);
}

async function onCanvas(page: Page) {
  await expect(page.locator('.workspace')).toHaveAttribute('data-depth', '1', { timeout: SLOW });
  await page.waitForFunction(() => (window as unknown as Win).__strataWs?.graph() != null);
}

/** A board on the open canvas, with its look; `to` — how many wires it has to others. */
async function localBoard(page: Page, name: string, wires = 0): Promise<string> {
  const id = newId();
  await page.evaluate(
    async ({ id, name, others }) => {
      const ws = (window as unknown as Win).__strataWs;
      const net = ws.net();
      const node = (id: string, kind: string, name: string, x: number, y: number) => ({
        op: 'createNode',
        ...{ id, kind, name, net, x, y },
      });
      await ws.core.apply(
        [
          node(id, 'board', name, 0, 0),
          { op: 'setAttr', id, key: 'color', value: 3 },
          ...others.flatMap((o, k) => [
            node(o, 'note', `Заметка ${k + 1}`, 220 + k * 160, 120),
            { op: 'connect', from: id, to: o },
          ]),
        ],
        { key: 'proto.change.create', params: { name: '' } },
      );
    },
    { id, name, others: Array.from({ length: wires }, () => newId()) },
  );
  // Past the canvas: it reads its network again as one comes back to it.
  await page.reload();
  await page.locator('.home[data-profile]').waitFor();
  await page.locator('.home-open').first().click();
  await onCanvas(page);
  await expect.poll(() => drawn(page, id)).toBe(true);
  return id;
}

const drawn = (page: Page, id: string) =>
  page.evaluate((id) => (window as unknown as Win).__strataWs.view.nodeAt(id) !== null, id);

/** The right button on a node of the canvas, and one of its menu's rows. */
async function fromCanvas(page: Page, id: string, item: string) {
  const at = await page.evaluate((id) => {
    const { view } = (window as unknown as Win).__strataWs;
    const n = view.nodeAt(id);
    if (!n) throw new Error('not drawn');
    const s = view.camera.toScreen(n.x, n.y);
    const r = view.canvas.getBoundingClientRect();
    return { x: r.left + s.x, y: r.top + s.y };
  }, id);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.getByRole('menuitem', { name: item }).click();
}

/** The texts drawn on the open board of a workspace. */
const texts = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as Win).__strataWs?.board?.elements() ?? [])
      .map((e) => e.text ?? '')
      .filter(Boolean),
  );

/** A text on a board of the device, drawn in its window by hand. */
async function drawOn(page: Page, id: string, text: string) {
  await fromCanvas(page, id, 'Открыть');
  await page.locator('.board-stage .excalidraw canvas').first().waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => (window as unknown as Win).__strataWs.board !== undefined);
  const b = await box(page, '.board-stage');
  await page.locator('.board-window').focus();
  await page.keyboard.press('KeyT');
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.locator('.excalidraw-wysiwyg').waitFor();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await expect.poll(() => texts(page)).toContain(text);
}

const trashed = (page: Page) =>
  page.evaluate(async () => {
    const ws = (window as unknown as Win).__strataWs;
    await ws.settled();
    return (await ws.core.trash()).map((n) => n.name);
  });

/** A comment on a board, past the interface. */
const comment = (page: Page, space: string, canvas: string, text: string) =>
  call(page, space, { call: 'startThread', canvas, at: { x: 40, y: 40 }, text });

interface Row {
  space: string;
  spaceName: string | null;
  id: string;
  name: string;
  owner: { id: string };
  via: string;
}
/** The boards of the server this person sees. */
const boards = async (who: Person) =>
  (await who.ask<{ boards: Row[] }>('GET', '/boards')).boards.map((b) => ({ ...b }));

/**
 * The way to the server that may be cut in the middle: the server hears all
 * that was sent, its answer never comes (05 §17 rule 4).
 */
async function wireTo(server: TestServer) {
  const to = new URL(server.url);
  const open = new Set<Socket>();
  let cut = false;
  const s = createServer((here) => {
    const there = dial(Number(to.port), to.hostname);
    here.pipe(there);
    there.on('data', (d) => {
      if (cut) here.destroy();
      else here.write(d);
    });
    for (const [a, b] of [
      [here, there],
      [there, here],
    ] as const) {
      open.add(a);
      a.on('error', () => b.destroy());
      a.on('close', () => {
        open.delete(a);
        b.destroy();
      });
    }
  });
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`,
    cut: (on: boolean) => {
      cut = on;
    },
    stop: () =>
      new Promise<void>((done) => {
        for (const c of open) c.destroy();
        s.close(() => done());
      }),
  };
}

/**
 * What a server says of itself, changed on its way to the page: a smaller
 * largest board, or none — a server older than this. As long as it was.
 */
const saysMax = (page: Page, now: string) =>
  page.evaluate((now) => {
    const desk = (window as unknown as Win).__strataDesk;
    const ask = desk.request.bind(desk);
    desk.request = async (frame) => {
      const got = await ask(frame);
      const text = Array.from(got, (c) => String.fromCharCode(c)).join('');
      const found = /"boardMax":\d+/.exec(text);
      if (!found) return got;
      const put = text.replace(found[0], now.padEnd(found[0].length));
      return Uint8Array.from(put, (c) => c.charCodeAt(0));
    };
  }, now);

/** The board is on its way until the test lets the answer in: what asks for `what` waits. */
async function held(page: Page, what = '"PUT"') {
  await page.evaluate((what) => {
    const w = window as unknown as Win & { __let?: () => void };
    const desk = w.__strataDesk;
    const ask = desk.request.bind(desk);
    const gate = new Promise<void>((done) => {
      w.__let = done;
    });
    desk.request = async (frame) => {
      const got = await ask(frame);
      // The board itself: every other request is short.
      const board = String.fromCharCode(...frame.slice(0, 400)).includes(what);
      if (board) await gate;
      return got;
    };
  }, what);
  return () => page.evaluate(() => (window as unknown as { __let: () => void }).__let());
}

test('a board goes to a server: closed there, in the trash here', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(90_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  await ann.ask('PUT', '/admin/settings', { name: 'Студия' });
  const bob = await join(browser, server, 'Борис', 'boris');
  const app = await device.open();
  await known(app, server.url, 'anna');
  await workspace(app, 'Дома');
  const id = await localBoard(app, 'План', 2);
  await drawOn(app, id, 'Осень');
  await app.keyboard.press('Escape');
  await app.keyboard.press('Escape');

  // The one server and its one account are chosen; nowhere to put it yet — a new workspace.
  await fromCanvas(app, id, send);
  const w = sending(app);
  await expect(w.getByLabel('Сервер')).toHaveValue(/ /);
  await expect(w.getByLabel('Сервер').locator('option:checked')).toHaveText('Студия · anna');
  await expect(w.getByLabel('Сервер')).toBeFocused();
  await expect(w.getByLabel('Пространство').locator('option:checked')).toHaveText(
    'Новое пространство',
  );
  await expect(w.getByLabel('Оставить и на компьютере')).not.toBeChecked();
  // What stays here is said, with its number.
  await expect(w).toContainText('2 нити к другим нодам не переедут');
  await press(w, 'Перенести');
  await expect(w).toHaveCount(0);
  await expect(toast(app)).toContainText('Доска теперь на сервере: План');
  await expect.poll(() => drawn(app, id)).toBe(false);
  expect(await trashed(app)).toEqual(['План']);
  // The keys are the canvas's again.
  await expect(app.locator('.workspace canvas').first()).toBeFocused();

  // It is Anna's there, and nobody else's until she shares it.
  const [there, ...rest] = await boards(ann);
  expect(rest).toEqual([]);
  expect(there).toMatchObject({
    name: 'План',
    owner: { id: ann.id },
    spaceName: 'Моё пространство',
  });
  expect(await boards(bob)).toEqual([]);

  // «Открыть» goes to it, whole.
  await toast(app).getByRole('button', { name: 'Открыть' }).click();
  await boardShown(app);
  await expect
    .poll(() =>
      app.evaluate(() =>
        (window as unknown as Hooked).__strataBoard?.elements().map((e) => e.text ?? ''),
      ),
    )
    .toContain('Осень');
  const { space, id: board } = there as Row;
  await ann.page.goto(`${server.url}/healthz`);
  expect(JSON.stringify(await call(ann.page, space, { call: 'node', id: board }))).toContain(
    '"color":3',
  );

  // Here it is one step back, as anything that went to the trash.
  await app.locator('.tabbar-logo').click();
  await app.getByRole('button', { name: 'На этом устройстве' }).click();
  await app.locator('.home-open').first().click();
  await onCanvas(app);
  await app.locator('.workspace canvas').first().focus();
  await app.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => drawn(app, id)).toBe(true);
  expect(await boards(ann)).toHaveLength(1);
});

test('no server yet: its address and a password come first, over the same canvas', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(90_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  await ann.ask('POST', '/spaces', { name: 'Дело' });
  const app = await device.open();
  await workspace(app, 'Дома');
  const id = await localBoard(app, 'План');

  // From the board's own window: its «⋯».
  await drawOn(app, id, 'Осень');
  const more = app.locator('.board-window').getByRole('button', { name: MORE });
  await more.click();
  await app.getByRole('menuitem', { name: send }).click();
  const address = app.getByRole('dialog', { name: 'Подключение' });
  await expect(address.getByLabel('Адрес сервера')).toBeFocused();
  // `Esc`: nothing has begun, the board's window is there, and the keys are where they were.
  await app.keyboard.press('Escape');
  await expect(address).toHaveCount(0);
  // (WebKit gives no focus to a button pressed: there it is the window's.)
  await expect(app.locator('.board-window:focus-within, .board-window:focus')).toHaveCount(1);

  await more.click();
  await app.getByRole('menuitem', { name: send }).click();
  await address.getByLabel('Адрес сервера').fill(server.url);
  await app.keyboard.press('Enter');
  // The door is a window over the canvas; a wrong password is said in it.
  const door = app.getByRole('dialog', { name: /^Вход|Gexogon/ });
  await expect(door).toBeVisible();
  await expect(app.locator('.workspace')).toBeVisible();
  await app.getByLabel('Логин').fill('anna');
  await app.getByLabel('Пароль', { exact: true }).fill('не тот');
  await app.keyboard.press('Enter');
  await expect(door.getByRole('alert')).toContainText(/\S/);
  await signIn(app, 'anna');

  const w = sending(app);
  await expect(w.getByLabel('Сервер').locator('option:checked')).toContainText('· anna');
  await expect(w.getByLabel('Пространство').locator('option:checked')).toHaveText('Дело');
  await press(w, 'Перенести');
  await expect(toast(app)).toContainText('теперь на сервере');
  // Its window goes with it, and the keys are the canvas's.
  await expect(app.locator('.board-window')).toHaveCount(0);
  await expect(app.locator('.workspace canvas').first()).toBeFocused();
  expect(await trashed(app)).toEqual(['План']);
  expect(await boards(ann)).toMatchObject([{ name: 'План', spaceName: 'Дело' }]);
  // The server is one of the device's from now on.
  await app.locator('.tabbar-logo').click();
  await expect(app.locator('.srv-server')).toHaveCount(1);
});

test('two accounts, one signed out: «Войти…» in place, and the board stays here too', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(90_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  await ann.ask('POST', '/spaces', { name: 'Анино' });
  await bob.ask('POST', '/spaces', { name: 'Борисово' });
  await bob.ask('POST', '/spaces', { name: 'Второе' });
  const app = await device.open();
  await known(app, server.url, 'anna');
  const row = (name: string) => app.locator('.srv-server').filter({ hasText: name });
  await row('Анна').getByRole('button').first().click();
  await app.locator('.srv-account').click();
  await app.getByRole('menuitem', { name: 'Войти с другой учёткой…' }).click();
  await signIn(app, 'boris');
  // Boris goes out, his row stays.
  await expect(app.locator('.srv-account')).toContainText('Борис');
  await app.locator('.srv-account').click();
  await app.getByRole('menuitem', { name: 'Выйти' }).click();
  await expect(row('Борис')).toContainText('Нужен пароль');

  await workspace(app, 'Дома');
  const id = await localBoard(app, 'План');
  await fromCanvas(app, id, send);
  const w = sending(app);
  // Whoever was there last is chosen; the other one needs a password.
  const who = w.getByLabel('Сервер');
  await expect(who.locator('option')).toHaveCount(3);
  await who.selectOption({ label: 'Gexogon · anna' });
  await expect(w.getByLabel('Пространство').locator('option:checked')).toHaveText('Анино');
  // Another one chosen and `Enter` at once: nothing goes to the one before it.
  await who.evaluate((el: HTMLSelectElement) => {
    el.selectedIndex = [...el.options].findIndex((o) => o.text === 'Gexogon · boris');
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.form?.requestSubmit();
  });
  await expect(w.getByRole('button', { name: 'Войти…' })).toBeEnabled();
  await expect(w.getByRole('alert')).toContainText('Вы вышли с сервера');
  await press(w, 'Войти…');
  await expect(app.getByLabel('Логин')).toHaveValue('boris');
  await signIn(app, 'boris');

  await expect(who.locator('option:checked')).toHaveText('Gexogon · boris');
  await w.getByLabel('Пространство').selectOption({ label: 'Второе' });
  await w.getByLabel('Оставить и на компьютере').check();
  await press(w, 'Перенести');
  await expect(toast(app)).toContainText('теперь и на сервере');
  expect(await drawn(app, id)).toBe(true);
  expect(await trashed(app)).toEqual([]);
  expect(await boards(bob)).toMatchObject([{ name: 'План', spaceName: 'Второе' }]);
  expect(await boards(ann)).toEqual([]);

  // The next board starts from where this one went, Anna's row or not.
  await fromCanvas(app, id, send);
  await expect(who.locator('option:checked')).toHaveText('Gexogon · boris');
  await expect(w.getByLabel('Пространство').locator('option:checked')).toHaveText('Второе');
  await app.keyboard.press('Escape');
  await expect(w).toHaveCount(0);
  await expect(app.locator('.workspace canvas').first()).toBeFocused();
});

test('a line that breaks harms nothing, and a repeat makes no second board', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(120_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const line = await wireTo(server);
  let app = await device.open();
  await known(app, line.url, 'anna');
  await workspace(app, 'Дома');
  const id = await localBoard(app, 'План');
  const w = () => sending(app);

  // Silent as the window opens: asked once more it answers, and the keys
  // stay on the button that was pressed.
  line.cut(true);
  await fromCanvas(app, id, send);
  await expect(w().getByRole('alert')).toHaveText('Сервер не отвечает');
  await w().getByRole('button', { name: 'Повторить' }).focus();
  line.cut(false);
  await app.keyboard.press('Enter');
  await expect(w().getByRole('button', { name: 'Перенести' })).toBeEnabled();
  await expect(w().getByRole('button', { name: 'Перенести' })).toBeFocused();
  await expect(w().getByRole('alert')).toHaveText('');

  // The server heard the board and took it; its word of it never came.
  line.cut(true);
  await press(w(), 'Перенести');
  await expect(w().getByRole('alert')).toContainText('Связь оборвалась. Доска на месте');
  await expect(w().getByRole('button', { name: 'Перенести' })).toBeFocused();
  expect(await boards(ann)).toHaveLength(1);
  expect(await drawn(app, id)).toBe(true);
  expect(await trashed(app)).toEqual([]);

  // The app is closed and started again: the same transfer goes on, to the same place.
  await device.close();
  line.cut(false);
  app = await device.open();
  await app.locator('.home-open').first().click();
  await onCanvas(app);
  await expect.poll(() => drawn(app, id)).toBe(true);
  await fromCanvas(app, id, send);
  await press(w(), 'Перенести');
  await expect(toast(app)).toContainText('теперь на сервере');
  await expect.poll(() => drawn(app, id)).toBe(false);
  const now = await boards(ann);
  expect(now).toMatchObject([{ name: 'План', spaceName: 'Моё пространство' }]);
  const { spaces } = await ann.ask<{ spaces: unknown[] }>('GET', '/spaces');
  expect(spaces).toHaveLength(1);
  await line.stop();
});

test('closed while the board is on its way: it stays here, and what came of it is told', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(90_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const app = await device.open();
  await known(app, server.url, 'anna');
  await workspace(app, 'Дома');
  const id = await localBoard(app, 'План');
  await fromCanvas(app, id, send);
  const w = sending(app);
  await expect(w.getByRole('button', { name: 'Перенести' })).toBeEnabled();
  const let_ = await held(app);
  await press(w, 'Перенести');
  // On its way: «Отмена» has the keys, the rest is off.
  await expect(w.getByRole('button', { name: 'Переношу…' })).toBeDisabled();
  await expect(w.getByRole('button', { name: 'Отмена' })).toBeFocused();
  await expect(w.getByLabel('Сервер')).toBeDisabled();
  await app.keyboard.press('Enter');
  await expect(w).toHaveCount(0);
  await let_();
  await expect(toast(app)).toContainText('всё же попала на сервер');
  expect(await drawn(app, id)).toBe(true);
  expect(await boards(ann)).toHaveLength(1);

  // Asked again it is the same transfer: one board there, and none here.
  await fromCanvas(app, id, send);
  await press(w, 'Перенести');
  await expect.poll(() => drawn(app, id)).toBe(false);
  expect(await boards(ann)).toHaveLength(1);
});

test('what a server does not take is said before the board leaves', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(90_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  await ann.ask('PUT', '/admin/settings', { creators: 'admins' });
  const app = await device.open();
  await known(app, server.url, 'boris');
  await workspace(app, 'Дома');
  const id = await localBoard(app, 'План');
  const w = sending(app);
  const go = w.getByRole('button', { name: 'Перенести' });

  // Boris makes no workspaces here, and is in none.
  await fromCanvas(app, id, send);
  await expect(w.getByRole('alert')).toContainText('Вам негде создать доску');
  await expect(go).toBeDisabled();
  await app.keyboard.press('Escape');
  const { id: space } = await ann.ask<{ id: string }>('POST', '/spaces', { name: 'Общее' });
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'editor' });

  // A locked board does not go to the trash: it stays here too, and the title says why.
  await app.evaluate(
    (id) =>
      (window as unknown as Win).__strataWs.core.apply(
        [{ op: 'setFlag', id, flag: 'lock', on: true }],
        { key: 'ws.change.flag', params: { name: '' } },
      ),
    id,
  );
  await fromCanvas(app, id, send);
  await expect(w.getByLabel('Пространство').locator('option')).toHaveText(['Общее']);
  await expect(go).toBeEnabled();
  await expect(w.getByLabel('Оставить и на компьютере')).toBeChecked();
  await expect(w.getByLabel('Оставить и на компьютере')).toBeDisabled();
  await expect(w.locator('.check')).toHaveAttribute('title', /под замком/);
  await app.keyboard.press('Escape');

  // The workspace is closed to him with the window open: it says so, the list
  // is the one of now, and the keys are where he pressed.
  const { id: other } = await ann.ask<{ id: string }>('POST', '/spaces', { name: 'Запасное' });
  await ann.ask('PUT', `/spaces/${other}/members/${bob.id}`, { role: 'editor' });
  await fromCanvas(app, id, send);
  const into = w.getByLabel('Пространство');
  await expect(into.locator('option')).toHaveCount(2);
  await into.selectOption({ label: 'Общее' });
  await ann.ask('DELETE', `/spaces/${space}/members/${bob.id}`);
  await go.focus();
  await app.keyboard.press('Enter');
  await expect(into.locator('option')).toHaveText(['Запасное']);
  await expect(w.getByRole('alert')).toContainText(/\S/);
  await expect(go).toBeFocused();
  await app.keyboard.press('Escape');

  // Larger than the server takes: both numbers, and nothing is sent.
  await saysMax(app, '"boardMax":9');
  await fromCanvas(app, id, send);
  await expect(w.getByRole('alert')).toContainText(
    /Доска весит [\d,]+ МБ, сервер берёт до [\d,]+ МБ/,
  );
  await expect(go).toBeDisabled();
  await app.keyboard.press('Escape');
  // One that knows nothing of boards brought is older than the app.
  await app.reload();
  await app.locator('.home-open').first().click();
  await onCanvas(app);
  await expect.poll(() => drawn(app, id)).toBe(true);
  await saysMax(app, '"boardOld":0');
  await fromCanvas(app, id, send);
  await expect(w.getByRole('alert')).toContainText(/\S/);
  await expect(go).toBeDisabled();
  expect(await boards(ann)).toEqual([]);
});

test('a board of a server is copied into a workspace here, and into a new one', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(120_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const { space, board } = await newBoard(ann, server, 'План');
  await write(ann.page, 300, 200, 'Осень');
  await comment(ann.page, space, board, 'Проверить');
  const app = await device.open();
  await workspace(app, 'Дома');
  await app.locator('.tabbar-logo').click();
  await app.locator('.home[data-profile]').waitFor();
  await known(app, server.url, 'anna');

  // From the server's home: the workspace opened last is chosen.
  await app.locator('.srv-server').getByRole('button').first().click();
  const more = app.getByRole('button', { name: MORE });
  await more.click();
  await app.getByRole('menuitem', { name: copy }).click();
  const w = copying(app);
  await expect(w.getByLabel('Пространство')).toBeFocused();
  await expect(w.getByLabel('Пространство').locator('option')).toHaveText([
    'Дома',
    'Новое пространство «План»',
  ]);
  await expect(w.getByLabel('Пространство').locator('option:checked')).toHaveText('Дома');
  await expect(w).toContainText('1 комментарий останется на сервере');
  await press(w, 'Скопировать');
  await expect(toast(app)).toContainText('Доска скопирована в «Дома»: План');
  await expect(more).toBeFocused();
  // The one on the server is as it was.
  expect(await boards(ann)).toMatchObject([{ id: board, name: 'План', space }]);

  // «Открыть»: its workspace here, and the board in its window, whole.
  await toast(app).getByRole('button', { name: 'Открыть' }).click();
  await onCanvas(app);
  await expect(app.locator('.board-window')).toBeVisible({ timeout: SLOW });
  await expect.poll(() => texts(app), { timeout: SLOW }).toEqual(['Осень']);
  await expect(app.locator('.workspace')).toHaveAttribute('data-nodes', '1');

  // From the board's own tab, into a new workspace named as the board.
  await app.locator('.tabbar-logo').click();
  await app.locator('.srv-server').getByRole('button').first().click();
  await app.locator('.srv-home').getByRole('button', { name: 'План' }).first().click();
  await boardShown(app);
  await app.locator('.srv-strip').getByRole('button', { name: MORE }).click();
  await app.getByRole('menuitem', { name: copy }).click();
  await w.getByLabel('Пространство').selectOption({ label: 'Новое пространство «План»' });
  await press(w, 'Скопировать');
  await expect(toast(app)).toContainText('Доска скопирована в «План»: План');
  await app.locator('.tabbar-logo').click();
  await app.getByRole('button', { name: 'На этом устройстве' }).click();
  await expect(app.locator('.home-name')).toHaveCount(2);
  await expect(app.locator('.home-name').filter({ hasText: 'План' })).toHaveCount(1);
});

test('a copy given up on the way is put nowhere; an older server says it is one', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(90_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  await plainBoard(ann, server, 'План');
  const app = await device.open();
  await known(app, server.url, 'anna');
  const enter = () => app.locator('.srv-server').getByRole('button').first().click();
  const ask = async () => {
    await app.getByRole('button', { name: MORE }).click();
    await app.getByRole('menuitem', { name: copy }).click();
  };
  await enter();
  await ask();
  const w = copying(app);
  // No workspace here yet: a new one, named as the board.
  await expect(w.getByLabel('Пространство').locator('option')).toHaveText([
    'Новое пространство «План»',
  ]);
  const let_ = await held(app, '/archive"');
  await press(w, 'Скопировать');
  await expect(w.getByRole('button', { name: 'Копирую…' })).toBeDisabled();
  await expect(w.getByRole('button', { name: 'Отмена' })).toBeFocused();
  await app.keyboard.press('Escape');
  await expect(w).toHaveCount(0);
  await let_();
  await app.getByRole('button', { name: 'На этом устройстве' }).click();
  await expect(app.locator('.srv-server')).toHaveCount(1);
  await expect(app.locator('.home-open')).toHaveCount(0);

  // A server of before boards were copied: said so, and no window.
  await saysMax(app, '"boardOld":0');
  await enter();
  await ask();
  await expect(app.locator('.shell-error')).toContainText('Сервер старее приложения');
  await expect(w).toHaveCount(0);
});

test('from «Ноды» and from 3D the way is the same', async ({ browser, server, device }) => {
  test.setTimeout(120_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const app = await device.open();
  await known(app, server.url, 'anna');
  await workspace(app, 'Дома');
  const id = await localBoard(app, 'План', 1);
  const row = (id: string) => app.locator(`[data-layer="${id}"] .layer-name`);
  await row(id).click({ button: 'right' });
  await app.getByRole('menuitem', { name: send }).click();
  await expect(sending(app).getByRole('button', { name: 'Перенести' })).toBeEnabled();
  await app.keyboard.press('Escape');
  // Only a board goes: a note's menu has no such row.
  await app.locator('.layer-name').filter({ hasText: 'Заметка 1' }).click({ button: 'right' });
  await expect(app.getByRole('menuitem').first()).toBeVisible();
  await expect(app.getByRole('menuitem', { name: send })).toHaveCount(0);
  await app.keyboard.press('Escape');

  await app.locator('.workspace canvas').first().focus();
  await app.keyboard.press('KeyM');
  await expect(app.locator('.workspace')).toHaveAttribute('data-view', '3d', { timeout: SLOW });
  const map = async <T>(f: (m: Map3d, id: string) => T) =>
    (await app.evaluateHandle(() => (window as unknown as Win).__strataWs.map())).evaluate(f, id);
  await expect.poll(() => map((m) => m.still), { timeout: SLOW }).toBe(true);
  const at = await map((m, id) => m.screenOf(id));
  if (!at) throw new Error('not on the picture');
  await app.mouse.click(at.x, at.y, { button: 'right' });
  await app.getByRole('menuitem', { name: send }).click();
  await press(sending(app), 'Перенести');
  await expect(toast(app)).toContainText('Доска теперь на сервере: План');
  await expect.poll(() => map((m) => m.idNamed('План')), { timeout: SLOW }).toBeNull();
  await expect(app.locator('.workspace')).toHaveAttribute('data-view', '3d');
  expect(await trashed(app)).toEqual(['План']);
  expect(await boards(ann)).toHaveLength(1);
});

test('in a browser a board comes as a file, and the app opens it', async ({
  browser,
  server,
  page,
}) => {
  test.setTimeout(90_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const { space, board } = await newBoard(ann, server, 'План');
  await write(ann.page, 300, 200, 'Осень');
  const w = copying(ann.page);
  await ann.page.locator('.srv-strip').getByRole('button', { name: MORE }).click();
  await ann.page.getByRole('menuitem', { name: copy }).click();
  await expect(w.getByLabel('Файл')).toHaveValue('План.strata.zip');
  const [file] = await Promise.all([ann.page.waitForEvent('download'), press(w, 'Скачать')]);
  expect(file.suggestedFilename()).toBe('План.strata.zip');
  await expect(w).toHaveCount(0);

  // From the canvas of its workspace the same.
  await ann.page.goto(`${server.url}/w/${space}`);
  await onCanvas(ann.page);
  await fromCanvas(ann.page, board, copy);
  await expect(w.getByLabel('Файл')).toHaveValue('План.strata.zip');
  await ann.page.keyboard.press('Escape');
  await expect(ann.page.locator('.workspace canvas').first()).toBeFocused();

  await page.goto('/?plain');
  await page.locator('input[type="file"][accept*="zip"]').setInputFiles(await file.path());
  await onCanvas(page);
  await expect(page.locator('.workspace')).toHaveAttribute('data-nodes', '1');
  const names = await page.evaluate(() =>
    [...((window as unknown as Win).__strataWs.graph()?.nodes.values() ?? [])].map((n) => n.name),
  );
  expect(names).toEqual(['План']);
});

test('one copies what one sees: a viewer too, a guest and a stranger not', async ({
  browser,
  server,
}) => {
  test.setTimeout(90_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { space, board } = await plainBoard(ann, server, 'План');
  const path = `/spaces/${space}/boards/${board}`;
  // Closed to him it is not there, by any way.
  const asked = (who: Person) =>
    who.page
      .context()
      .request.get(`${server.url}/api/v1${path}/archive`, { headers: { 'x-gexogon': '1' } })
      .then((r) => r.status());
  expect(await asked(bob)).toBe(404);

  await ann.ask('PUT', `${path}/people/${bob.id}`, { role: 'viewer' });
  await bob.page.goto(`${server.url}/w/${space}/n/${board}`);
  await boardShown(bob.page);
  await bob.page.locator('.srv-strip').getByRole('button', { name: MORE }).click();
  await bob.page.getByRole('menuitem', { name: copy }).click();
  await expect(copying(bob.page).getByRole('button', { name: 'Скачать' })).toBeEnabled();
  expect(await asked(bob)).toBe(200);

  // By a link and with no account one looks, and that is all.
  await ann.ask('PUT', `${path}/link`, { role: 'editor' });
  const { link } = await ann.ask<{ link: { token: string } }>('GET', `${path}/access`);
  const guest = await (await browser.newContext({ locale: 'ru-RU' })).newPage();
  await guest.goto(`${server.url}/b/${link.token}`);
  await boardShown(guest);
  await expect(guest.getByRole('button', { name: /^Действия/ })).toHaveCount(0);
});

// The same frames in both languages, nothing cut, all of it on the smallest
// window of the app (07 §8, NFR-118).
for (const { viewport, deviceScaleFactor } of LAYOUTS.filter((l) => l.deviceScaleFactor !== 1.5)) {
  test(`windows of a board's transfer ${viewport.width}×${viewport.height} @${deviceScaleFactor}`, async ({
    browser,
    server,
  }, testInfo) => {
    test.setTimeout(120_000);
    const name = 'План запуска осенней коллекции';
    const ann = await join(browser, server, 'Анна Константинопольская', 'anna');
    await ann.ask('PUT', '/admin/settings', { name: 'Студия осенних коллекций' });
    const { space, board } = await plainBoard(ann, server, name);
    const { root } = (await call(ann.page, space, { call: 'workspace' })) as { root: string };
    const other = newId();
    await call(ann.page, space, {
      call: 'apply',
      ops: [
        { op: 'createNode', id: other, kind: 'note', name: 'Заметка', net: root, x: 200, y: 0 },
        { op: 'connect', from: board, to: other },
      ],
      label: { key: 'create' },
    });
    await comment(ann.page, space, board, 'Раз');
    await comment(ann.page, space, board, 'Два');
    const frames = new Map<string, unknown>();
    for (const locale of ['ru-RU', 'en-US']) {
      const ru = locale === 'ru-RU';
      const options = { viewport, deviceScaleFactor, locale };
      const device = await Device.make(browser, options);
      const page = await device.open();
      /** One window in one language: whole, inside the screen, and as in the other one. */
      const see = async (what: string, scope = '.srv-move', on = page) => {
        await on.locator(scope).first().waitFor();
        expect(await overflowing(on, scope), `${what} ${locale}`).toEqual([]);
        expect(await outside(on, scope), `${what} ${locale}`).toEqual([]);
        const b = await box(on, scope);
        expect(b.x, what).toBeGreaterThanOrEqual(0);
        expect(b.y, what).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width, what).toBeLessThanOrEqual(viewport.width);
        expect(b.y + b.height, what).toBeLessThanOrEqual(viewport.height);
        // It has come in whole (07 §8.2): the picture is of the window, not of its way.
        await on.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
        await on.screenshot({ path: testInfo.outputPath(`${what} ${locale}.png`) });
        const was = frames.get(what);
        if (was) expect(b, what).toEqual(was);
        else frames.set(what, b);
        return b;
      };
      const item = (on: Page, key: string) => on.getByRole('menuitem', { name: key });
      const words = ru
        ? { send, copy, server: 'Сервер', move: 'Перенести', cancel: 'Отмена' }
        : {
            send: 'Move to a server…',
            copy: 'Copy to this computer…',
            server: 'Server',
            move: 'Move',
            cancel: 'Cancel',
          };
      await workspace(page, ru ? 'Дома' : 'Home');
      const id = await localBoard(page, name, 3);
      const ask = async () => {
        const row = page.locator(`[data-layer="${id}"] .layer-name`);
        await row.click({ button: 'right' });
        await item(page, words.send).click();
      };
      await ask();
      await see('connect', '.srv-connect');
      await page.locator('.srv-connect input').fill(server.url);
      await page.keyboard.press('Enter');
      await see('door', '.srv-sign');
      await signIn(page, 'anna');
      const go = page.locator('.srv-move-go');
      await expect(go).toBeEnabled();
      const as = await see('send');
      // What the server says, and the board on its way: the window stays as it was.
      const gate = await held(page);
      await go.click();
      await expect(go).toBeDisabled();
      expect(await see('sending')).toEqual(as);
      await page.getByRole('button', { name: words.cancel }).click();
      await gate();
      await page.locator('.toast').waitFor();
      await see('late', '.toast');
      await saysMax(page, '"boardMax":9');
      await ask();
      await page.locator('.srv-move .srv-failure').filter({ hasText: /\S/ }).waitFor();
      await expect(go).toBeDisabled();
      expect(await see('too large')).toEqual(as);
      await page.keyboard.press('Escape');

      // The other way: from the server's home in the app, and in a browser.
      await page.locator('.tabbar-logo').click();
      await page.locator('.srv-server').getByRole('button').first().click();
      await page.locator('.srv-board .srv-more').last().click();
      await item(page, words.copy).click();
      await see('copy');
      await page.keyboard.press('Escape');
      await device.stop();

      const web = await browser.newContext({
        ...options,
        storageState: await ann.page.context().storageState(),
      });
      const tab = await web.newPage();
      await tab.goto(`${server.url}/w/${space}/n/${board}`);
      await boardShown(tab);
      await tab.locator('.srv-strip .srv-more').click();
      await item(tab, words.copy).click();
      await see('file', '.srv-move', tab);
      await web.close();
      // The board the first language left there is not the second one's.
      const ids = (await boards(ann)).map((b) => b.id).filter((b) => b !== board);
      const label = { key: 'trash' };
      await call(ann.page, space, { call: 'apply', ops: [{ op: 'trash', ids }], label });
      expect(await boards(ann)).toHaveLength(1);
    }
  });
}
