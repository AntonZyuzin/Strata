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
import type { Me, ServerApi, SpaceRow } from './server-api';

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
}

/** The core of the open workspace; files go as they are, not as text in JSON. */
class ServerCore extends Core {
  constructor(
    send: (json: string) => Promise<string>,
    private readonly api: ServerApi,
    private readonly space: () => string,
  ) {
    super(send);
  }

  override asset(sha: string): Promise<Uint8Array> {
    return this.api.asset(this.space(), sha);
  }

  override putAsset(bytes: Uint8Array): Promise<string> {
    return this.api.putAsset(this.space(), bytes);
  }
}

function entryOf(s: SpaceRow): WorkspaceEntry {
  return { id: s.id, name: s.name, openedAt: s.openedAt ?? s.createdAt };
}

export function serverHome(api: ServerApi, line: Connection, me: Me | null): ServerHome {
  let current: string | null = null;
  /** The account's name may change while the page is open. */
  let name = me?.name ?? '';
  const space = () => {
    if (current === null) throw new CoreError('no workspace is open', false);
    return current;
  };
  const core = new ServerCore(async (json) => line.call(space(), json), api, space);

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

  const live: Live = {
    get state(): LinkState {
      return line.state;
    },
    get access(): SpaceAccess | null {
      return current === null ? null : line.access(current);
    },
    get unsaved(): number {
      return line.unsaved;
    },
    subscribe: (fn: (e: LiveEvent) => void) =>
      line.subscribe((e) => {
        // Another tab's workspace is read afresh when its tab is shown.
        if ('ws' in e && e.ws !== current) return;
        fn(e);
      }),
  };

  return {
    // The page takes and gives files as any page does; only the lists differ.
    where: 'browser',
    api,
    line,
    me,
    core,
    live,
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
  };
}
