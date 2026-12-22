import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, BrowserContextOptions, Page } from '@playwright/test';
import type { DeskWires } from '@strata/backend';
import { test as base } from './server';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * What stands for the desktop shell: the example `device` of `strata-client`,
 * the crate the shell itself keeps servers with. `STRATA_DEVICE_BIN`, or a
 * build of this checkout (`cargo build -p strata-client --example device`).
 */
function deviceBin(): string | null {
  const target = process.env.CARGO_TARGET_DIR ?? path.join(here, '../../../target');
  const names = process.env.STRATA_DEVICE_BIN
    ? [process.env.STRATA_DEVICE_BIN]
    : ['release', 'debug'].map((p) => path.join(target, p, 'examples/device'));
  return names.find((f) => existsSync(f)) ?? null;
}

interface Answer {
  answer?: string;
  frame?: string;
  line?: number;
  error?: string;
}

/** What the page's half of the shell is given (`addInitScript`). */
interface Bridge {
  __deviceAsk(m: object): Promise<Answer>;
  __deviceHear(channel: number, event: unknown): void;
  /** Read by the page as it starts (`openServers` in `backend.ts`). */
  __strataDesk?: DeskWires;
}

/** The app on one device: its page, and the program that knows its servers. */
export class Device {
  private child: ChildProcess | null = null;
  private last = 0;
  private readonly waiting = new Map<number, (a: Answer) => void>();
  private page: Page | null = null;

  private constructor(
    private readonly bin: string,
    private readonly folder: string,
    private readonly context: BrowserContext,
  ) {}

  static async make(browser: Browser, options: BrowserContextOptions = {}): Promise<Device> {
    const bin = deviceBin();
    if (!bin) throw new Error('no `device`: cargo build -p strata-client --example device');
    const folder = await mkdtemp(path.join(tmpdir(), 'gexogon-device-'));
    const context = await browser.newContext({
      locale: 'ru-RU',
      viewport: { width: 1280, height: 800 },
      ...options,
    });
    const device = new Device(bin, folder, context);
    await context.exposeFunction('__deviceAsk', (m: object) => device.ask(m));
    await context.addInitScript(() => {
      const w = window as unknown as Bridge;
      const hear = new Map<number, (e: never) => void>();
      let last = 0;
      const text = (b: Uint8Array) => btoa(Array.from(b, (c) => String.fromCharCode(c)).join(''));
      const bytes = (s = '') => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      w.__deviceHear = (channel, event) => hear.get(channel)?.(event as never);
      w.__strataDesk = {
        call: async (call) => (await w.__deviceAsk({ call })).answer ?? '',
        request: async (frame) => bytes((await w.__deviceAsk({ frame: text(frame) })).frame),
        connect: async (origin, account, on) => {
          last += 1;
          hear.set(last, on);
          const r = await w.__deviceAsk({ connect: { origin, account, channel: last } });
          if (r.line === undefined) throw new Error(r.error);
          return r.line;
        },
      };
    });
    return device;
  }

  /** The app starts, at its home. */
  async open(): Promise<Page> {
    const child = spawn(this.bin, [this.folder], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.child = child;
    createInterface({ input: child.stdout }).on('line', (l) => {
      const m = JSON.parse(l) as Answer & { id?: number; channel?: number; event?: unknown };
      if (m.id !== undefined) {
        this.waiting.get(m.id)?.(m);
        this.waiting.delete(m.id);
      } else {
        // A page that has gone hears nothing.
        void this.page
          ?.evaluate(
            ([channel, event]) =>
              (window as unknown as Bridge).__deviceHear(channel as number, event),
            [m.channel, m.event],
          )
          .catch(() => undefined);
      }
    });
    this.page = await this.context.newPage();
    await this.page.goto('/');
    await this.page.locator('.home[data-profile]').waitFor({ timeout: 20_000 });
    return this.page;
  }

  /** The app closed: its page and its program. */
  async close(): Promise<void> {
    await this.page?.close();
    this.page = null;
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((done) => {
      child.once('exit', () => done());
      child.stdin?.end();
    });
  }

  /** The tokens in the store of keys, by `<account>@<origin>`; the page is never told one. */
  async keys(): Promise<Record<string, string>> {
    const file = path.join(this.folder, 'keys.json');
    return existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : {};
  }

  async stop(): Promise<void> {
    await this.close();
    await this.context.close();
    await rm(this.folder, { recursive: true, force: true });
  }

  private ask(m: object): Promise<Answer> {
    this.last += 1;
    const id = this.last;
    return new Promise((done) => {
      this.waiting.set(id, done);
      this.child?.stdin?.write(`${JSON.stringify({ id, ...m })}\n`);
    });
  }
}

export const test = base.extend<{ device: Device }>({
  device: async ({ browser }, use) => {
    const device = await Device.make(browser);
    await use(device);
    await device.stop();
  },
});
test.skip(
  !deviceBin() && !process.env.CI,
  'no `device`: cargo build -p strata-client --example device',
);
