/**
 * A server of Gexogon over HTTP (11 §5, ADR-0018): the account, the lists,
 * who may what, the server's settings. The workspaces themselves are read and
 * changed over the live connection (`connection.ts`). `Carrier` is how the
 * requests travel: a page's own `fetch` and `WebSocket`, or the desktop
 * shell's, where the page may not reach a server itself.
 */

import type { Notice } from './comments';

/** What one may do, the weakest first; in a workspace there is no commenter. */
export const ROLES = ['viewer', 'commenter', 'editor', 'owner'] as const;
export type Role = (typeof ROLES)[number];

/** `role` may what `least` may. */
export function atLeast(role: Role | null | undefined, least: Role): boolean {
  return role != null && ROLES.indexOf(role) >= ROLES.indexOf(least);
}

/** The connection's events for whoever keeps it. */
export interface LineEvents {
  open(): void;
  message(text: string): void;
  close(): void;
}

export interface Line {
  send(text: string): void;
  close(): void;
}

export interface Carrier {
  request(
    method: string,
    path: string,
    body?: { json: unknown } | { bytes: Uint8Array },
  ): Promise<{ status: number; body: Uint8Array }>;
  connect(on: LineEvents): Line;
  /** Where the page cannot save a file itself: the answer goes into the one at `to`. */
  save?(path: string, to: string): Promise<{ status: number; body: Uint8Array }>;
}

