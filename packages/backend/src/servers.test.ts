import { describe, expect, it } from 'vitest';
import type { Connection } from './connection';
import { ServerApi, ServerError } from './server-api';
import { serverHome } from './server-home';
import { type DeskWires, frame, ServerDesk, unframe } from './servers';

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

type Asked = { origin: string; account: string | null; method: string; path: string };

/** A shell that answers as it is told and remembers what it was asked. */
function shell(over: Partial<DeskWires> = {}) {
  const calls: Record<string, unknown>[] = [];
  const asked: (Asked & { body: string })[] = [];
  const wires: DeskWires = {
    call: async (r) => {
      calls.push(JSON.parse(r));
      return '{}';
    },
    request: async (f) => {
      const { head, body } = unframe<Asked>(f);
      asked.push({ ...head, body: text(body) });
      return frame({ status: 200 }, bytes('{}'));
    },
    connect: async () => 1,
    ...over,
  };
  return { desk: new ServerDesk(wires), calls, asked };
}

const quiet = { open() {}, message() {}, close() {} };
const settled = () => new Promise((r) => setTimeout(r, 0));

describe('the servers of a device (11 §7.5)', () => {
  it('a frame comes back as it was', () => {
    const f = frame({ path: '/api/v1/Ж' }, new Uint8Array([0, 255, 7]));
    // A view into a larger buffer, as the shell may give it.
    const inside = new Uint8Array([9, 9, ...f]).subarray(2);
    expect(unframe(inside)).toEqual({
      head: { path: '/api/v1/Ж' },
      body: new Uint8Array([0, 255, 7]),
    });
  });

  it('a request names its account; who signs in over a way stays on it', async () => {
    const { desk, asked } = shell({
      request: async (f) => {
        const { head, body } = unframe<Asked>(f);
        asked.push({ ...head, body: text(body) });
        return frame({ status: 200 }, bytes('{"me":{"id":"A1","login":"anna"}}'));
      },
    });
    const way = desk.carrier('http://nas:8080', null);
    const api = new ServerApi(way);
    await api.login({ login: 'anna', password: 'secret' });
    expect(way.account).toBe('A1');
    await api.setName('Анна');
    expect(asked).toEqual([
      {
        origin: 'http://nas:8080',
        account: null,
        method: 'POST',
        path: '/api/v1/login',
        kind: 'json',
        body: '{"login":"anna","password":"secret"}',
      },
      {
        origin: 'http://nas:8080',
        account: 'A1',
        method: 'PATCH',
        path: '/api/v1/me',
        kind: 'json',
        body: '{"name":"Анна"}',
      },
    ]);
  });

  it('what the shell could not do and what the server refused are told apart', async () => {
    const answers = [
      frame({ error: 'offline', message: 'no answer' }),
      frame({ status: 403 }, bytes('{"error":"forbidden","message":"no"}')),
    ];
    const { desk } = shell({ request: async () => answers.shift() ?? frame({ status: 200 }) });
    const api = new ServerApi(desk.carrier('http://nas', 'A1'));
    await expect(api.info()).rejects.toMatchObject({ code: 'offline', status: 0 });
    await expect(api.info()).rejects.toMatchObject({ code: 'forbidden', status: 403 });
  });

  it('a file over what the server takes is not sent; what a proxy cut is said so too', async () => {
    const paths: string[] = [];
    const { desk } = shell({
      request: async (f) => {
        const { head, body } = unframe<Asked>(f);
        paths.push(head.path);
        if (head.path === '/api/v1/server') {
          return frame({ status: 200 }, bytes('{"name":"Дом","uploadMax":4}'));
        }
        // The proxy in front takes less, and answers with a page of its own.
        return body.length > 2
          ? frame({ status: 413 }, bytes('<html>413</html>'))
          : frame({ status: 200 }, bytes('{"sha":"ab"}'));
      },
    });
    const api = new ServerApi(desk.carrier('http://nas', 'A1'));
    await api.info();
    const put = (size: number) => api.putAsset('S', new Uint8Array(size));
    await expect(put(5)).rejects.toMatchObject({ code: 'too-large' });
    await expect(api.importSpace(new Uint8Array(5))).rejects.toMatchObject({ code: 'too-large' });
    expect(paths).toEqual(['/api/v1/server']);
    await expect(put(3)).rejects.toMatchObject({ code: 'too-large', status: 413 });
    await expect(put(2)).resolves.toBe('ab');
    // The screens hear of it as of any refusal of the core, in the interface's words.
    const line = {
      subscribe: () => () => undefined,
      call: () =>
        Promise.resolve('{"type":"error","message":"node 01J is a board","invalid":true}'),
    } as unknown as Connection;
    const home = serverHome(api, line, null, (code) => `<${code}>`);
    await expect(home.at('S').core.putAsset(new Uint8Array(5))).rejects.toMatchObject({
      name: 'CoreError',
      code: 'too-large',
      message: '<too-large>',
    });
    // One the core gave no code to has the interface's words as well.
    await expect(home.at('S').core.node('01J')).rejects.toMatchObject({
      code: 'other',
      message: '<other>',
      invalid: true,
    });
  });

  it('a board goes to a server by one request, its ids in the address (05 §17)', async () => {
    const { desk, asked } = shell();
    const api = new ServerApi(desk.carrier('http://nas', 'A1'));
    await api.takeBoard('S1', 'B1', bytes('zip'));
    await api.takeBoard('S2', 'B1', bytes('zip'), 'Моё & всё');
    await api.boardArchive('S1', 'B1');
    expect(asked.map((a) => [a.method, a.path, a.body])).toEqual([
      ['PUT', '/api/v1/spaces/S1/boards/B1', 'zip'],
      ['PUT', `/api/v1/spaces/S2/boards/B1?name=${encodeURIComponent('Моё & всё')}`, 'zip'],
      ['GET', '/api/v1/spaces/S1/boards/B1/archive', ''],
    ]);
  });

  it('messages go in their order, one call at a time, also those said before the line has a number', async () => {
    const sent: string[][] = [];
    let let_go: (() => void) | null = null;
    let number: (n: number) => void = () => undefined;
    const { desk } = shell({
      connect: () => new Promise((r) => (number = r)),
      call: async (r) => {
        const c = JSON.parse(r) as { call: string; texts: string[] };
        if (c.call === 'send') {
          sent.push(c.texts);
          await new Promise<void>((done) => (let_go = done));
        }
        return '{}';
      },
    });
    const line = desk.carrier('http://nas', 'A1').connect(quiet);
    line.send('1');
    line.send('2');
    await settled();
    expect(sent).toEqual([]);
    number(5);
    await settled();
    expect(sent).toEqual([['1', '2']]);
    line.send('3');
    line.send('4');
    await settled();
    expect(sent).toHaveLength(1);
    (let_go as (() => void) | null)?.();
    await settled();
    expect(sent).toEqual([
      ['1', '2'],
      ['3', '4'],
    ]);
  });

  it('a line closed before it is there closes as it comes; one that cannot be is closed', async () => {
    let number: (n: number) => void = () => undefined;
    const a = shell({ connect: () => new Promise((r) => (number = r)) });
    const line = a.desk.carrier('http://nas', 'A1').connect(quiet);
    line.close();
    line.close();
    expect(a.calls).toEqual([]);
    number(5);
    await settled();
    expect(a.calls).toEqual([{ call: 'close', line: 5 }]);

    let closed = 0;
    const b = shell({ connect: () => Promise.reject(new Error('unknown-server')) });
    b.desk.carrier('http://nas', 'A1').connect({ ...quiet, close: () => closed++ });
    await settled();
    expect(closed).toBe(1);
  });

  it('a refusal of the shell is an error with its word', async () => {
    const { desk } = shell({
      call: async () => '{"error":"not-gexogon","message":"not a server of Gexogon"}',
    });
    const e = await desk.find('example.com').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ServerError);
    expect((e as ServerError).code).toBe('not-gexogon');
  });

  it('an archive goes into a file where the carrier saves files', async () => {
    const { desk } = shell({
      call: async (r) => {
        expect(JSON.parse(r)).toEqual({
          call: 'download',
          origin: 'http://nas',
          account: 'A1',
          path: '/api/v1/spaces/S1/archive',
          to: '/tmp/a.zip',
        });
        return '{"status":403,"body":"{\\"error\\":\\"others-boards\\"}"}';
      },
    });
    const api = new ServerApi(desk.carrier('http://nas', 'A1'));
    await expect(api.saveArchive('S1', '/tmp/a.zip')).rejects.toMatchObject({
      code: 'others-boards',
    });
  });

  it('closes the desktop wire on remote close and translates errors regardless of JSON key order', async () => {
    const send = {
      fire: null as
        | ((e: { type: 'open' | 'close' } | { type: 'message'; text: string }) => void)
        | null,
    };
    const { desk, calls } = shell({
      connect: async (_origin, _account, on) => {
        send.fire = on;
        return 7;
      },
    });
    let closed = 0;
    desk.carrier('http://nas', 'A1').connect({ ...quiet, close: () => closed++ });
    await settled();
    send.fire?.({ type: 'close' });
    await settled();
    expect(closed).toBe(1);
    expect(calls).toEqual([{ call: 'close', line: 7 }]);

    // serde_json serializes keys alphabetically, putting `"type":"error"` last.
    const api = new ServerApi(desk.carrier('http://nas', 'A1'));
    const line = {
      subscribe: () => () => undefined,
      call: () =>
        Promise.resolve('{"code":"closed","invalid":true,"message":"raw","type":"error"}'),
    } as unknown as Connection;
    const home = serverHome(api, line, null, (code) => `<${code}>`);
    await expect(home.at('S').core.node('01J')).rejects.toMatchObject({
      code: 'closed',
      message: '<closed>',
    });
  });
});
