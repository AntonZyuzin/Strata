import type { Browser, Page } from '@playwright/test';
import { expect } from './fixtures';
import { box, contrastOf, LAYOUTS, overflowing, tabKey } from './helpers';
import {
  boardShown,
  browserOf,
  call,
  type Hooked,
  join,
  newBoard,
  outside,
  type Person,
  type TestServer,
  test,
  write,
} from './server';

// Comments on a board, as in Figma (05 §15, 06 §20, ADR-0019): people at
// browsers of their own against a real `strata serve`.

const card = (page: Page) => page.locator('.cmt-card');
const pin = (page: Page) => page.locator('button.cmt-pin');
const said = (page: Page) => card(page).locator('.cmt-text');

/** Ann's board, open; Boris has `role` on it, and has not come yet. */
async function scene(browser: Browser, server: TestServer, role: string) {
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const at = await newBoard(ann, server, 'План');
  const link = `${server.url}/w/${at.space}/n/${at.board}`;
  await ann.ask('PUT', `/spaces/${at.space}/boards/${at.board}/people/${bob.id}`, { role });
  return { ann, bob, link, ...at };
}

async function come(who: Person, link: string) {
  await who.page.goto(link);
  await boardShown(who.page);
}

/** A thread put by a click with the comment mode on, which it leaves on. */
async function say(page: Page, x: number, y: number, text: string) {
  const mode = page.getByRole('button', { name: 'Комментарии', exact: true });
  if ((await mode.getAttribute('aria-pressed')) !== 'true') await mode.click();
  const b = await box(page, '.board-stage');
  const was = await pin(page).count();
  await page.mouse.click(b.x + x, b.y + y);
  await expect(page.getByRole('combobox', { name: 'Напишите комментарий' })).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(card(page)).toHaveCount(0);
  await expect(pin(page)).toHaveCount(was + 1);
}

/** The board's own box of a pin's point: the lower left corner. */
async function pointOf(page: Page, n = 0) {
  const p = await pin(page).nth(n).boundingBox();
  const b = await box(page, '.board-stage');
  if (!p) throw new Error('no pin');
  return { x: Math.round(p.x - b.x), y: Math.round(p.y + p.height - b.y) };
}

/** The `n`-th pin from the first: the same at whoever looks, however they look. */
async function apart(page: Page, n: number) {
  const [one, it] = [await pointOf(page, 0), await pointOf(page, n)];
  return { x: it.x - one.x, y: it.y - one.y };
}