/** A page's own way to the server at `origin` — the one it came from, by its cookie. */
export function pageCarrier(origin: string): Carrier {
  return {
    async request(method, path, body) {
      // The header no form or image of another site can send (11 §8.3).
      const headers: Record<string, string> = { 'x-gexogon': '1' };
      let data: BodyInit | null = null;
      if (body && 'json' in body) {
        headers['content-type'] = 'application/json';
        data = JSON.stringify(body.json);
      } else if (body) {
        headers['content-type'] = 'application/octet-stream';
        data = new Uint8Array(body.bytes);
      }
      const r = await fetch(origin + path, { method, headers, body: data });
      return { status: r.status, body: new Uint8Array(await r.arrayBuffer()) };
    },
    connect(on) {
      const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/sync`);
      ws.onopen = () => on.open();
      ws.onmessage = (e) => {
        if (typeof e.data === 'string') on.message(e.data);
      };
      ws.onclose = () => on.close();
      return { send: (text) => ws.send(text), close: () => ws.close() };
    },
  };
}

/** The server refused, or could not be reached: `offline`. */
export class ServerError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
    /** Seconds to wait before another try (`slow`). */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'ServerError';
  }
}

/** The protocol of `/api/v1` and `/sync` this client speaks; a server tells its own. */
export const PROTOCOL = 1;

/** What anyone may know of a server before they sign in. */
export interface ServerInfo {
  name: string;
  version: string;
  protocol: number;
  registration: 'open' | 'closed';
  /** Who registers is asked for the server's password. */
  serverPassword: boolean;
  /** The first administrator: may be made now, too late till a restart, there is one. */
  setup: 'open' | 'late' | 'done';
  https: boolean;
  /** Boards shared by a link open without an account. */
  guests: boolean;
  passwordMin: number;
  uploadMax: number;
  /** The largest drawing a board brought here may have, bytes; none — a server before it took any. */
  boardMax?: number;
  /** Where the source of this version is (AGPL §13). */
  source: string;
}

/** The signed-in account. */
export interface Me {
  id: string;
  login: string;
  name: string;
  admin: boolean;
  /** May make workspaces. */
  mayCreate: boolean;
}

export interface Fellow {
  id: string;
  login: string;
  name: string;
}

export interface SpaceRow {
  id: string;
  name: string;
  /** One's own role. */
  role: Role;
  owner: Fellow;
  /** The role of every account of the server; null — by invitation only. */
  everyone: Role | null;
  openedAt: number | null;
  editedAt: number;
  createdAt: number;
}

/** How one came to a board: it is theirs, by name, with everyone, by the link. */
export type Via = 'own' | 'person' | 'everyone' | 'link';

export interface BoardRow {
  space: string;
  /** Null — one is not in the workspace, only on the board. */
  spaceName: string | null;
  id: string;
  name: string;
  owner: Fellow;
  role: Role;
  via: Via;
  editedAt: number;
  /** With whom one's own board is shared. */
  shared?: { people: number; everyone: Role | null; link: Role | null };
}

export interface Grant {
  person: Fellow;
  role: Role;
}

/** A board's access as its window «Поделиться» shows it. */
export interface BoardAccess {
  name: string;
  role: Role;
  via: Via;
  owner: Fellow;
  people: Grant[];
  everyone: Role | null;
  link: { role: Role | null; token?: string | null };
  guests: boolean;
}

export interface SpaceAccessInfo {
  role: Role;
  owner: Fellow;
  everyone: Role | null;
  members: Grant[];
}

/** What a board's link leads to. */
export interface LinkTarget {
  space: string;
  id: string;
  name: string;
  owner: string;
  role: Role;
  guest: boolean;
}

export interface ServerSettings {
  name: string;
  registration: 'open' | 'closed';
  creators: 'all' | 'admins';
  guests: boolean;
  serverPassword: boolean;
}

export interface AdminAccount extends Fellow {
  admin: boolean;
  disabled: boolean;
  /** Its password is the administrator's: the next sign-in asks for a new one. */
  mustChange: boolean;
  createdAt: number;
  seenAt: number | null;
  /** How many workspaces and boards are theirs. */
  owns: number;
}

export interface AdminSpace {
  id: string;
  name: string;
  owner: Fellow;
  everyone: Role | null;
  members: number;
  boards: number;
  /** Bytes on the server's disk. */
  size: number;
  createdAt: number;
  editedAt: number;
  deletedAt: number | null;
}

/** A line of the server's log: who did what to whom or what. */
export interface AuditRow {
  id: number;
  ts: number;
  actor: string | null;
  event: string;
  subject: string | null;
  detail: string | null;
}

const path = (parts: TemplateStringsArray, ...ids: string[]) =>
  parts.reduce((s, p, i) => s + encodeURIComponent(ids[i - 1] ?? '') + p);

export class ServerApi {
  /** Bytes a file or an archive may have, once the server has said. */
  private uploadMax = Number.POSITIVE_INFINITY;

  constructor(readonly carrier: Carrier) {}

  private send(
    method: string,
    at: string,
    body?: { json: unknown } | { bytes: Uint8Array },
  ): Promise<Uint8Array> {
    return this.answer(this.carrier.request(method, `/api/v1${at}`, body));
  }

  /** A file, as it is. One over the limit is not sent: refused half-way, it looks like a lost line. */
  private async sendFile(method: string, at: string, bytes: Uint8Array): Promise<Uint8Array> {
    if (bytes.length > this.uploadMax) {
      throw new ServerError('too-large', `over ${this.uploadMax} bytes`, 413);
    }
    return this.send(method, at, { bytes });
  }

  private async answer(asked: ReturnType<Carrier['request']>): Promise<Uint8Array> {
    let r: Awaited<typeof asked>;
    try {
      r = await asked;
    } catch (e) {
      if (e instanceof ServerError) throw e;
      throw new ServerError('offline', e instanceof Error ? e.message : String(e));
    }
    if (r.status < 400) return r.body;
    let said: { error?: string; message?: string; retryAfter?: number } = {};
    try {
      said = JSON.parse(new TextDecoder().decode(r.body)) as typeof said;
    } catch {
      // A proxy's own page: its status is all there is to say.
    }
    const plain = r.status === 413 ? 'too-large' : r.status >= 500 ? 'failed' : 'refused';
    throw new ServerError(
      said.error ?? plain,
      said.message ?? `HTTP ${r.status}`,
      r.status,
      said.retryAfter,
    );
  }

  private async ask<T>(method: string, at: string, json?: unknown): Promise<T> {
    const body = await this.send(method, at, json === undefined ? undefined : { json });
    return (body.length > 0 ? JSON.parse(new TextDecoder().decode(body)) : null) as T;
  }

  // --- the account

  async info(): Promise<ServerInfo> {
    const info = await this.ask<ServerInfo>('GET', '/server');
    this.uploadMax = info.uploadMax;
    return info;
  }

  /** The first account, the administrator's. */
  setup(a: {
    login: string;
    name: string;
    password: string;
    serverName?: string;
    serverPassword?: string;
  }): Promise<{ me: Me }> {
    return this.ask('POST', '/setup', a);
  }

  register(a: {
    login: string;
    name: string;
    password: string;
    serverPassword?: string;
  }): Promise<{ me: Me }> {
    return this.ask('POST', '/register', a);
  }

  login(a: {
    login: string;
    password: string;
    serverPassword?: string;
    newPassword?: string;
  }): Promise<{ me: Me }> {
    return this.ask('POST', '/login', a);
  }

  logout(): Promise<void> {
    return this.ask('POST', '/logout', {});
  }

  /** Who is signed in; null — nobody. */
  async me(): Promise<Me | null> {
    try {
      return await this.ask<Me>('GET', '/me');
    } catch (e) {
      if (e instanceof ServerError && e.status === 401) return null;
      throw e;
    }
  }

  setName(name: string): Promise<Me> {
    return this.ask('PATCH', '/me', { name });
  }

  setPassword(old: string, next: string): Promise<void> {
    return this.ask('POST', '/me/password', { old, new: next });
  }

  signOutAll(): Promise<void> {
    return this.ask('POST', '/me/sign-out-all', {});
  }

  /** The accounts of the server, to invite from. */
  async people(): Promise<Fellow[]> {
    return (await this.ask<{ people: Fellow[] }>('GET', '/people')).people;
  }

  /** Everyone by account, those switched off too: whose a change or a comment is. */
  async everybody(): Promise<ReadonlyMap<string, Fellow>> {
    const r = await this.ask<{ people: Fellow[]; gone: Fellow[] }>('GET', '/people');
    return new Map([...r.people, ...r.gone].map((p) => [p.id, p]));
  }

  /** What one is told of: named in a comment, answered (06 §20.5); the latest first. */
  async notices(): Promise<Notice[]> {
    return (await this.ask<{ notices: Notice[] }>('GET', '/me/notices')).notices;
  }

  async noticesSeen(): Promise<void> {
    await this.ask('POST', '/me/notices/seen');
  }

  // --- workspaces

  async spaces(): Promise<SpaceRow[]> {
    return (await this.ask<{ spaces: SpaceRow[] }>('GET', '/spaces')).spaces;
  }

  createSpace(name: string): Promise<{ id: string }> {
    return this.ask('POST', '/spaces', { name });
  }

  async importSpace(zip: Uint8Array): Promise<{ id: string }> {
    const r = await this.sendFile('POST', '/spaces/import', zip);
    return JSON.parse(new TextDecoder().decode(r)) as { id: string };
  }

  space(id: string): Promise<SpaceRow> {
    return this.ask('GET', path`/spaces/${id}`);
  }

  renameSpace(id: string, name: string): Promise<void> {
    return this.ask('PATCH', path`/spaces/${id}`, { name });
  }

  deleteSpace(id: string): Promise<void> {
    return this.ask('DELETE', path`/spaces/${id}`);
  }

  archive(id: string): Promise<Uint8Array> {
    return this.send('GET', path`/spaces/${id}/archive`);
  }

  /** The archive into the file at `to`, where the carrier saves files (`Carrier.save`). */
  async saveArchive(id: string, to: string): Promise<void> {
    if (!this.carrier.save) throw new Error('this carrier saves no files');
    await this.answer(this.carrier.save(path`/api/v1/spaces/${id}/archive`, to));
  }

  /** The card's picture; null — none. */
  async preview(id: string): Promise<Uint8Array | null> {
    try {
      const png = await this.send('GET', path`/spaces/${id}/preview`);
      return png.length > 0 ? png : null;
    } catch (e) {
      if (e instanceof ServerError && e.status === 404) return null;
      throw e;
    }
  }

  async setPreview(id: string, png: Uint8Array): Promise<void> {
    await this.send('PUT', path`/spaces/${id}/preview`, { bytes: png });
  }

  asset(space: string, sha: string): Promise<Uint8Array> {
    return this.send('GET', path`/spaces/${space}/assets/${sha}`);
  }

  async putAsset(space: string, bytes: Uint8Array): Promise<string> {
    const r = await this.sendFile('POST', path`/spaces/${space}/assets`, bytes);
    return (JSON.parse(new TextDecoder().decode(r)) as { sha: string }).sha;
  }

  // --- who is in a workspace

  spaceAccess(id: string): Promise<SpaceAccessInfo> {
    return this.ask('GET', path`/spaces/${id}/access`);
  }

  setMember(id: string, account: string, role: Role): Promise<void> {
    return this.ask('PUT', path`/spaces/${id}/members/${account}`, { role });
  }

  removeMember(id: string, account: string): Promise<void> {
    return this.ask('DELETE', path`/spaces/${id}/members/${account}`);
  }

  setSpaceEveryone(id: string, role: Role | null): Promise<void> {
    return this.ask('PUT', path`/spaces/${id}/everyone`, { role });
  }

  setSpaceOwner(id: string, account: string): Promise<void> {
    return this.ask('POST', path`/spaces/${id}/owner`, { account });
  }

  // --- boards and their access

  async boards(): Promise<BoardRow[]> {
    return (await this.ask<{ boards: BoardRow[] }>('GET', '/boards')).boards;
  }

  /**
   * A board of the device (05 §17, 11 §7.3) as node `board` of workspace
   * `space`: one's own there, closed to the rest. `name` — the workspace is
   * a new one, of this name. The ids are the sender's choice: the same ones
   * after a lost answer bring no second board, and one that is not free is
   * `taken`.
   */
  async takeBoard(space: string, board: string, zip: Uint8Array, name?: string): Promise<void> {
    const as = name === undefined ? '' : `?name=${encodeURIComponent(name)}`;
    await this.sendFile('PUT', path`/spaces/${space}/boards/${board}` + as, zip);
  }

  /** A copy of the board alone as a `.strata.zip` (05 §17, 11 §7.4). */
  boardArchive(space: string, board: string): Promise<Uint8Array> {
    return this.send('GET', path`/spaces/${space}/boards/${board}/archive`);
  }

  boardAccess(space: string, board: string): Promise<BoardAccess> {
    return this.ask('GET', path`/spaces/${space}/boards/${board}/access`);
  }

  setBoardPerson(space: string, board: string, account: string, role: Role): Promise<void> {
    return this.ask('PUT', path`/spaces/${space}/boards/${board}/people/${account}`, { role });
  }

  /** Takes someone off the board; oneself — leaves it. */
  removeBoardPerson(space: string, board: string, account: string): Promise<void> {
    return this.ask('DELETE', path`/spaces/${space}/boards/${board}/people/${account}`);
  }

  setBoardEveryone(space: string, board: string, role: Role | null): Promise<void> {
    return this.ask('PUT', path`/spaces/${space}/boards/${board}/everyone`, { role });
  }

  /** The link's role; null — it is off and opens nothing. */
  setBoardLink(
    space: string,
    board: string,
    role: Role | null,
  ): Promise<{ role: Role | null; token: string | null }> {
    return this.ask('PUT', path`/spaces/${space}/boards/${board}/link`, { role });
  }

  /** A new address: the old one opens nothing any more. */
  replaceBoardLink(
    space: string,
    board: string,
  ): Promise<{ role: Role | null; token: string | null }> {
    return this.ask('POST', path`/spaces/${space}/boards/${board}/link`, {});
  }

  setBoardOwner(space: string, board: string, account: string): Promise<void> {
    return this.ask('POST', path`/spaces/${space}/boards/${board}/owner`, { account });
  }

  /** What a link leads to, before it is opened. */
  link(token: string): Promise<LinkTarget> {
    return this.ask('GET', path`/links/${token}`);
  }

  /** Opens a link with one's account: from now on the board is in one's list. */
  openLink(token: string): Promise<{ space: string; id: string; role: Role; via: Via }> {
    return this.ask('POST', path`/links/${token}`, {});
  }

  // --- the administrator's

  settings(): Promise<ServerSettings> {
    return this.ask('GET', '/admin/settings');
  }

  setSettings(
    s: Partial<Omit<ServerSettings, 'serverPassword'>> & { serverPassword?: string },
  ): Promise<ServerSettings> {
    return this.ask('PUT', '/admin/settings', s);
  }

  async accounts(): Promise<AdminAccount[]> {
    return (await this.ask<{ accounts: AdminAccount[] }>('GET', '/admin/accounts')).accounts;
  }

  /** An account made by the administrator, with a password for its first sign-in. */
  createAccount(a: {
    login: string;
    name: string;
    admin?: boolean;
  }): Promise<{ account: Fellow; password: string }> {
    return this.ask('POST', '/admin/accounts', a);
  }

  setAccount(
    id: string,
    a: { name?: string; admin?: boolean; disabled?: boolean },
  ): Promise<unknown> {
    return this.ask('PATCH', path`/admin/accounts/${id}`, a);
  }

  resetPassword(id: string): Promise<{ password: string }> {
    return this.ask('POST', path`/admin/accounts/${id}/reset`, {});
  }

  /** All that is `id`'s — workspaces, boards — to `account`. */
  handOver(id: string, account: string): Promise<{ spaces: number; boards: number }> {
    return this.ask('POST', path`/admin/accounts/${id}/hand-over`, { account });
  }

  async allSpaces(): Promise<AdminSpace[]> {
    return (await this.ask<{ spaces: AdminSpace[] }>('GET', '/admin/spaces')).spaces;
  }

  adminSpaceOwner(id: string, account: string): Promise<void> {
    return this.ask('POST', path`/admin/spaces/${id}/owner`, { account });
  }

  adminRestoreSpace(id: string): Promise<void> {
    return this.ask('POST', path`/admin/spaces/${id}/restore`, {});
  }

  adminDeleteSpace(id: string): Promise<void> {
    return this.ask('DELETE', path`/admin/spaces/${id}`);
  }

  audit(before?: number): Promise<{ rows: AuditRow[]; people: Fellow[] }> {
    return this.ask('GET', `/admin/audit${before === undefined ? '' : `?before=${before}`}`);
  }
}
