import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { APIRequestContext, Browser, BrowserContextOptions, Page } from '@playwright/test';
import { newId } from '@strata/backend';
import { test as base, expect } from './fixtures';
import { box } from './helpers';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The server's program (11 §4.1): `STRATA_BIN`, or a build of this checkout
 * (`cargo build -p strata-cli`). Null — not built: the server's tests are
 * skipped on a device without Rust, never in CI.
 */
export function serverBin(): string | null {
  const target = process.env.CARGO_TARGET_DIR ?? path.join(here, '../../../target');
  const names = process.env.STRATA_BIN
    ? [process.env.STRATA_BIN]
    : ['release/strata', 'debug/strata'].map((f) => path.join(target, f));
  return names.find((f) => existsSync(f)) ?? null;
}

export interface TestServer {
  /** `http://127.0.0.1:<port>`: a real `strata serve` with an empty folder. */
  url: string;
  stop(): Promise<void>;
  /** Stopped and started again on the same port and folder, as `docker compose restart`. */
  down(): Promise<void>;
  up(): Promise<void>;
}

/** A real server on a free port, giving the built interface (`dist`). */
async function startServer(): Promise<TestServer> {
  const bin = serverBin();
  if (!bin) throw new Error('no `strata` program: cargo build -p strata-cli');
  const data = await mkdtemp(path.join(tmpdir(), 'gexogon-e2e-'));
  let child: ChildProcess;
  const start = (listen: string) =>
    new Promise<string>((done, fail) => {
      child = spawn(
        bin,
        ['serve', '--listen', listen, '--data', data, '--web', path.join(here, '../dist')],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let out = '';
      const heard = (b: Buffer) => {
        out += b.toString();
        const at = /127\.0\.0\.1:(\d+)/.exec(out);
        if (at) done(`http://127.0.0.1:${at[1]}`);
      };
      child.stdout?.on('data', heard);
      child.stderr?.on('data', heard);
      child.once('exit', (code) => fail(new Error(`the server went (${code}): ${out}`)));
    });
  const down = () =>
    new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        done();
        return;
      }
      child.once('exit', () => done());
      child.kill('SIGTERM');
    });
  const url = await start('127.0.0.1:0');
  return {
    url,
    down,
    up: async () => {
      await start(url.slice('http://'.length));
    },
    stop: async () => {
      await down();
      await rm(data, { recursive: true, force: true });
    },
  };
}

/** The accounts of a test server: made for each run, on this device alone. */
export const PASSWORD = 'e2e-only-password';

/** What a page does by hand, done by the API: for tests of what comes after. */
export async function api<T = unknown>(
  request: APIRequestContext,
  server: TestServer,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  at: string,
  data?: unknown,
): Promise<T> {
  const r = await request.fetch(`${server.url}/api/v1${at}`, {
    method,
    headers: { 'x-gexogon': '1' },
    ...(data === undefined ? {} : { data }),
  });
  if (!r.ok()) throw new Error(`${method} ${at}: ${r.status()} ${await r.text()}`);
  return (await r.json()) as T;
}

/** A person at their own browser, signed in: the first one sets the server up. */
export interface Person {
  page: Page;
  id: string;
  ask<T = unknown>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    at: string,
    data?: unknown,
  ): Promise<T>;
}

/** Without the welcome window (06 §17.2), as `playwright.config.ts` has it for the device's pages. */
export async function browserOf(
  browser: Browser,
  server: TestServer,
  options: BrowserContextOptions = {},
): Promise<Page> {
  const context = await browser.newContext({
    locale: 'ru-RU',
    viewport: { width: 1280, height: 800 },
    storageState: {
      cookies: [],
      origins: [
        {
          origin: server.url,
          localStorage: [{ name: 'strata.prefs', value: JSON.stringify({ welcome: 'hide' }) }],
        },
      ],
    },
    ...options,
  });
  return context.newPage();
}

