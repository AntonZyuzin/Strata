import type { Connection, LinkState, SpaceAccess } from './connection';
import {
  Core,
  CoreError,
  type HomeBackend,
  type HomeState,
  type Live,
  type LiveEvent,
  type Opened,
  type WorkspaceEntry,
} from './core';
import { type Me, type ServerApi, ServerError, type SpaceRow } from './server-api';

/**
 * The home and the core of a server (ADR-0018): the screens speak to it as
 * to a device's own — the same calls, run by the server on the one core all
 * share. What only a server has — accounts, boards with access, who is here —
 * is asked of `api` and heard from `line`.
 */
export interface ServerHome extends HomeBackend {
  readonly api: ServerApi;
  readonly line: Connection;
  /** Who is signed in; null — a guest who came by a board's link. */
  readonly me: Me | null;
  readonly live: Live;
  /** The core and the events of workspace `ws` whatever tab is shown: a board of its own. */
  at(ws: string): { core: Core; live: Live };
}

/** The interface's words for a refusal; the server's own when it has none. */
export type Words = (code: string, message: string) => string;

/** The core of the open workspace; files go as they are, not as text in JSON. */
class ServerCore extends Core {
  constructor(
    line: Connection,
    private readonly api: ServerApi,
    private readonly space: () => string,
    private readonly words: Words,
  ) {
    super(async (json) => {
      let answer: string;
      try {
        answer = await line.call(space(), json);
      } catch (e) {
        if (!(e instanceof CoreError) || !e.code) throw e;
        throw new CoreError(words(e.code, e.message), e.invalid, e.code);
      }
      if (!answer.includes('"type":"error"')) return answer;
      // One with no code is worded too: the core speaks English and names ids.
      // `serde_json` emits object keys in alphabetical order, so `"type":"error"`
      // is not always at the start of the JSON string.
      const parsed = JSON.parse(answer) as { type?: unknown; message?: unknown; code?: unknown };
      if (parsed.type !== 'error' || typeof parsed.message !== 'string') return answer;
      const code = typeof parsed.code === 'string' ? parsed.code : 'other';
      return JSON.stringify({ ...parsed, code, message: words(code, parsed.message) });
    });
  }

  override asset(sha: string): Promise<Uint8Array> {
    return this.worded(this.api.asset(this.space(), sha));
  }

  override putAsset(bytes: Uint8Array): Promise<string> {
    return this.worded(this.api.putAsset(this.space(), bytes));
  }

  /** A refusal over HTTP reads as one over the line: the core's error, in the interface's words. */
  private async worded<T>(asked: Promise<T>): Promise<T> {
    try {
      return await asked;
    } catch (e) {
      if (!(e instanceof ServerError)) throw e;
      throw new CoreError(this.words(e.code, e.message), false, e.code);
    }
  }
}

function entryOf(s: SpaceRow): WorkspaceEntry {
  return { id: s.id, name: s.name, openedAt: s.openedAt ?? s.createdAt };
}

export function serverHome(
  api: ServerApi,
  line: Connection,
  me: Me | null,
  words: Words = (_, message) => message,
): ServerHome {
  let current: string | null = null;
  /** The account's name may change while the page is open. */
  let name = me?.name ?? '';
  const space = () => {
    if (current === null) throw new CoreError('no workspace is open', false);
    return current;
  };
  const core = new ServerCore(line, api, space, words);

  const state = async (): Promise<HomeState> => ({
    workspaces: (me ? await api.spaces() : []).map(entryOf),
    profile: { name },
    current,
  });
  const open = async (id: string): Promise<Opened> => {
    await line.open(id);
    current = id;
    const { root } = await core.workspace();
    const row = await api.space(id);
    return { workspace: { ...entryOf(row), openedAt: Date.now() }, root };
  };
  const none = (what: string) => async (): Promise<never> => {
    throw new CoreError(`a server keeps ${what} itself`, true, 'unsupported');
  };

  const liveOf = (ws: () => string | null): Live => ({
    get state(): LinkState {
      return line.state;
    },
    get access(): SpaceAccess | null {
      const id = ws();
      return id === null ? null : line.access(id);
    },
    get unsaved(): number {
      return line.unsaved;
    },
    subscribe: (fn: (e: LiveEvent) => void) =>
      line.subscribe((e) => {
        // Another tab's workspace is read afresh when its tab is shown.
        if ('ws' in e && e.ws !== ws()) return;
        fn(e);
      }),
  });
  const live = liveOf(() => current);

  return {
    // The page takes and gives files as any page does; only the lists differ.
    where: 'browser',
    api,
    line,
    me,
    core,
    live,
    at: (ws) => ({
      core: new ServerCore(line, api, () => ws, words),
      live: liveOf(() => ws),
    }),
    home: state,
    create: async (n) => open((await api.createSpace(n)).id),
    open,
    close: async () => {
      current = null;
      return state();
    },
    release: async (id) => {
      line.leave(id);
      if (current === id) current = null;
      return state();
    },
    rename: async (id, n) => {
      await api.renameSpace(id, n);
      return state();
    },
    // «Убрать из списка» of a server's workspace is leaving it.
    forget: async (id) => {
      if (me) await api.removeMember(id, me.id);
      line.leave(id);
      if (current === id) current = null;
      return state();
    },
    remove: async (id) => {
      await api.deleteSpace(id);
      line.leave(id);
      if (current === id) current = null;
      return state();
    },
    setPreview: (id, png) => api.setPreview(id, png),
    preview: (id) => api.preview(id),
    setProfile: async (p) => {
      name = (await api.setName(p.name)).name;
      return state();
    },
    // Copies are the server's (11 §4.4): its administrator restores them.
    backups: async () => [],
    restore: none('its copies'),
    exportArchive: (id) => api.archive(id),
    importArchive: async (from) => {
      if (typeof from === 'string') throw new CoreError('a server takes bytes', true);
      return open((await api.importSpace(from)).id);
    },
    importVault: none('no vaults'),
    importSynth: none('no vaults'),
    // A board comes to a server by a request of its own (`ServerApi.takeBoard`).
    takeBoard: none('the boards brought to it'),
  };
}
