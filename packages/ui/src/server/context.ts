import type { Role, ServerHome, SpaceAccess } from '@strata/backend';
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

/** One may only look at the open workspace: its notes and fields are not typed into. */
export function useOnlyLooks(): boolean {
  const live = useServer()?.home.live;
  const subscribe = useCallback(
    (turn: () => void) => (live ? live.subscribe(() => turn()) : never()),
    [live],
  );
  return useSyncExternalStore(subscribe, () => live?.access?.role === 'viewer');
}
