import type { Page } from '@playwright/test';
import { Device, test } from './device';
import { expect } from './fixtures';
import { box, LAYOUTS, overflowing } from './helpers';
import {
  boardShown,
  join,
  newBoard,
  outside,
  PASSWORD,
  type Person,
  plainBoard,
  type TestServer,
  write,
} from './server';

// The servers of a device (11 §7.5, ADR-0018): the desktop app's page with the
// shell's own keeper of servers behind it, against a real `strata serve`. One
// gives an address and a password once; after that a server is one press away.

const rows = (page: Page) => page.locator('.srv-server');
const connect = (page: Page) => page.getByRole('button', { name: 'Подключиться к серверу…' });
const onServerHome = (page: Page) => page.locator('.srv-home');

/** «Подключиться к серверу…» with an address, by hand. */
async function reach(page: Page, address: string) {
  await connect(page).click();
  const field = page.getByRole('dialog').getByLabel('Адрес сервера');
  await expect(field).toBeFocused();
  await field.fill(address);
  await page.keyboard.press('Enter');
}

/** The door of a server: a login and a password. */
async function signIn(page: Page, login: string, password = PASSWORD) {
  await page.getByLabel('Логин').fill(login);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.keyboard.press('Enter');
}

const host = (server: TestServer) => new URL(server.url).host;

/** The path of a board's link, open with `role`. */
async function linkOf(owner: Person, space: string, board: string, role: string) {
  const at = `/spaces/${space}/boards/${board}`;
  await owner.ask('PUT', `${at}/link`, { role });
  const { link } = await owner.ask<{ link: { token: string } }>('GET', `${at}/access`);
  return `/b/${link.token}`;
}

/** The list asks its servers again now, not on its next turn. */
const askNow = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));

test('an address once, a password once: then a server is one press away', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(60_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  await ann.ask('PUT', '/admin/settings', { name: 'Студия' });
  await newBoard(ann, server, 'План');

  let app = await device.open();
  // No server is known: no list of them, only the way to the first one.
  await expect(rows(app)).toHaveCount(0);
  await expect(app.getByRole('heading', { name: 'Серверы' })).toHaveCount(0);

  // What is wrong with an address is said, and the address stays to be corrected.
  await reach(app, 'не адрес');
  const window = app.getByRole('dialog', { name: 'Подключение' });
  await expect(window.getByRole('alert')).toContainText('Это не адрес');
  await expect(window.getByLabel('Адрес сервера')).toBeFocused();
  await window.getByLabel('Адрес сервера').fill('127.0.0.1:9');
  await app.keyboard.press('Enter');
  await expect(window.getByRole('alert')).toContainText('Не отвечает');
  await window.getByLabel('Адрес сервера').fill(host(server));
  await app.keyboard.press('Enter');

  // The door says which server it is and where.
  await expect(app.getByRole('heading', { name: 'Студия' })).toBeVisible();
  await expect(app.locator('.srv-sign')).toContainText(host(server));
  await signIn(app, 'anna');
  await expect(onServerHome(app)).toContainText('План');
  await expect(app.locator('.srv-crumb')).toContainText('Студия');

  // The app starts again: one press, and the board is there to draw on.
  await device.close();
  app = await device.open();
  await expect(rows(app)).toHaveCount(1);
  await expect(rows(app)).toContainText('Студия');
  await expect(rows(app)).toContainText(host(server));
  await expect(rows(app)).toContainText('Анна');
  await app.getByTitle('Войти на «Студия» как Анна (anna)').click();
  await onServerHome(app).getByRole('button', { name: 'План' }).first().click();
  await boardShown(app);
  await write(app, 300, 200, 'С устройства');

  // The page was never told a token, and the server's password is nowhere.
  const tokens = Object.values(await device.keys());
  expect(tokens).toHaveLength(1);
  const kept = await app.evaluate(() => JSON.stringify(localStorage) + document.cookie);
  expect(kept).not.toContain(tokens[0]);
  expect(kept).not.toContain(PASSWORD);
});

test('the welcome is for the start of the app, not for a return from a server', async ({
  browser,
  server,
}) => {
  await join(browser, server, 'Анна', 'anna');
  const device = await Device.make(browser, { storageState: { cookies: [], origins: [] } });
  const app = await device.open();
  const welcome = app.getByRole('dialog', { name: 'Добро пожаловать' });
  await expect(welcome).toBeVisible();
  await app.keyboard.press('Escape');
  await reach(app, server.url);
  await signIn(app, 'anna');
  await app.getByRole('button', { name: 'На этом устройстве' }).click();
  await expect(rows(app)).toHaveCount(1);
  await expect(welcome).toHaveCount(0);
  await device.stop();
});