export async function join(
  browser: Browser,
  server: TestServer,
  name: string,
  login: string,
  options: BrowserContextOptions = {},
): Promise<Person> {
  const page = await browserOf(browser, server, options);
  const { request } = page.context();
  const { setup } = await api<{ setup: string }>(request, server, 'GET', '/server');
  const { me } = await api<{ me: { id: string } }>(
    request,
    server,
    'POST',
    setup === 'open' ? '/setup' : '/register',
    { login, name, password: PASSWORD },
  );
  return {
    page,
    id: me.id,
    ask: (method, at, data) => api(request, server, method, at, data),
  };
}

/** The open board's scene (`BoardScreen.tsx`). */
export interface Hooked {
  __strataBoard?: {
    elements(): { type: string; text?: string }[];
    camera(): { scrollX: number; scrollY: number; zoom: number };
    view(x: number, y: number, zoom?: number): void;
  };
}

/** The texts on the open board. */
export const texts = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as Hooked).__strataBoard?.elements() ?? [])
      .map((e) => e.text ?? '')
      .filter(Boolean)
      .sort(),
  );

export async function boardShown(page: Page) {
  await page.locator('.board-stage .excalidraw canvas').first().waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => (window as unknown as Hooked).__strataBoard !== undefined);
}

/** A text on the open board, typed by hand; the tool stays «Текст». */
export async function write(page: Page, x: number, y: number, text: string) {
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
export async function newBoard(who: Person, server: TestServer, name: string) {
  await who.page.goto(server.url);
  await who.page.getByRole('button', { name: /^(Новая доска|New board)$/ }).click();
  const dialog = who.page.getByRole('dialog');
  await dialog.locator('input.field').first().fill(name);
  await dialog.locator('button[type="submit"]').click();
  await boardShown(who.page);
  return placeIn(who.page);
}

export function placeIn(page: Page) {
  const at = /\/w\/([^/]+)\/n\/([^/#]+)/.exec(page.url());
  if (!at) throw new Error(page.url());
  return { space: at[1] as string, board: at[2] as string };
}

/**
 * What the server says to a call of this page's person, past the interface.
 * Each is a window of its own: the same number from the same one is a repeat.
 */
export const call = (page: Page, ws: string, req: unknown) =>
  page.evaluate(
    ({ ws, req, client }) =>
      new Promise<unknown>((done, fail) => {
        const s = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/sync`);
        s.onerror = () => fail(new Error('no line'));
        s.onopen = () => s.send(JSON.stringify({ t: 'hello', client }));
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
    { ws, req, client: newId() },
  );

/** A board made past the interface, without its scene on the screen, in a workspace of its own. */
export async function plainBoard(who: Person, server: TestServer, name: string) {
  const { id: space } = await who.ask<{ id: string }>('POST', '/spaces', { name: 'Дело' });
  return { space, board: await boardIn(who, server, space, name) };
}

/** Another one in a workspace there is; its id is the test's own. */
export async function boardIn(who: Person, server: TestServer, space: string, name: string) {
  await who.page.goto(`${server.url}/healthz`);
  const { root } = (await call(who.page, space, { call: 'workspace' })) as { root: string };
  const id = newId();
  const node = { op: 'createNode', id, kind: 'board', name, net: root, x: 0, y: 0 };
  const r = await call(who.page, space, { call: 'apply', ops: [node], label: { key: 'create' } });
  if ((r as { type?: string }).type === 'error') throw new Error(JSON.stringify(r));
  return id;
}

/** What sticks out of its window's frame: a control wider than its column. */
export const outside = (page: Page, scope: string) =>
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

/** Each test has a server of its own: nobody signed up, nothing on it. */
export const test = base.extend<{ server: TestServer }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads what a fixture needs from it
  server: async ({}, use) => {
    const server = await startServer();
    await use(server);
    await server.stop();
  },
});
test.skip(!serverBin() && !process.env.CI, 'no `strata` program: cargo build -p strata-cli');
