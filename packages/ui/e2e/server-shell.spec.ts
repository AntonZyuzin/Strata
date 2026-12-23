import { newId } from '@strata/backend';
import { expect } from './fixtures';
import { box } from './helpers';
import {
  boardIn,
  boardShown,
  browserOf,
  call,
  join,
  newBoard,
  PASSWORD,
  plainBoard,
  test,
  texts,
  write,
} from './server';

// What stands around a server's workspaces (06 §16, §18): the bar with its
// tabs, the menus and the windows they open, the way out and back in.

for (const width of [800, 480]) {
  test(`however many tabs, they and the bar’s ends are within reach at ${width} px`, async ({
    browser,
    server,
  }) => {
    const ann = await join(browser, server, 'Анна', 'anna', { viewport: { width, height: 600 } });
    const { space, board } = await plainBoard(ann, server, 'Доска 1');
    const tabs = [{ space, board, name: 'Доска 1' }];
    for (let i = 2; i <= 8; i++) {
      const name = `Доска ${i}`;
      tabs.push({ space, board: await boardIn(ann, server, space, name), name });
    }
    await ann.page.evaluate(
      ([key, tabs]) => localStorage.setItem(key as string, tabs as string),
      [`strata.tabs.${ann.id}`, JSON.stringify(tabs)],
    );
    await ann.page.goto(server.url);
    await expect(ann.page.getByRole('tab')).toHaveCount(8);
    const strip = ann.page.locator('.tabbar-tabs');
    const within = async (what: string, at: { x: number; width: number }) => {
      const s = await box(ann.page, '.tabbar-tabs');
      expect(at.x, `${what} begins in the strip`).toBeGreaterThanOrEqual(s.x - 0.5);
      expect(at.x + at.width, `${what} ends in it`).toBeLessThanOrEqual(s.x + s.width + 0.5);
    };
    // The bar's right end is its own, and all of it is on the screen.
    const s = await box(ann.page, '.tabbar-tabs');
    for (const end of ['.ntc-button', '.srv-account', '.tabbar-settings']) {
      const b = await box(ann.page, `.tabbar ${end}`);
      expect(b.x, `${end} is not over the tabs`).toBeGreaterThanOrEqual(s.x + s.width - 0.5);
      expect(b.x + b.width, `${end} is on the screen`).toBeLessThanOrEqual(width);
    }
    // The wheel turns the strip; «+» stays, and the tab come to is whole beside it.
    await strip.hover();
    await ann.page.mouse.wheel(0, 2000);
    await expect.poll(() => strip.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
    await ann.page.getByRole('tab', { name: 'Доска 8' }).click();
    await boardShown(ann.page);
    await expect(ann.page.getByRole('tab', { name: 'Доска 8' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const last = await box(ann.page, '.tab.is-active');
    await within('the tab in front', last);
    const plus = await box(ann.page, '.tab-new');
    await within('«+»', plus);
    expect(last.x + last.width, '«+» is not over it').toBeLessThanOrEqual(plus.x + 0.5);
    // It opens into the screen: its foot is the bar's.
    const bar = await box(ann.page, '.tabbar');
    expect(Math.abs(last.y + last.height - (bar.y + bar.height))).toBeLessThanOrEqual(0.5);
  });
}

test('a window opened from a menu gives the keys back to the menu’s button', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  await plainBoard(ann, server, 'План');
  await ann.page.goto(server.url);
  const card = ann.page.locator('.home-card .srv-more');
  await card.click();
  await ann.page.getByRole('menuitem', { name: 'Участники…' }).click();
  await expect(ann.page.getByRole('dialog')).toBeVisible();
  await ann.page.keyboard.press('Escape');
  await expect(ann.page.getByRole('dialog')).toHaveCount(0);
  await expect(card).toBeFocused();
  // From the keys alone, and with the menu left by `Esc`.
  const row = ann.page.locator('.srv-board .srv-more');
  await row.focus();
  await ann.page.keyboard.press('Enter');
  await expect(ann.page.getByRole('menu')).toBeVisible();
  await ann.page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  // Pressed with the mouse, a button of the row itself.
  const share = ann.page.locator('.srv-board').getByRole('button', { name: 'Поделиться' });
  await share.click();
  await expect(ann.page.getByRole('dialog')).toBeVisible();
  await ann.page.keyboard.press('Escape');
  await expect(share).toBeFocused();
});

test('put out by the server one is told so, and comes back to where one was', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { space, board } = await newBoard(bob, server, 'Тайный план');
  const { password } = await ann.ask<{ password: string }>(
    'POST',
    `/admin/accounts/${bob.id}/reset`,
    {},
  );
  await expect(bob.page.getByText(/^Вход закончился: войдите снова/)).toBeVisible();
  await expect(bob.page.getByLabel('Логин')).toHaveValue('boris');
  await bob.page.getByLabel('Пароль', { exact: true }).fill(password);
  await bob.page.keyboard.press('Enter');
  await bob.page.getByRole('textbox', { name: 'Новый пароль' }).fill(`${PASSWORD}-2`);
  await bob.page.keyboard.press('Enter');
  await boardShown(bob.page);
  expect(bob.page.url()).toBe(`${server.url}/w/${space}/n/${board}`);

  // Gone by oneself, no name of what one had open stays in the browser.
  const kept = () => bob.page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(await kept()).toContain('Тайный план');
  await bob.page.locator('.srv-account').click();
  await bob.page.getByRole('menuitem', { name: 'Выйти' }).click();
  await expect(bob.page.getByLabel('Логин')).toBeVisible();
  await expect(bob.page.getByText(/^Вход закончился/)).toHaveCount(0);
  expect(await kept()).not.toContain('Тайный план');
  // In by the door, the keys begin at the home's first heading.
  await bob.page.getByLabel('Пароль', { exact: true }).fill(`${PASSWORD}-2`);
  await bob.page.keyboard.press('Enter');
  await expect(bob.page.getByRole('heading', { name: 'Пространства' })).toBeFocused();
});

test('the bar undoes on a board open on its own, once there is what to', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  await newBoard(ann, server, 'План');
  const undo = ann.page.locator('.tabbar').getByRole('button', { name: 'Отменить' });
  const redo = ann.page.locator('.tabbar').getByRole('button', { name: 'Повторить' });
  await expect(undo).toBeDisabled();
  await write(ann.page, 300, 150, 'Осень');
  await undo.click();
  await expect.poll(() => texts(ann.page)).toEqual([]);
  await redo.click();
  await expect.poll(() => texts(ann.page)).toEqual(['Осень']);
  await ann.page.locator('.tabbar-logo').click();
  await expect(undo).toBeDisabled();
});

test('typed as the role is lowered: the note is as all have it, one’s own text can be kept', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { id: space } = await ann.ask<{ id: string }>('POST', '/spaces', { name: 'Дело' });
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'editor' });
  await ann.page.goto(`${server.url}/healthz`);
  const { root } = (await call(ann.page, space, { call: 'workspace' })) as { root: string };
  const node = { op: 'createNode', id: newId(), kind: 'note', name: 'Общая', net: root };
  await call(ann.page, space, {
    call: 'apply',
    ops: [{ ...node, x: 0, y: 0 }],
    label: { key: 'create' },
  });
  // What he types is on its way for as long as the test holds it.
  const held: (() => void)[] = [];
  let hold = false;
  await bob.page.routeWebSocket(/\/sync$/, (page) => {
    const there = page.connectToServer();
    page.onMessage((m) => {
      if (hold && String(m).includes('"pushDoc"')) held.push(() => there.send(m));
      else there.send(m);
    });
  });
  await bob.page.goto(`${server.url}/w/${space}?plain`);
  await bob.page.waitForFunction(() => window.__strataWs?.graph()?.nodes.size === 1);
  await bob.page.locator('.proto-canvas').first().focus();
  await bob.page.keyboard.press('ControlOrMeta+KeyA');
  // Over the whole canvas: what is said is over the window too.
  await bob.page.keyboard.press('Shift+Enter');
  await expect(bob.page.locator('.note-window')).toHaveAttribute('data-mode', 'full');
  const text = bob.page.locator('.note-window .cm-content');
  await text.click();
  await bob.page.keyboard.type('Было. ');
  // Till this much is with the server.
  await expect.poll(() => bob.page.locator('.srv-waiting').count()).toBe(0);
  await bob.page.waitForTimeout(600);
  hold = true;
  await bob.page.keyboard.type('Моё');
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await ann.ask('PUT', `/spaces/${space}/members/${bob.id}`, { role: 'viewer' });
  await expect(bob.page.locator('.srv-only-looks')).toBeVisible();
  hold = false;
  for (const go of held) go();
  await expect(bob.page.locator('.toast')).toContainText('Последние правки не сохранены');
  await expect(text).toHaveText('Было. ');
  await bob.page.getByRole('button', { name: 'Скопировать свой текст' }).click();
  await expect(bob.page.locator('.toast')).toContainText('Было. Моё');
});

