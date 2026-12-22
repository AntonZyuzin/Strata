/**
 * The shell's side of the `Backend` contract (10 §4, 15 §2.5): build info,
 * the window, the home screen's backend and the folder picker.
 */

import {
  type DeskWires,
  type HomeBackend,
  type HomeState,
  type ImportEvent,
  jsonHome,
  ServerDesk,
} from '@strata/backend';

export interface BuildInfo {
  core: string;
  shell: string;
  webview?: string | null;
  machine?: unknown;
  /** The build has an update channel (NFR-89): the app may ask to use it (NFR-94). */
  updates?: boolean;
}

/** An update the channel offers (NFR-89). */
export interface UpdateInfo {
  version: string;
  /** The version running. */
  current: string;
  notes?: string | null;
}

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function loadBuildInfo(): Promise<BuildInfo | null> {
  if (!isTauri()) {
    const q = new URLSearchParams(window.location.search);
    // Layout tests pass the longest real core string through `?core=`, and
    // `?updates` stands for a build with an update channel.
    const mock = q.get('core');
    if (q.has('updates')) return { core: mock ?? 'web', shell: 'web', updates: true };
    return mock ? { core: mock, shell: 'web' } : null;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<BuildInfo>('build_info');
}

/**
 * Asks the update channel for a newer version (NFR-89), only when the person
 * agreed to (NFR-94). In a browser `?update=<version>` stands for one, for
 * the layout tests.
 */
export async function checkUpdate(): Promise<UpdateInfo | null> {
  if (!isTauri()) {
    const version = new URLSearchParams(window.location.search).get('update');
    return version ? { version, current: '0.0.1', notes: null } : null;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<UpdateInfo | null>('update_check');
}

/** Downloads, checks and installs the newer version, then starts it. */
export async function installUpdate(): Promise<void> {
  if (!isTauri()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('update_install');
}

/**
 * Closes the application window on desktop. Returns false in a browser,
 * where a page cannot close its own tab; the caller hides the panel instead.
 */
export async function closeAppWindow(): Promise<boolean> {
  if (!isTauri()) return false;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().close();
  return true;
}

/**
 * A link asset's preview (05 §4.4, ✅ Q-13-16, ADR-0012): on desktop the core
 * fetches the page and stores its picture and title; true when the node
 * changed. A browser page cannot read another site (Q-13-17): false.
 */
export async function linkPreview(id: string): Promise<boolean> {
  if (!isTauri()) return false;
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<boolean>('preview', { id });
}

/**
 * A picture by its link (06 §13.2, ADR-0012): what a browser gives when a
 * picture is dragged from it. On desktop the core fetches it — a link to a
 * picture or a page's picture, PNG, JPEG, GIF, WebP or AVIF up to 5 MiB; a
 * browser page cannot read another site (Q-13-17): null there, and when
 * there is no picture.
 */
export async function pictureOf(url: string): Promise<File | null> {
  if (!isTauri()) return null;
  const { invoke } = await import('@tauri-apps/api/core');
  const bytes = new Uint8Array(await invoke<ArrayBuffer>('picture', { url }));
  if (bytes.length === 0) return null;
  const type = pictureType(bytes);
  if (!type) return null;
  const name = new URL(url).pathname.split('/').pop() || 'picture';
  return new File([bytes], name, { type });
}

/** A picture's type by its first bytes: the formats the core lets through. */
export function pictureType(b: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  const ascii = (i: number, s: string) => at(i, ...[...s].map((c) => c.charCodeAt(0)));
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (ascii(0, 'GIF8')) return 'image/gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (ascii(4, 'ftypavi')) return 'image/avif';
  return null;
}

/**
 * The home screen's backend (✅ Q-16-12): on desktop the Rust core over
 * Tauri IPC, workspaces in folders; in a browser the same core as WASM,
 * workspaces in IndexedDB (e2e, `pnpm dev`).
 */
export async function openHome(): Promise<HomeBackend> {
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core');
    const { listen } = await import('@tauri-apps/api/event');
    let hear: (e: ImportEvent) => void = () => undefined;
    // An import's batches run on a thread of the shell (13 §3.3): each is
    // an `import` event. Heard from the start, before any import begins.
    await listen<ImportEvent>('import', (e) => hear(e.payload));
    return jsonHome(
      (request) => invoke<string>('home', { request }),
      (request) => invoke<string>('core', { request }),
      (handler) => {
        hear = handler;
      },
    );
  }
  const { browserHome, indexedDbShelf } = await import('@strata/backend/browser');
  const q = new URLSearchParams(window.location.search);
  // Layout tests watch an import's batches land (13 §3.3): `?batchPause=ms`.
  const pause = Number(q.get('batchPause')) || 0;
  // Tests keep a small store in parts, as a large one is (`?shelfPart=bytes`).
  const part = Number(q.get('shelfPart')) || undefined;
  const shelf = await indexedDbShelf('strata', part);
  const home = await browserHome(shelf, undefined, pause);
  // Layout tests show the desktop's second place for copies (10 §3.5) in a
  // browser: `?secondPlace`; `?pick=<path>` is the folder chosen.
  return q.has('secondPlace') ? withSecondPlace(home) : home;
}

/**
 * A browser home with a second place for copies, for the layout tests: the
 * place lives in the page, and the day's copies stand for its copies too.
 */
function withSecondPlace(home: HomeBackend): HomeBackend {
  let place: string | null = null;
  let offered = false;
  const state = async (): Promise<HomeState> => ({
    ...(await home.home()),
    secondPlace: place,
    secondOffered: offered,
  });
  return {
    ...home,
    home: state,
    setSecondPlace: async (path) => {
      place = path;
      offered = true;
      return state();
    },
    backups: async (id) => {
      const own = await home.backups(id);
      const days = place ? own.filter((b) => b.kind === 'day') : [];
      return [...own, ...days.map((b) => ({ ...b, second: true }))];
    },
    restore: (id, backup) => home.restore(id, backup),
  };
}

declare global {
  interface Window {
    /** A test of the interface stands for the shell with its own way to servers. */
    __strataDesk?: DeskWires;
  }
}

/**
 * The servers of this device (11 §7.5): through the shell, which keeps their
 * tokens (`strata-client`). A page in a browser may reach no other site, and
 * has nowhere to keep a token: null there.
 */
export async function openServers(): Promise<ServerDesk | null> {
  if (!isTauri()) return window.__strataDesk ? new ServerDesk(window.__strataDesk) : null;
  const { Channel, invoke } = await import('@tauri-apps/api/core');
  return new ServerDesk({
    call: (request) => invoke<string>('servers', { request }),
    request: async (frame) => new Uint8Array(await invoke<ArrayBuffer>('server_request', frame)),
    connect: (origin, account, hear) => {
      const on = new Channel<Parameters<typeof hear>[0]>();
      on.onmessage = hear;
      return invoke<number>('server_connect', { origin, account, on });
    },
  });
}

/** «Импорт…» on desktop: an archive picked in the system dialog; null when cancelled. */
export async function pickArchive(): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const path = await open({ filters: [{ name: 'Gexogon', extensions: ['zip'] }] });
  return typeof path === 'string' ? path : null;
}

/** «Экспорт» on desktop: where to save the archive; null when cancelled. */
export async function pickSavePath(name: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { save } = await import('@tauri-apps/plugin-dialog');
  return save({ defaultPath: name, filters: [{ name: 'Gexogon', extensions: ['zip'] }] });
}

/**
 * «Открыть…» on desktop: the system folder picker; null when cancelled. In
 * a browser `?pick=<path>` stands for the folder chosen, for the layout tests.
 */
export async function pickFolder(): Promise<string | null> {
  if (!isTauri()) return new URLSearchParams(window.location.search).get('pick');
  const { open } = await import('@tauri-apps/plugin-dialog');
  const path = await open({ directory: true });
  return typeof path === 'string' ? path : null;
}