test('one is named, comes by the bell, answers; resolved, the thread is put away', async ({
  browser,
  server,
}) => {
  const { ann, bob } = await scene(browser, server, 'commenter');
  const [a, b] = [ann.page, bob.page];
  await b.goto(server.url);
  await expect(b.getByRole('button', { name: 'Уведомления', exact: true })).toBeVisible();

  // The name is taken from the list by the keys, and what is typed after it stands after it.
  await a.locator('.board-window').focus();
  await a.keyboard.press('KeyC');
  const stage = await box(a, '.board-stage');
  await a.mouse.click(stage.x + 300, stage.y + 260);
  await a.keyboard.type('Другой заголовок, @бо');
  await expect(a.getByRole('option')).toHaveText(['ББорисboris']);
  await a.keyboard.press('Enter');
  await a.keyboard.type('посмотри https://example.com/a');
  await a.keyboard.press('Enter');
  await expect(card(a)).toHaveCount(0);
  await expect(pin(a)).toHaveCount(1);
  expect(await pointOf(a)).toEqual({ x: 300, y: 260 });

  // He is told on his home, and led to the thread with the field ready.
  await b.getByRole('button', { name: 'Уведомления, новых: 1' }).click();
  await b.getByRole('button', { name: /Анна упоминает вас/ }).click();
  await boardShown(b);
  await expect(said(b)).toHaveText(['Другой заголовок, @Борис посмотри https://example.com/a']);
  await expect(card(b).getByRole('link')).toHaveAttribute('href', 'https://example.com/a');
  await expect(b.getByRole('button', { name: 'Уведомления', exact: true })).toBeVisible();
  await expect(b.getByRole('combobox', { name: 'Ответить' })).toBeFocused();
  await b.keyboard.type('Меняю');
  await b.keyboard.press('Enter');
  await expect(said(b)).toHaveCount(2);

  // She sees it come: by the bell, by the pin's mark, in the list. Read, it is not new.
  await expect(a.getByRole('button', { name: 'Уведомления, новых: 1' })).toBeVisible();
  await expect(a.getByRole('button', { name: /^Не прочитано\. Анна: / })).toBeVisible();
  await expect(a.locator('.cmt-row')).toContainText('1 ответ');
  await a.locator('.cmt-row').click();
  await expect(said(a).nth(1)).toHaveText('Меняю');
  await expect(a.locator('.cmt-dot')).toHaveCount(0);
  await expect(a.getByRole('button', { name: 'Уведомления', exact: true })).toBeVisible();

  // A sign given, and given by the other too.
  await said(a).nth(1).hover();
  await card(a).getByRole('button', { name: 'Реакция' }).nth(1).click();
  await a.getByRole('menuitem', { name: '🎉' }).click();
  const chip = card(b).getByRole('button', { name: '🎉 — Анна' });
  await chip.click();
  await expect(card(a).getByRole('button', { name: '🎉 — Анна, Борис' })).toHaveText('🎉2');

  // Resolved, it goes from the board and the list at both; found again by the filter.
  await card(b).getByRole('button', { name: 'Отметить решённой' }).click();
  await expect(card(a).getByRole('heading')).toHaveText('Решено');
  await a.keyboard.press('Escape');
  await expect(pin(a)).toHaveCount(0);
  await expect(a.locator('.cmt-side')).toContainText('Все ветки решены');
  await a.getByRole('button', { name: 'Что показывать' }).click();
  await a.getByRole('menuitemcheckbox', { name: 'Показать решённые' }).click();
  await a.locator('.cmt-row').click();
  // An answer opens it again.
  await a.keyboard.type('Ещё не всё');
  await a.keyboard.press('Enter');
  await expect(card(b).getByRole('heading')).toHaveText('Комментарий');
  await expect(said(b)).toHaveCount(3);
});

test('a pin stands in the scene, rides with its item, is dragged; close ones are one', async ({
  browser,
  server,
}) => {
  const { ann, bob, link } = await scene(browser, server, 'editor');
  const [a, b] = [ann.page, bob.page];
  await come(bob, link);
  await say(a, 300, 260, 'Первый');
  await say(a, 340, 300, 'Второй');
  await expect(pin(b)).toHaveCount(2);

  // Moved and zoomed with the board; far away the two are one, and a click parts them.
  const view = (page: Page, zoom: number) =>
    page.evaluate((zoom) => {
      const h = (window as unknown as Hooked).__strataBoard;
      const c = h?.camera();
      const stage = document.querySelector('.board-stage');
      if (!h || !c || !stage) return;
      h.view(
        stage.clientWidth / 2 / c.zoom - c.scrollX,
        stage.clientHeight / 2 / c.zoom - c.scrollY,
        zoom,
      );
    }, zoom);
  await view(a, 0.25);
  await expect(pin(a)).toHaveCount(1);
  await a.getByRole('button', { name: 'Комментариев рядом: 2' }).click();
  await expect(pin(a)).toHaveCount(2);
  await view(a, 1);

  // Over a pin the wheel moves the board, not the page.
  const p = await pointOf(a);
  const s = await box(a, '.board-stage');
  await a.mouse.move(s.x + p.x + 10, s.y + p.y - 12);
  await a.mouse.wheel(0, 100);
  await expect.poll(async () => (await pointOf(a)).y).toBeLessThan(p.y - 50);

  // Dragged by an editor who did not write it: it stands anew at both.
  const from = await pin(b).nth(1).boundingBox();
  if (!from) throw new Error('no pin');
  await b.mouse.move(from.x + 10, from.y + 10);
  await b.mouse.down();
  await b.mouse.move(from.x + 60, from.y + 90, { steps: 4 });
  await b.mouse.up();
  await expect(card(b)).toHaveCount(0);
  const now = await pointOf(b, 1);
  const stage = await box(b, '.board-stage');
  expect(now).toEqual({
    x: Math.round(from.x + 50 - stage.x),
    y: Math.round(from.y + from.height + 80 - stage.y),
  });
  const his = await apart(b, 1);
  await expect.poll(() => apart(a, 1)).toEqual(his);

  // On an item, it goes where the item goes.
  await a.getByRole('button', { name: 'Комментарии', exact: true }).click();
  await write(a, 600, 200, 'Предмет');
  const at = await box(a, '.board-stage');
  await say(a, 606, 203, 'О предмете');
  await expect(pin(b)).toHaveCount(3);
  const before = await apart(b, 2);
  // The tool of moving leaves the mode as well.
  await a.locator('.board-window').focus();
  await a.keyboard.press('KeyV');
  await a.mouse.move(at.x + 650, at.y + 203);
  await a.mouse.down();
  await a.mouse.move(at.x + 750, at.y + 253, { steps: 5 });
  await a.mouse.up();
  await expect.poll(() => apart(b, 2)).toEqual({ x: before.x + 100, y: before.y + 50 });
});