test('two accounts of one server: a row each, and one goes from one to the other', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(60_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  await join(browser, server, 'Борис', 'boris');
  await newBoard(ann, server, 'План');
  const app = await device.open();
  await reach(app, server.url);
  await signIn(app, 'anna');
  await expect(onServerHome(app)).toContainText('План');

  // Another account of the same server, from inside.
  await app.locator('.srv-account').click();
  await app.getByRole('menuitem', { name: 'Войти с другой учёткой…' }).click();
  await expect(app.getByLabel('Логин')).toHaveValue('');
  await signIn(app, 'boris');
  await expect(app.locator('.srv-account')).toContainText('Борис');
  await expect(onServerHome(app)).not.toContainText('План');

  // Back to the first one in one press, with no password.
  await app.locator('.srv-account').click();
  await app.getByRole('menuitem', { name: 'Войти как Анна' }).click();
  await expect(app.locator('.srv-account')).toContainText('Анна');
  await expect(onServerHome(app)).toContainText('План');

  await app.getByRole('button', { name: 'На этом устройстве' }).click();
  await expect(rows(app)).toHaveCount(2);
  await rows(app).filter({ hasText: 'Борис' }).getByRole('button').first().click();
  await expect(app.locator('.srv-account')).toContainText('Борис');
});

test('a server that is silent says so, and the way in is there again as it is back', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(60_000);
  await join(browser, server, 'Анна', 'anna');
  const app = await device.open();
  await reach(app, server.url);
  await signIn(app, 'anna');
  await expect(onServerHome(app)).toBeVisible();
  await app.getByRole('button', { name: 'На этом устройстве' }).click();
  await expect(rows(app)).not.toContainText('Нет связи');

  await server.down();
  await askNow(app);
  await expect(rows(app)).toContainText('Нет связи');
  await rows(app).getByRole('button').first().click();
  await expect(app.getByRole('heading', { name: 'Сервер не отвечает' })).toBeVisible();
  // It comes in by itself as the server is back.
  await server.up();
  await expect(app.locator('.srv-account')).toContainText('Анна', { timeout: 15_000 });
  await app.getByRole('button', { name: 'На этом устройстве' }).click();
  await expect(rows(app)).not.toContainText('Нет связи');
});