test('a text being typed on a board as the role is lowered: gone from it, said so, and can be kept', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const bob = await join(browser, server, 'Борис', 'boris');
  const { space, board } = await plainBoard(ann, server, 'План');
  const role = (r: string) =>
    ann.ask('PUT', `/spaces/${space}/boards/${board}/people/${bob.id}`, { role: r });
  await role('editor');
  for (const p of [ann.page, bob.page]) {
    await p.goto(`${server.url}/w/${space}/n/${board}`);
    await boardShown(p);
  }
  await write(bob.page, 300, 150, 'Общее');
  // The server has this much.
  await expect.poll(() => texts(ann.page)).toEqual(['Общее']);
  const at = await box(bob.page, '.board-stage');
  const begin = async () => {
    await bob.page.locator('.board-window').focus();
    await bob.page.keyboard.press('KeyT');
    await bob.page.mouse.click(at.x + 300, at.y + 300);
    await bob.page.locator('.excalidraw-wysiwyg').waitFor();
  };
  await begin();
  await bob.page.keyboard.type('Моё');
  await role('viewer');
  await expect(bob.page.getByText('Только просмотр')).toBeVisible();
  const said = bob.page.locator('.srv-refusal');
  await expect(said).toContainText('Последние правки не сохранены');
  await expect.poll(() => texts(bob.page)).toEqual(['Общее']);
  // On a narrow screen it is read whole as well, and the strip’s buttons are all there.
  await bob.page.setViewportSize({ width: 480, height: 640 });
  const cut = () => said.evaluate((e) => e.scrollWidth > e.clientWidth);
  await expect.poll(cut).toBe(false);
  for (const name of ['Скопировать свой текст', 'Комментарии', 'Поделиться']) {
    const b = await bob.page.locator('.srv-strip').getByRole('button', { name }).boundingBox();
    expect(b && b.x >= 0 && b.x + b.width <= 480, name).toBe(true);
  }
  await bob.page.setViewportSize({ width: 1280, height: 720 });
  await bob.page.getByRole('button', { name: 'Скопировать свой текст' }).click();
  await expect(said).toHaveText('Скопировано: Моё');
  // A text begun and left empty is nothing lost.
  await bob.page.reload();
  await role('editor');
  await expect(bob.page.getByText('Только просмотр')).toHaveCount(0);
  await boardShown(bob.page);
  await begin();
  await role('viewer');
  await expect(bob.page.getByText('Только просмотр')).toBeVisible();
  await expect(bob.page.locator('.excalidraw-wysiwyg')).toHaveCount(0);
  await bob.page.waitForTimeout(600);
  await expect(said).toBeEmpty();
});