test("one's words are one's own to change; the board's owner may delete any", async ({
  browser,
  server,
}) => {
  const { ann, bob, link } = await scene(browser, server, 'commenter');
  const [a, b] = [ann.page, bob.page];
  await come(bob, link);
  await say(b, 300, 260, 'Опечатк');
  await pin(b).click();
  const more = card(b).getByRole('button', { name: 'Действия с комментарием' });
  await said(b).hover();
  await more.click();
  await b.getByRole('menuitem', { name: 'Изменить' }).click();
  await b.keyboard.type('а');
  await b.keyboard.press('Enter');
  await expect(said(b)).toHaveText('Опечатка');
  await expect(card(b)).toContainText('изменено');

  await pin(a).click();
  await expect(said(a)).toHaveText('Опечатка');
  await a.keyboard.type('Вижу');
  await a.keyboard.press('Enter');
  await expect(said(b)).toHaveCount(2);
  // His are not hers to change, only to delete; hers are not his at all.
  await said(a).first().hover();
  await card(a).getByRole('button', { name: 'Действия с комментарием' }).first().click();
  await expect(a.getByRole('menuitem')).toHaveText(['Удалить…']);
  await a.keyboard.press('Escape');
  await said(b).nth(1).hover();
  await expect(card(b).getByRole('button', { name: 'Действия с комментарием' })).toHaveCount(1);

  // The first words are the whole thread: asked about, the answer is «Отмена» first.
  await card(a).getByRole('button', { name: 'Действия с веткой' }).click();
  await a.getByRole('menuitem', { name: 'Удалить…' }).click();
  const ask = a.getByRole('alertdialog');
  await expect(ask).toContainText('Удалить всю ветку?');
  await expect(ask.getByRole('button', { name: 'Отмена' })).toBeFocused();
  await ask.getByRole('button', { name: 'Удалить', exact: true }).click();
  for (const page of [a, b]) {
    await expect(card(page)).toHaveCount(0);
    await expect(pin(page)).toHaveCount(0);
  }
});

