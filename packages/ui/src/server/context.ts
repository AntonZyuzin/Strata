import type { NodeKind, Role, ServerHome, SpaceAccess } from '@strata/backend';
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';

/**
 * The server a screen's workspaces live on (ADR-0018), for the windows that
 * differ there: a board's «Поделиться» and comments, a viewer's read-only
 * text. None — a workspace of the device: everything is one's own.
 */
export interface ServerScope {
  home: ServerHome;
  /** Where its links lead: the desktop's page is not the server's own. */
  origin: string;
  /** Opens «Поделиться» of a board. */
  share: (space: string, board: string) => void;
  /** Opens «Скопировать на компьютер» of a board (06 §21.2); null — one has no account here. */
  copy: ((space: string, board: string) => void) | null;
}

export const ServerContext = createContext<ServerScope | null>(null);

export function useServer(): ServerScope | null {
  return useContext(ServerContext);
}

const never = () => () => undefined;

/** One's roles in workspace `ws` as the server tells them; undefined — not a server's. */
export function useAccess(ws: string | undefined): SpaceAccess | null | undefined {
  const line = useServer()?.home.line;
  const subscribe = useCallback(
    (turn: () => void) =>
      line
        ? line.subscribe((e) => {
            if (e.type === 'access' && e.ws === ws) turn();
          })
        : never(),
    [line, ws],
  );
  return useSyncExternalStore(subscribe, () =>
    line && ws !== undefined ? line.access(ws) : undefined,
  );
}

/** One's role on a board; a board of the device is one's own. Null — closed to one. */
export function useBoardRole(ids: { workspace: string; board: string } | undefined): Role | null {
  const access = useAccess(ids?.workspace);
  if (access === undefined || !ids) return 'owner';
  return access?.boards[ids.board] ?? null;
}

/** What one may do in the open workspace; null — it is the device's, all of it one's own. */
function useOwnAccess(): SpaceAccess | null {
  const live = useServer()?.home.live;
  const subscribe = useCallback(
    (turn: () => void) => (live ? live.subscribe(() => turn()) : never()),
    [live],
  );
  return useSyncExternalStore(subscribe, () => live?.access ?? null);
}

/** One may only look at the open workspace: its notes and fields are not typed into. */
export function useOnlyLooks(): boolean {
  return useOwnAccess()?.role === 'viewer';
}

/** The open workspace is one's own: its trash is one's to empty, its people to choose. */
export function useOwns(): boolean {
  const role = useOwnAccess()?.role;
  return role === undefined || role === 'owner';
}

/** Another's boards: their owners alone take them to the trash (05 §16 rule 4). */
export function useAnothers(): (node: { id: string; kind: NodeKind }) => boolean {
  const access = useOwnAccess();
  return useCallback(
    ({ id, kind }) => {
      const role = kind === 'board' ? access?.boards[id] : undefined;
      return role !== undefined && role !== 'owner';
    },
    [access],
  );
}

/**
 * Which nodes one may only look at (05 §16): their names and fields are shown
 * and not offered to change. For a viewer of the workspace — all; for anyone,
 * a board they are no editor of.
 */
export function useFixed(): (node: { id: string; kind: NodeKind }) => boolean {
  const access = useOwnAccess();
  return useCallback(
    ({ id, kind }) => {
      if (!access) return false;
      if (access.role === 'viewer') return true;
      const role = kind === 'board' ? access.boards[id] : access.role;
      // A board seen and not told of yet is the one just made here.
      return role !== undefined && role !== 'editor' && role !== 'owner';
    },
    [access],
  );
}
