/**
 * The servers a device knows (11 §7.5, ADR-0018) and how its page reaches
 * them: through the desktop shell (`strata-client`), which keeps the list and
 * — in the system's store of keys — the tokens. The page never sees a token:
 * it names the account a request is made as.
 */

import {
  type Carrier,
  type Line,
  type LineEvents,
  type Me,
  ServerError,
  type ServerInfo,
} from './server-api';

/** Who signed in to a server from this device. */
export interface KnownAccount {
  id: string;
  login: string;
  name: string;
  /** When one was last inside. */
  at: number;
  /** One press and one is inside; else the password is asked. */
  signedIn: boolean;
}

export interface KnownServer {
  /** `http://192.168.1.5:8080`. */
  origin: string;
  name: string;
  accounts: KnownAccount[];
}

/** A server that answered at a typed address. */
export interface FoundServer {
  origin: string;
  /** What stood after the address: a link's path. */
  rest: string;
  info: ServerInfo;
}

type LineEvent = { type: 'open' } | { type: 'message'; text: string } | { type: 'close' };

/** The shell's side: calls as JSON, a request to a server as a frame, live lines. */
export interface DeskWires {
  call(request: string): Promise<string>;
  request(frame: Uint8Array): Promise<Uint8Array>;
  /** The line's number; what comes over it goes to `on` in its order. */
  connect(origin: string, account: string | null, on: (e: LineEvent) => void): Promise<number>;
}

interface Refusal {
  error?: string;
  message?: string;
}

function checked<T>(answer: T & Refusal): T {
  if (answer.error) throw new ServerError(answer.error, answer.message ?? answer.error);
  return answer;
}

/** A frame (`strata-client`, `api`): the head's length in four bytes, the head as JSON, the body. */
export function frame(head: unknown, body: Uint8Array = new Uint8Array()): Uint8Array {
  const said = new TextEncoder().encode(JSON.stringify(head));
  const f = new Uint8Array(4 + said.length + body.length);
  new DataView(f.buffer).setUint32(0, said.length, true);
  f.set(said, 4);
  f.set(body, 4 + said.length);
  return f;
}

export function unframe<T>(f: Uint8Array): { head: T; body: Uint8Array } {
  const n = new DataView(f.buffer, f.byteOffset, f.byteLength).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(f.subarray(4, 4 + n))) as T;
  return { head, body: f.slice(4 + n) };
}

const SIGNING = new Set(['/api/v1/login', '/api/v1/register', '/api/v1/setup']);

/** The way to one server as one account; signing in over it says whose it is. */
export class DeskCarrier implements Carrier {
  constructor(
    private readonly desk: ServerDesk,
    readonly origin: string,
    public account: string | null,
  ) {}

  async request(method: string, path: string, body?: { json: unknown } | { bytes: Uint8Array }) {
    const { origin, account } = this;
    const kind = body ? ('json' in body ? 'json' : 'bytes') : undefined;
    const load = !body
      ? undefined
      : 'json' in body
        ? new TextEncoder().encode(JSON.stringify(body.json))
        : body.bytes;
    const answer = unframe<{ status: number } & Refusal>(
      await this.desk.wires.request(frame({ origin, account, method, path, kind }, load)),
    );
    const { status } = checked(answer.head);
    if (method === 'POST' && SIGNING.has(path) && status < 300) {
      const { me } = JSON.parse(new TextDecoder().decode(answer.body)) as { me: Me };
      this.account = me.id;
    }
    return { status, body: answer.body };
  }

  connect(on: LineEvents): Line {
    const { wires } = this.desk;
    let line: number | null = null;
    let over = false;
    let closed = false;
    let busy = false;
    const waiting: string[] = [];
    const call = (c: object) => wires.call(JSON.stringify(c)).then(JSON.parse).then(checked);
    // One call at a time: two under way may arrive in another order.
    const flush = async () => {
      if (busy || line === null) return;
      busy = true;
      while (waiting.length > 0 && !over) {
        await call({ call: 'send', line, texts: waiting.splice(0) }).catch(() => undefined);
      }
      busy = false;
    };
    const close = () => {
      if (closed || line === null) return;
      closed = true;
      void call({ call: 'close', line }).catch(() => undefined);
    };
    wires
      .connect(this.origin, this.account, (e) => {
        if (e.type === 'open') on.open();
        else if (e.type === 'message') on.message(e.text);
        else {
          over = true;
          close();
          on.close();
        }
      })
      .then(
        (n) => {
          line = n;
          if (over) close();
          else void flush();
        },
        () => {
          over = true;
          on.close();
        },
      );
    return {
      send(text) {
        waiting.push(text);
        void flush();
      },
      close() {
        if (over) return;
        over = true;
        close();
      },
    };
  }

  async save(path: string, to: string) {
    const { origin, account } = this;
    const r = await this.desk.call<{ status: number; body: string }>({
      call: 'download',
      origin,
      account,
      path,
      to,
    });
    return { status: r.status, body: new TextEncoder().encode(r.body) };
  }
}

/** The device's servers. */
export class ServerDesk {
  constructor(readonly wires: DeskWires) {}

  async call<T>(request: object): Promise<T> {
    return checked(JSON.parse(await this.wires.call(JSON.stringify(request))) as T & Refusal);
  }

  /** The servers one signed in to from here, the last visited first. */
  async servers(): Promise<KnownServer[]> {
    return (await this.call<{ servers: KnownServer[] }>({ call: 'servers' })).servers;
  }

  /** The server at an address as it is typed, or in a link of a board. */
  async find(address: string): Promise<FoundServer> {
    return (await this.call<{ found: FoundServer }>({ call: 'find', address })).found;
  }

  /** An account's row goes, its session with it; the last one takes the server along. */
  async forget(origin: string, account: string): Promise<KnownServer[]> {
    return (await this.call<{ servers: KnownServer[] }>({ call: 'forget', origin, account }))
      .servers;
  }

  carrier(origin: string, account: string | null): DeskCarrier {
    return new DeskCarrier(this, origin, account);
  }
}