test('one who only looks reads and does not write, nor past the interface', async ({
  browser,
  server,
}) => {
  const { ann, bob, link, space, board } = await scene(browser, server, 'viewer');
  await say(ann.page, 300, 260, 'Для всех');
  await come(bob, link);
  const b = bob.page;
  await b.getByRole('button', { name: 'Комментарии', exact: true }).click();
  const stage = await box(b, '.board-stage');
  await b.mouse.click(stage.x + 500, stage.y + 300);
  await expect(card(b)).toHaveCount(0);
  await b.locator('.cmt-row').click();
  await expect(said(b)).toHaveText(['Для всех']);
  await expect(card(b).locator('textarea')).toHaveCount(0);
  await expect(card(b).getByRole('button', { name: 'Отметить решённой' })).toHaveCount(0);
  const at = { x: 0, y: 0 };
  expect(
    await call(b, space, { call: 'startThread', canvas: board, at, text: 'Мимо' }),
  ).toMatchObject({ type: 'error', code: 'forbidden' });

  // By the link without an account the board alone: what the team says of it is theirs.
  const { token } = await ann.ask<{ token: string }>(
    'PUT',
    `/spaces/${space}/boards/${board}/link`,
    { role: 'viewer' },
  );
  const guest = await browserOf(browser, server);
  await guest.goto(`${server.url}/b/${token}`);
  await boardShown(guest);
  await say(ann.page, 420, 300, 'Между нами');
  await expect(pin(b)).toHaveCount(2);
  await expect(pin(guest)).toHaveCount(0);
  await expect(guest.getByRole('button', { name: 'Комментарии', exact: true })).toHaveCount(0);
});

test('two of one name are told apart: each named is the one chosen', async ({
  browser,
  server,
}) => {
  const { ann, bob, link, space, board } = await scene(browser, server, 'commenter');
  const twin = await join(browser, server, 'Борис', 'boris2');
  await ann.ask('PUT', `/spaces/${space}/boards/${board}/people/${twin.id}`, { role: 'viewer' });
  const a = ann.page;
  await a.getByRole('button', { name: 'Комментарии', exact: true }).click();
  const b = await box(a, '.board-stage');
  await a.mouse.click(b.x + 300, b.y + 260);
  const field = a.getByRole('combobox', { name: 'Напишите комментарий' });
  await expect(field).toBeFocused();
  for (const login of ['boris2', 'boris']) {
    await a.keyboard.type('@бор');
    await expect(a.getByRole('option')).toHaveCount(2);
    await a
      .getByRole('option')
      .filter({ hasText: new RegExp(`${login}$`) })
      .click();
  }
  await expect(field).toHaveValue('@Борис (boris2) @Борис (boris) ');
  await a.keyboard.press('Enter');
  await expect(pin(a)).toHaveCount(1);
  const { threads } = (await call(a, space, { call: 'threads', canvas: board })) as {
    threads: { comments: { text: string }[] }[];
  };
  expect(threads[0]?.comments[0]?.text).toBe(`<@${twin.id}> <@${bob.id}>`);
  // Read back they are told apart too, by whoever reads.
  await come(bob, link);
  await pin(bob.page).click();
  await expect(said(bob.page)).toHaveText(['@Борис (boris2) @Борис (boris)']);
});

test('an address opens its comment; with no line what is typed is kept', async ({
  browser,
  server,
}) => {
  const { ann, bob, link } = await scene(browser, server, 'commenter');
  const a = ann.page;
  await say(a, 300, 260, 'Сюда');
  await pin(a).click();
  const id = await card(a).getAttribute('data-thread');
  await come(bob, `${link}#c-${id}`);
  const b = bob.page;
  await expect(said(b)).toHaveText(['Сюда']);

  await server.down();
  await expect(b.locator('.srv-offline')).toBeVisible();
  await b.keyboard.type('Не потеряйся');
  await b.keyboard.press('Enter');
  await expect(card(b).getByRole('alert')).not.toBeEmpty();
  await expect(b.getByRole('combobox', { name: 'Ответить' })).toHaveValue('Не потеряйся');
  await server.up();
  await expect(b.locator('.srv-offline')).toHaveCount(0, { timeout: 20_000 });
  await b.getByRole('button', { name: 'Отправить' }).click();
  await expect(said(b)).toHaveText(['Сюда', 'Не потеряйся']);
  await expect(said(a)).toHaveText(['Сюда', 'Не потеряйся'], { timeout: 20_000 });

  // One deleted meanwhile is said to be gone.
  await card(a).getByRole('button', { name: 'Действия с веткой' }).click();
  await a.getByRole('menuitem', { name: 'Удалить…' }).click();
  await a.getByRole('alertdialog').getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect(pin(b)).toHaveCount(0);
  await b.goto(server.url);
  await come(bob, `${link}#c-${id}`);
  await expect(b.getByText('Этого комментария больше нет')).toBeVisible();
});