test('a picture over what a server takes at once is drawn smaller; no picture is said so', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const { space, board } = await plainBoard(ann, server, 'План');
  const largest: number[] = [];
  let lines = 0;
  ann.page.on('websocket', (ws) => {
    lines++;
    ws.on('framesent', (f) => largest.push(String(f.payload).length));
  });
  await ann.page.goto(`${server.url}/w/${space}/n/${board}`);
  await boardShown(ann.page);
  // Noise, the least a PNG can press: some 6 MB.
  const size = await ann.page.evaluate(async () => {
    const side = 1400;
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const g = canvas.getContext('2d');
    if (!g) throw new Error('no canvas');
    const noise = g.createImageData(side, side);
    const px = new Uint32Array(noise.data.buffer);
    for (let i = 0; i < px.length; i++) px[i] = (Math.random() * 0xffffff) | 0xff000000;
    g.putImageData(noise, 0, 0);
    const png = await new Promise<Blob | null>((done) => canvas.toBlob(done));
    if (!png) throw new Error('no picture');
    const files = new DataTransfer();
    files.items.add(new File([png], 'photo.png', { type: 'image/png' }));
    const input = document.querySelector<HTMLInputElement>('.board-stage input[type="file"]');
    if (!input) throw new Error('no input');
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return png.size;
  });
  expect(size).toBeGreaterThan(4 * 1024 * 1024);
  const kinds = () =>
    ann.page.evaluate(() =>
      (window as unknown as { __strataBoard?: { elements(): { type: string }[] } }).__strataBoard
        ?.elements()
        .map((e) => e.type),
    );
  await expect.poll(kinds, { timeout: 15_000 }).toEqual(['image']);
  await write(ann.page, 200, 60, 'После неё');
  // In base64 twice, and still under a third of the limit; the line never ended.
  await expect.poll(() => Math.max(...largest)).toBeGreaterThan(100_000);
  await expect.poll(() => ann.page.locator('.srv-waiting').count()).toBe(0);
  await ann.page.waitForTimeout(600);
  expect(Math.max(...largest)).toBeLessThan(10 * 1024 * 1024);
  expect(lines).toBe(1);
  await ann.page.reload();
  await boardShown(ann.page);
  await expect.poll(kinds).toEqual(['image', 'text']);
  // Let go on the board, what is no picture is told of.
  await ann.page.evaluate(() => {
    const files = new DataTransfer();
    files.items.add(new File(['%PDF-1.7'], 'plan.pdf', { type: 'application/pdf' }));
    const stage = document.querySelector('.board-stage canvas');
    const at = { bubbles: true, cancelable: true, dataTransfer: files, clientX: 400, clientY: 300 };
    for (const t of ['dragenter', 'dragover', 'drop']) stage?.dispatchEvent(new DragEvent(t, at));
  });
  await expect(ann.page.locator('.srv-refusal')).toHaveText(/^Не вставить/);
  await expect.poll(kinds).toEqual(['image', 'text']);
});

test('a guest on a narrow screen reads the board’s name, and one word of what they may', async ({
  browser,
  server,
}) => {
  const ann = await join(browser, server, 'Анна', 'anna');
  const { space, board } = await plainBoard(ann, server, 'План запуска осенней кампании');
  const at = `/spaces/${space}/boards/${board}`;
  await ann.ask('PUT', `${at}/link`, { role: 'viewer' });
  const { link } = await ann.ask<{ link: { token: string } }>('GET', `${at}/access`);
  for (const width of [1280, 375]) {
    const guest = await browserOf(browser, server, { viewport: { width, height: 700 } });
    await guest.goto(`${server.url}/b/${link.token}`);
    await boardShown(guest);
    const name = await box(guest, '.srv-guest-name');
    expect(name.width, `${width}: the name`).toBeGreaterThan(60);
    await expect(guest.getByText('Вы смотрите как гость')).toBeVisible({ visible: width > 640 });
    await expect(guest.getByText('Только просмотр')).toHaveCount(0);
    const enter = await box(guest, '.srv-guest-in');
    expect(enter.x + enter.width).toBeLessThanOrEqual(width);
    await guest.context().close();
  }
});