test('a password reset asks for the password alone', async ({ browser, server, device }) => {
  test.setTimeout(60_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  let app = await device.open();
  await reach(app, server.url);
  await signIn(app, 'boris');
  await expect(app.locator('.srv-account')).toContainText('Борис');
  await device.close();

  const { password } = await ann.ask<{ password: string }>(
    'POST',
    `/admin/accounts/${bob.id}/reset`,
  );
  app = await device.open();
  await rows(app).getByRole('button').first().click();
  await expect(app.getByLabel('Логин')).toHaveValue('boris');
  await expect(app.getByLabel('Пароль', { exact: true })).toBeFocused();
  await expect(app.locator('.srv-sign')).toContainText('Вход на этом устройстве закончился');
  await app.keyboard.type(password);
  await app.keyboard.press('Enter');
  await expect(app.getByRole('heading', { name: 'Новый пароль' })).toBeVisible();
  await app.keyboard.type('e2e-only-another');
  await app.keyboard.press('Enter');
  await expect(app.locator('.srv-account')).toContainText('Борис');

  await device.close();
  app = await device.open();
  await rows(app).getByRole('button').first().click();
  await expect(app.locator('.srv-account')).toContainText('Борис');
});

test('signing out ends it on the server and leaves the row; forgetting takes the row', async ({
  browser,
  server,
  device,
}) => {
  test.setTimeout(60_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  const app = await device.open();
  await reach(app, server.url);
  await signIn(app, 'anna');
  await expect(onServerHome(app)).toBeVisible();
  const [token] = Object.values(await device.keys());
  const asked = () =>
    ann.page
      .context()
      .request.get(`${server.url}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } })
      .then((r) => r.status());

  await app.locator('.srv-account').click();
  await app.getByRole('menuitem', { name: 'Выйти' }).click();
  await expect(rows(app)).toContainText('Нужен пароль');
  expect(await asked()).toBe(401);
  expect(await device.keys()).toEqual({});
  await rows(app).getByRole('button').first().click();
  await expect(app.getByLabel('Логин')).toHaveValue('anna');
  // `Esc` in the door: back to the device.
  await app.keyboard.press('Escape');

  await rows(app)
    .getByRole('button', { name: /^Действия/ })
    .click();
  await app.getByRole('menuitem', { name: 'Забыть' }).click();
  const question = app.getByRole('alertdialog');
  await expect(question).toContainText('Учётка anna');
  await expect(question.getByRole('button', { name: 'Отмена' })).toBeFocused();
  await question.getByRole('button', { name: 'Забыть' }).click();
  await expect(rows(app)).toHaveCount(0);
  await expect(connect(app)).toBeFocused();
});

test('a link of a board is an address: it opens the board', async ({ browser, server, device }) => {
  test.setTimeout(60_000);
  const ann = await join(browser, server, 'Анна', 'anna');
  await join(browser, server, 'Борис', 'boris');
  const { space, board } = await newBoard(ann, server, 'План');
  await write(ann.page, 300, 200, 'Осень');
  const link = await linkOf(ann, space, board, 'editor');

  const app = await device.open();
  await reach(app, server.url + link);
  // To look at it an account is not needed; to draw on it, it is.
  await boardShown(app);
  await expect(app.locator('.srv-guest-bar')).toContainText('План');
  await app.getByRole('button', { name: 'Войти', exact: true }).click();
  await signIn(app, 'boris');
  await boardShown(app);
  await write(app, 300, 300, 'Борис с устройства');

  // Known now, the same link opens the board at once.
  await app.getByRole('tab', { name: 'Главная' }).or(app.locator('.tabbar-logo')).first().click();
  await app.getByRole('button', { name: 'На этом устройстве' }).click();
  await reach(app, server.url + link);
  await boardShown(app);
  await expect(app.locator('.srv-account')).toContainText('Борис');
});

for (const { viewport, deviceScaleFactor } of LAYOUTS.filter((l) => l.deviceScaleFactor !== 1.5)) {
  test(`windows of the device's servers ${viewport.width}×${viewport.height} @${deviceScaleFactor}`, async ({
    browser,
    server,
  }, testInfo) => {
    test.setTimeout(90_000);
    const ann = await join(browser, server, 'Анна Константинопольская', 'anna');
    await ann.ask('PUT', '/admin/settings', { name: 'Студия осенних коллекций' });
    const { space, board } = await plainBoard(ann, server, 'План запуска осенней коллекции');
    const link = await linkOf(ann, space, board, 'viewer');
    const frames = new Map<string, unknown>();
    for (const locale of ['ru-RU', 'en-US']) {
      const ru = locale === 'ru-RU';
      const device = await Device.make(browser, { viewport, deviceScaleFactor, locale });
      const page = await device.open();
      /** One window in one language: whole, inside the screen, and as in the other one. */
      const see = async (name: string, scope: string, same = true) => {
        await page.locator(scope).first().waitFor();
        expect(await overflowing(page, scope), `${name} ${locale}`).toEqual([]);
        expect(await outside(page, scope), `${name} ${locale}`).toEqual([]);
        const b = await box(page, scope);
        expect(b.x, name).toBeGreaterThanOrEqual(0);
        expect(b.y, name).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width, name).toBeLessThanOrEqual(viewport.width);
        expect(b.y + b.height, name).toBeLessThanOrEqual(viewport.height);
        await page.screenshot({ path: testInfo.outputPath(`${name} ${locale}.png`) });
        if (!same) return;
        const was = frames.get(name);
        if (was) expect(b, name).toEqual(was);
        else frames.set(name, b);
      };
      const open = page.getByRole('button', {
        name: ru ? 'Подключиться к серверу…' : 'Connect to a server…',
      });
      await see('home without servers', '.home', false);
      await open.click();
      await see('connect', '.srv-connect');
      await page.locator('.srv-connect input').fill('127.0.0.1:9');
      await page.keyboard.press('Enter');
      await page.locator('.srv-connect [role="alert"]').filter({ hasText: /\S/ }).waitFor();
      await see('connect refused', '.srv-connect');
      await page.locator('.srv-connect input').fill(server.url + link);
      await page.keyboard.press('Enter');
      await boardShown(page);
      await see('guest', '.srv-guest-bar');
      await page.locator('.srv-guest-in').click();
      await see('door', '.srv-sign');
      await page.getByLabel(ru ? 'Логин' : 'Login').fill('anna');
      await page.getByLabel(ru ? 'Пароль' : 'Password', { exact: true }).fill(PASSWORD);
      await page.keyboard.press('Enter');
      await boardShown(page);
      await page.locator('.tabbar-logo').click();
      await see('home of a server', '.srv-home', false);
      await page.locator('.srv-account').click();
      await see('account menu', '.context-menu', false);
      await page.keyboard.press('Escape');
      await page.locator('.srv-crumb-back').click();
      await see('home', '.home', false);
      await see('servers', '.srv-servers', false);
      await page
        .locator('.srv-server .srv-more')
        .or(page.locator('.srv-server button').last())
        .first()
        .click();
      await page.getByRole('menuitem').last().click();
      await see('forget', '.dialog');
      await page.keyboard.press('Escape');
      await device.stop();
    }
  });
}