test('what one types on while an answer is on its way stays in the field', async ({
  browser,
  server,
}) => {
  const { ann, bob, link } = await scene(browser, server, 'commenter');
  const b = bob.page;
  await say(ann.page, 320, 240, 'Сюда');
  // The server's words to him may be held up, as by a slow network.
  let held: (() => void)[] | null = null;
  await b.routeWebSocket('**/sync', (page) => {
    page.connectToServer().onMessage((m) => {
      if (held) held.push(() => page.send(m));
      else page.send(m);
    });
  });
  await come(bob, link);
  await pin(b).click();
  const field = b.getByRole('combobox', { name: 'Ответить' });
  await expect(field).toBeFocused();
  const late: (() => void)[] = [];
  held = late;
  await b.keyboard.type('Первый');
  await b.keyboard.press('Enter');
  await b.keyboard.type('второй');
  await expect(field).toHaveValue('Первыйвторой');
  held = null;
  for (const go of late) go();
  await expect(said(b)).toHaveText(['Сюда', 'Первый']);
  await expect(field).toHaveValue('второй');
  await b.keyboard.type(' и третий');
  await b.keyboard.press('Enter');
  await expect(said(b)).toHaveText(['Сюда', 'Первый', 'второй и третий']);
  await expect(field).toHaveValue('');
});

test('from the keys: the mode, a thread in the middle, the way back', async ({
  browser,
  browserName,
  server,
}) => {
  const { ann } = await scene(browser, server, 'commenter');
  const a = ann.page;
  const win = a.locator('.board-window');
  await win.focus();
  await a.keyboard.press('KeyC');
  await expect(a.locator('.cmt-side')).toBeVisible();
  await a.keyboard.press('Enter');
  const field = a.getByRole('combobox', { name: 'Напишите комментарий' });
  await expect(field).toBeFocused();
  // The letters are words here, not tools; `Tab` walks the buttons, no insert menu.
  await a.keyboard.type('v h c');
  const tab = tabKey(browserName);
  await a.keyboard.press(tab);
  await expect(a.getByRole('button', { name: 'Вставить знак' })).toBeFocused();
  await a.keyboard.press(`Shift+${tab}`);
  await expect(field).toBeFocused();
  // Where the caret stands in a field walked into differs by the browser.
  await field.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5));
  await a.keyboard.press('Shift+Enter');
  await a.keyboard.type('вторая строка');
  // Closed and opened anew, it has what was typed.
  await a.keyboard.press('Escape');
  await expect(card(a)).toHaveCount(0);
  await expect(a.locator('.cmt-side')).toBeVisible();
  await win.focus();
  await a.keyboard.press('Enter');
  await expect(field).toHaveValue('v h c\nвторая строка');
  await a.keyboard.press('Enter');
  await expect(pin(a)).toHaveCount(1);

  await pin(a).focus();
  await a.keyboard.press('Enter');
  await expect(a.getByRole('combobox', { name: 'Ответить' })).toBeFocused();
  await a.keyboard.press('Escape');
  await expect(card(a)).toHaveCount(0);
  await expect(pin(a)).toBeFocused();
  await a.keyboard.press('Shift+KeyC');
  await expect(pin(a)).toHaveCount(0);
  await win.focus();
  await a.keyboard.press('Shift+KeyC');
  await expect(pin(a)).toHaveCount(1);
  await a.keyboard.press('Escape');
  await expect(a.locator('.cmt-side')).toHaveCount(0);
  // A tool leaves the mode as well.
  await a.keyboard.press('KeyC');
  await expect(a.locator('.cmt-side')).toBeVisible();
  await a.keyboard.press('KeyH');
  await expect(a.locator('.cmt-side')).toHaveCount(0);
});

test('«Комментарии» pressed is read with the pointer still on it, and away', async ({
  browser,
  server,
}) => {
  const { ann, space, board } = await scene(browser, server, 'commenter');
  const a = ann.page;
  const mode = a.getByRole('button', { name: 'Комментарии', exact: true });
  const read = async (where: string) => {
    await mode.click();
    await expect(mode).toHaveAttribute('aria-pressed', 'true');
    for (const over of [true, false]) {
      if (!over) await a.mouse.move(2, 2);
      const when = `${where}, the pointer ${over ? 'on it' : 'away'}`;
      expect(await mode.evaluate((e) => e.matches(':hover')), when).toBe(over);
      expect(await contrastOf(mode), when).toBeGreaterThanOrEqual(4.5);
    }
  };
  await read('a board on its own');
  await a.goto(`${server.url}/w/${space}`);
  await a.locator(`[data-layer="${board}"] .layer-name`).click();
  await a.keyboard.press('Enter');
  await expect(a.locator('.window-title .cmt-button')).toBeVisible();
  await read('a window over the canvas');
});

// The same frames in both languages, nothing cut, all of it on the smallest
// window of the app (07 §8, NFR-118).
for (const { viewport, deviceScaleFactor } of LAYOUTS.filter((l) => l.deviceScaleFactor !== 1.5)) {
  test(`comments ${viewport.width}×${viewport.height} @${deviceScaleFactor}`, async ({
    browser,
    server,
  }, testInfo) => {
    test.setTimeout(60_000);
    const { ann, bob, link, space, board } = await scene(browser, server, 'commenter');
    await say(ann.page, 420, 200, 'Заголовок длиннее, чем помещается в одну строку списка сбоку');
    await come(bob, link);
    await pin(bob.page).click();
    await bob.page.keyboard.type('Ответ');
    await bob.page.keyboard.press('Enter');
    await expect(said(bob.page)).toHaveCount(2);
    const state = await ann.page.context().storageState();
    const frames = new Map<string, unknown>();
    for (const locale of ['ru-RU', 'en-US']) {
      const page = await browserOf(browser, server, {
        viewport,
        deviceScaleFactor,
        locale,
        storageState: state,
      });
      const see = async (name: string, scope: string) => {
        expect(await overflowing(page, scope), `${name} ${locale}`).toEqual([]);
        expect(await outside(page, scope), `${name} ${locale}`).toEqual([]);
        const b = await box(page, scope);
        expect(b.x, name).toBeGreaterThanOrEqual(0);
        expect(b.y, name).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width, name).toBeLessThanOrEqual(viewport.width);
        expect(b.y + b.height, name).toBeLessThanOrEqual(viewport.height);
        await page.screenshot({ path: testInfo.outputPath(`${name} ${locale}.png`) });
        const was = frames.get(name);
        if (was) expect(b, name).toEqual(was);
        else frames.set(name, b);
      };
      await page.goto(`${server.url}/w/${space}/n/${board}`);
      await boardShown(page);
      await page.locator('.ntc-button').click();
      await page.locator('.ntc-list .cmt-row').first().waitFor();
      await see('notices', '.ntc-list');
      await page.keyboard.press('Escape');
      await page.locator('.cmt-button').click();
      await page.locator('.cmt-row').click();
      await expect(said(page)).toHaveCount(2);
      await see('list', '.cmt-side');
      await see('thread', '.cmt-card');
      await page.context().close();
    }
  });
}
